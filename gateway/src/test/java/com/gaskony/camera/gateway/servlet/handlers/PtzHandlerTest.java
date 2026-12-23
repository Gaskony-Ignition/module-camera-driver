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

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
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
}
