package com.gaskony.camera.gateway.servlet;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Per-IP rate limiter for Camera Driver HTTP endpoints.
 * Extracted from CameraRoutes to enable instance-scoped lifecycle management.
 */
public final class RateLimiter {

    private static final Logger logger = LoggerFactory.getLogger(RateLimiter.class);

    /** Maximum number of requests allowed per IP address per minute. Set high enough
     *  that Perspective component polling (snapshot every 5s × N cameras) never hits it. */
    private static final int MAX_REQUESTS_PER_IP = 600;

    private static final Map<String, AtomicInteger> REQUESTS_PER_IP = new ConcurrentHashMap<>();

    private static final ScheduledExecutorService RATE_LIMIT_EXECUTOR =
        Executors.newScheduledThreadPool(1, r -> {
            Thread t = new Thread(r, "CameraDriver-RateLimit-Cleanup");
            t.setDaemon(true);
            return t;
        });

    private RateLimiter() {
        throw new AssertionError("Utility class");
    }

    /**
     * Checks and enforces per-IP rate limiting.
     *
     * @return true if request should proceed, false if rate limit exceeded
     */
    public static boolean checkRateLimit(HttpServletRequest request, HttpServletResponse response) throws IOException {
        String clientIP = getClientIP(request);
        AtomicInteger ipRequests = REQUESTS_PER_IP.computeIfAbsent(clientIP, k -> new AtomicInteger(0));

        int currentCount = ipRequests.incrementAndGet();
        if (currentCount > MAX_REQUESTS_PER_IP) {
            logger.warn("Rate limit exceeded for IP: {} ({} requests)", clientIP, currentCount);
            response.sendError(429, "Too many requests from your IP address");
            ipRequests.decrementAndGet();
            return false;
        }

        // Safety valve: if map exceeds threshold, clear stale entries to prevent unbounded growth.
        // Each entry represents at most 1 minute of rate-limit state, so clearing is safe.
        if (REQUESTS_PER_IP.size() > 10_000) {
            logger.warn("Rate limiter IP map exceeded 10,000 entries — clearing stale state");
            REQUESTS_PER_IP.clear();
        }

        RATE_LIMIT_EXECUTOR.schedule(() -> {
            ipRequests.decrementAndGet();
            if (ipRequests.get() == 0) {
                REQUESTS_PER_IP.remove(clientIP);
            }
        }, 60, TimeUnit.SECONDS);

        return true;
    }

    /**
     * System property listing reverse proxies (exact IP addresses, comma-separated) whose
     * {@code X-Forwarded-For} / {@code X-Real-IP} headers are believed. Unset by default.
     */
    public static final String TRUSTED_PROXIES_PROPERTY = "camera.driver.trustedProxies";

    /**
     * The address a request came from. Forwarding headers are believed only when the
     * connection itself comes from a configured trusted proxy: anyone can send
     * {@code X-Forwarded-For}, and believing it let any caller pick a fresh address per
     * request and never hit the rate limit.
     */
    public static String getClientIP(HttpServletRequest request) {
        String remote = request.getRemoteAddr();
        if (!trustedProxies().contains(remote)) {
            return remote;
        }
        String xForwardedFor = request.getHeader("X-Forwarded-For");
        if (xForwardedFor != null && !xForwardedFor.isEmpty()) {
            // The proxy appends the address it saw, so the last entry is the one it vouches for.
            String[] hops = xForwardedFor.split(",");
            return hops[hops.length - 1].trim();
        }
        String xRealIP = request.getHeader("X-Real-IP");
        if (xRealIP != null && !xRealIP.isEmpty()) {
            return xRealIP.trim();
        }
        return remote;
    }

    static java.util.Set<String> trustedProxies() {
        String v = System.getProperty(TRUSTED_PROXIES_PROPERTY, "");
        java.util.Set<String> out = new java.util.HashSet<>();
        for (String part : v.split(",")) {
            if (!part.isBlank()) {
                out.add(part.trim());
            }
        }
        return out;
    }

    /** Returns number of IPs currently tracked (for diagnostics). */
    public static int getConnectedClientCount() {
        return REQUESTS_PER_IP.size();
    }

    /**
     * Clears all rate limit state. Call during module shutdown.
     */
    public static void reset() {
        REQUESTS_PER_IP.clear();
    }

    /**
     * Shuts down the rate limiting executor. Call when module is unloaded.
     */
    public static void shutdown() {
        logger.info("Shutting down rate limiting executor...");
        RATE_LIMIT_EXECUTOR.shutdown();
        try {
            if (!RATE_LIMIT_EXECUTOR.awaitTermination(5, TimeUnit.SECONDS)) {
                RATE_LIMIT_EXECUTOR.shutdownNow();
                logger.warn("Rate limiting executor did not terminate gracefully");
            }
        } catch (InterruptedException e) {
            RATE_LIMIT_EXECUTOR.shutdownNow();
            Thread.currentThread().interrupt();
        }
        logger.info("Rate limiting executor shut down complete");
    }
}
