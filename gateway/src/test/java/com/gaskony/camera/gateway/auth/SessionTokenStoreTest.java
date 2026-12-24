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

    @Test
    void atTheCapAnEarlierLiveTokenStillWorks() throws InterruptedException {
        Object others = new Object();
        for (int i = 0; i < SessionTokenStore.MAX_TOKENS - 2; i++) {
            SessionTokenStore.mint(others, Set.of("X"), false, () -> true);
        }
        // Minted later than every filler, so it is never the one closest to expiry.
        Thread.sleep(5);
        String earlier = SessionTokenStore.mint(this, Set.of("A"), false, () -> true);
        SessionTokenStore.mint(others, Set.of("X"), false, () -> true);
        assertThat(SessionTokenStore.size()).isEqualTo(SessionTokenStore.MAX_TOKENS);

        // Past the cap: each mint drops one oldest token, not every token.
        String newest = null;
        for (int i = 0; i < 3; i++) {
            newest = SessionTokenStore.mint(others, Set.of("X"), false, () -> true);
        }
        assertThat(SessionTokenStore.size()).isEqualTo(SessionTokenStore.MAX_TOKENS);
        assertThat(SessionTokenStore.allows(with(earlier), "A", SessionTokenStore.Scope.VIEW)).isTrue();
        assertThat(SessionTokenStore.allows(with(newest), "X", SessionTokenStore.Scope.VIEW)).isTrue();
    }

    @Test
    void capWarningIsLoggedOncePerEpisode() {
        Object others = new Object();
        for (int i = 0; i < SessionTokenStore.MAX_TOKENS; i++) {
            SessionTokenStore.mint(others, Set.of("X"), false, () -> true);
        }
        assertThat(SessionTokenStore.capWarningsLogged()).isZero();
        for (int i = 0; i < 50; i++) {
            SessionTokenStore.mint(others, Set.of("X"), false, () -> true);
        }
        assertThat(SessionTokenStore.capWarningsLogged()).isEqualTo(1);

        // Below the cap again, then full again: a new episode, one more WARN.
        SessionTokenStore.revokeOwner(others);
        Object more = new Object();
        for (int i = 0; i < SessionTokenStore.MAX_TOKENS + 10; i++) {
            SessionTokenStore.mint(more, Set.of("X"), false, () -> true);
        }
        assertThat(SessionTokenStore.capWarningsLogged()).isEqualTo(2);
    }
}
