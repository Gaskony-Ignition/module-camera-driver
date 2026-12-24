package com.gaskony.camera.gateway.stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Comparator;
import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The go2rtc restart path, with a shell script standing in for go2rtc (review 8, item A: each
 * restart used to add one more monitor thread, so the second exit started two processes).
 */
class Go2RtcMonitorTest {

    /** The stand-in's sleep argument, which marks its processes among the JVM's children. */
    private static final String MARK = "31415";

    private Path dir;
    private Go2RtcManager manager;

    @BeforeEach
    void setUp() throws IOException {
        dir = Files.createTempDirectory("go2rtc-monitor-test-");
        Path bin = dir.resolve("go2rtc");
        Files.writeString(bin, "#!/bin/sh\necho \"fake go2rtc started\"\nexec sleep " + MARK + "\n");
        Files.setPosixFilePermissions(bin, PosixFilePermissions.fromString("rwx------"));
        manager = new Go2RtcManager(dir);
        manager.setForTest(bin, 50);
    }

    @AfterEach
    void tearDown() throws IOException {
        fakes().forEach(ProcessHandle::destroyForcibly);
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).map(Path::toFile).forEach(java.io.File::delete);
        }
    }

    /** The stand-in's processes still alive. */
    private static List<ProcessHandle> fakes() {
        return ProcessHandle.current().children()
            .filter(ProcessHandle::isAlive)
            .filter(p -> p.info().commandLine().map(c -> c.contains("sleep " + MARK)).orElse(false))
            .toList();
    }

    private static void waitFor(BooleanSupplier what, long ms) throws InterruptedException {
        long end = System.currentTimeMillis() + ms;
        while (!what.getAsBoolean() && System.currentTimeMillis() < end) {
            Thread.sleep(50);
        }
    }

    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void killedTwice_oneMonitorAndOneProcess_andStopLeavesNone() throws Exception {
        manager.startProcess(dir.resolve("go2rtc.yaml"));
        assertThat(manager.monitorCount()).isEqualTo(1);
        assertThat(fakes()).hasSize(1);

        for (int kill = 1; kill <= 2; kill++) {
            Process before = manager.currentProcess();
            before.destroyForcibly().waitFor();
            waitFor(() -> manager.currentProcess() != before && manager.currentProcess().isAlive(), 10_000);
            assertThat(manager.currentProcess()).as("restarted after kill %d", kill).isNotSameAs(before);
            // Back-off here is 50 ms, 100 ms, 200 ms (+1 s settle per launch): any extra monitor
            // has relaunched well within this.
            Thread.sleep(2500);
            assertThat(manager.monitorCount()).as("monitors after kill %d", kill).isEqualTo(1);
            assertThat(fakes()).as("processes after kill %d", kill).hasSize(1);
        }

        manager.stop();
        waitFor(() -> manager.monitorCount() == 0, 5000);
        assertThat(manager.monitorCount()).as("monitors after stop").isZero();
        Thread.sleep(1500); // a monitor that slipped past stop() would relaunch in this time
        assertThat(fakes()).as("processes after stop").isEmpty();
    }

    @Test
    void outputTail_keepsTheLastLines_andAPanicsMessage() {
        Go2RtcManager.OutputTail tail = new Go2RtcManager.OutputTail(20);
        tail.add("12:00:00 INF go2rtc started");
        tail.add("panic: runtime error: invalid memory address or nil pointer dereference");
        tail.add("[signal SIGSEGV: segmentation violation]");
        for (int i = 0; i < 40; i++) {
            tail.add("goroutine frame " + i);
        }
        List<String> got = tail.snapshot();
        assertThat(got.get(0)).startsWith("panic: runtime error");
        assertThat(got).contains("...", "goroutine frame 39").doesNotContain("goroutine frame 19");
        assertThat(got.subList(got.indexOf("...") + 1, got.size())).hasSize(20);
    }

    @Test
    void outputTail_keepsTheHeadOfAFatalSignalDump() {
        Go2RtcManager.OutputTail tail = new Go2RtcManager.OutputTail(3);
        tail.add("SIGQUIT: quit");
        tail.add("PC=0x47a5e1 m=0 sigcode=0");
        for (int i = 0; i < 10; i++) {
            tail.add("goroutine frame " + i);
        }
        assertThat(tail.snapshot()).startsWith("SIGQUIT: quit", "PC=0x47a5e1 m=0 sigcode=0")
            .endsWith("goroutine frame 9");
    }

    @Test
    void outputLine_carriesNoCredentials() {
        String line = "ERR [rtsp] url=rtsp://admin:p%40ss@10.0.0.5:554/s1 "
            + "src=http://10.0.0.6/cgi?user=admin&password=hunter2&x=1 auth=APIPASS";
        String safe = Go2RtcManager.redactOutputLine(line, "APIPASS");
        assertThat(safe).doesNotContain("p%40ss", "hunter2", "APIPASS", "admin:")
            .contains("rtsp://10.0.0.5:554/s1", "x=1");
    }
}
