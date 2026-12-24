package com.gaskony.camera.gateway.device;

import com.gaskony.camera.gateway.onvif.CameraAuthException;
import com.gaskony.camera.gateway.onvif.ONVIFClient;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import com.gaskony.camera.gateway.util.CameraHttp;
import com.gaskony.camera.gateway.util.CredentialUtil;
import org.apache.hc.client5.http.ConnectTimeoutException;
import org.apache.hc.client5.http.HttpHostConnectException;
import org.apache.hc.client5.http.classic.methods.HttpGet;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.core5.http.ClassicHttpResponse;
import org.apache.hc.core5.http.HttpEntity;
import org.apache.hc.core5.http.io.entity.EntityUtils;

import javax.net.ssl.SSLException;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Tries each connection method a Camera device has switched on, with the device's current
 * settings, and says in plain words what worked and what did not. Used when the device starts
 * (so a wrong address or password shows as an error, not "Running") and by the test-connection
 * route.
 */
public final class ConnectionTester {

    /** One method's outcome. {@code ok} is null when the method could not be checked. */
    public record Result(String method, Boolean ok, String detail) {
    }

    private ConnectionTester() {
    }

    /**
     * Runs the checks.
     *
     * @param cfg        the device configuration
     * @param password   the resolved password (may be null)
     * @param name       device name (the go2rtc stream name)
     * @param snapshot   effective snapshot URL, or null
     * @param mjpeg      effective MJPEG URL, or null
     * @param rtsp       effective RTSP URL, or null
     * @param go2rtc     the go2rtc manager, or null
     * @param rtspReady  whether the device's stream is registered in go2rtc
     * @param authHosts  hosts the credentials may go to
     */
    public static List<Result> run(CameraConfig cfg, String password, String name, String snapshot, String mjpeg,
                                   String rtsp, Go2RtcManager go2rtc, boolean rtspReady, java.util.Set<String> authHosts) {
        return run(cfg, password, name, snapshot, mjpeg, rtsp, go2rtc, rtspReady, authHosts, java.util.Set.of());
    }

    /**
     * Runs the checks, leaving out the methods named in {@code skip} (a method that refused the
     * login is not tried again: see CameraDevice's recheck).
     */
    public static List<Result> run(CameraConfig cfg, String password, String name, String snapshot, String mjpeg,
                                   String rtsp, Go2RtcManager go2rtc, boolean rtspReady, java.util.Set<String> authHosts,
                                   java.util.Set<String> skip) {
        List<Result> out = new ArrayList<>();
        CameraConfig.Streams st = cfg.streams();
        CameraConfig.Connection c = cfg.connection();
        int timeoutMs = Math.max(1, c.timeout()) * 1000;
        if ((st == null || st.enableOnvif()) && !skip.contains("ONVIF")) {
            String where = c.ipAddress() + ":" + c.port();
            try (ONVIFClient client = new ONVIFClient(c.ipAddress(), c.port(), c.username(), password,
                    cfg.advanced().useHttps(), Math.max(1, c.timeout()), cfg.advanced().sslValidationMode())) {
                client.getDeviceInformation();
                out.add(new Result("ONVIF", true, "answered at " + where));
            } catch (Exception e) {
                out.add(new Result("ONVIF", false, describe(e, where)));
            }
        }
        if ((st == null || st.enableSnapshot()) && snapshot != null && !skip.contains("Snapshot")) {
            out.add(httpCheck("Snapshot", snapshot, cfg, c.username(), password, timeoutMs, authHosts, true));
        }
        if ((st == null || st.enableMjpeg()) && mjpeg != null && !skip.contains("MJPEG")) {
            out.add(httpCheck("MJPEG", mjpeg, cfg, c.username(), password, timeoutMs, authHosts, false));
        }
        if ((st == null || st.enableRtsp()) && rtsp != null && !skip.contains("RTSP")) {
            if (go2rtc == null || !go2rtc.isAvailable() || !rtspReady) {
                out.add(new Result("RTSP", null, "not checked: the bundled go2rtc is not running yet"));
            } else {
                byte[] frame = go2rtc.fetchSnapshot(name);
                out.add(frame != null && frame.length > 0
                    ? new Result("RTSP", true, "a picture arrived from " + CredentialUtil.redactUserInfo(rtsp))
                    : new Result("RTSP", false, "no picture from " + CredentialUtil.redactUserInfo(rtsp)
                        + ": check the URL, user name and password"));
            }
        }
        return out;
    }

