package com.gaskony.camera.gateway.device;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The status a device shows after a check, when a method refused the login (GAS-478 review 7):
 * a working method keeps it Running, but the status says which method is no longer checked;
 * and a 403 is reported as a 403, not as a wrong password.
 */
class RecheckStatusTest {

    private static final ConnectionTester.Result ONVIF_OK = new ConnectionTester.Result("ONVIF", true, "answered at h:80");
    private static final ConnectionTester.Result ONVIF_SILENT = new ConnectionTester.Result("ONVIF", false,
        "no answer from h:80 in time (wrong address, or the camera is off or blocked)");
    private static final ConnectionTester.Result SNAP_401 = new ConnectionTester.Result("Snapshot", false,
        ConnectionTester.REJECTED + " at http://h/s.jpg");
    private static final ConnectionTester.Result SNAP_403 = new ConnectionTester.Result("Snapshot", false,
        ConnectionTester.FORBIDDEN + " at http://h/s.jpg");
    private static final ConnectionTester.Result ONVIF_401 = new ConnectionTester.Result("ONVIF", false,
        ConnectionTester.REJECTED + " (ONVIF)");

    @Test
    void workingAndNothingRefusedIsPlainRunning() {
        assertThat(CameraDevice.statusFor(List.of(ONVIF_OK))).isEqualTo("Running");
    }

    @Test
    void workingWithARefusedMethodSaysWhichIsNotChecked() {
        String s = CameraDevice.statusFor(List.of(ONVIF_OK, SNAP_401));
        assertThat(s).startsWith("Running, but: Snapshot: " + ConnectionTester.REJECTED)
            .endsWith("; Snapshot not checked again until the device is saved");
    }

    @Test
    void silentWithARefusedMethodIsErrorAndStillNamesIt() {
        String s = CameraDevice.statusFor(List.of(ONVIF_SILENT, SNAP_401));
        assertThat(s).startsWith("Error: ONVIF: no answer").contains("Snapshot: " + ConnectionTester.REJECTED)
            .endsWith("; Snapshot not checked again until the device is saved");
    }

    @Test
    void everythingRefusedSaysNothingIsChecked() {
        assertThat(CameraDevice.statusFor(List.of(ONVIF_401)))
            .isEqualTo("Error: ONVIF: " + ConnectionTester.REJECTED + " (ONVIF); not checked again until the device is saved");
    }

    @Test
    void a403IsRefusedButNotCalledAWrongPassword() {
        assertThat(ConnectionTester.refused(SNAP_403)).isTrue();
        assertThat(CameraDevice.statusFor(List.of(ONVIF_OK, SNAP_403)))
            .contains("refused (HTTP 403)").doesNotContain("user name or password");
    }

    @Test
    void skippedMethodsAreNotTried() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        int[] hits = {0};
        server.createContext("/", ex -> {
            hits[0]++;
            ex.sendResponseHeaders(ex.getRequestURI().getPath().contains("403") ? 403 : 401, -1);
            ex.close();
        });
        server.start();
        try {
            String base = "http://127.0.0.1:" + server.getAddress().getPort();
            CameraConfig cfg = new CameraConfig(new CameraConfig.General(true),
                new CameraConfig.Connection("127.0.0.1", 80, "u", null, 2),
                new CameraConfig.Streams(false, true, true, false),
                new CameraConfig.Advanced(null, null, null, false, CameraConfig.SslValidationMode.STRICT, 5));
            List<ConnectionTester.Result> r = ConnectionTester.run(cfg, "pw", "Cam", base + "/s403.jpg", base + "/m.mjpg",
                null, null, false, Set.of("127.0.0.1"), Set.of("MJPEG"));
            assertThat(r).hasSize(1);
            assertThat(r.get(0).method()).isEqualTo("Snapshot");
            assertThat(r.get(0).detail()).startsWith(ConnectionTester.FORBIDDEN);
            assertThat(hits[0]).isGreaterThanOrEqualTo(1);
            int before = hits[0];
            ConnectionTester.run(cfg, "pw", "Cam", base + "/s403.jpg", base + "/m.mjpg",
                null, null, false, Set.of("127.0.0.1"), Set.of("MJPEG", "Snapshot"));
            assertThat(hits[0]).isEqualTo(before);
        } finally {
            server.stop(0);
        }
    }
}
