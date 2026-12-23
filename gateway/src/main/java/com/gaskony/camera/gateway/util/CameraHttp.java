package com.gaskony.camera.gateway.util;

import com.gaskony.camera.gateway.device.CameraConfig.SslValidationMode;
import org.apache.hc.client5.http.auth.AuthScope;
import org.apache.hc.client5.http.auth.CredentialsStore;
import org.apache.hc.client5.http.auth.UsernamePasswordCredentials;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.config.RequestConfig;
import org.apache.hc.client5.http.impl.auth.BasicCredentialsProvider;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.HttpClientBuilder;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.client5.http.ssl.DefaultClientTlsStrategy;
import org.apache.hc.client5.http.ssl.HostnameVerificationPolicy;
import org.apache.hc.client5.http.ssl.HttpsSupport;
import org.apache.hc.client5.http.ssl.NoopHostnameVerifier;
import org.apache.hc.core5.ssl.SSLContextBuilder;
import org.apache.hc.core5.util.Timeout;

import javax.net.ssl.SSLContext;
import java.net.URI;
import java.security.GeneralSecurityException;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * The one place camera HTTP clients are built (ONVIF SOAP, snapshots, MJPEG, probes), so that
 * every request to a camera follows the device's single TLS setting and sends its credentials
 * only to the camera's own host(s).
 *
 * <ul>
 *   <li><b>TLS.</b> {@code STRICT} (and the retired {@code TRUST_FIRST_USE}) validate the
 *       certificate chain and host name against the JVM trust store. {@code INSECURE} accepts any
 *       certificate and is an explicit per-device opt-in.</li>
 *   <li><b>Credentials.</b> Offered only in answer to an authentication challenge from one of the
 *       listed hosts (any port). A camera that reports, or redirects to, a URL on another host
 *       gets no password from us.</li>
 * </ul>
 */
public final class CameraHttp {

    private CameraHttp() {
    }

    /**
     * Builds a client.
     *
     * @param tls         the device's TLS validation mode (null means STRICT)
     * @param timeoutMs   connect, response and socket timeout
     * @param username    camera user, or null/blank for none
     * @param password    camera password (may be null)
     * @param authHosts   the hosts allowed to receive the credentials
     * @param redirects   whether to follow redirects (credentials still stay host-scoped)
     */
    public static CloseableHttpClient build(SslValidationMode tls, long timeoutMs, String username, String password,
                                            Collection<String> authHosts, boolean redirects) {
        Timeout timeout = Timeout.ofMilliseconds(timeoutMs);
        RequestConfig requestConfig = RequestConfig.custom()
            .setConnectionRequestTimeout(timeout)
            .setResponseTimeout(timeout)
            .setRedirectsEnabled(redirects)
            .setMaxRedirects(3)
            .build();
        ConnectionConfig connectionConfig = ConnectionConfig.custom()
            .setConnectTimeout(timeout)
            .setSocketTimeout(timeout)
            .build();
        PoolingHttpClientConnectionManagerBuilder cm = PoolingHttpClientConnectionManagerBuilder.create()
            .setDefaultConnectionConfig(connectionConfig);
        if (tls == SslValidationMode.INSECURE) {
            // CLIENT policy: only our (no-op) verifier runs. The two-argument constructor also
            // ran JSSE's built-in host check, which rejects the usual camera certificate (self-
            // signed, no subject alternative name), so Insecure did not work at all.
            cm.setTlsSocketStrategy(new DefaultClientTlsStrategy(trustAll(), HostnameVerificationPolicy.CLIENT,
                NoopHostnameVerifier.INSTANCE));
        } else {
            cm.setTlsSocketStrategy(new DefaultClientTlsStrategy(defaultContext(),
                HttpsSupport.getDefaultHostnameVerifier()));
        }
        HttpClientBuilder builder = HttpClientBuilder.create()
            .setConnectionManager(cm.build())
            .setDefaultRequestConfig(requestConfig);
        if (username != null && !username.isBlank()) {
            CredentialsStore creds = new BasicCredentialsProvider();
            UsernamePasswordCredentials up = new UsernamePasswordCredentials(username,
                password != null ? password.toCharArray() : new char[0]);
            for (String host : authHosts) {
                if (host != null && !host.isBlank()) {
                    creds.setCredentials(new AuthScope(host, -1), up);
                }
            }
            builder.setDefaultCredentialsProvider(creds);
        }
        return builder.build();
    }

    /**
     * The hosts a device's credentials may go to: its configured address and the hosts of the
     * URLs the user typed in (overrides). Hosts learned from the camera itself are not included.
     */
    public static Set<String> authHosts(String deviceHost, String... userEnteredUrls) {
        Set<String> out = new LinkedHashSet<>();
        if (deviceHost != null && !deviceHost.isBlank()) {
            out.add(deviceHost.trim().toLowerCase(Locale.ROOT));
        }
        for (String url : userEnteredUrls) {
            String h = hostOf(url);
            if (h != null) {
                out.add(h);
            }
        }
        return out;
    }

    /** The lower-cased host of a URL, or null. */
    public static String hostOf(String url) {
        if (url == null || url.isBlank()) {
            return null;
        }
        try {
            String h = URI.create(url.trim()).getHost();
            return h == null ? null : h.toLowerCase(Locale.ROOT);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static SSLContext trustAll() {
        try {
            return SSLContextBuilder.create().loadTrustMaterial(null, (chain, authType) -> true).build();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Could not build the INSECURE TLS context", e);
        }
    }

    private static SSLContext defaultContext() {
        try {
            return SSLContext.getDefault();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("No default TLS context", e);
        }
    }
}
