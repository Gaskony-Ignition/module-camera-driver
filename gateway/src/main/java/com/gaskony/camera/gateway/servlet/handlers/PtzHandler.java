package com.gaskony.camera.gateway.servlet.handlers;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.web.session.WebUiSession;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.gaskony.camera.gateway.device.CameraDevice;
import com.gaskony.camera.gateway.device.CameraExtensionPoint;
import com.gaskony.camera.gateway.servlet.RateLimiter;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import com.gaskony.camera.gateway.util.ValidationUtil;
import com.gaskony.camera.gateway.onvif.PTZStatus;
import jakarta.servlet.http.HttpServletResponse;

import org.json.JSONException;
import org.json.JSONObject;

import com.gaskony.camera.gateway.onvif.ONVIFClient;

import java.util.Collections;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Handles PTZ (Pan-Tilt-Zoom) control requests for cameras with ONVIF PTZ capability.
 * Routes: /ptz/move, /ptz/stop, /ptz/status
 */
public class PtzHandler extends BaseHandler {
    /**
     * How long a command waits for the camera's turn before it is refused (503), and how long the
     * request then waits for the camera's answer before it is told the camera is slow (504; the
     * command still goes, and keeps the turn until the camera answers or times out). Together the
     * most a PTZ request takes at the gateway, whatever the device's timeout: the Connection
     * Browser's and the Perspective pad's request timeout (PTZ_TIMEOUT_MS in
     * web-ui/src/hooks/usePtzHold.ts) is above it.
     */
    static final long TURN_WAIT_MS = 15_000;
    static final long CALL_WAIT_MS = 15_000;
    /**
     * The longest a call keeps its camera's turn: TURN_HOLD_MS, or the client's own SOAP deadline
     * (ONVIFClient: three device timeouts in all, then the request is aborted) and a margin, if that
     * is longer. The camera's request has been aborted by then, so the turn passes to the next
     * command with nothing of this one still at the camera. The bound is a backstop for a call
     * that is not a camera request (or a client that misses its deadline): it is given back then
     * whatever the call is doing, and the call is interrupted.
     */
    static final long TURN_HOLD_MS = 60_000;
    static final long TURN_HOLD_MARGIN_MS = 5_000;

    /** A camera's PTZ order: whose turn it is, and the newest command that has come in. */
    static final class Order {
        final Semaphore turn = new Semaphore(1, true);
        final AtomicLong newest = new AtomicLong();
    }

    /**
     * One PTZ command at a time per camera, first come first served. The gateway handles each
     * request on its own thread with its own SOAP call to the camera, so without this a Stop that
     * arrives while a slow camera is still answering a move could reach the camera first, and the
     * camera would then move until the move's own timeout. Callers (two browser tabs, a
     * Perspective component and the Connection Browser) are ordered too. Keyed by the device, not
     * its ONVIF client, so a reconnect (a new client) does not split one camera's order. Weak keys:
     * a device that is gone leaves no entry behind.
     */
    private static final Map<Object, Order> PTZ_ORDER = Collections.synchronizedMap(new WeakHashMap<>());

    static Order ptzOrder(Object device) {
        return PTZ_ORDER.computeIfAbsent(device, d -> new Order());
    }

    /** The camera calls, off the servlet threads, so a slow camera holds no request past its bound. */
    private static ExecutorService ptzCalls;
    /** Gives a call's turn back at its hold bound. */
    private static ScheduledThreadPoolExecutor ptzTimers;
    /** Set by shutdownCalls(), cleared by startCalls(): no pool is made while it is set. */
    private static boolean callsStopped;
    private static final Object POOLS_LOCK = new Object();

    /** The call pool, or null once the module is shutting down (not made again then). */
    private static ExecutorService calls() {
        synchronized (POOLS_LOCK) {
            if (callsStopped) {
                return null;
            }
            if (ptzCalls == null || ptzCalls.isShutdown()) {
                ptzCalls = Executors.newCachedThreadPool(r -> {
                    Thread t = new Thread(r, "camera-driver-ptz");
                    t.setDaemon(true);
                    return t;
                });
            }
            return ptzCalls;
        }
    }

    /** The turn timer, or null once the module is shutting down. A cancelled timer is removed. */
    private static ScheduledExecutorService timers() {
        synchronized (POOLS_LOCK) {
            if (callsStopped) {
                return null;
            }
            if (ptzTimers == null || ptzTimers.isShutdown()) {
                ptzTimers = new ScheduledThreadPoolExecutor(1, r -> {
                    Thread t = new Thread(r, "camera-driver-ptz-turn");
                    t.setDaemon(true);
                    return t;
                });
                ptzTimers.setRemoveOnCancelPolicy(true);
            }
            return ptzTimers;
        }
    }

