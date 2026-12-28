package com.gaskony.camera.gateway.servlet.handlers;

import com.gaskony.camera.gateway.device.CameraDevice;
import com.gaskony.camera.gateway.device.CameraExtensionPoint;
import com.gaskony.camera.gateway.onvif.ONVIFClient;
import com.gaskony.camera.gateway.onvif.PTZStatus;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Unit tests for PtzHandler (/ptz/move, /ptz/stop, /ptz/status): authentication,
 * input rejection, and that a valid request reaches the ONVIF client with the
 * right profile token and values.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class PtzHandlerTest {

    private static final String DEVICE_NAME = "FrontPTZ";
    private static final String PROFILE = "profile_1";

    @Mock GatewayContext gatewayContext;
    @Mock CameraExtensionPoint cameraExtensionPoint;
    @Mock Go2RtcManager go2RtcManager;
    @Mock RequestContext requestContext;
    @Mock HttpServletRequest httpRequest;
    @Mock HttpServletResponse response;
    @Mock CameraDevice device;
    @Mock ONVIFClient onvifClient;

    PtzHandler handler;
    StringWriter body;

    @BeforeEach
    void setUp() throws Exception {
        handler = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0");
        when(requestContext.getRequest()).thenReturn(httpRequest);
        when(httpRequest.getRemoteAddr()).thenReturn("10.9.8.7");
        // A Perspective component's token satisfies the CSRF check (see csrf tests below).
        String token = com.gaskony.camera.gateway.auth.SessionTokenStore.mint(this, java.util.Set.of(DEVICE_NAME), true, () -> true);
        when(httpRequest.getHeader("X-Camera-Token")).thenReturn(token);
        when(httpRequest.getScheme()).thenReturn("http");
        when(httpRequest.getServerName()).thenReturn("gw.example");
        when(httpRequest.getServerPort()).thenReturn(8088);

        body = new StringWriter();
        when(response.getWriter()).thenReturn(new PrintWriter(body));

        when(requestContext.getParameter("device")).thenReturn(DEVICE_NAME);
        when(cameraExtensionPoint.getDevice(DEVICE_NAME)).thenReturn(device);
        when(device.hasPTZ()).thenReturn(true);
        when(device.getClient()).thenReturn(onvifClient);
        when(device.getDefaultProfileToken()).thenReturn(PROFILE);
    }

    // ---- cross-site request forgery --------------------------------------

    @Test
    void move_FromAnotherOrigin_Returns403_AndNeverMovesCamera() throws Exception {
        when(httpRequest.getHeader("Origin")).thenReturn("http://evil.example");

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(403), anyString());
        verify(onvifClient, never()).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
    }

    @Test
    void stop_FromAnotherOrigin_Returns403() throws Exception {
        when(httpRequest.getHeader("Origin")).thenReturn("http://localhost:3000");

        handler.handleStop(requestContext, response);

        verify(response).sendError(eq(403), anyString());
        verify(onvifClient, never()).ptzStop(anyString());
    }

    @Test
    void move_FromGatewayOrigin_IsAllowed() throws Exception {
        when(httpRequest.getHeader("Origin")).thenReturn("http://gw.example:8088");

        handler.handleMove(requestContext, response);

        verify(onvifClient).continuousMove(eq(PROFILE), anyDouble(), anyDouble(), anyDouble());
    }

    // ---- bad input --------------------------------------------------------

    @Test
    void move_MissingDevice_Returns400() throws Exception {
        when(requestContext.getParameter("device")).thenReturn(null);

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(400), contains("Missing required parameter"));
        verifyNoInteractions(onvifClient);
    }

    @Test
    void move_InvalidDeviceName_Returns400() throws Exception {
        when(requestContext.getParameter("device")).thenReturn("<script>alert(1)</script>");

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(400), contains("Invalid device name"));
        verifyNoInteractions(onvifClient);
    }

    @Test
    void move_UnknownDevice_Returns404() throws Exception {
        when(cameraExtensionPoint.getDevice(DEVICE_NAME)).thenReturn(null);

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(404), anyString());
        verifyNoInteractions(onvifClient);
    }

    @Test
    void move_DeviceWithoutPtz_Returns400() throws Exception {
        when(device.hasPTZ()).thenReturn(false);

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(400), contains("PTZ"));
        verifyNoInteractions(onvifClient);
    }

    @Test
    void move_NoOnvifClient_Returns503() throws Exception {
        when(device.getClient()).thenReturn(null);

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(503), anyString());
    }

    @Test
    void move_NoMediaProfile_Returns400() throws Exception {
        when(device.getDefaultProfileToken()).thenReturn(null);

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(400), contains("profiles"));
        verify(onvifClient, never()).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
    }

    // ---- valid requests reach the ONVIF client ---------------------------

    @Test
    void move_ValidRequest_CallsContinuousMoveWithValues() throws Exception {
        when(requestContext.getParameter("pan")).thenReturn("0.5");
        when(requestContext.getParameter("tilt")).thenReturn("-0.25");
        when(requestContext.getParameter("zoom")).thenReturn("0.1");

        handler.handleMove(requestContext, response);

        verify(onvifClient).continuousMove(PROFILE, 0.5, -0.25, 0.1);
        assertThat(body.toString()).contains("\"success\":true");
    }

    @Test
    void move_ValuesOutsideRange_AreClampedToOne() throws Exception {
        when(requestContext.getParameter("pan")).thenReturn("7");
        when(requestContext.getParameter("tilt")).thenReturn("-9");
        when(requestContext.getParameter("zoom")).thenReturn("1.5");

        handler.handleMove(requestContext, response);

        verify(onvifClient).continuousMove(PROFILE, 1.0, -1.0, 1.0);
    }

    @Test
    void move_MissingOrUnparseableValues_DefaultToZero() throws Exception {
        when(requestContext.getParameter("pan")).thenReturn("fast");
        when(requestContext.getParameter("tilt")).thenReturn(null);

        handler.handleMove(requestContext, response);

        verify(onvifClient).continuousMove(PROFILE, 0.0, 0.0, 0.0);
    }

    @Test
    void move_OnvifFailure_Returns500() throws Exception {
        doThrow(new java.io.IOException("camera unreachable"))
            .when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(500), contains("camera unreachable"));
    }

    @Test
    void stop_ValidRequest_CallsPtzStop() throws Exception {
        handler.handleStop(requestContext, response);

        verify(onvifClient).ptzStop(PROFILE);
        assertThat(body.toString()).contains("\"success\":true");
    }

    @Test
    void status_ValidRequest_ReturnsPositionFromClient() throws Exception {
        PTZStatus status = new PTZStatus(0.25, -0.5, 0.75);
        status.setMoveStatus("MOVING");
        when(onvifClient.getPTZStatus(PROFILE)).thenReturn(status);

        handler.handleStatus(requestContext, response);

        assertThat(body.toString())
            .contains("\"pan\":0.25")
            .contains("\"tilt\":-0.5")
            .contains("\"zoom\":0.75")
            .contains("\"moveStatus\":\"MOVING\"");
    }

    // ---- one PTZ command at a time per camera ------------------------------

    private java.util.concurrent.Callable<Void> move(RequestContext ctx, HttpServletResponse res) {
        return () -> {
            handler.handleMove(ctx, res);
            return null;
        };
    }

    private java.util.concurrent.Callable<Void> stop(RequestContext ctx, HttpServletResponse res) {
        return () -> {
            handler.handleStop(ctx, res);
            return null;
        };
    }

    /**
     * A Stop that arrives while the camera is still answering a move (a slow camera; the browser
     * may have given up on the move after its own timeout) reaches the camera only after the move
     * has been answered. Without this the two SOAP calls ran side by side, the camera could take
     * Stop then ContinuousMove, and it then moved until the move's own timeout.
     */
    @Test
    void stop_DuringASlowMove_ReachesTheCameraOnlyAfterTheMove() throws Exception {
        List<String> camera = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch moveAtCamera = new CountDownLatch(1);
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            camera.add("move:start");
            moveAtCamera.countDown();
            cameraAnswers.await(10, TimeUnit.SECONDS);
            camera.add("move:end");
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        doAnswer(inv -> camera.add("stop")).when(onvifClient).ptzStop(anyString());

        ExecutorService gatewayThreads = Executors.newFixedThreadPool(2);
        try {
            Future<?> move = gatewayThreads.submit(move(requestContext, response));
            assertThat(moveAtCamera.await(5, TimeUnit.SECONDS)).isTrue();
            Future<?> stop = gatewayThreads.submit(stop(requestContext, response));
            // The Stop's request is in; it waits while the camera is still answering the move.
            Thread.sleep(300);
            assertThat(camera).containsExactly("move:start");
            assertThat(stop.isDone()).isFalse();
            cameraAnswers.countDown();
            move.get(5, TimeUnit.SECONDS);
            stop.get(5, TimeUnit.SECONDS);
            assertThat(camera).containsExactly("move:start", "move:end", "stop");
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    /** The order is per camera: a slow move on one camera does not hold another camera's Stop. */
    @Test
    void stop_OnAnotherCamera_IsNotHeldByASlowMove() throws Exception {
        String other = "BackPTZ";
        RequestContext otherContext = mock(RequestContext.class);
        HttpServletRequest otherRequest = mock(HttpServletRequest.class);
        CameraDevice otherDevice = mock(CameraDevice.class);
        ONVIFClient otherClient = mock(ONVIFClient.class);
        when(otherContext.getRequest()).thenReturn(otherRequest);
        when(otherContext.getParameter("device")).thenReturn(other);
        when(otherRequest.getRemoteAddr()).thenReturn("10.9.8.6");
        String token = com.gaskony.camera.gateway.auth.SessionTokenStore.mint(this, java.util.Set.of(other), true, () -> true);
        when(otherRequest.getHeader("X-Camera-Token")).thenReturn(token);
        when(otherRequest.getScheme()).thenReturn("http");
        when(otherRequest.getServerName()).thenReturn("gw.example");
        when(otherRequest.getServerPort()).thenReturn(8088);
        when(cameraExtensionPoint.getDevice(other)).thenReturn(otherDevice);
        when(otherDevice.hasPTZ()).thenReturn(true);
        when(otherDevice.getClient()).thenReturn(otherClient);
        when(otherDevice.getDefaultProfileToken()).thenReturn(PROFILE);
        HttpServletResponse otherResponse = mock(HttpServletResponse.class);
        when(otherResponse.getWriter()).thenReturn(new PrintWriter(new StringWriter()));

        CountDownLatch moveAtCamera = new CountDownLatch(1);
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            moveAtCamera.countDown();
            cameraAnswers.await(10, TimeUnit.SECONDS);
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());

        ExecutorService gatewayThreads = Executors.newFixedThreadPool(2);
        try {
            Future<?> move = gatewayThreads.submit(move(requestContext, response));
            assertThat(moveAtCamera.await(5, TimeUnit.SECONDS)).isTrue();
            gatewayThreads.submit(stop(otherContext, otherResponse)).get(5, TimeUnit.SECONDS);
            verify(otherClient).ptzStop(PROFILE);
            assertThat(move.isDone()).isFalse();
            cameraAnswers.countDown();
            move.get(5, TimeUnit.SECONDS);
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    // ---- a Stop does not wait behind queued moves; bounded waits; one client read ----------

    /** A response of its own, and what was written to it. */
    private static final class Answer {
        final HttpServletResponse response = mock(HttpServletResponse.class);
        final StringWriter body = new StringWriter();

        Answer() throws Exception {
            when(response.getWriter()).thenReturn(new PrintWriter(body, true));
        }
    }

    /** Waits until this many commands have come in for the device (the order's newest). */
    private void awaitArrivals(long n) throws InterruptedException {
        long until = System.currentTimeMillis() + 5000;
        while (PtzHandler.ptzOrder(device).newest.get() < n && System.currentTimeMillis() < until) {
            Thread.sleep(5);
        }
        assertThat(PtzHandler.ptzOrder(device).newest.get()).isGreaterThanOrEqualTo(n);
    }

    /**
     * A held button repeating on a slow camera: moves queue behind the one the camera is
     * answering. The Stop on release is the next command the camera gets; the moves still waiting
     * are dropped and answered as superseded. Before, the Stop went to the back of the queue, and
     * the camera moved for every queued move's answer after the release.
     */
    @Test
    void stop_AfterMovesQueuedBehindASlowOne_IsTheNextCommandAtTheCamera() throws Exception {
        List<String> camera = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch moveAtCamera = new CountDownLatch(1);
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            camera.add("move:start");
            moveAtCamera.countDown();
            cameraAnswers.await(10, TimeUnit.SECONDS);
            camera.add("move:end");
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        doAnswer(inv -> camera.add("stop")).when(onvifClient).ptzStop(anyString());
        long before = PtzHandler.ptzOrder(device).newest.get();
        Answer first = new Answer();
        Answer second = new Answer();
        Answer third = new Answer();
        Answer stopped = new Answer();

        ExecutorService gatewayThreads = Executors.newFixedThreadPool(4);
        try {
            Future<?> m1 = gatewayThreads.submit(move(requestContext, first.response));
            assertThat(moveAtCamera.await(5, TimeUnit.SECONDS)).isTrue();
            Future<?> m2 = gatewayThreads.submit(move(requestContext, second.response));
            awaitArrivals(before + 2);
            Future<?> m3 = gatewayThreads.submit(move(requestContext, third.response));
            awaitArrivals(before + 3);
            Future<?> stop = gatewayThreads.submit(stop(requestContext, stopped.response));
            awaitArrivals(before + 4);
            Thread.sleep(100);
            assertThat(camera).containsExactly("move:start");
            cameraAnswers.countDown();
            for (Future<?> f : List.of(m1, m2, m3, stop)) {
                f.get(5, TimeUnit.SECONDS);
            }
            assertThat(camera).containsExactly("move:start", "move:end", "stop");
            assertThat(second.body.toString()).contains("\"superseded\":true");
            assertThat(third.body.toString()).contains("\"superseded\":true");
            assertThat(stopped.body.toString()).isEqualTo("{\"success\":true}");
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    /**
     * A camera that does not answer: a command waits for its turn no longer than the bound, then
     * is refused with 503, and its servlet thread is free again.
     */
    @Test
    void stop_WhileTheCameraHangs_IsRefusedWith503AfterTheTurnWait() throws Exception {
        PtzHandler bounded = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0", 200, 10_000, 60_000, 5_000);
        CountDownLatch moveAtCamera = new CountDownLatch(1);
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            moveAtCamera.countDown();
            cameraAnswers.await(10, TimeUnit.SECONDS);
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        Answer stopped = new Answer();
        ExecutorService gatewayThreads = Executors.newFixedThreadPool(2);
        try {
            Future<?> m = gatewayThreads.submit(() -> {
                bounded.handleMove(requestContext, new Answer().response);
                return null;
            });
            assertThat(moveAtCamera.await(5, TimeUnit.SECONDS)).isTrue();
            long started = System.currentTimeMillis();
            bounded.handleStop(requestContext, stopped.response);
            assertThat(System.currentTimeMillis() - started).isLessThan(3000);
            verify(stopped.response).sendError(eq(503), contains("busy"));
            verify(onvifClient, never()).ptzStop(anyString());
            cameraAnswers.countDown();
            m.get(5, TimeUnit.SECONDS);
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    /**
     * A camera slower than the call bound: the request is answered 504 within the bound, the call
     * still goes on and keeps the camera's turn, so a Stop sent after the 504 still reaches the
     * camera after the move.
     */
    @Test
    void move_SlowerThanTheCallBound_Is504AndKeepsTheTurnUntilTheCameraAnswers() throws Exception {
        PtzHandler bounded = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0", 10_000, 200, 60_000, 5_000);
        List<String> camera = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            camera.add("move:start");
            cameraAnswers.await(10, TimeUnit.SECONDS);
            camera.add("move:end");
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        doAnswer(inv -> camera.add("stop")).when(onvifClient).ptzStop(anyString());
        Answer moved = new Answer();
        Answer stopped = new Answer();
        ExecutorService gatewayThreads = Executors.newFixedThreadPool(1);
        try {
            long started = System.currentTimeMillis();
            bounded.handleMove(requestContext, moved.response);
            assertThat(System.currentTimeMillis() - started).isLessThan(3000);
            verify(moved.response).sendError(eq(504), contains("did not answer"));
            Future<?> stop = gatewayThreads.submit(() -> {
                bounded.handleStop(requestContext, stopped.response);
                return null;
            });
            Thread.sleep(150);
            assertThat(camera).containsExactly("move:start");
            cameraAnswers.countDown();
            stop.get(5, TimeUnit.SECONDS);
            assertThat(camera).containsExactly("move:start", "move:end", "stop");
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    /**
     * The device's client is read once: a reconnect that sets it to null between the checks and
     * the call gives 503, and nothing is sent on a client read earlier.
     */
    @Test
    void move_WhenTheClientGoesBetweenTheCheckAndTheCall_Is503AndSendsNothing() throws Exception {
        when(device.getClient()).thenReturn(onvifClient, (ONVIFClient) null);

        handler.handleMove(requestContext, response);

        verify(response).sendError(eq(503), contains("not initialized"));
        verify(onvifClient, never()).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
    }

    /**
     * A reconnect gives the device a new client: a move still being answered on the old one and
     * a Stop on the new one are one camera's commands, in one order.
     */
    @Test
    void stop_OnANewClientAfterAReconnect_StillWaitsForTheMoveOnTheOldOne() throws Exception {
        ONVIFClient reconnected = mock(ONVIFClient.class);
        // resolvePtzDevice and the order each read the client once per request.
        when(device.getClient()).thenReturn(onvifClient, onvifClient, reconnected, reconnected);
        List<String> camera = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch moveAtCamera = new CountDownLatch(1);
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            camera.add("move:start");
            moveAtCamera.countDown();
            cameraAnswers.await(10, TimeUnit.SECONDS);
            camera.add("move:end");
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        doAnswer(inv -> camera.add("stop")).when(reconnected).ptzStop(anyString());
        ExecutorService gatewayThreads = Executors.newFixedThreadPool(2);
        try {
            Future<?> m = gatewayThreads.submit(move(requestContext, new Answer().response));
            assertThat(moveAtCamera.await(5, TimeUnit.SECONDS)).isTrue();
            Future<?> stop = gatewayThreads.submit(stop(requestContext, new Answer().response));
            Thread.sleep(300);
            assertThat(camera).containsExactly("move:start");
            cameraAnswers.countDown();
            m.get(5, TimeUnit.SECONDS);
            stop.get(5, TimeUnit.SECONDS);
            assertThat(camera).containsExactly("move:start", "move:end", "stop");
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    // ---- a call that never ends; a failed call; shutdown ------------------------------------

    /**
     * A camera call that never ends (a camera trickling its answer, a request stuck in the HTTP
     * client) gives its camera's turn back at the hold bound, and is cancelled: the next command
     * reaches the camera. Before, every later command was refused 503 until the device restarted.
     */
    @Test
    void stop_AfterACallThatNeverEnds_GetsTheTurnAtTheHoldBound() throws Exception {
        PtzHandler bounded = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0", 5_000, 100, 500, 5_000);
        CountDownLatch testDone = new CountDownLatch(1);
        CountDownLatch interrupted = new CountDownLatch(1);
        // As a blocking socket read: an interrupt does not end it.
        doAnswer(inv -> {
            while (testDone.getCount() > 0) {
                try {
                    testDone.await();
                } catch (InterruptedException e) {
                    interrupted.countDown();
                }
            }
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        Answer moved = new Answer();
        Answer stopped = new Answer();
        try {
            bounded.handleMove(requestContext, moved.response);
            verify(moved.response).sendError(eq(504), contains("did not answer"));
            long started = System.currentTimeMillis();
            bounded.handleStop(requestContext, stopped.response);

            assertThat(System.currentTimeMillis() - started).isLessThan(3000);
            verify(onvifClient).ptzStop(PROFILE);
            assertThat(stopped.body.toString()).isEqualTo("{\"success\":true}");
            assertThat(interrupted.await(5, TimeUnit.SECONDS)).as("the call that never ended was interrupted").isTrue();
        } finally {
            testDone.countDown();
        }
    }

    /**
     * The hold bound is above the client's own SOAP deadline (the request is aborted then), so the
     * turn does not pass to the next command while this one may still be at the camera.
     */
    @Test
    void holdBound_IsAboveTheClientsSoapDeadline() throws Exception {
        PtzHandler bounded = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0", 10_000, 100, 200, 300);
        when(onvifClient.totalDeadlineMs()).thenReturn(1_500L);
        CountDownLatch testDone = new CountDownLatch(1);
        doAnswer(inv -> {
            while (testDone.getCount() > 0) {
                try {
                    testDone.await();
                } catch (InterruptedException e) {
                    // as a blocking read
                }
            }
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        Answer stopped = new Answer();
        try {
            bounded.handleMove(requestContext, new Answer().response);
            long started = System.currentTimeMillis();
            bounded.handleStop(requestContext, stopped.response);
            long waited = System.currentTimeMillis() - started;
            // The move started about 100 ms before: the turn passes at 1.5 s + 0.3 s after it.
            assertThat(waited).isBetween(1_400L, 4_000L);
            verify(onvifClient).ptzStop(PROFILE);
        } finally {
            testDone.countDown();
        }
    }

    /**
     * The race: the call ends, gives the turn back and finds no timer to cancel, before its hold
     * timer is set; and its task is not yet marked done when the timer's check runs. The timer
     * must still be cancelled, not left queued until its bound.
     */
    @Test
    void holdTimer_SetAfterTheCallEnded_IsStillCancelled() throws Exception {
        CountDownLatch callEnded = new CountDownLatch(1);
        CountDownLatch checked = new CountDownLatch(1);
        Runnable afterCallEnds = () -> {
            callEnded.countDown();
            try {
                checked.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        Runnable beforeHoldTimer = () -> {
            try {
                callEnded.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        PtzHandler.setTestHooks(afterCallEnds, beforeHoldTimer, checked::countDown);
        try {
            Answer moved = new Answer();
            handler.handleMove(requestContext, moved.response);
            assertThat(moved.body.toString()).isEqualTo("{\"success\":true}");
            assertThat(PtzHandler.pendingHoldTimers()).isZero();
        } finally {
            PtzHandler.setTestHooks(null, null, null);
        }
    }

    /** A call's hold timer goes when the call ends: a hold's moves do not queue a timer each. */
    @Test
    void holdTimer_IsCancelledWhenTheCallEnds() throws Exception {
        for (int i = 0; i < 5; i++) {
            handler.handleMove(requestContext, new Answer().response);
        }
        assertThat(PtzHandler.pendingHoldTimers()).isZero();
    }

    /**
     * A token its component has given up (a new camera, the component gone) still stops its
     * camera, with a move in flight at the time: the pad's Stop for the camera it leaves is
     * queued behind that move, and reaches the gateway after the new token was minted. (That it
     * no longer moves the camera: SessionTokenStoreTest, CameraAccessTest.)
     */
    @Test
    void stop_WithATokenRevokedWhileAMoveIsInFlight_StillStopsThatCamera() throws Exception {
        List<String> camera = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch moveAtCamera = new CountDownLatch(1);
        CountDownLatch cameraAnswers = new CountDownLatch(1);
        doAnswer(inv -> {
            camera.add("move:start");
            moveAtCamera.countDown();
            cameraAnswers.await(10, TimeUnit.SECONDS);
            camera.add("move:end");
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        doAnswer(inv -> camera.add("stop")).when(onvifClient).ptzStop(anyString());
        ExecutorService gatewayThreads = Executors.newFixedThreadPool(1);
        try {
            Future<?> m = gatewayThreads.submit(move(requestContext, new Answer().response));
            assertThat(moveAtCamera.await(5, TimeUnit.SECONDS)).isTrue();
            // The viewer switches to another camera: its token for this one is revoked, a new one minted.
            com.gaskony.camera.gateway.auth.SessionTokenStore.revokeOwner(this);
            com.gaskony.camera.gateway.auth.SessionTokenStore.mint(this, java.util.Set.of("OtherCam"), true, () -> true);
            cameraAnswers.countDown();
            m.get(5, TimeUnit.SECONDS);
            Answer stopped = new Answer();
            handler.handleStop(requestContext, stopped.response);
            assertThat(stopped.body.toString()).isEqualTo("{\"success\":true}");
            assertThat(camera).containsExactly("move:start", "move:end", "stop");
        } finally {
            cameraAnswers.countDown();
            gatewayThreads.shutdownNow();
        }
    }

    /**
     * A move the camera fails gives the turn back at once: the Stop after it reaches the camera,
     * not a 503 after the turn wait.
     */
    @Test
    void stop_AfterAMoveThatFailed_ReachesTheCameraAtOnce() throws Exception {
        PtzHandler bounded = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0", 200, 5_000, 60_000, 5_000);
        doThrow(new java.io.IOException("camera unreachable"))
            .when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        Answer moved = new Answer();
        Answer stopped = new Answer();

        bounded.handleMove(requestContext, moved.response);
        verify(moved.response).sendError(eq(500), contains("camera unreachable"));
        bounded.handleStop(requestContext, stopped.response);

        verify(onvifClient).ptzStop(PROFILE);
        assertThat(stopped.body.toString()).isEqualTo("{\"success\":true}");
    }

    /**
     * Module shutdown stops the PTZ call threads: a call still running is interrupted, so no
     * thread keeps the module's classloader after an upgrade. A later command gets a new pool.
     */
    @Test
    void shutdownCalls_InterruptsARunningCallAndEndsItsPool() throws Exception {
        PtzHandler bounded = new PtzHandler(gatewayContext, cameraExtensionPoint, go2RtcManager, "4.0.0", 5_000, 100, 60_000, 5_000);
        CountDownLatch interrupted = new CountDownLatch(1);
        doAnswer(inv -> {
            try {
                new CountDownLatch(1).await();
            } catch (InterruptedException e) {
                interrupted.countDown();
                throw e;
            }
            return null;
        }).when(onvifClient).continuousMove(anyString(), anyDouble(), anyDouble(), anyDouble());
        ExecutorService pool = PtzHandler.callPool();
        bounded.handleMove(requestContext, new Answer().response);
        try {
            PtzHandler.shutdownCalls();

            assertThat(interrupted.await(5, TimeUnit.SECONDS)).as("the running call was interrupted").isTrue();
            assertThat(pool.awaitTermination(5, TimeUnit.SECONDS)).isTrue();
            // Not made again while shut down: a command is refused, no thread is started.
            Answer refused = new Answer();
            handler.handleStop(requestContext, refused.response);
            verify(refused.response).sendError(eq(503), contains("shutting down"));
            assertThat(PtzHandler.callPool()).isNull();
        } finally {
            PtzHandler.startCalls();
        }
        handler.handleStop(requestContext, new Answer().response);
        verify(onvifClient).ptzStop(PROFILE);
        assertThat(PtzHandler.callPool()).isNotSameAs(pool).isNotNull();
    }
}
