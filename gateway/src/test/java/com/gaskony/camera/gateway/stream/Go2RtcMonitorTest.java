package com.gaskony.camera.gateway.stream;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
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

    /**
     * go2rtc that fails seven times in a row (more than the five quick failures after which the
     * module used to give up for good, leaving every camera without video until the module
     * restarted) and then stays up: it is restarted each time, and runs.
     */
    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void failingManyTimesInARow_isStillRestarted_untilItRuns() throws Exception {
        Path count = dir.resolve("launches");
        Path bin = dir.resolve("go2rtc-flaky");
        Files.writeString(bin, "#!/bin/sh\nn=$(cat " + count + " 2>/dev/null || echo 0); n=$((n+1)); echo $n > " + count + "\n"
            + "if [ $n -le 7 ]; then echo \"fake go2rtc failing ($n)\"; exit 1; fi\nexec sleep " + MARK + "\n");
        Files.setPosixFilePermissions(bin, PosixFilePermissions.fromString("rwx------"));
        manager.setForTest(bin, 20);
        manager.startProcess(dir.resolve("go2rtc.yaml"));
        // Seven failures: back-off 20 ms doubling, capped at 640 ms, and 1 s settle per launch.
        waitFor(() -> !fakes().isEmpty(), 30_000);
        assertThat(Files.readString(count).trim()).isEqualTo("8");
        assertThat(fakes()).as("go2rtc running after seven failures in a row").hasSize(1);
        assertThat(manager.monitorCount()).isEqualTo(1);
        manager.stop();
    }

    /**
     * The one ERROR for a crash loop comes when the sixth failure in a row is handled, not at the
     * fifth, and is not repeated for the seventh and eighth. Read from stderr, where the test
     * binding (slf4j-simple) writes the manager's log.
     */
    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void crashLoop_logsOneError_atTheSixthFailureInARow() throws Exception {
        manager.setForTest(standIn("fail", "fail", "fail", "fail", "fail", "fail", "fail", "fail", "run"), 10);
        PrintStream stderr = System.err;
        ByteArrayOutputStream log = new ByteArrayOutputStream();
        System.setErr(new PrintStream(log, true, StandardCharsets.UTF_8));
        try {
            manager.startProcess(dir.resolve("go2rtc.yaml"));
            waitFor(() -> !fakes().isEmpty(), 30_000);
            assertThat(fakes()).hasSize(1);
            manager.stop();
        } finally {
            System.setErr(stderr);
            stderr.print(log.toString(StandardCharsets.UTF_8));
        }
        List<String> exitsAndErrors = log.toString(StandardCharsets.UTF_8).lines()
            .filter(l -> l.contains("Go2RtcManager - "))
            .filter(l -> l.contains("go2rtc process exited unexpectedly") || l.contains(" ERROR "))
            .map(l -> l.contains(" ERROR ") ? "error" : "exit")
            .toList();
        assertThat(exitsAndErrors).containsExactly(
            "exit", "exit", "exit", "exit", "exit", "exit", "error", "exit", "exit");
        assertThat(log.toString(StandardCharsets.UTF_8)).contains("go2rtc has failed 6 times in a row;");
    }

    /**
     * A stand-in go2rtc: launch n (counted in a file) runs the n-th entry of {@code plan}: "fail"
     * exits at once, a number of seconds lives that long and then exits, "run" stays up.
     */
    private Path standIn(String... plan) throws IOException {
        Path count = dir.resolve("launches");
        StringBuilder sh = new StringBuilder("#!/bin/sh\nn=$(cat " + count + " 2>/dev/null || echo 0); n=$((n+1)); echo $n > " + count + "\n");
        for (int i = 0; i < plan.length; i++) {
            String step = plan[i];
            String act = "fail".equals(step) ? "exit 1" : "run".equals(step) ? "exec sleep " + MARK : "sleep " + step + "; exit 1";
            sh.append("if [ $n -eq ").append(i + 1).append(" ]; then ").append(act).append("; fi\n");
        }
        sh.append("exec sleep ").append(MARK).append('\n');
        Path bin = dir.resolve("go2rtc-plan");
        Files.writeString(bin, sh.toString());
        Files.setPosixFilePermissions(bin, PosixFilePermissions.fromString("rwx------"));
        return bin;
    }

    /** The back-off doubles from its base and stops at 2^5 times the base (64 s in production). */
    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void backOff_doublesAndIsCappedAt32TimesTheBase() throws Exception {
        manager.setForTest(standIn("fail", "fail", "fail", "fail", "fail", "fail", "fail", "fail", "run"), 10);
        manager.startProcess(dir.resolve("go2rtc.yaml"));
        waitFor(() -> !fakes().isEmpty(), 30_000);
        assertThat(fakes()).hasSize(1);
        assertThat(manager.restartDelays()).containsExactly(10L, 20L, 40L, 80L, 160L, 320L, 320L, 320L);
        manager.stop();
    }

    /**
     * A run that lived past the stability threshold sets the back-off back to its base: after two
     * quick failures (10, 20 ms), a 3 s run that then fails waits 10 ms again, not 40.
     */
    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void backOff_isResetByARunThatLivedPastTheThreshold() throws Exception {
        // 2.5 s: a quick failure is seen about 1 s after its launch (the launch waits 1 s to settle).
        manager.setForTest(standIn("fail", "fail", "3", "fail", "run"), 10, 2_500);
        manager.startProcess(dir.resolve("go2rtc.yaml"));
        waitFor(() -> !fakes().isEmpty(), 30_000);
        assertThat(fakes()).hasSize(1);
        assertThat(manager.restartDelays()).containsExactly(10L, 20L, 10L, 20L);
        manager.stop();
    }

    /**
     * A launch that fails (the binary gone; a fork refused when the host is out of memory) leaves
     * the last process in place: its exit is logged once, and its age does not count as a healthy
     * run, so the back-off grows to its cap and stays there. It used to reset to the base about a
     * minute after the last start, logging the old exit again each time.
     */
    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void failedLaunches_keepBackingOffToTheCap_andTheExitIsLoggedOnce() throws Exception {
        Path bin = dir.resolve("go2rtc-gone");
        Files.writeString(bin, "#!/bin/sh\nrm -f \"$0\"\nexit 1\n");
        Files.setPosixFilePermissions(bin, PosixFilePermissions.fromString("rwx------"));
        manager.setForTest(bin, 10, 2_500);
        manager.startProcess(dir.resolve("go2rtc.yaml"));
        // Past the 2.5 s threshold counted from the one launch that ran.
        Thread.sleep(5_000);
        manager.stop();
        List<Long> delays = manager.restartDelays();
        assertThat(delays).hasSizeGreaterThan(8);
        for (int i = 1; i < delays.size(); i++) {
            assertThat(delays.get(i)).as("wait %d of %s", i, delays).isGreaterThanOrEqualTo(delays.get(i - 1));
        }
        assertThat(delays.get(delays.size() - 1)).isEqualTo(320L);
        assertThat(manager.exitsLogged()).isEqualTo(1);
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
