package com.gaskony.camera.gateway.servlet;

import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.lang.reflect.Field;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

/**
 * Unit tests for the RateLimiter static utility.
 */
@ExtendWith(MockitoExtension.class)
class RateLimiterTest {

    @Mock HttpServletRequest request;

    @BeforeEach
    void clearRequestsPerIP() throws Exception {
        // Reset the static REQUESTS_PER_IP map between tests so counts don't bleed across
        Field field = RateLimiter.class.getDeclaredField("REQUESTS_PER_IP");
        field.setAccessible(true);
        Map<?, ?> map = (Map<?, ?>) field.get(null);
        map.clear();
    }

    // -----------------------------------------------------------------------
    // getClientIP tests
    // -----------------------------------------------------------------------

    @Test
    void testGetClientIP_UntrustedRemote_IgnoresForwardingHeaders() {
        // Anyone can send X-Forwarded-For; believing it let a caller dodge the rate limit.
        System.clearProperty(RateLimiter.TRUSTED_PROXIES_PROPERTY);
        when(request.getRemoteAddr()).thenReturn("192.168.1.100");
        lenient().when(request.getHeader("X-Forwarded-For")).thenReturn("1.2.3.4");
        lenient().when(request.getHeader("X-Real-IP")).thenReturn("9.10.11.12");

        assertThat(RateLimiter.getClientIP(request)).isEqualTo("192.168.1.100");
    }

    @Test
    void testGetClientIP_TrustedProxy_UsesLastForwardedHop() {
        System.setProperty(RateLimiter.TRUSTED_PROXIES_PROPERTY, "10.0.0.5, 10.0.0.6");
        try {
            when(request.getRemoteAddr()).thenReturn("10.0.0.5");
            when(request.getHeader("X-Forwarded-For")).thenReturn("6.6.6.6, 1.2.3.4");

            assertThat(RateLimiter.getClientIP(request)).isEqualTo("1.2.3.4");
        } finally {
            System.clearProperty(RateLimiter.TRUSTED_PROXIES_PROPERTY);
        }
    }

    @Test
    void testGetClientIP_TrustedProxy_FallsBackToXRealIp() {
        System.setProperty(RateLimiter.TRUSTED_PROXIES_PROPERTY, "10.0.0.5");
        try {
            when(request.getRemoteAddr()).thenReturn("10.0.0.5");
            when(request.getHeader("X-Forwarded-For")).thenReturn(null);
            when(request.getHeader("X-Real-IP")).thenReturn("9.10.11.12");

            assertThat(RateLimiter.getClientIP(request)).isEqualTo("9.10.11.12");
        } finally {
            System.clearProperty(RateLimiter.TRUSTED_PROXIES_PROPERTY);
        }
    }

    // -----------------------------------------------------------------------
    // getConnectedClientCount tests
    // -----------------------------------------------------------------------

    @Test
    void testGetConnectedClientCount_InitiallyZero() {
        // REQUESTS_PER_IP was cleared in @BeforeEach
        assertThat(RateLimiter.getConnectedClientCount()).isEqualTo(0);
    }
}