    /** "Running" verdict: false only when something was checked and nothing worked. */
    public static boolean anyWorks(List<Result> results) {
        boolean checked = false;
        for (Result r : results) {
            if (Boolean.TRUE.equals(r.ok())) {
                return true;
            }
            checked |= r.ok() != null;
        }
        return !checked;
    }

    /** The failures as one line, for the device status. */
    public static String summary(List<Result> results) {
        StringBuilder sb = new StringBuilder();
        for (Result r : results) {
            if (Boolean.FALSE.equals(r.ok())) {
                if (sb.length() > 0) {
                    sb.append("; ");
                }
                sb.append(r.method()).append(": ").append(r.detail());
            }
        }
        return sb.toString();
    }

    private static Result httpCheck(String method, String url, CameraConfig cfg, String user, String password,
                                    int timeoutMs, java.util.Set<String> authHosts, boolean wantImage) {
        String shown = CredentialUtil.redactUserInfo(url);
        try (CloseableHttpClient client = CameraHttp.build(cfg.advanced().sslValidationMode(), timeoutMs, user, password,
                authHosts, true)) {
            HttpGet get = new HttpGet(url);
            return client.execute(get, (ClassicHttpResponse resp) -> {
                int code = resp.getCode();
                HttpEntity entity = resp.getEntity();
                String type = entity != null && entity.getContentType() != null
                    ? entity.getContentType().toLowerCase(Locale.ROOT) : "";
                // MJPEG never ends: read nothing more than the headers.
                if (wantImage) {
                    EntityUtils.consumeQuietly(entity);
                }
                if (code == 401) {
                    return new Result(method, false, REJECTED + " at " + shown);
                }
                // A 403 can mean "not this user" or "not served here"; it is not claimed to be
                // a wrong password, but it is not retried either (it may still be a login).
                if (code == 403) {
                    return new Result(method, false, FORBIDDEN + " at " + shown);
                }
                if (code != 200) {
                    return new Result(method, false, "HTTP " + code + " from " + shown);
                }
                boolean right = wantImage ? type.startsWith("image/") : (type.contains("multipart") || type.contains("video"));
                return right
                    ? new Result(method, true, "answered at " + shown)
                    : new Result(method, false, shown + " answered with " + (type.isEmpty() ? "no content type" : type)
                        + ", not " + (wantImage ? "a JPEG" : "an MJPEG stream"));
            });
        } catch (Exception e) {
            return new Result(method, false, describe(e, shown));
        }
    }

    /** How every refused-credentials result starts (ONVIF's CameraAuthException says the same). */
    static final String REJECTED = "the camera rejected the user name or password";

    /** How a result for an HTTP 403 answer starts. */
    static final String FORBIDDEN = "the camera refused (HTTP 403)";

    /** True when a method failed because the camera refused the login (401, ONVIF NotAuthorized, or 403). */
    public static boolean refused(Result r) {
        return Boolean.FALSE.equals(r.ok()) && r.detail() != null
            && (r.detail().startsWith(REJECTED) || r.detail().startsWith(FORBIDDEN));
    }

    /** True when any method failed because the camera refused the login. */
    public static boolean credentialsRejected(List<Result> results) {
        return results.stream().anyMatch(ConnectionTester::refused);
    }

    /** Plain words for the usual failures. */
    static String describe(Throwable e, String where) {
        Throwable t = e;
        for (int i = 0; i < 5 && t != null; i++) {
            if (t instanceof CameraAuthException) {
                return t.getMessage();
            }
            if (t instanceof UnknownHostException) {
                return "unknown host in " + where;
            }
            if (t instanceof ConnectTimeoutException || t instanceof SocketTimeoutException) {
                return "no answer from " + where + " in time (wrong address, or the camera is off or blocked)";
            }
            if (t instanceof java.net.NoRouteToHostException) {
                return "no route to " + where + " (wrong address, or the camera is off or on another network)";
            }
            if (t instanceof HttpHostConnectException || t instanceof ConnectException) {
                return "connection refused by " + where + " (wrong address or port)";
            }
            if (t instanceof SSLException) {
                return "TLS failed at " + where + ": " + t.getMessage()
                    + " (a self-signed camera certificate needs SSL/TLS Validation Mode set to Insecure)";
            }
            t = t.getCause();
        }
        String m = e.getMessage();
        return (m == null ? e.getClass().getSimpleName() : CredentialUtil.redactUserInfo(m)) + " (" + where + ")";
    }
}
