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

    /**
     * A PTZ token its component has given up (a new camera, or the component gone) keeps, for a
     * short while, only the right to stop its cameras: a Stop its pad still has queued reaches the
     * camera it leaves. It no longer views or moves, nor stops another camera; a view-only token is
     * gone at once; and the stop right ends with its grace.
     */
    @Test
    void revokeOwner_LeavesAPtzTokenOnlyAStopOnItsCamerasForAWhile() throws Exception {
        Object owner = new Object();
        String ptz = SessionTokenStore.mint(owner, Set.of("A"), true, () -> true);
        String view = SessionTokenStore.mint(owner, Set.of("A"), false, () -> true);
        assertThat(SessionTokenStore.allows(with(ptz), "A", SessionTokenStore.Scope.STOP)).isTrue();
        assertThat(SessionTokenStore.allows(with(view), "A", SessionTokenStore.Scope.STOP)).isFalse();

        SessionTokenStore.revokeOwner(owner);

        assertThat(SessionTokenStore.allows(with(ptz), "A", SessionTokenStore.Scope.STOP)).isTrue();
        assertThat(SessionTokenStore.allows(with(ptz), "A", SessionTokenStore.Scope.PTZ)).isFalse();
        assertThat(SessionTokenStore.allows(with(ptz), "A", SessionTokenStore.Scope.VIEW)).isFalse();
        assertThat(SessionTokenStore.allows(with(ptz), "B", SessionTokenStore.Scope.STOP)).isFalse();
        assertThat(SessionTokenStore.allows(with(view), "A", SessionTokenStore.Scope.VIEW)).isFalse();

        String brief = SessionTokenStore.mint(owner, Set.of("A"), true, () -> true);
        SessionTokenStore.revokeOwner(owner, 50);
        assertThat(SessionTokenStore.allows(with(brief), "A", SessionTokenStore.Scope.STOP)).isTrue();
        Thread.sleep(120);
        assertThat(SessionTokenStore.allows(with(brief), "A", SessionTokenStore.Scope.STOP)).isFalse();
    }

    /**
     * A second revocation by the same owner (its token refresh 2 s after an unanswered request,
     * another camera change, the view closed) leaves a given-up token's stop right as it was:
     * the Stop its pad still has queued for the first camera is not refused.
     */
    @Test
    void revokeOwner_Twice_KeepsTheStopRightOfAGivenUpToken() {
        Object owner = new Object();
        String a = SessionTokenStore.mint(owner, Set.of("A"), true, () -> true);
        SessionTokenStore.revokeOwner(owner);
        String b = SessionTokenStore.mint(owner, Set.of("B"), true, () -> true);
        SessionTokenStore.revokeOwner(owner);
        SessionTokenStore.revokeOwner(owner);

        assertThat(SessionTokenStore.allows(with(a), "A", SessionTokenStore.Scope.STOP)).isTrue();
        assertThat(SessionTokenStore.allows(with(b), "B", SessionTokenStore.Scope.STOP)).isTrue();
        assertThat(SessionTokenStore.allows(with(a), "A", SessionTokenStore.Scope.PTZ)).isFalse();
    }

    /**
     * The grace cannot be renewed: a second revocation with a longer grace leaves the first
     * grace's end as it was, so a kept, given-up token cannot be kept alive by revoking again.
     */
    @Test
    void revokeOwner_Again_DoesNotRenewTheStopGrace() throws Exception {
        Object owner = new Object();
        String a = SessionTokenStore.mint(owner, Set.of("A"), true, () -> true);
        SessionTokenStore.revokeOwner(owner, 100);
        Thread.sleep(60);
        SessionTokenStore.revokeOwner(owner, 10_000);
        Thread.sleep(60);
        assertThat(SessionTokenStore.allows(with(a), "A", SessionTokenStore.Scope.STOP)).isFalse();
    }

    /** The stop grace is the documented 45 s (SECURITY.md): the pad's 40 s wait for a move, and 5 s. */
    @Test
    void stopGrace_IsTheDocumented45Seconds() {
        assertThat(SessionTokenStore.STOP_GRACE_MS).isEqualTo(45_000L);
    }
}
