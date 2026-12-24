package com.gaskony.camera.gateway.auth;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import jakarta.servlet.ServletContext;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class CameraAccessTest {

    /**
     * A real {@link RequestContext} over a request whose parameter accessors all agree, as a
     * servlet container's do: {@code getParameter} answers the first of
     * {@code getParameterValues}. {@code pathName}, when given, is put into the context the way
     * the gateway's Route does (URL-decoded) before it runs the access check.
     */
    private static RequestContext ctx(String uri, String pathName, String[] device, String[] name) {
        HttpServletRequest req = mock(HttpServletRequest.class);
        when(req.getServletContext()).thenReturn(mock(ServletContext.class));
        when(req.getMethod()).thenReturn("GET");
        when(req.getRequestURI()).thenReturn(uri);
        when(req.getParameterValues("device")).thenReturn(device);
        when(req.getParameterValues("name")).thenReturn(name);
        when(req.getParameter("device")).thenReturn(device == null ? null : device[0]);
        when(req.getParameter("name")).thenReturn(name == null ? null : name[0]);
        RequestContext ctx = new RequestContext(req, uri);
        if (pathName != null) {
            ctx.putParameter("name", pathName);
        }
        return ctx;
    }

    @Test
    void queryCameraOnPlainRoutes() {
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/snapshot", null, new String[] {"A"}, null))).isEqualTo("A");
    }

    @Test
    void pathCameraIsTheContextsNameParameter() {
        // The handler reads ctx.getParameter("name"), which the gateway's Route has set to the
        // URL-decoded path segment; the access check must read that same parameter. This test
        // cannot tell the gateway's decoding from URLDecoder's (both give "B C+" here): that the
        // real gateway's decoding and the check agree is tested live, in perspective.test.js
        // ("a camera whose name the URL encodes").
        RequestContext c = ctx("/data/camera-driver/device/B+C%2B/status", "B C+", null, null);
        assertThat(CameraAccess.requestedCamera(c)).isEqualTo(c.getParameter("name")).isEqualTo("B C+");
    }

    @Test
    void disagreeingParametersNameNoCamera() {
        // A token for A must not be checked against A while the route answers about B.
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/device/B/status", "B", new String[] {"A"}, null))).isNull();
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/device/B/status", "B", null, new String[] {"A"}))).isNull();
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/snapshot", null, new String[] {"A", "B"}, null))).isNull();
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/snapshot", null, new String[] {"A"}, new String[] {"B"}))).isNull();
    }

    @Test
    void agreeingParametersAreFine() {
        assertThat(CameraAccess.requestedCamera(ctx("/data/camera-driver/device/B/status", "B", new String[] {"B"}, null))).isEqualTo("B");
    }
}
