package com.gaskony.camera.gateway.auth;

import com.inductiveautomation.ignition.gateway.auth.apitoken.ApiTokenManager;
import com.inductiveautomation.ignition.gateway.dataroutes.AccessControlStrategy;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RouteAccess;
import com.inductiveautomation.ignition.gateway.dataroutes.SecurityZoneAccessControlStrategy;
import com.inductiveautomation.ignition.gateway.web.session.WebUiSession;

import java.util.List;

/**
 * Who may call each {@code /data/camera-driver/*} route. Every route is mounted with one of
 * these strategies, so the gateway itself answers 401/403 before any handler runs.
 *
 * <p>The gateway-side checks are the platform's own: a signed-in gateway web session, an
 * Ignition API token, or a security zone, each held to the gateway's <em>Read</em> or
 * <em>Write</em> permission as configured under Platform &gt; Security. Out of the box only an
 * Administrator has Write. A Perspective camera component's {@link SessionTokenStore} token is
 * accepted in addition, and only on the routes and the camera it was minted for.</p>
 *
 * <ul>
 *   <li>{@link #VIEW_CAMERA}: snapshot, stream, WebRTC, PTZ status, one device's status.</li>
 *   <li>{@link #CONTROL_CAMERA}: PTZ move.</li>
 *   <li>{@link #STOP_CAMERA}: PTZ stop (also a PTZ token its component has just given up).</li>
 *   <li>{@link #GATEWAY_READ}: the device list, health, diagnostics, metrics, the pages.</li>
 *   <li>{@link #ADMIN}: the module log.</li>
 * </ul>
 */
public final class CameraAccess {

    private CameraAccess() {
    }

    /** Gateway Read permission (session, API token or security zone). */
    public static final AccessControlStrategy GATEWAY_READ = AccessControlStrategy.or(List.of(
        WebUiSession.SESSION_READ, ApiTokenManager.TOKEN_READ, SecurityZoneAccessControlStrategy.ZONE_READ));

    /** Gateway Write permission: by default, Administrator only. */
    public static final AccessControlStrategy ADMIN = AccessControlStrategy.or(List.of(
        WebUiSession.SESSION_WRITE, ApiTokenManager.TOKEN_WRITE, SecurityZoneAccessControlStrategy.ZONE_WRITE));

    /** Gateway Read, or a component token for this camera. */
    public static final AccessControlStrategy VIEW_CAMERA = AccessControlStrategy.or(List.of(
        GATEWAY_READ, new ComponentToken(SessionTokenStore.Scope.VIEW)));

    /** Gateway Write, or a PTZ-enabled component token for this camera. */
    public static final AccessControlStrategy CONTROL_CAMERA = AccessControlStrategy.or(List.of(
        ADMIN, new ComponentToken(SessionTokenStore.Scope.PTZ)));

    /**
     * Stopping a camera's movement: as CONTROL_CAMERA, and also a PTZ token its component has just
     * given up (a new camera, the component gone), for a short while (SessionTokenStore.STOP_GRACE_MS).
     */
    public static final AccessControlStrategy STOP_CAMERA = AccessControlStrategy.or(List.of(
        ADMIN, new ComponentToken(SessionTokenStore.Scope.STOP)));

    /**
     * The camera a request is about: the {@code device} query parameter, or the {@code :name}
     * path parameter of {@code /device/:name/status}.
     */
    static String requestedCamera(RequestContext ctx) {
        // The gateway's Route puts the URL-decoded :name path parameter into the context before
        // it runs the access check, and RequestContext.getParameter() answers that first (then
        // the query string). The /device/:name/ handlers read ctx.getParameter("name"), so read
        // the same value here instead of decoding the URI ourselves. A disagreeing ?device= or
        // ?name= is then treated as no camera: otherwise a token for camera A could ask
        // /device/B/status?device=A.
        String path = ctx.getRequest().getRequestURI();
        String fromPath = path != null && path.contains("/device/") ? ctx.getParameter("name") : null;
        String[] queried = ctx.getRequest().getParameterValues("device");
        String[] named = ctx.getRequest().getParameterValues("name");
        java.util.Set<String> asked = new java.util.HashSet<>();
        if (fromPath != null) {
            asked.add(fromPath);
        }
        for (String[] vals : new String[][] {queried, named}) {
            if (vals != null) {
                asked.addAll(java.util.Arrays.asList(vals));
            }
        }
        return asked.size() == 1 ? asked.iterator().next() : null;
    }

    /** Grants when the request carries a component token for the requested camera and scope. */
    static final class ComponentToken implements AccessControlStrategy {
        private final SessionTokenStore.Scope scope;

        ComponentToken(SessionTokenStore.Scope scope) {
            this.scope = scope;
        }

        @Override
        public RouteAccess canAccess(RequestContext ctx) {
            return SessionTokenStore.allows(ctx.getRequest(), requestedCamera(ctx), scope)
                ? RouteAccess.GRANTED : RouteAccess.UNAUTHORIZED;
        }

        @Override
        public String toString() {
            return "CameraComponentToken(" + scope + ")";
        }
    }
}
