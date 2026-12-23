package com.gaskony.camera.gateway.perspective;

import com.gaskony.camera.common.CameraComponents;
import com.gaskony.camera.gateway.auth.SessionTokenStore;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.common.property.Origin;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegate;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;
import com.inductiveautomation.perspective.gateway.model.DesignerComponentModel;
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

    /** The properties a token's scope is read from. */
    private static final String[] SCOPE_PROPS = {"deviceName", "cameras", "showPtzControls"};

    private final java.util.List<PropertyTree.Subscription> scopeWatches = new java.util.ArrayList<>();

    /**
     * Set once the browser itself writes a scope property. A browser can write any component
     * property, so a camera it named is not one the view's designer chose: from then on this
     * component gets no token. Values set by the view (its saved design, bindings, scripts)
     * arrive with other origins and are honoured.
     */
    private volatile boolean scopeWrittenByBrowser;

    public CameraComponentDelegate(Component component) {
        super(component);
    }

    @Override
    protected void onStartup() {
        PropertyTree props = component.getPropertyTreeOf(PropertyType.props);
        for (String key : SCOPE_PROPS) {
            scopeWatches.add(props.subscribe(key, java.util.Set.of(Origin.Browser), event -> {
                if (inDesigner()) {
                    // The Designer's Property Editor: the view's designer chose this camera, and
                    // the component asks for a token for it as it does after a binding change.
                    return;
                }
                scopeWrittenByBrowser = true;
                SessionTokenStore.revokeOwner(this);
                log.warnf("Camera token refused for %s: the browser wrote props.%s",
                    component.getComponentAddressPath(), key);
                issueToken();
            }));
        }
        // Push a token proactively so the client has one even if its request races startup.
        issueToken();
    }

    @Override
    protected void onShutdown() {
        scopeWatches.forEach(PropertyTree.Subscription::unsubscribe);
        scopeWatches.clear();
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
            if (scopeWrittenByBrowser) {
                payload.addProperty("error", "This camera was changed from the browser; reload the view");
                fireEvent(EVENT_TOKEN, payload);
                return;
            }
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

    /**
     * Whether this component is in a Designer. A property typed into the Designer's Property
     * Editor reaches the gateway with {@code Origin.Browser}, exactly as a write from a running
     * session's browser does (measured on 8.3.10). What differs is the model: in a Designer the
     * component is a {@link DesignerComponentModel} (in a {@code PerspectiveDesignSession}), in a
     * running session a plain {@code ComponentModel} (in a {@code PerspectiveProjectSession}).
     * Only a Designer signed in to the gateway gets design models, and its user can change the
     * saved view anyway, so trusting its writes gives a browser nothing.
     */
    private boolean inDesigner() {
        return component instanceof DesignerComponentModel;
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
