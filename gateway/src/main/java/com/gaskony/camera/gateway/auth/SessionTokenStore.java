package com.gaskony.camera.gateway.auth;

import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.security.SecureRandom;
import java.util.Base64;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

/**
 * Short-lived bearer tokens for the Perspective camera components.
 *
 * <p>A Perspective view's {@code fetch()} carries no Gateway web-UI session, so each rendered
 * camera component asks its gateway-side {@code CameraComponentDelegate} for a token and sends it
 * as {@code X-Camera-Token}. A token is deliberately narrow:</p>
 * <ul>
 *   <li><b>Owner-bound.</b> It belongs to one component instance (its delegate). When the
 *       component goes away (view closed, page navigated, session ended) or asks for a new token
 *       (another camera), the delegate revokes every token it minted, except that a PTZ token may
 *       still stop its own camera(s) for {@link #STOP_GRACE_MS} (45 s) and do nothing else, so a
 *       Stop its pad still has queued reaches the camera it leaves. A later revocation neither
 *       ends nor lengthens that.</li>
 *   <li><b>Session-bound.</b> It carries a check of the Perspective session it was minted in;
 *       once that session is no longer authenticated (logged out, timed out), the token stops
 *       working immediately, before it expires.</li>
 *   <li><b>Camera-bound.</b> It is valid only for the camera device(s) the component shows.</li>
 *   <li><b>Scope-bound.</b> It allows viewing; it allows PTZ only if the component was minted
 *       with PTZ enabled.</li>
 *   <li><b>Expiring.</b> {@link #DEFAULT_TTL_MS}; the client refreshes before then.</li>
 * </ul>
 * Tokens are 256-bit random, accepted only from the header (query strings end up in logs).
 */
public final class SessionTokenStore {

    private static final Logger logger = LoggerFactory.getLogger(SessionTokenStore.class);
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();

    /** Header the components send the token in. */
    public static final String HEADER = "X-Camera-Token";

    /** Token lifetime (ms). Clients refresh at 80 % of this. */
    public static final long DEFAULT_TTL_MS = 120_000L;

    /** Hard cap on stored tokens, a backstop against unbounded growth. */
    static final int MAX_TOKENS = 10_000;

    /** What a token lets its holder do: view, move (PTZ), or stop a camera's movement. */
    public enum Scope { VIEW, PTZ, STOP }

    /**
     * How long a PTZ token still allows a Stop on its cameras once its owner's tokens are revoked
     * (the component was given another camera, or went). Its pad's Stop for the camera it leaves
     * can still be queued behind a move in flight; were it refused, that camera would move until
     * its own timeout. The pad waits at most 40 s for a move (PTZ_TIMEOUT_MS in
     * web-ui/src/hooks/usePtzHold.ts) before it sends the queued Stop, and 5 s more covers the
     * Stop reaching the gateway: no longer. A Stop on the token's own cameras is all it allows.
     */
    static final long STOP_GRACE_MS = 45_000L;

    private record Grant(Object owner, Set<String> cameras, boolean ptz, long expiresAt, BooleanSupplier sessionLive,
                         boolean stopOnly) {
        boolean allows(String camera, Scope scope, long now) {
            boolean scopeOk = switch (scope) {
                case VIEW -> !stopOnly;
                case PTZ -> !stopOnly && ptz;
                case STOP -> ptz;
            };
            return now < expiresAt
                && camera != null && cameras.contains(camera)
                && scopeOk
                && sessionLive.getAsBoolean();
        }
    }

    private static final Map<String, Grant> TOKENS = new ConcurrentHashMap<>();

    /** True while the store is at its cap; the cap WARN is logged when this turns true. */
    private static final AtomicBoolean CAP_EPISODE = new AtomicBoolean();

    /** How many cap WARNs have been logged (for tests). */
    private static final AtomicInteger CAP_WARNINGS = new AtomicInteger();

    private SessionTokenStore() {
    }

