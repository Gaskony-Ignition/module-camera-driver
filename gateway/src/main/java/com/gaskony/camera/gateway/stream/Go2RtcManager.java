package com.gaskony.camera.gateway.stream;

import com.gaskony.camera.gateway.util.CredentialUtil;
import org.apache.hc.client5.http.classic.methods.HttpDelete;
import org.apache.hc.client5.http.classic.methods.HttpGet;
import org.apache.hc.client5.http.classic.methods.HttpPut;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.config.RequestConfig;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.CloseableHttpResponse;
import org.apache.hc.client5.http.impl.classic.HttpClientBuilder;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.core5.http.HttpRequest;
import org.apache.hc.core5.http.io.entity.EntityUtils;
import org.apache.hc.core5.util.Timeout;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Enumeration;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Manages the bundled go2rtc subprocess lifecycle.
 *
 * go2rtc is an MIT-licensed streaming server that converts RTSP streams
 * to browser-compatible formats (MJPEG, WebRTC, HLS).
 *
 * This manager:
 * - Extracts the platform-appropriate binary on first use
 * - Generates a YAML config: API on loopback with Basic auth, RTSP/SRTP off
 * - Launches and monitors the go2rtc process
 * - Provides a REST API wrapper for stream management
 * - Auto-restarts on crash with exponential backoff
 * - Gracefully stops the process on module shutdown
 */
public class Go2RtcManager {

    private static final Logger logger = LoggerFactory.getLogger(Go2RtcManager.class);

    private static final int DEFAULT_PORT = 1984;
    /**
     * Port go2rtc listens on for WebRTC (ICE/DTLS/SRTP over UDP, with a TCP
     * fallback). This is a fixed, separate port from the HTTP API port — go2rtc
     * offers it as the address browsers connect their media transport to after
     * the SDP signaling exchange (proxied by {@code WebRtcHandler}) completes.
     */
    private static final int WEBRTC_PORT = 8555;
    /**
     * Optional operator-supplied file of WebRTC ICE candidate addresses, one
     * "host:port" entry per line ('#' comments and blank lines ignored). Lives
     * alongside go2rtc.yaml (i.e. {@code <dataDir>/camera-driver/go2rtc/}).
     * When absent, candidates are auto-detected from local network interfaces.
     */
    private static final String WEBRTC_CANDIDATES_FILENAME = "webrtc-candidates.txt";
    /** Quick failures in a row after which the back-off stops growing and an error is logged. */
    private static final int MAX_RESTART_ATTEMPTS = 5;
    private static final long BASE_RESTART_DELAY_MS = 2000;
    /**
     * The longest wait between restarts: the base times 2^5 (64 s in production). go2rtc is never
     * given up on: it used to stay down after five quick failures until the module restarted, so
     * one bad minute (a port still held, the host out of memory) left every camera without video.
     */
    static final int MAX_BACKOFF_DOUBLINGS = 5;
    private static final int HTTP_TIMEOUT_MS = 5000;
    /** Lines of go2rtc's output kept for the warning logged when it exits by itself. */
    private static final int OUTPUT_TAIL_LINES = 20;
    /** Lines kept from the start of a Go panic or fatal error (its message and first frames). */
    private static final int PANIC_LINES = 6;
    /** How the Go runtime starts a crash report: a panic, a fatal error, or a fatal signal's dump. */
    private static final java.util.regex.Pattern PANIC_START =
        java.util.regex.Pattern.compile("panic: |fatal error: |SIG[A-Z]+: ");
    /** A credential passed as a URL query parameter, e.g. {@code ?user=admin&password=x}. */
    private static final java.util.regex.Pattern CREDENTIAL_QUERY_PARAM = java.util.regex.Pattern.compile(
        "(?i)([?&](?:user(?:name)?|pass(?:word)?|pwd|token|auth))=[^&\\s\"']*");
    /**
     * A process must stay alive at least this long before it is considered
     * "stable" and the restart counter is reset.  Crashes within this window
     * accumulate, so a fast crash loop backs off (up to MAX_BACKOFF_DOUBLINGS) rather than
     * relaunching every 2 s.
     */
    private static final long STABILITY_THRESHOLD_MS = 60_000;
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();
    /** Basic-auth user for the go2rtc API; go2rtc enforces auth only when a username is set. */
    private static final String API_USERNAME = "camera-driver";

    private final Path dataDir;
    private final int port;

    private Path binaryPath;
    private volatile Process process;
    private volatile Thread monitorThread;
    private volatile Thread logReaderThread;
    private volatile OutputTail processTail;
    private final AtomicInteger activeMonitors = new AtomicInteger(0);
    /** Bumped by each {@link #startProcess}; a monitor of an older one stops. */
    private final AtomicInteger generation = new AtomicInteger(0);
    private volatile long restartBaseDelayMs = BASE_RESTART_DELAY_MS;
    private volatile long stabilityThresholdMs = STABILITY_THRESHOLD_MS;
    private final java.util.ArrayDeque<Long> restartDelays = new java.util.ArrayDeque<>();
    private final AtomicInteger exitsLogged = new AtomicInteger();
    private CloseableHttpClient httpClient;

    private Path ffmpegDir;

    /**
     * Random per-launch password for the go2rtc HTTP API (user {@link #API_USERNAME}).
     * The registered streams carry the cameras' credentialed RTSP URLs, so the API
     * must not answer anyone but this module, local processes included.
     */
    private volatile String apiPassword;

