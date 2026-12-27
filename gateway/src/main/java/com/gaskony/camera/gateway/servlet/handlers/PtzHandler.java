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

import java.util.Collections;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Handles PTZ (Pan-Tilt-Zoom) control requests for cameras with ONVIF PTZ capability.
 * Routes: /ptz/move, /ptz/stop, /ptz/status
 */
public class PtzHandler extends BaseHandler {
    /**
     * One PTZ command at a time per camera (its ONVIF client), first come first served. The
     * gateway handles each request on its own thread with its own SOAP call to the camera, so
     * without this a Stop that arrives while a slow camera is still answering a move could reach
     * the camera first, and the camera would then move until the move's own timeout. Callers
     * (two browser tabs, a Perspective component and the Connection Browser) are ordered too.
     * Weak keys: a device restarted with a new client leaves no entry behind.
     */
    private static final Map<Object, ReentrantLock> PTZ_ORDER = Collections.synchronizedMap(new WeakHashMap<>());

    static ReentrantLock ptzOrder(Object client) {
        return PTZ_ORDER.computeIfAbsent(client, c -> new ReentrantLock(true));
    }

    public PtzHandler(GatewayContext context,
                      CameraExtensionPoint cameraExtensionPoint,
                      Go2RtcManager go2RtcManager,
                      String moduleVersion) {
        super(context, cameraExtensionPoint, go2RtcManager, moduleVersion);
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
        if (!csrfOk(requestContext, response)) {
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

        ReentrantLock order = ptzOrder(device.getClient());
        order.lock();
        try {
            device.getClient().continuousMove(profileToken, pan, tilt, zoom);
            response.setContentType("application/json");
            response.getWriter().write("{\"success\":true}");
        } catch (Exception e) {
            logger.error("PTZ move failed for device {}: {}", requestContext.getParameter("device"), e.getMessage());
            response.sendError(500, "PTZ move failed: " + e.getMessage());
        } finally {
            order.unlock();
        }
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
        if (!csrfOk(requestContext, response)) {
            return null;
        }

        String profileToken = device.getDefaultProfileToken();
        if (profileToken == null) {
            response.sendError(400, "No media profiles available for PTZ");
            return null;
        }

        ReentrantLock order = ptzOrder(device.getClient());
        order.lock();
        try {
            device.getClient().ptzStop(profileToken);
            response.setContentType("application/json");
            response.getWriter().write("{\"success\":true}");
        } catch (Exception e) {
            logger.error("PTZ stop failed for device {}: {}", requestContext.getParameter("device"), e.getMessage());
            response.sendError(500, "PTZ stop failed: " + e.getMessage());
        } finally {
            order.unlock();
        }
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

        try {
            PTZStatus status = device.getClient().getPTZStatus(profileToken);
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
    static boolean csrfOk(RequestContext ctx, HttpServletResponse response) throws java.io.IOException {
        jakarta.servlet.http.HttpServletRequest req = ctx.getRequest();
        String origin = req.getHeader("Origin");
        if (origin != null && !origin.isEmpty() && !"null".equals(origin)
            && !com.gaskony.camera.gateway.servlet.CorsManager.isAllowedOrigin(origin, req)) {
            response.sendError(403, "Cross-origin PTZ request refused");
            return false;
        }
        // A valid PTZ token for this camera proves the caller; a header that merely is present
        // proves nothing, so anything else goes through the session check below.
        if (com.gaskony.camera.gateway.auth.SessionTokenStore.allows(req, ctx.getParameter("device"),
                com.gaskony.camera.gateway.auth.SessionTokenStore.Scope.PTZ)) {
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
