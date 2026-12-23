package com.gaskony.camera.gateway.auth;

import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SessionTokenStoreTest {

    @AfterEach
    void clear() {
        SessionTokenStore.reset();
    }

    private static HttpServletRequest with(String token) {
        HttpServletRequest req = mock(HttpServletRequest.class);
        when(req.getHeader(SessionTokenStore.HEADER)).thenReturn(token);
        return req;
    }

    @Test
    void tokenCoversOnlyItsCameras() {
        String t = SessionTokenStore.mint(this, Set.of("A"), false, () -> true);
        assertThat(SessionTokenStore.allows(with(t), "A", SessionTokenStore.Scope.VIEW)).isTrue();
        assertThat(SessionTokenStore.allows(with(t), "B", SessionTokenStore.Scope.VIEW)).isFalse();
        assertThat(SessionTokenStore.allows(with(t), null, SessionTokenStore.Scope.VIEW)).isFalse();
    }

    @Test
    void ptzOnlyWhenMintedWithPtz() {
        String view = SessionTokenStore.mint(this, Set.of("A"), false, () -> true);
        String ptz = SessionTokenStore.mint(new Object(), Set.of("A"), true, () -> true);
        assertThat(SessionTokenStore.allows(with(view), "A", SessionTokenStore.Scope.PTZ)).isFalse();
        assertThat(SessionTokenStore.allows(with(ptz), "A", SessionTokenStore.Scope.PTZ)).isTrue();
    }

    @Test
    void endsWithTheSessionSignInAndWithTheOwner() {
        AtomicBoolean signedIn = new AtomicBoolean(true);
        Object owner = new Object();
        String t = SessionTokenStore.mint(owner, Set.of("A"), false, signedIn::get);
        signedIn.set(false);
        assertThat(SessionTokenStore.allows(with(t), "A", SessionTokenStore.Scope.VIEW)).isFalse();
        signedIn.set(true);
        assertThat(SessionTokenStore.allows(with(t), "A", SessionTokenStore.Scope.VIEW)).isTrue();
        SessionTokenStore.revokeOwner(owner);
        assertThat(SessionTokenStore.allows(with(t), "A", SessionTokenStore.Scope.VIEW)).isFalse();
    }

    @Test
    void unknownOrMissingTokenGrantsNothing() {
        assertThat(SessionTokenStore.allows(with(null), "A", SessionTokenStore.Scope.VIEW)).isFalse();
        assertThat(SessionTokenStore.allows(with("made-up"), "A", SessionTokenStore.Scope.VIEW)).isFalse();
    }
}