    /**
     * Per-stream bitrate baseline: maps stream name -> (recvBytes, timestampMs).
     * Replaces the previous shared lastPollBytes + lastPollTimeMs fields, which
     * were mutated by every caller of getStreamInfo() / getStreamsByName() and
     * caused wildly inconsistent bitrate readings when multiple callers raced.
     * Each entry is updated only inside getStreamInfo() under a single pass, so
     * the baseline is keyed per stream and is not shared across concurrent calls.
     */
    private static final class BitrateBaseline {
        final long recvBytes;
        final long timestampMs;
        BitrateBaseline(long recvBytes, long timestampMs) {
            this.recvBytes = recvBytes;
            this.timestampMs = timestampMs;
        }
    }
    private final ConcurrentHashMap<String, BitrateBaseline> bitrateBaselines = new ConcurrentHashMap<>();

    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean shuttingDown = new AtomicBoolean(false);
    private final AtomicInteger restartCount = new AtomicInteger(0);
    private volatile long processStartTime;

    // Health check cache (5-second TTL to avoid hammering the go2rtc API)
    private volatile long lastHealthCheckTime = 0;
    private volatile boolean lastHealthCheckResult = false;

    public Go2RtcManager(Path dataDir) {
        this(dataDir, DEFAULT_PORT);
    }

    public Go2RtcManager(Path dataDir, int port) {
        this.dataDir = dataDir;
        this.port = port;
    }

    /**
     * Starts the go2rtc process.
     * Extracts the binary, generates config, and launches the process.
     */
    public synchronized void start() {
        if (running.get()) {
            logger.warn("go2rtc is already running");
            return;
        }

        shuttingDown.set(false);

        // Generate a fresh random API password for this launch so the go2rtc
        // HTTP API requires authentication and cannot be read by other local processes.
        byte[] randomBytes = new byte[24];
        SECURE_RANDOM.nextBytes(randomBytes);
        apiPassword = Base64.getUrlEncoder().withoutPadding().encodeToString(randomBytes);

        // Extract go2rtc binary
        Go2RtcBinaryExtractor extractor = new Go2RtcBinaryExtractor(dataDir);
        binaryPath = extractor.extractIfNeeded();
        if (binaryPath == null) {
            logger.warn("go2rtc binary not available for this platform - streaming will use fallback modes");
            return;
        }

        // Extract bundled ffmpeg binary (required for snapshot extraction and MJPEG transcoding)
        FfmpegBinaryExtractor ffmpegExtractor = new FfmpegBinaryExtractor(dataDir);
        Path ffmpegPath = ffmpegExtractor.extractIfNeeded();
        if (ffmpegPath != null) {
            ffmpegDir = ffmpegPath.getParent();
            logger.info("ffmpeg available at: {}", ffmpegPath);
        } else {
            logger.warn("ffmpeg binary not available - snapshot extraction (frame.jpeg) will not work");
        }

        // Generate config
        Path configPath = generateConfig(extractor.getExtractDir());
        if (configPath == null) {
            logger.error("Failed to generate go2rtc config");
            return;
        }

        // Create HTTP client for API calls.
        // HttpClient 5 moves the connect + socket (data-wait) timeouts onto the
        // connection manager's ConnectionConfig; RequestConfig keeps only the
        // connection-lease wait. All three keep the same HTTP_TIMEOUT_MS duration.
        Timeout httpTimeout = Timeout.ofMilliseconds(HTTP_TIMEOUT_MS);
        RequestConfig requestConfig = RequestConfig.custom()
            .setConnectionRequestTimeout(httpTimeout)
            .setResponseTimeout(httpTimeout)
            .build();
        ConnectionConfig connectionConfig = ConnectionConfig.custom()
            .setConnectTimeout(httpTimeout)
            .setSocketTimeout(httpTimeout)
            .build();
        httpClient = HttpClientBuilder.create()
            .setConnectionManager(PoolingHttpClientConnectionManagerBuilder.create()
                .setDefaultConnectionConfig(connectionConfig)
                .build())
            .setDefaultRequestConfig(requestConfig)
            .build();

        // Launch the process and its one monitor
        startProcess(configPath);
    }

    /**
     * Launches go2rtc and starts the one monitor thread that restarts it. The monitor does every
     * later launch itself, so there is never more than one monitor (review 8: when each launch
     * started its own monitor, every restart added one more, and the next exit of go2rtc started
     * one go2rtc per monitor, all but the last out of {@link #stop()}'s reach).
     * Package-private so a unit test can run it with a stand-in binary.
     */
    synchronized void startProcess(Path configPath) {
        // A monitor left from before a stop() (still waiting for this lock) belongs to an older
        // generation and launches nothing.
        int gen = generation.incrementAndGet();
        if (!launchProcess(configPath, gen)) {
            return;
        }
        Thread monitor = new Thread(() -> monitorProcess(configPath, gen), "go2rtc-monitor");
        monitor.setDaemon(true);
        monitorThread = monitor;
        activeMonitors.incrementAndGet(); // counted from here, so the count is never behind
        monitor.start();
    }

