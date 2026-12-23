package com.gaskony.camera.gateway.perspective;

import com.gaskony.camera.common.CameraComponents;
import com.gaskony.camera.gateway.auth.SessionTokenStore;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegate;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;
import com.inductiveautomation.perspective.gateway.property.PropertyTree;

import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Gateway-side delegate for the camera Perspective components (Camera Viewer / Camera Grid).
 *
 * <p>One instance exists per rendered component. It hands the browser a {@link SessionTokenStore}
 * token that the component sends on its {@code /data/camera-driver/*} requests. The token is
 * issued only when the Perspective session is signed in, covers only the camera(s) the component
 * shows right now, allows PTZ only for a Camera Viewer with {@code showPtzControls} on, stops
 * working when the session signs out, and is revoked when the component shuts down.</p>
 *
 * <p>Event protocol (names shared with the client-side {@code CameraAuthDelegate}):</p>
 * <ul>
 *   <li>client &rarr; gateway: {@code "camera-auth-request"} (no payload): issue or refresh a
 *       token for the component's current properties</li>
 *   <li>gateway &rarr; client: {@code "camera-auth-token"} {@code { token, ttlMs }}, or
 *       {@code { error }} when no token can be issued (session not signed in)</li>
 * </ul>
 */
public class CameraComponentDelegate extends ComponentModelDelegate {

    private static final String EVENT_REQUEST = "camera-auth-request";
    private static final String EVENT_TOKEN = "camera-auth-token";

    public CameraComponentDelegate(Component component) {
        super(component);
    }

    @Override
    protected void onStartup() {
        // Push a token proactively so the client has one even if its request races startup.
        issueToken();
    }

    @Override
    protected void onShutdown() {
        // The component is gone (view closed, session ended): its tokens must stop working now,
        // not when they expire.
        SessionTokenStore.revokeOwner(this);
    }

    @Override
    public void handleEvent(EventFiredMsg message) {
        if (message != null && EVENT_REQUEST.equals(message.getEventName())) {
            issueToken();
            return;
        }
        super.handleEvent(message);
    }

    private void issueToken() {
        try {
            Session session = component.getSession();
            JsonObject payload = new JsonObject();
            if (!isSignedIn(session)) {
                // A project that lets anonymous users open a view does not thereby let them
                // read cameras: the camera routes need a signed-in user.
                payload.addProperty("error", "Sign in to view cameras");
                fireEvent(EVENT_TOKEN, payload);
                return;
            }
            PropertyTree props = component.getPropertyTreeOf(PropertyType.props);
            boolean grid = CameraComponents.GRID_ID.equals(component.getType());
            Set<String> cameras = grid ? cameraList(props) : single(props, "deviceName");
            boolean ptz = !grid && Boolean.TRUE.equals(value(props, "showPtzControls"));
            log.debugf("Camera token for %s: cameras %s, PTZ %s", component.getComponentAddressPath(), cameras, ptz);
            // Each refresh replaces this component's earlier tokens, so a token minted for the
            // camera the component used to show stops working as soon as the new one exists.
            SessionTokenStore.revokeOwner(this);
            String token = SessionTokenStore.mint(this, cameras, ptz, () -> isSignedIn(session));
            payload.addProperty("token", token);
            payload.addProperty("ttlMs", SessionTokenStore.DEFAULT_TTL_MS);
            fireEvent(EVENT_TOKEN, payload);
        } catch (Exception e) {
            log.warn("Failed to issue camera session token", e);
        }
    }

    private static boolean isSignedIn(Session session) {
        if (session == null) {
            return false;
        }
        WebAuthStatus auth = session.getWebAuthStatus();
        return auth != null && auth.isAuthenticated() && auth.isAuthorized();
    }

    /** A property's plain value (the tree stores qualified values). */
    private static Object value(PropertyTree props, String key) {
        return props.read(key).map(QualifiedValue::getValue).orElse(null);
    }

    private static Set<String> single(PropertyTree props, String key) {
        Set<String> out = new LinkedHashSet<>();
        Object v = value(props, key);
        if (v != null && !v.toString().isEmpty()) {
            out.add(v.toString());
        }
        return out;
    }

    /** The grid's camera names, read element by element (cameras[0], cameras[1], ...). */
    private static Set<String> cameraList(PropertyTree props) {
        Set<String> out = new LinkedHashSet<>();
        // The grid shows at most 4 x 4 cells.
        for (int i = 0; i < 16; i++) {
            Object v = value(props, "cameras[" + i + "]");
            if (v == null) {
                break;
            }
            if (!v.toString().isEmpty()) {
                out.add(v.toString());
            }
        }
        return out;
    }
}