    /**
     * Stops the PTZ call threads (module shutdown): a call still running is interrupted, and no
     * thread keeps the module's classloader after an upgrade. Commands are refused (503) until
     * startCalls().
     */
    public static void shutdownCalls() {
        synchronized (POOLS_LOCK) {
            callsStopped = true;
            if (ptzCalls != null) {
                ptzCalls.shutdownNow();
                ptzCalls = null;
            }
            if (ptzTimers != null) {
                ptzTimers.shutdownNow();
                ptzTimers = null;
            }
        }
    }

    /** Lets PTZ commands run again (module startup). */
    public static void startCalls() {
        synchronized (POOLS_LOCK) {
            callsStopped = false;
        }
    }

    /**
     * Tests only: run at three points of a call (its end, before its hold timer is set, after the
     * timer's check), to hold the race between the call ending and the timer being set open.
     */
    private static volatile Runnable afterCallEndsForTest;
    private static volatile Runnable beforeHoldTimerForTest;
    private static volatile Runnable afterHoldTimerForTest;

    static void setTestHooks(Runnable afterCallEnds, Runnable beforeHoldTimer, Runnable afterHoldTimer) {
        afterCallEndsForTest = afterCallEnds;
        beforeHoldTimerForTest = beforeHoldTimer;
        afterHoldTimerForTest = afterHoldTimer;
    }

    private static void testHook(Runnable hook) {
        if (hook != null) {
            hook.run();
        }
    }

    /** Hold timers still queued (tests: that a call's timer goes when the call ends). */
    static int pendingHoldTimers() {
        synchronized (POOLS_LOCK) {
            return ptzTimers == null ? 0 : ptzTimers.getQueue().size();
        }
    }

    /** The pool the next call runs on, or null while shut down (tests). */
    static ExecutorService callPool() {
        synchronized (POOLS_LOCK) {
            return calls();
        }
    }

    /** One PTZ call to the camera. */
    @FunctionalInterface
    interface PtzCall {
        void run(ONVIFClient client) throws Exception;
    }

    private final long turnWaitMs;
    private final long callWaitMs;
    private final long turnHoldMs;
    private final long turnHoldMarginMs;

    public PtzHandler(GatewayContext context,
                      CameraExtensionPoint cameraExtensionPoint,
                      Go2RtcManager go2RtcManager,
                      String moduleVersion) {
        this(context, cameraExtensionPoint, go2RtcManager, moduleVersion, TURN_WAIT_MS, CALL_WAIT_MS, TURN_HOLD_MS,
            TURN_HOLD_MARGIN_MS);
    }

    /** With other bounds, for tests. */
    PtzHandler(GatewayContext context,
               CameraExtensionPoint cameraExtensionPoint,
               Go2RtcManager go2RtcManager,
               String moduleVersion,
               long turnWaitMs,
               long callWaitMs,
               long turnHoldMs,
               long turnHoldMarginMs) {
        super(context, cameraExtensionPoint, go2RtcManager, moduleVersion);
        this.turnWaitMs = turnWaitMs;
        this.callWaitMs = callWaitMs;
        this.turnHoldMs = turnHoldMs;
        this.turnHoldMarginMs = turnHoldMarginMs;
    }

