package com.gaskony.camera.gateway.util;

import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.inductiveautomation.ignition.gateway.secrets.Plaintext;
import com.inductiveautomation.ignition.gateway.secrets.Secret;
import com.inductiveautomation.ignition.gateway.secrets.SecretConfig;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.charset.StandardCharsets;

/**
 * Shared credential utilities for embedding camera credentials into stream URLs.
 * Protocol-agnostic: works with rtsp://, rtsps://, http://, and https:// URLs.
 * Used by all connection types (ONVIF, Generic Camera, etc.).
 */
public final class CredentialUtil {

    private static final Logger logger = LoggerFactory.getLogger(CredentialUtil.class);

    private CredentialUtil() {
        throw new AssertionError("Utility class");
    }

    /**
     * Resolves a plaintext password from Ignition's SecretConfig.
     *
     * @param gatewayContext the gateway context for secret resolution
     * @param secretConfig the secret config (may be null)
     * @return the plaintext password, or null if not configured or on error
     */
    public static String resolvePassword(GatewayContext gatewayContext, SecretConfig secretConfig) {
        if (secretConfig == null) {
            return null;
        }
        try (Plaintext plaintext = Secret.create(gatewayContext, secretConfig).getPlaintext()) {
            return plaintext.getAsString(StandardCharsets.UTF_8);
        } catch (Exception e) {
            logger.warn("Failed to retrieve password from SecretConfig: {}", e.getMessage());
            return null;
        }
    }

    /**
     * Embeds username:password credentials into a URL.
     * Supports rtsp://, rtsps://, http://, and https:// protocols.
     * Returns the original URL unchanged if:
     * - URL is null/empty
     * - No username provided
     * - Credentials are already embedded (contains @)
     * - URL uses an unsupported protocol
     *
     * @param rawUrl the original URL without credentials
     * @param username the username (may be null)
     * @param password the password (may be null)
     * @return the URL with credentials embedded (percent-encoded), or the original URL
     */
    public static String embedCredentials(String rawUrl, String username, String password) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            return rawUrl;
        }
        if (username == null || username.trim().isEmpty()) {
            return rawUrl;
        }

        try {
            String protocol;
            String remainder;
            if (rawUrl.startsWith("rtsps://")) {
                protocol = "rtsps://";
                remainder = rawUrl.substring(8);
            } else if (rawUrl.startsWith("rtsp://")) {
                protocol = "rtsp://";
                remainder = rawUrl.substring(7);
            } else if (rawUrl.startsWith("https://")) {
                protocol = "https://";
                remainder = rawUrl.substring(8);
            } else if (rawUrl.startsWith("http://")) {
                protocol = "http://";
                remainder = rawUrl.substring(7);
            } else {
                return rawUrl;
            }

            if (remainder.contains("@")) {
                return rawUrl;
            }

            // Percent-encode both parts: a raw @ : / # or ? in a password ends the
            // userinfo early (or starts a path or fragment), so the URL then names the
            // wrong host or carries a truncated password. Decoders (go2rtc, ffmpeg)
            // turn %XX back into the original bytes.
            String credentials = encodeUserInfo(username);
            if (password != null && !password.isEmpty()) {
                credentials += ":" + encodeUserInfo(password);
            }

            return protocol + credentials + "@" + remainder;
        } catch (Exception e) {
            logger.warn("Failed to embed credentials in URL, using original: {}", e.getMessage());
            return rawUrl;
        }
    }

    /**
     * Percent-encodes a URL userinfo part, leaving only RFC 3986 unreserved characters bare.
     */
    static String encodeUserInfo(String value) {
        StringBuilder out = new StringBuilder();
        for (byte b : value.getBytes(StandardCharsets.UTF_8)) {
            int c = b & 0xff;
            if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                || c == '-' || c == '.' || c == '_' || c == '~') {
                out.append((char) c);
            } else {
                out.append('%').append(Character.toUpperCase(Character.forDigit(c >> 4, 16)))
                    .append(Character.toUpperCase(Character.forDigit(c & 0xf, 16)));
            }
        }
        return out.toString();
    }

    /**
     * Removes any user:password@ part from a URL, for anything a person or another system can
     * read: REST responses, OPC tags, log lines. Camera-reported URIs and hand-typed overrides
     * can both carry credentials. Non-URLs and null pass through unchanged.
     */
    public static String redactUserInfo(String url) {
        if (url == null) {
            return null;
        }
        int scheme = url.indexOf("://");
        if (scheme < 0) {
            return url;
        }
        int start = scheme + 3;
        int end = start;
        while (end < url.length() && "/?#".indexOf(url.charAt(end)) < 0) {
            end++;
        }
        int at = url.lastIndexOf('@', end - 1);
        if (at < start) {
            return url;
        }
        return url.substring(0, start) + url.substring(at + 1);
    }

    private static final java.util.regex.Pattern USERINFO_IN_TEXT =
        java.util.regex.Pattern.compile("([A-Za-z][A-Za-z0-9+.-]*://)[^/@\\s\"']+@");

    /** {@link #redactUserInfo} for every URL inside free text (another program's log line). */
    public static String redactUserInfoInText(String text) {
        return text == null ? null : USERINFO_IN_TEXT.matcher(text).replaceAll("$1");
    }
}
