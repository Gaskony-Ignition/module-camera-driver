package com.gaskony.camera.gateway.servlet.handlers;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.gaskony.camera.gateway.device.CameraExtensionPoint;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.PrintWriter;
import java.io.StringWriter;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit tests for DiagnosticsHandler.
 *
 * Tests focus on auth delegation and error responses because the full
 * handleHealthCheck / handleDiagnostics methods call static methods on
 * CameraExtensionPoint which require a live Ignition runtime.
 * The auth path is fully testable without PowerMock.
 */
@ExtendWith(MockitoExtension.class)
class DiagnosticsHandlerTest {

    @Mock GatewayContext gatewayContext;
    @Mock CameraExtensionPoint cameraExtensionPoint;
    @Mock Go2RtcManager go2RtcManager;
    @Mock RequestContext requestContext;
    @Mock HttpServletRequest httpRequest;
    @Mock HttpServletResponse response;

    DiagnosticsHandler handler;

    @BeforeEach
    void setUp() {
        handler = new DiagnosticsHandler(
            gatewayContext,
            cameraExtensionPoint,
            go2RtcManager,
            "2.31.0"
        );
    }

    // -----------------------------------------------------------------------
    // the health route's caller (who is asking)
    // -----------------------------------------------------------------------

    /** A web-session caller is named by identity provider and user id. */
    @Test
    void callerOf_aWebSessionUser_isItsIdpAndUserId() {
        com.inductiveautomation.ignition.gateway.web.session.WebUiSession session =
            org.mockito.Mockito.mock(com.inductiveautomation.ignition.gateway.web.session.WebUiSession.class);
        com.inductiveautomation.ignition.common.auth.web.WebAuthUserContext userContext =
            org.mockito.Mockito.mock(com.inductiveautomation.ignition.common.auth.web.WebAuthUserContext.class);
        com.inductiveautomation.ignition.common.auth.web.WebAuthUser user =
            org.mockito.Mockito.mock(com.inductiveautomation.ignition.common.auth.web.WebAuthUser.class);
        when(session.getUserContext()).thenReturn(userContext);
        when(userContext.getIdp()).thenReturn(java.util.Optional.of("default"));
        when(userContext.getWebAuthUser()).thenReturn(java.util.Optional.of(user));
        when(user.getId()).thenReturn("user-42");
        try (org.mockito.MockedStatic<com.inductiveautomation.ignition.gateway.web.session.WebUiSession> find =
                 org.mockito.Mockito.mockStatic(com.inductiveautomation.ignition.gateway.web.session.WebUiSession.class)) {
            find.when(() -> com.inductiveautomation.ignition.gateway.web.session.WebUiSession.find(requestContext))
                .thenAnswer(inv -> java.util.Optional.of(session));
            assertThat(DiagnosticsHandler.callerOf(requestContext)).isEqualTo("default:user-42");
        }
    }

    /** A caller without a web session (an API token, a security zone), or one that fails, is "". */
    @Test
    void callerOf_noWebSession_isEmpty() {
        try (org.mockito.MockedStatic<com.inductiveautomation.ignition.gateway.web.session.WebUiSession> find =
                 org.mockito.Mockito.mockStatic(com.inductiveautomation.ignition.gateway.web.session.WebUiSession.class)) {
            find.when(() -> com.inductiveautomation.ignition.gateway.web.session.WebUiSession.find(requestContext))
                .thenAnswer(inv -> java.util.Optional.empty());
            assertThat(DiagnosticsHandler.callerOf(requestContext)).isEmpty();
            find.when(() -> com.inductiveautomation.ignition.gateway.web.session.WebUiSession.find(requestContext))
                .thenThrow(new IllegalStateException("no gateway"));
            assertThat(DiagnosticsHandler.callerOf(requestContext)).isEmpty();
        }
    }

    // -----------------------------------------------------------------------
    // handleAuthStatus tests
    // -----------------------------------------------------------------------

    @Test
    void testHandleAuthStatus_AlwaysReturns200WithAuthenticatedField_WhenNotAuthenticated() throws Exception {
        StringWriter responseBody = new StringWriter();
        when(response.getWriter()).thenReturn(new PrintWriter(responseBody));

        Object result = handler.handleAuthStatus(requestContext, response);

        assertThat(result).isNull();
        verify(response).setContentType("application/json");
        String body = responseBody.toString();
        assertThat(body).contains("\"authenticated\"");
        assertThat(body).contains("false");
        // Must never send a 401 for auth-status (that's the whole point of this endpoint)
        verify(response, never()).sendError(eq(401), anyString());
    }

    // -----------------------------------------------------------------------
    // handleHealthCheck auth tests
    // -----------------------------------------------------------------------


    // -----------------------------------------------------------------------
    // handleDiagnostics auth tests
    // -----------------------------------------------------------------------

}