    /**
     * Launches the go2rtc process with the given config. Starts no monitor: the caller is
     * {@link #startProcess} or the monitor itself. Refuses once {@link #stop()} has begun, and
     * starts the process under the manager's lock (which stop() holds) so that a restart cannot
     * start a process stop() never sees.
     *
     * @return true if the process was started
     */
    private boolean launchProcess(Path configPath, int gen) {
        Process proc = spawn(configPath, gen);
        if (proc == null) {
            return false;
        }
        logger.info("go2rtc process started (PID: {}) on port {}", proc.pid(), port);

        // Wait briefly for process to initialize
        try {
            Thread.sleep(1000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }

        if (!proc.isAlive()) {
            // Not logged here: the monitor logs every exit once, with the process's last output.
            running.set(false);
        }
        return true;
    }

    /** Starts the process and its log reader, unless stop() has begun. Null if not started. */
    private synchronized Process spawn(Path configPath, int gen) {
        if (shuttingDown.get() || gen != generation.get()) {
            return null;
        }
        try {
            ProcessBuilder pb = new ProcessBuilder(
                binaryPath.toAbsolutePath().toString(),
                "-config", configPath.toAbsolutePath().toString()
            );
            Path parentDir = binaryPath.getParent();
            if (parentDir != null) {
                pb.directory(parentDir.toFile());
            }
            pb.redirectErrorStream(true);

            // Add bundled ffmpeg to PATH so go2rtc can find it for transcoding
            if (ffmpegDir != null) {
                String currentPath = pb.environment().getOrDefault("PATH", "");
                pb.environment().put("PATH", ffmpegDir.toAbsolutePath() + ":" + currentPath);
                logger.debug("Added ffmpeg to go2rtc PATH: {}", ffmpegDir.toAbsolutePath());
            }

            Process proc = pb.start();
            process = proc;
            running.set(true);
            processStartTime = System.currentTimeMillis();
            // NOTE: restartCount is NOT reset here. It is reset in monitorProcess() only after
            // the process has stayed alive past the stability threshold; resetting on every
            // launch would keep a crash loop relaunching every 2 s instead of backing off.

            // Start log reader thread; it keeps this process's last lines for the exit warning.
            OutputTail tail = new OutputTail(OUTPUT_TAIL_LINES);
            Thread logReader = new Thread(() -> readProcessOutput(proc, tail), "go2rtc-log-reader");
            logReader.setDaemon(true);
            processTail = tail;
            logReaderThread = logReader;
            logReader.start();
            return proc;

        } catch (IOException e) {
            logger.error("Failed to start go2rtc process", e);
            running.set(false);
            return null;
        }
    }

    /**
     * Reads and logs process output, keeping the last lines in {@code tail}.
     */
    private void readProcessOutput(Process proc, OutputTail tail) {
        try (var reader = proc.inputReader(StandardCharsets.UTF_8)) {
            String line;
            while ((line = reader.readLine()) != null) {
                String safe = redactOutputLine(line, apiPassword);
                tail.add(safe);
                logger.debug("[go2rtc] {}", safe);
            }
        } catch (IOException e) {
            if (!shuttingDown.get()) {
                logger.debug("go2rtc log reader stopped: {}", e.getMessage());
            }
        }
    }

    /**
     * Makes one line of go2rtc's output safe to log. go2rtc names a failing source by its URL,
     * which carries the camera's user name and password; a camera URL can also carry them as
     * query parameters. The go2rtc API password is masked in case a line ever echoes it.
     */
    static String redactOutputLine(String line, String secret) {
        String safe = CredentialUtil.redactUserInfoInText(line);
        safe = CREDENTIAL_QUERY_PARAM.matcher(safe).replaceAll("$1=***");
        if (secret != null && !secret.isEmpty()) {
            safe = safe.replace(secret, "***");
        }
        return safe;
    }

    /**
     * The last lines a go2rtc process wrote, plus the first lines of a Go panic, fatal error or
     * fatal-signal dump (the goroutine dump is long, and the message comes before it). go2rtc
     * itself logs at warn, so a process that is simply killed leaves no lines.
     */
    static final class OutputTail {
        private final int max;
        private final java.util.ArrayDeque<String> lines = new java.util.ArrayDeque<>();
        private final List<String> panic = new ArrayList<>();

        OutputTail(int max) {
            this.max = max;
        }

        synchronized void add(String line) {
            if (panic.size() < PANIC_LINES
                && (!panic.isEmpty() || PANIC_START.matcher(line).lookingAt())) {
                panic.add(line);
            }
            if (lines.size() == max) {
                lines.removeFirst();
            }
            lines.addLast(line);
        }

        /** The panic lines (if any, and if not already among the last lines), then the last lines. */
        synchronized List<String> snapshot() {
            List<String> out = new ArrayList<>();
            if (!panic.isEmpty() && !lines.contains(panic.get(0))) {
                out.addAll(panic);
                out.add("...");
            }
            out.addAll(lines);
            return out;
        }
    }

    /**
     * The one monitor: waits for the process, and after an exit other than at shutdown logs the
     * process's last output at WARN and starts it again, with exponential back-off.
     */
    private void monitorProcess(Path configPath, int gen) {
        // The process whose exit was last handled: a launch that failed (the binary gone, a fork
        // refused when the host is out of memory) leaves `process` as it was, and its exit is not
        // logged again nor its age taken for a healthy run (which reset the back-off to 2 s every
        // minute or so, so the delay never reached its cap and the old exit was logged each time).
        Process handled = null;
        try {
            while (!shuttingDown.get() && gen == generation.get()) {
                Process proc = process;
                if (proc == null) {
                    return;
                }
                int exitCode = proc.waitFor();
                running.set(false);

                if (shuttingDown.get()) {
                    logger.info("go2rtc process stopped (shutdown requested)");
                    return;
                }

                if (proc != handled) {
                    handled = proc;
                    logExit(exitCode);
                    // Only a process that lived long enough to count as stable resets the
                    // restart counter, so a fast crash loop backs off instead of relaunching
                    // every 2 s.
                    long uptimeMs = System.currentTimeMillis() - processStartTime;
                    if (uptimeMs >= stabilityThresholdMs) {
                        logger.debug("go2rtc was stable for {}ms — resetting restart counter", uptimeMs);
                        restartCount.set(0);
                    }
                }

                int attempts = restartCount.incrementAndGet();
                long delay = restartBaseDelayMs * (1L << Math.min(attempts - 1, MAX_BACKOFF_DOUBLINGS));
                recordDelay(delay);
                if (attempts == MAX_RESTART_ATTEMPTS + 1) {
                    logger.error("go2rtc has failed {} times in a row; it is still restarted, every {} ms at most",
                        MAX_RESTART_ATTEMPTS, restartBaseDelayMs << MAX_BACKOFF_DOUBLINGS);
                }
                logger.info("Restarting go2rtc in {}ms (attempt {})", delay, attempts);
                Thread.sleep(delay);

                // On success this replaces `process`, which the loop then waits on; on failure
                // the loop finds the same dead process and counts another attempt.
                launchProcess(configPath, gen);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            activeMonitors.decrementAndGet();
        }
    }

    /** Logs an exit other than at shutdown, with the process's last output lines. */
    private void logExit(int exitCode) throws InterruptedException {
        exitsLogged.incrementAndGet();
        Thread reader = logReaderThread;
        if (reader != null) {
            reader.join(2000); // the rest of the output (a panic's dump) is still in the pipe
        }
        OutputTail tail = processTail;
        List<String> last = tail == null ? List.of() : tail.snapshot();
        if (last.isEmpty()) {
            logger.warn("go2rtc process exited unexpectedly with code: {} (no output)", exitCode);
        } else {
            logger.warn("go2rtc process exited unexpectedly with code: {}; its last output:\n{}",
                exitCode, String.join("\n", last));
        }
    }

    /** Number of monitor threads running: 1 while go2rtc is managed, 0 after stop(). For tests. */
    int monitorCount() {
        return activeMonitors.get();
    }

    /** The process now running, for tests. */
    Process currentProcess() {
        return process;
    }

    /** Sets the restart back-off base (2 s in production) and the binary, for tests. */
    synchronized void setForTest(Path binary, long baseDelayMs) {
        this.binaryPath = binary;
        this.restartBaseDelayMs = baseDelayMs;
    }

    /** As above, and the uptime that counts as a healthy run (60 s in production), for tests. */
    synchronized void setForTest(Path binary, long baseDelayMs, long stabilityMs) {
        setForTest(binary, baseDelayMs);
        this.stabilityThresholdMs = stabilityMs;
    }

    /** Exits logged so far (one per process that exited), for tests. */
    int exitsLogged() {
        return exitsLogged.get();
    }

    /** The waits before each restart so far (the latest 100), for tests. */
    List<Long> restartDelays() {
        synchronized (restartDelays) {
            return List.copyOf(restartDelays);
        }
    }

    private void recordDelay(long delay) {
        synchronized (restartDelays) {
            restartDelays.addLast(delay);
            while (restartDelays.size() > 100) {
                restartDelays.removeFirst();
            }
        }
    }

    /**
     * Generates the go2rtc YAML config file.
     */
    private Path generateConfig(Path configDir) {
        Path configPath = configDir.resolve("go2rtc.yaml");
        // Every go2rtc listener is set explicitly. Anything left out falls back to
        // go2rtc's own default, and those defaults listen on ALL interfaces: RTSP on
        // :8554 and SRTP on :8443 would re-serve every camera, credentials already
        // applied, to anyone on the network. The module needs only two listeners:
        //
        //  - api: the HTTP API the gateway proxies (streams, WebRTC signalling,
        //    fMP4, MJPEG, frame.jpeg). Loopback only. go2rtc enables Basic auth
        //    only when a USERNAME is set (a password alone is ignored), and by
        //    default skips auth for loopback callers, so local_auth makes it ask
        //    every caller, including other processes on the gateway host.
        //    allow_paths registers only the endpoints the module calls, so
        //    /api/config, /api/exit, /api/restart and the like do not exist.
        //  - webrtc: the ICE/DTLS-SRTP media port browsers connect to after the
        //    gateway has proxied (and authorised) the SDP exchange. It must face
        //    the network for WebRTC to work; it carries only media for sessions
        //    the gateway negotiated. "candidates" are the addresses go2rtc offers
        //    to browsers. Docker deployments must publish 8555/tcp and 8555/udp
        //    and list the host-reachable IP in webrtc-candidates.txt — see
        //    loadWebRtcCandidatesFromFile().
        //
        // rtsp and srtp are switched off with an empty listen. Nothing in the module
        // reads go2rtc's RTSP output (ffmpeg snapshots are fed by pipe, not RTSP).
        String config = "api:\n" +
            "  listen: \"127.0.0.1:" + port + "\"\n" +
            "  username: \"" + API_USERNAME + "\"\n" +
            "  password: \"" + apiPassword + "\"\n" +
            "  local_auth: true\n" +
            "  allow_paths:\n" +
            "    - \"/api\"\n" +
            "    - \"/api/streams\"\n" +
            "    - \"/api/webrtc\"\n" +
            "    - \"/api/stream.mp4\"\n" +
            "    - \"/api/stream.mjpeg\"\n" +
            "    - \"/api/frame.jpeg\"\n" +
            "rtsp:\n" +
            "  listen: \"\"\n" +
            "srtp:\n" +
            "  listen: \"\"\n" +
            "webrtc:\n" +
            "  listen: \":" + WEBRTC_PORT + "\"\n" +
            buildWebRtcCandidatesYaml(configDir) +
            "log:\n" +
            "  level: \"warn\"\n";

        try {
            Files.createDirectories(configDir);
            // The file holds the API password: owner read/write only, where the file system
            // has POSIX permissions (not on Windows).
            Files.deleteIfExists(configPath);
            try {
                Files.createFile(configPath, java.nio.file.attribute.PosixFilePermissions.asFileAttribute(
                    java.nio.file.attribute.PosixFilePermissions.fromString("rw-------")));
            } catch (UnsupportedOperationException e) {
                Files.createFile(configPath);
            }
            Files.writeString(configPath, config, StandardCharsets.UTF_8);
            logger.debug("go2rtc config written to: {}", configPath);
            return configPath;
        } catch (IOException e) {
            logger.error("Failed to write go2rtc config", e);
            return null;
        }
    }

    /**
     * Builds the YAML "candidates:" and "ice_servers:" lines under the
     * "webrtc:" block.
     *
     * <p>Prefers an operator-supplied {@value #WEBRTC_CANDIDATES_FILENAME} file
     * (one "host:port" entry per line, '#' comments and blank lines ignored)
     * when present, falling back to auto-detecting non-loopback site-local
     * IPv4 addresses from the host's network interfaces.</p>
     *
     * <p>{@code ice_servers: []} is emitted unconditionally, including when no
     * candidates are configured at all — see the inline comment below for why
     * that no-candidates case is exactly the constrained-network deployment
     * most likely to be hurt by the default STUN server's gathering stall.</p>
     *
     * @param configDir directory containing (or to contain) the candidates file,
     *                  same directory as go2rtc.yaml
     * @return a YAML fragment for the "candidates:" and "ice_servers:" keys,
     *         newline-terminated
     */
    private String buildWebRtcCandidatesYaml(Path configDir) {
        List<String> fileCandidates = loadWebRtcCandidatesFromFile(configDir);
        List<String> candidates;
        String source;
        if (fileCandidates != null) {
            candidates = fileCandidates;
            source = WEBRTC_CANDIDATES_FILENAME;
        } else {
            candidates = autoDetectWebRtcCandidates();
            source = "auto-detected non-loopback site-local network interface addresses";
        }

        // Disable go2rtc's default STUN server (stun.l.google.com:19302) unconditionally.
        // This is a LAN-only deployment (candidates are either operator-supplied or
        // auto-detected site-local addresses, or there are none at all) so a STUN-derived
        // server-reflexive candidate adds nothing beyond what "candidates" above already
        // advertises. It does, however, cost real time: go2rtc will not answer an SDP
        // offer until ICE gathering completes, and STUN gathering against an unreachable
        // or slow-to-fail external server can take 5-10s (confirmed empirically against
        // the bundled go2rtc: repeated /api/webrtc calls clustered at ~5.0s and ~10.0s
        // when the STUN round trip stalled, vs ~20-40ms when it was skipped). That
        // regularly exceeds WebRtcHandler's fixed 10s proxy read timeout, so every
        // browser WebRTC attempt was falling back to MSE. See go2rtc
        // internal/webrtc/webrtc.go: webrtc.ice_servers defaults to
        // [{urls: [stun:stun.l.google.com:19302]}]; an empty list disables STUN gathering.
        //
        // Crucially, this must NOT be conditioned on candidates being non-empty: an
        // empty candidate list is the constrained-network case (no operator file, no
        // auto-detected site-local address) most likely to hit a slow/unreachable STUN
        // server in the first place, so leaving the default STUN server enabled there
        // would silently reintroduce the exact 5-10s stall this fix exists to prevent.
        if (candidates.isEmpty()) {
            logger.info("No WebRTC candidates configured (source: {}) - browsers on other "
                + "hosts may fail to establish a WebRTC connection", source);
            return "  candidates: []\n  ice_servers: []\n";
        }

        // Candidate values are bare host:port pairs (no credentials) - safe to log.
        logger.info("WebRTC candidates configured from {}: {}", source, candidates);

        StringBuilder yaml = new StringBuilder("  candidates:\n");
        for (String candidate : candidates) {
            yaml.append("    - \"").append(candidate).append("\"\n");
        }
        yaml.append("  ice_servers: []\n");
        return yaml.toString();
    }

    /**
     * Reads {@value #WEBRTC_CANDIDATES_FILENAME} from the given directory if it
     * exists.
     *
     * @param configDir directory to look for the candidates file in
     * @return the trimmed, non-comment, non-blank lines from the file, or
     *         {@code null} if the file does not exist (signalling the caller to
     *         fall back to auto-detection)
     */
    private List<String> loadWebRtcCandidatesFromFile(Path configDir) {
        Path candidatesFile = configDir.resolve(WEBRTC_CANDIDATES_FILENAME);
        if (!Files.isRegularFile(candidatesFile)) {
            return null;
        }

        List<String> candidates = new ArrayList<>();
        try {
            for (String line : Files.readAllLines(candidatesFile, StandardCharsets.UTF_8)) {
                String trimmed = line.trim();
                if (trimmed.isEmpty() || trimmed.startsWith("#")) {
                    continue;
                }
                candidates.add(trimmed);
            }
        } catch (IOException e) {
            logger.warn("Failed to read WebRTC candidates file {}: {}", candidatesFile, e.getMessage());
        }
        return candidates;
    }

    /**
     * Auto-detects WebRTC candidate addresses from the host's network
     * interfaces: every non-loopback, up interface's site-local IPv4 addresses,
     * paired with {@link #WEBRTC_PORT}.
     *
     * @return detected "host:port" candidates (possibly empty, never null)
     */
    private List<String> autoDetectWebRtcCandidates() {
        List<String> candidates = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces.hasMoreElements()) {
                NetworkInterface iface = interfaces.nextElement();
                if (iface.isLoopback() || !iface.isUp()) {
                    continue;
                }
                Enumeration<InetAddress> addresses = iface.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress addr = addresses.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && addr.isSiteLocalAddress()) {
                        candidates.add(addr.getHostAddress() + ":" + WEBRTC_PORT);
                    }
                }
            }
        } catch (SocketException e) {
            logger.warn("Failed to enumerate network interfaces for WebRTC candidate auto-detection: {}",
                e.getMessage());
        }
        return candidates;
    }

    /**
     * Applies HTTP Basic authentication credentials to the given request using
     * the per-launch API user and password generated in start().
     *
     * <p>Public so that other classes proxying directly to a go2rtc {@code /api/*}
     * endpoint (currently {@code WebRtcHandler}, for WebRTC signaling) can apply
     * the exact same credentials rather than duplicating the password/encoding
     * logic.</p>
     *
     * @param request the outgoing request to add the Authorization header to
     */
    public void applyApiAuth(HttpRequest request) {
        if (apiPassword == null) {
            return;
        }
        String credentials = API_USERNAME + ":" + apiPassword;
        String encoded = Base64.getEncoder().encodeToString(
            credentials.getBytes(StandardCharsets.UTF_8));
        request.setHeader("Authorization", "Basic " + encoded);
    }

    /**
     * Adds an RTSP stream to go2rtc.
     *
     * @param streamName Unique stream name (typically the device name)
     * @param rtspUrl RTSP URL to add
     * @return true if successful
     */
    public boolean addStream(String streamName, String rtspUrl) {
        if (!isAvailable()) {
            logger.warn("Cannot add stream '{}' - go2rtc is not available", streamName);
            return false;
        }

        try {
            String url = String.format("http://127.0.0.1:%d/api/streams?name=%s&src=%s",
                port,
                URLEncoder.encode(streamName, StandardCharsets.UTF_8),
                URLEncoder.encode(rtspUrl, StandardCharsets.UTF_8));

            HttpPut request = new HttpPut(url);
            applyApiAuth(request);
            try (CloseableHttpResponse response = httpClient.execute(request)) {
                int statusCode = response.getCode();
                EntityUtils.consumeQuietly(response.getEntity());
                if (statusCode >= 200 && statusCode < 300) {
                    logger.info("Stream '{}' added to go2rtc", streamName);
                    return true;
                } else {
                    logger.warn("Failed to add stream '{}' to go2rtc: HTTP {}", streamName, statusCode);
                    return false;
                }
            }
        } catch (Exception e) {
            logger.error("Failed to add stream '{}' to go2rtc: {}", streamName, e.getMessage());
            return false;
        }
    }

    /**
     * Removes a stream from go2rtc.
     *
     * @param streamName Stream name to remove
     * @return true if successful
     */
    public boolean removeStream(String streamName) {
        if (!isAvailable()) {
            return false;
        }

        try {
            // go2rtc deletes by `src` (the stream's name). `name=` is answered 200 and deletes
            // nothing, which left every deleted or disabled camera's stream, credentials in
            // its source URL, in go2rtc until the gateway restarted.
            String url = String.format("http://127.0.0.1:%d/api/streams?src=%s",
                port,
                URLEncoder.encode(streamName, StandardCharsets.UTF_8));

            HttpDelete request = new HttpDelete(url);
            applyApiAuth(request);
            try (CloseableHttpResponse response = httpClient.execute(request)) {
                int statusCode = response.getCode();
                EntityUtils.consumeQuietly(response.getEntity());
                if (statusCode >= 200 && statusCode < 300) {
                    logger.info("Stream '{}' removed from go2rtc", streamName);
                    return true;
                } else {
                    logger.debug("Failed to remove stream '{}' from go2rtc: HTTP {}", streamName, statusCode);
                    return false;
                }
            }
        } catch (Exception e) {
            logger.debug("Failed to remove stream '{}' from go2rtc: {}", streamName, e.getMessage());
            return false;
        }
    }

    /**
     * Gets the MJPEG stream URL from go2rtc for the given stream name.
     *
     * @param streamName Stream name
     * @return Full URL to go2rtc's MJPEG endpoint
     */
    public String getStreamMjpegUrl(String streamName) {
        return String.format("http://127.0.0.1:%d/api/stream.mjpeg?src=%s",
            port,
            URLEncoder.encode(streamName, StandardCharsets.UTF_8));
    }

    /**
     * Gets the MP4 (fMP4) stream URL from go2rtc for the given stream name.
     * This endpoint works without ffmpeg, unlike MJPEG which requires transcoding.
     *
     * @param streamName Stream name
     * @return Full URL to go2rtc's MP4 stream endpoint
     */
    public String getStreamMp4Url(String streamName) {
        // Request a VIDEO-ONLY fMP4 (video=h264,h265 selects any video codec and
        // excludes audio). When the browser appends a muxed audio+video fMP4 into a
        // single MSE SourceBuffer, the playable range is the intersection of both
        // tracks; if the AAC audio track buffers unevenly against video, playback
        // advances in chunks and stalls (observed as periodic multi-second
        // freeze-and-jump). Camera monitoring does not need audio, and dropping it
        // removes that entire class of MSE stall while lowering latency/bandwidth.
        return String.format("http://127.0.0.1:%d/api/stream.mp4?src=%s&video=h264,h265",
            port,
            URLEncoder.encode(streamName, StandardCharsets.UTF_8));
    }

    /**
     * Gets the WebRTC signaling URL from go2rtc for the given stream name.
     * A browser's SDP offer is POSTed to this endpoint (Content-Type:
     * application/sdp) and go2rtc responds with its SDP answer — see
     * {@code WebRtcHandler}, which proxies this exchange.
     *
     * @param streamName Stream name
     * @return Full URL to go2rtc's WebRTC signaling endpoint
     */
    public String getWebRtcSignalingUrl(String streamName) {
        return String.format("http://127.0.0.1:%d/api/webrtc?src=%s",
            port,
            URLEncoder.encode(streamName, StandardCharsets.UTF_8));
    }

    /**
     * Gets the snapshot URL (single JPEG frame) from go2rtc.
     * Requires ffmpeg to be available on the system PATH.
     *
     * @param streamName Stream name
     * @return Full URL to go2rtc's frame.jpeg endpoint
     */
    public String getSnapshotUrl(String streamName) {
        return String.format("http://127.0.0.1:%d/api/frame.jpeg?src=%s",
            port,
            URLEncoder.encode(streamName, StandardCharsets.UTF_8));
    }

    /**
     * Fetches a single JPEG frame from go2rtc for the given stream.
     * Uses go2rtc's /api/frame.jpeg endpoint which requires ffmpeg on the system PATH.
     *
     * @param streamName Stream name (must already be registered via addStream)
     * @return JPEG image bytes, or null if unavailable
     */
    public byte[] fetchSnapshot(String streamName) {
        if (!isAvailable()) {
            return null;
        }

        try {
            String url = getSnapshotUrl(streamName);
            HttpGet request = new HttpGet(url);
            applyApiAuth(request);
            try (CloseableHttpResponse response = httpClient.execute(request)) {
                int statusCode = response.getCode();
                if (statusCode == 200 && response.getEntity() != null) {
                    return EntityUtils.toByteArray(response.getEntity());
                } else {
                    EntityUtils.consumeQuietly(response.getEntity());
                    logger.debug("go2rtc frame.jpeg returned HTTP {} for stream: {}", statusCode, streamName);
                    return null;
                }
            }
        } catch (Exception e) {
            logger.debug("Failed to fetch snapshot from go2rtc for stream {}: {}", streamName, e.getMessage());
            return null;
        }
    }

    /**
     * Checks if go2rtc is available (process alive and API responding).
     *
     * @return true if go2rtc is running and responsive
     */
    public boolean isAvailable() {
        if (!running.get() || process == null || !process.isAlive()) {
            return false;
        }

        // Return cached result if within 5-second TTL
        if (System.currentTimeMillis() - lastHealthCheckTime < 5000) {
            return lastHealthCheckResult;
        }

        // Quick health check via API
        try {
            String url = String.format("http://127.0.0.1:%d/api", port);
            HttpGet request = new HttpGet(url);
            applyApiAuth(request);
            try (CloseableHttpResponse response = httpClient.execute(request)) {
                EntityUtils.consumeQuietly(response.getEntity());
                boolean result = response.getCode() < 500;
                lastHealthCheckResult = result;
                lastHealthCheckTime = System.currentTimeMillis();
                return result;
            }
        } catch (Exception e) {
            logger.debug("go2rtc health check failed: {}", e.getMessage());
            lastHealthCheckResult = false;
            lastHealthCheckTime = System.currentTimeMillis();
            return false;
        }
    }

    /**
     * Gets the port go2rtc is listening on.
     */
    public int getPort() {
        return port;
    }

    /**
     * Returns diagnostic info about the go2rtc process.
     */
    public JSONObject getProcessInfo() {
        JSONObject info = new JSONObject();
        try {
            boolean alive = process != null && process.isAlive();
            info.put("alive", alive);
            info.put("port", port);
            info.put("restartCount", restartCount.get());

            if (alive) {
                info.put("pid", process.pid());
                info.put("uptimeMs", System.currentTimeMillis() - processStartTime);

                // On Linux, read /proc/{pid}/status for memory info
                try {
                    Path statusPath = Path.of("/proc/" + process.pid() + "/status");
                    if (Files.exists(statusPath)) {
                        for (String line : Files.readAllLines(statusPath, StandardCharsets.UTF_8)) {
                            if (line.startsWith("VmRSS:")) {
                                String val = line.substring(6).trim().replaceAll("[^0-9]", "");
                                info.put("vmRssKb", Long.parseLong(val));
                                break;
                            }
                        }
                    }
                } catch (IOException e) {
                    logger.debug("Could not read process memory info: {}", e.getMessage());
                }
            } else {
                info.put("pid", JSONObject.NULL);
                info.put("uptimeMs", 0);
            }
        } catch (JSONException e) {
            logger.debug("Error building process info JSON: {}", e.getMessage());
        }
        return info;
    }

    /**
     * Returns stream statistics from the go2rtc API.
     */
    public JSONObject getStreamInfo() {
        JSONObject info = new JSONObject();
        try {
            info.put("registeredStreams", 0);
            info.put("activeProducers", 0);
            info.put("activeConsumers", 0);
        } catch (JSONException e) {
            return info;
        }

        if (!isAvailable()) {
            return info;
        }

        try {
            String url = String.format("http://127.0.0.1:%d/api/streams", port);
            HttpGet request = new HttpGet(url);
            applyApiAuth(request);
            try (CloseableHttpResponse response = httpClient.execute(request)) {
                int statusCode = response.getCode();
                if (statusCode == 200 && response.getEntity() != null) {
                    String body = EntityUtils.toString(response.getEntity(), StandardCharsets.UTF_8);
                    JSONObject streams = new JSONObject(body);

                    int registered = 0;
                    int producers = 0;
                    int consumers = 0;
                    JSONArray streamDetails = new JSONArray();

                    long now = System.currentTimeMillis();

                    java.util.Iterator<String> keys = streams.keys();
                    while (keys.hasNext()) {
                        String name = keys.next();
                        registered++;
                        Object val = streams.get(name);
                        JSONObject detail = new JSONObject();
                        detail.put("name", name);

                        if (val instanceof JSONObject) {
                            JSONObject streamObj = (JSONObject) val;

                            // --- Producers ---
                            int pCount = 0;
                            Object producerState = JSONObject.NULL;
                            JSONArray producerTracks = new JSONArray();
                            long producerRecvBytes = 0;

                            if (streamObj.has("producers")) {
                                Object p = streamObj.get("producers");
                                if (p instanceof JSONArray) {
                                    JSONArray pArr = (JSONArray) p;
                                    pCount = pArr.length();
                                    if (pCount > 0) {
                                        Object firstP = pArr.get(0);
                                        if (firstP instanceof JSONObject) {
                                            JSONObject fp = (JSONObject) firstP;
                                            if (fp.has("state")) {
                                                producerState = fp.get("state");
                                            }
                                            if (fp.has("tracks")) {
                                                Object t = fp.get("tracks");
                                                if (t instanceof JSONArray) {
                                                    producerTracks = (JSONArray) t;
                                                }
                                            }
                                            if (fp.has("recv")) {
                                                producerRecvBytes = fp.getLong("recv");
                                            }
                                        }
                                    }
                                }
                            }
                            producers += pCount;
                            detail.put("producers", pCount);
                            detail.put("producerState", producerState);
                            detail.put("producerTracks", producerTracks);
                            detail.put("producerRecvBytes", producerRecvBytes);

                            // --- Consumers ---
                            int cCount = 0;
                            long consumerSendBytes = 0;

                            if (streamObj.has("consumers")) {
                                Object c = streamObj.get("consumers");
                                if (c instanceof JSONArray) {
                                    JSONArray cArr = (JSONArray) c;
                                    cCount = cArr.length();
                                    for (int i = 0; i < cCount; i++) {
                                        Object ci = cArr.get(i);
                                        if (ci instanceof JSONObject) {
                                            JSONObject co = (JSONObject) ci;
                                            if (co.has("send")) {
                                                consumerSendBytes += co.getLong("send");
                                            }
                                        }
                                    }
                                }
                            }
                            consumers += cCount;
                            detail.put("consumers", cCount);
                            detail.put("consumerSendBytes", consumerSendBytes);

                            // --- Bitrate (per-stream delta, caller-independent) ---
                            // bitrateBaselines stores the previous (recvBytes, timestamp) per
                            // stream name so that concurrent callers each see a consistent value
                            // without corrupting each other's baseline.  The baseline is updated
                            // atomically here; a second simultaneous call will compute delta=0
                            // (same recvBytes) rather than a wildly wrong number.
                            long bitrateKbps = 0;
                            BitrateBaseline prev = bitrateBaselines.get(name);
                            if (prev != null) {
                                long timeDeltaMs = now - prev.timestampMs;
                                long byteDelta = producerRecvBytes - prev.recvBytes;
                                if (timeDeltaMs > 0 && byteDelta > 0) {
                                    bitrateKbps = (byteDelta * 8) / timeDeltaMs;
                                }
                            }
                            bitrateBaselines.put(name, new BitrateBaseline(producerRecvBytes, now));
                            detail.put("bitrateKbps", bitrateKbps);

                            // --- Deduplication ---
                            detail.put("deduplication", cCount > 1);
                        }
                        streamDetails.put(detail);
                    }

                    info.put("registeredStreams", registered);
                    info.put("activeProducers", producers);
                    info.put("activeConsumers", consumers);
                    info.put("streams", streamDetails);
                } else {
                    EntityUtils.consumeQuietly(response.getEntity());
                }
            }
        } catch (Exception e) {
            logger.debug("Could not fetch go2rtc stream info: {}", e.getMessage());
        }

        return info;
    }

    /**
     * Returns go2rtc stream statistics indexed by stream name, for per-camera metrics lookup.
     * Delegates to getStreamInfo() and re-indexes the streams array by name.
     */
    public java.util.Map<String, JSONObject> getStreamsByName() {
        java.util.Map<String, JSONObject> result = new java.util.HashMap<>();
        JSONObject info = getStreamInfo();
        if (!info.has("streams")) {
            return result;
        }
        Object streamsObj = info.opt("streams");
        if (!(streamsObj instanceof org.json.JSONArray)) {
            return result;
        }
        org.json.JSONArray streams = (org.json.JSONArray) streamsObj;
        for (int i = 0; i < streams.length(); i++) {
            Object item = streams.opt(i);
            if (item instanceof JSONObject) {
                JSONObject s = (JSONObject) item;
                String name = s.optString("name", null);
                if (name != null) {
                    result.put(name, s);
                }
            }
        }
        return result;
    }

    /**
     * Removes every go2rtc stream whose name is not in {@code keep}. The list of streams is read
     * before {@code keep} is asked for, so a device that registered and then added its stream
     * meanwhile is in {@code keep}; one that has gone is removed. Returns the names removed.
     */
    public java.util.List<String> removeStreamsExcept(java.util.function.Supplier<java.util.Set<String>> keep) {
        java.util.List<String> removed = new java.util.ArrayList<>();
        if (!isAvailable()) {
            return removed;
        }
        java.util.Set<String> present = getStreamsByName().keySet();
        java.util.Set<String> wanted = keep.get();
        for (String name : present) {
            if (!wanted.contains(name) && removeStream(name)) {
                removed.add(name);
            }
        }
        return removed;
    }

    /**
     * Gracefully stops the go2rtc process.
     */
    public synchronized void stop() {
        shuttingDown.set(true);
        running.set(false);

        // launchProcess() holds this lock and refuses once shuttingDown is set, so no restart can
        // start a process after this point. The one monitor is told to stop as well.
        Thread monitor = monitorThread;
        if (monitor != null) {
            monitor.interrupt();
        }

        if (process != null && process.isAlive()) {
            logger.info("Stopping go2rtc process...");
            process.destroy();
            try {
                if (!process.waitFor(5, TimeUnit.SECONDS)) {
                    logger.warn("go2rtc did not stop gracefully, force killing");
                    process.destroyForcibly();
                    process.waitFor(3, TimeUnit.SECONDS);
                }
            } catch (InterruptedException e) {
                process.destroyForcibly();
                Thread.currentThread().interrupt();
            }
            logger.info("go2rtc process stopped");
        }
        if (monitor != null) {
            try {
                monitor.join(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }

        if (httpClient != null) {
            try {
                httpClient.close();
            } catch (IOException e) {
                logger.debug("Error closing go2rtc HTTP client: {}", e.getMessage());
            }
        }
    }
}
