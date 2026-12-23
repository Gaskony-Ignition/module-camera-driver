package com.gaskony.camera.gateway.perspective;

import com.gaskony.camera.common.CameraComponents;
import com.gaskony.camera.gateway.auth.SessionTokenStore;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.common.property.Origin;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;
import com.inductiveautomation.perspective.gateway.property.PropertyTree;
import com.inductiveautomation.perspective.gateway.property.PropertyTreeChangeEvent;
import com.inductiveautomation.perspective.gateway.model.DesignerComponentModel;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The delegate's answer to a write of a scope property (deviceName, cameras, showPtzControls)
 * that arrives with Origin.Browser, which is how both a running session's browser and the
 * Designer's Property Editor reach it (measured on 8.3.10). Only the component model tells them
 * apart: a DesignerComponentModel in the Designer.
 */
class CameraComponentDelegateTest {

    private final Map<String, Consumer<PropertyTreeChangeEvent>> watches = new HashMap<>();
    private final Map<String, Set<Origin>> watchedOrigins = new HashMap<>();
    private Component component;

    @AfterEach
    void clear() {
        SessionTokenStore.reset();
    }

    /**
     * A signed-in viewer showing camera "Cam", started. A running session's component is a
     * plain Component; a Designer's is a DesignerComponentModel.
     */
    @SuppressWarnings("unchecked")
    private CameraComponentDelegate viewer(Component c) {
        component = c;
        Session session = mock(Session.class);
        WebAuthStatus auth = mock(WebAuthStatus.class);
        when(auth.isAuthenticated()).thenReturn(true);
        when(auth.isAuthorized()).thenReturn(true);
        when(session.getWebAuthStatus()).thenReturn(auth);
        PropertyTree props = mock(PropertyTree.class);
        when(props.read(anyString())).thenReturn(Optional.empty());
        when(props.read("deviceName")).thenReturn(Optional.of(new BasicQualifiedValue("Cam")));
        when(props.subscribe(anyString(), any(Set.class), any(Consumer.class))).thenAnswer(inv -> {
            watches.put(inv.getArgument(0), inv.getArgument(2));
            watchedOrigins.put(inv.getArgument(0), inv.getArgument(1));
            return mock(PropertyTree.Subscription.class);
        });
        when(component.getLogger()).thenReturn(mock(LoggerEx.class));
        when(component.getPropertyTreeOf(PropertyType.props)).thenReturn(props);
        when(component.getSession()).thenReturn(session);
        when(component.getType()).thenReturn(CameraComponents.VIEWER_ID);
        when(component.getComponentAddressPath()).thenReturn("0:0");
        CameraComponentDelegate d = new CameraComponentDelegate(component);
        d.startup();
        return d;
    }

    private void browserWrites(String key) {
        watches.get(key).accept(new PropertyTreeChangeEvent(null, null, null, Origin.Browser, p -> null, component, true));
    }

    /** The last camera-auth-token payload the delegate sent the browser. */
    private JsonObject lastPayload() {
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(component, atLeastOnce()).fireEvent(eq("model"), eq("camera-auth-token"), payload.capture());
        List<Object> all = payload.getAllValues();
        return (JsonObject) all.get(all.size() - 1);
    }

    private static boolean tokenWorks(String token) {
        HttpServletRequest req = mock(HttpServletRequest.class);
        when(req.getHeader(SessionTokenStore.HEADER)).thenReturn(token);
        return SessionTokenStore.allows(req, "Cam", SessionTokenStore.Scope.VIEW);
    }

    @Test
    void onlyBrowserWritesOfTheScopePropertiesAreWatched() {
        viewer(mock(Component.class));
        // Bindings, scripts, the saved view and the gateway write with other origins: they never
        // reach the refusal, whatever the session.
        assertThat(watchedOrigins).containsOnlyKeys("deviceName", "cameras", "showPtzControls");
        assertThat(watchedOrigins.values()).allSatisfy(o -> assertThat(o).containsExactly(Origin.Browser));
    }

    @Test
    void aRunningSessionsBrowserWriteIsRefused() {
        viewer(mock(Component.class));
        String before = lastPayload().get("token").getAsString();
        assertThat(tokenWorks(before)).isTrue();

        browserWrites("deviceName");

        JsonObject after = lastPayload();
        assertThat(after.has("token")).isFalse();
        assertThat(after.get("error").getAsString()).contains("changed from the browser");
        assertThat(tokenWorks(before)).as("the token in hand stops working at once").isFalse();
    }

    @Test
    void theRefusalLastsForLaterRequests() {
        CameraComponentDelegate d = viewer(mock(Component.class));
        browserWrites("showPtzControls");
        d.handleEvent(new EventFiredMsg(null, null, null, "camera-auth-request", null));
        assertThat(lastPayload().has("token")).isFalse();
    }

    @Test
    void aDesignerPropertyEditorWriteIsAccepted() {
        CameraComponentDelegate d = viewer(mock(DesignerComponentModel.class));
        String before = lastPayload().get("token").getAsString();

        browserWrites("deviceName");
        browserWrites("cameras");
        browserWrites("showPtzControls");

        assertThat(tokenWorks(before)).as("nothing was revoked").isTrue();
        d.handleEvent(new EventFiredMsg(null, null, null, "camera-auth-request", null));
        JsonObject after = lastPayload();
        assertThat(after.has("error")).isFalse();
        assertThat(tokenWorks(after.get("token").getAsString())).isTrue();
    }
}
