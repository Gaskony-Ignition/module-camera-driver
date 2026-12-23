package com.gaskony.camera.gateway.auth;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class CameraAccessTest {

    private static RequestContext ctx(String uri, String[] device, String[] name) {
        RequestContext ctx = mock(RequestContext.class);
        HttpServletRequest req = mock(HttpServletRequest.class);
        when(ctx.getRequest()).thenReturn(req);
        when(req.getRequestURI()).thenReturn(uri);
        when(req.getParameterValues("device")).thenReturn(device);
        when(req.getParameterValues("name")).thenReturn(name);
        return ctx;
    }

    @Test
    void queryCameraOnPlainRoutes() {
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/snapshot", new String[] {"A"}, null))).isEqualTo("A");
    }

    @Test
    void pathCameraOnDeviceRoutes() {
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/device/B%20C/status", null, null))).isEqualTo("B C");
    }

    @Test
    void disagreeingParametersNameNoCamera() {
        // A token for A must not be checked against A while the route answers about B.
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/device/B/status", new String[] {"A"}, null))).isNull();
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/snapshot", new String[] {"A", "B"}, null))).isNull();
    }

    @Test
    void agreeingParametersAreFine() {
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/device/B/status", new String[] {"B"}, null))).isEqualTo("B");
    }
}