    /**
     * Sends one command to the camera in its turn. A move still waiting when a newer command has
     * come in is dropped (answered as superseded): a Stop does not wait behind moves queued before
     * it (a held button repeating on a slow camera), only behind the one the camera is answering.
     * The client is read once, here, and the call made on it: a reconnect sets the device's client
     * to null and then to a new one.
     */
    private void inOrder(CameraDevice device, boolean isMove, String what, String deviceName,
                         PtzCall call, HttpServletResponse response) throws Exception {
        ONVIFClient client = device.getClient();
        if (client == null) {
            response.sendError(503, "ONVIF client not initialized for device");
            return;
        }
        Order order = ptzOrder(device);
        long mine = order.newest.incrementAndGet();
        boolean turn;
        try {
            turn = order.turn.tryAcquire(turnWaitMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            turn = false;
        }
        if (!turn) {
            response.sendError(503, "PTZ " + what + " refused: the camera is still busy with an earlier command");
            return;
        }
        if (isMove && order.newest.get() != mine) {
            order.turn.release();
            response.setContentType("application/json");
            response.getWriter().write("{\"success\":true,\"superseded\":true}");
            return;
        }
        // The turn is given back once: when the call ends (answered, failed or cancelled), or at
        // turnHoldMs, whichever comes first.
        AtomicBoolean given = new AtomicBoolean();
        Runnable giveBack = () -> {
            if (given.compareAndSet(false, true)) {
                order.turn.release();
            }
        };
        ExecutorService pool = calls();
        ScheduledExecutorService timer = timers();
        if (pool == null || timer == null) {
            giveBack.run();
            response.sendError(503, "PTZ " + what + " refused: the module is shutting down");
            return;
        }
        // The call's own hold timer, cancelled when the call ends (a hold sends a move every 2 s).
        AtomicReference<ScheduledFuture<?>> holdTimer = new AtomicReference<>();
        Future<?> sent;
        try {
            sent = pool.submit(() -> {
                try {
                    call.run(client);
                    return null;
                } finally {
                    giveBack.run();
                    ScheduledFuture<?> t = holdTimer.getAndSet(null);
                    if (t != null) {
                        t.cancel(false);
                    }
                    testHook(afterCallEndsForTest);
                }
            });
        } catch (RejectedExecutionException e) {
            giveBack.run();
            response.sendError(503, "PTZ " + what + " refused: " + e.getMessage());
            return;
        }
        testHook(beforeHoldTimerForTest);
        long soapMs = client.totalDeadlineMs();
        long holdMs = soapMs > 0 ? Math.max(turnHoldMs, soapMs + turnHoldMarginMs) : turnHoldMs;
        try {
            holdTimer.set(timer.schedule(() -> {
                if (!sent.isDone()) {
                    logger.warn("PTZ {} for device {}: no end after {} ms; the camera's turn is given back", what, deviceName, holdMs);
                    giveBack.run();
                    sent.cancel(true);
                }
            }, holdMs, TimeUnit.MILLISECONDS));
        } catch (RejectedExecutionException e) {
            logger.debug("PTZ {} for device {}: no hold timer (the module is shutting down)", what, deviceName);
        }
        // The call may have ended (and given the turn back) before the timer was set: its finally
        // then found no timer to cancel. given is set before that finally looks, so this sees it.
        if (given.get() || sent.isDone()) {
            ScheduledFuture<?> t = holdTimer.getAndSet(null);
            if (t != null) {
                t.cancel(false);
            }
        }
        testHook(afterHoldTimerForTest);
        try {
            sent.get(callWaitMs, TimeUnit.MILLISECONDS);
            response.setContentType("application/json");
            response.getWriter().write("{\"success\":true}");
        } catch (TimeoutException e) {
            logger.warn("PTZ {} for device {}: no answer from the camera in {} ms", what, deviceName, callWaitMs);
            response.sendError(504, "PTZ " + what + ": the camera did not answer within " + (callWaitMs / 1000) + " s");
        } catch (ExecutionException e) {
            Throwable cause = e.getCause() != null ? e.getCause() : e;
            logger.error("PTZ {} failed for device {}: {}", what, deviceName, cause.getMessage());
            response.sendError(500, "PTZ " + what + " failed: " + cause.getMessage());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            response.sendError(503, "PTZ " + what + " interrupted");
        }
    }

    public Object handleMove(RequestContext requestContext, HttpServletResponse response) throws Exception {
        if (!RateLimiter.checkRateLimit(requestContext.getRequest(), response)) {
            return null;
        }
        CameraDevice device = resolvePtzDevice(requestContext, response);
        if (device == null) {
            return null;
        }
        // After the input checks (which change nothing), before anything reaches the camera.
        if (!csrfOk(requestContext, response, com.gaskony.camera.gateway.auth.SessionTokenStore.Scope.PTZ)) {
            return null;
        }

        double pan = parseDouble(requestContext.getParameter("pan"), 0.0);
        double tilt = parseDouble(requestContext.getParameter("tilt"), 0.0);
        double zoom = parseDouble(requestContext.getParameter("zoom"), 0.0);

        pan = Math.max(-1.0, Math.min(1.0, pan));
        tilt = Math.max(-1.0, Math.min(1.0, tilt));
        zoom = Math.max(-1.0, Math.min(1.0, zoom));

        String profileToken = device.getDefaultProfileToken();
        if (profileToken == null) {
            response.sendError(400, "No media profiles available for PTZ");
            return null;
        }

        final double p = pan;
        final double t = tilt;
        final double z = zoom;
        inOrder(device, true, "move", requestContext.getParameter("device"),
            c -> c.continuousMove(profileToken, p, t, z), response);
        return null;
    }

    public Object handleStop(RequestContext requestContext, HttpServletResponse response) throws Exception {
        if (!RateLimiter.checkRateLimit(requestContext.getRequest(), response)) {
            return null;
        }
        CameraDevice device = resolvePtzDevice(requestContext, response);
        if (device == null) {
            return null;
        }
        // After the input checks (which change nothing), before anything reaches the camera.
        if (!csrfOk(requestContext, response, com.gaskony.camera.gateway.auth.SessionTokenStore.Scope.STOP)) {
            return null;
        }

        String profileToken = device.getDefaultProfileToken();
        if (profileToken == null) {
            response.sendError(400, "No media profiles available for PTZ");
            return null;
        }

        inOrder(device, false, "stop", requestContext.getParameter("device"),
            c -> c.ptzStop(profileToken), response);
        return null;
    }

    public Object handleStatus(RequestContext requestContext, HttpServletResponse response) throws Exception {
        if (!RateLimiter.checkRateLimit(requestContext.getRequest(), response)) {
            return null;
        }

        CameraDevice device = resolvePtzDevice(requestContext, response);
        if (device == null) {
            return null;
        }

        String profileToken = device.getDefaultProfileToken();
        if (profileToken == null) {
            response.sendError(400, "No media profiles available for PTZ");
            return null;
        }

        ONVIFClient client = device.getClient();
        if (client == null) {
            response.sendError(503, "ONVIF client not initialized for device");
            return null;
        }
        try {
            PTZStatus status = client.getPTZStatus(profileToken);
            JSONObject json = new JSONObject();
            try {
                json.put("pan", status.getPan());
                json.put("tilt", status.getTilt());
                json.put("zoom", status.getZoom());
                json.put("moveStatus", status.getMoveStatus());
            } catch (JSONException e) {
                logger.debug("Error building PTZ status JSON: {}", e.getMessage());
            }
            response.setContentType("application/json");
            response.getWriter().write(json.toString());
        } catch (Exception e) {
            logger.error("PTZ status failed for device {}: {}", requestContext.getParameter("device"), e.getMessage());
            response.sendError(500, "PTZ status failed: " + e.getMessage());
        }
        return null;
    }

    /**
     * Cross-site request forgery check for the PTZ POSTs, which move a physical camera.
     *
     * <ul>
     *   <li>A browser that sends an {@code Origin} must be on the gateway's own origin.</li>
     *   <li>A caller relying on the gateway web session cookie (which a browser attaches to a
     *       forged cross-site POST too) must also send that session's CSRF token in
     *       {@code X-CSRF-Token}, as the gateway's own web UI does.</li>
     * </ul>
     * Perspective components prove themselves with {@code X-Camera-Token}, which another site
     * can neither read nor send, and API-token callers send no cookie, so neither needs more.
     */
    static boolean csrfOk(RequestContext ctx, HttpServletResponse response,
                          com.gaskony.camera.gateway.auth.SessionTokenStore.Scope scope) throws java.io.IOException {
        jakarta.servlet.http.HttpServletRequest req = ctx.getRequest();
        String origin = req.getHeader("Origin");
        if (origin != null && !origin.isEmpty() && !"null".equals(origin)
            && !com.gaskony.camera.gateway.servlet.CorsManager.isAllowedOrigin(origin, req)) {
            response.sendError(403, "Cross-origin PTZ request refused");
            return false;
        }
        // A valid PTZ token for this camera proves the caller; a header that merely is present
        // proves nothing, so anything else goes through the session check below.
        if (com.gaskony.camera.gateway.auth.SessionTokenStore.allows(req, ctx.getParameter("device"), scope)) {
            return true;
        }
        java.util.Optional<? extends WebUiSession> session = WebUiSession.find(ctx);
        if (session.isPresent()) {
            String expected = session.get().getCsrfToken();
            String sent = req.getHeader(WebUiSession.CSRF_TOKEN_HEADER);
            if (expected == null || sent == null || !java.security.MessageDigest.isEqual(
                    expected.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                    sent.getBytes(java.nio.charset.StandardCharsets.UTF_8))) {
                response.sendError(403, "Missing or wrong " + WebUiSession.CSRF_TOKEN_HEADER + " header");
                return false;
            }
        }
        return true;
    }

    /**
     * Resolves and validates a camera device with PTZ capability from the request.
     */
    private CameraDevice resolvePtzDevice(RequestContext requestContext, HttpServletResponse response) throws Exception {
        String deviceName = requestContext.getParameter("device");
        if (deviceName == null || deviceName.trim().isEmpty()) {
            response.sendError(400, "Missing required parameter: device");
            return null;
        }
        if (!ValidationUtil.isValidDeviceName(deviceName)) {
            response.sendError(400, "Invalid device name format");
            return null;
        }

        CameraDevice device = findDevice(deviceName);
        if (device == null) {
            response.sendError(404, "Device not found");
            return null;
        }

        if (!device.hasPTZ()) {
            response.sendError(400, "This device does not have PTZ capability");
            return null;
        }
        if (device.getClient() == null) {
            response.sendError(503, "ONVIF client not initialized for device");
            return null;
        }

        return device;
    }

    private static double parseDouble(String value, double defaultValue) {
        if (value == null || value.trim().isEmpty()) {
            return defaultValue;
        }
        try {
            return Double.parseDouble(value.trim());
        } catch (NumberFormatException e) {
            return defaultValue;
        }
    }
}