    /**
     * Mints a token for one component.
     *
     * @param owner       the minting component's delegate; {@link #revokeOwner} ends its tokens
     * @param cameras     the device names the component shows (empty: the token grants nothing)
     * @param ptz         whether the component offers PTZ control
     * @param sessionLive re-checked on every use: false once the Perspective session is no
     *                    longer authenticated
     * @return the token
     */
    public static String mint(Object owner, Set<String> cameras, boolean ptz, BooleanSupplier sessionLive) {
        purgeExpired();
        // Over the cap, drop the tokens closest to expiry rather than all of them, so one
        // burst of components cannot sign every other viewer out at once.
        // The WARN is logged once per episode: from the first mint that finds the store full
        // until a mint finds it below the cap again, not once per mint under sustained load.
        if (TOKENS.size() < MAX_TOKENS) {
            CAP_EPISODE.set(false);
        }
        while (TOKENS.size() >= MAX_TOKENS) {
            TOKENS.entrySet().stream().min(java.util.Map.Entry.comparingByValue(
                    java.util.Comparator.comparingLong(Grant::expiresAt)))
                .ifPresent(e -> TOKENS.remove(e.getKey()));
            if (CAP_EPISODE.compareAndSet(false, true)) {
                CAP_WARNINGS.incrementAndGet();
                logger.warn("SessionTokenStore reached {} tokens - dropping the oldest until it is below"
                    + " the cap again (logged once until then)", MAX_TOKENS);
            }
        }
        byte[] raw = new byte[32];
        SECURE_RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        TOKENS.put(token, new Grant(owner, Set.copyOf(cameras), ptz,
            System.currentTimeMillis() + DEFAULT_TTL_MS, sessionLive, false));
        return token;
    }

    /**
     * Ends every token the given owner minted (the component shut down, or is given a new token
     * for other cameras). A PTZ token keeps, for {@link #STOP_GRACE_MS}, only the right to stop its
     * cameras, so a Stop its pad still has queued reaches the camera it leaves.
     */
    public static void revokeOwner(Object owner) {
        revokeOwner(owner, STOP_GRACE_MS);
    }

    static void revokeOwner(Object owner, long stopGraceMs) {
        long until = System.currentTimeMillis() + stopGraceMs;
        for (Map.Entry<String, Grant> e : TOKENS.entrySet()) {
            Grant g = e.getValue();
            if (g.owner() != owner) {
                continue;
            }
            if (g.stopOnly()) {
                // Already given up: its grace runs on (it is bounded from the first revocation),
                // so a second revocation (a token refresh, another camera change, the view closed)
                // does not end it.
                continue;
            }
            if (g.ptz() && stopGraceMs > 0) {
                TOKENS.replace(e.getKey(), g, new Grant(g.owner(), g.cameras(), true, Math.min(g.expiresAt(), until),
                    g.sessionLive(), true));
            } else {
                TOKENS.remove(e.getKey(), g);
            }
        }
    }

    /**
     * True if the request carries, in {@link #HEADER}, a live token that allows {@code scope}
     * on {@code camera}.
     */
    public static boolean allows(HttpServletRequest request, String camera, Scope scope) {
        String token = request.getHeader(HEADER);
        if (token == null || token.isEmpty()) {
            return false;
        }
        Grant grant = TOKENS.get(token);
        if (grant == null) {
            return false;
        }
        long now = System.currentTimeMillis();
        if (now >= grant.expiresAt()) {
            TOKENS.remove(token);
            return false;
        }
        return grant.allows(camera, scope, now);
    }

    private static void purgeExpired() {
        long now = System.currentTimeMillis();
        TOKENS.values().removeIf(g -> now >= g.expiresAt());
    }

    /** Clears all tokens. Call on module shutdown. */
    public static void reset() {
        TOKENS.clear();
        CAP_EPISODE.set(false);
        CAP_WARNINGS.set(0);
    }

    /** Number of stored tokens (for tests). */
    static int size() {
        return TOKENS.size();
    }

    /** Number of cap WARNs logged since the last {@link #reset()} (for tests). */
    static int capWarningsLogged() {
        return CAP_WARNINGS.get();
    }
}
