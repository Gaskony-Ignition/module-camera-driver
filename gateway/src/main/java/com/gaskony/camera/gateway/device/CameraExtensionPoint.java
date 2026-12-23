package com.gaskony.camera.gateway.device;

import com.inductiveautomation.ignition.gateway.config.ValidationErrors.Builder;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.SchemaUtil;
import com.inductiveautomation.ignition.gateway.opcua.server.api.Device;
import com.inductiveautomation.ignition.gateway.opcua.server.api.DeviceContext;
import com.inductiveautomation.ignition.gateway.opcua.server.api.DeviceExtensionPoint;
import com.inductiveautomation.ignition.gateway.opcua.server.api.DeviceProfileConfig;
import com.inductiveautomation.ignition.gateway.web.nav.ExtensionPointResourceForm;
import com.inductiveautomation.ignition.gateway.web.nav.WebUiComponent;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import com.gaskony.camera.gateway.util.ValidationUtil;

import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Unified extension point for the Camera device type.
 * Replaces both ONVIFDeviceExtensionPoint and GenericCameraExtensionPoint.
 * Registers a single "Camera" entry in the device connection dropdown.
 */
public class CameraExtensionPoint extends DeviceExtensionPoint<CameraConfig> {

    public static final String TYPE_ID = "com.gaskony.camera.Camera";

    private static final DeviceRegistry<CameraDevice> REGISTRY = new DeviceRegistry<>();

    /**
     * Bounded executor used by {@link CameraDevice} to perform RTSP / HTTP /
     * ONVIF probing on a background thread.
     *
     * Per /modules/.review/FINAL_REVIEW.md §5 P2 (P2-CD-2) and
     * {@code reports/xc-performance.md}: the previous build executed the
     * synchronous probe ladder (~22 paths × 3 s) inline on the device-startup
     * thread. With N cameras + any unreachable host, OPC-UA device readiness
     * was delayed by tens of seconds (worst case ~90 s per camera).
     *
     * Each device now submits its probe work here; {@code onStartup} returns
     * immediately with status {@code DISCOVERING}, then transitions to
     * {@code RUNNING} when the probe task finishes. Threads are named
     * {@code camera-probe-N} so they're identifiable in jstack output.
     *
     * The pool is bounded to 4 threads so that a Gateway with many unreachable
     * cameras can't spawn one probe-thread per camera.
     */
    private static final ExecutorService PROBE_EXECUTOR = Executors.newFixedThreadPool(4, new ThreadFactory() {
        private final AtomicInteger counter = new AtomicInteger(0);

        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "camera-probe-" + counter.incrementAndGet());
            t.setDaemon(true);
            return t;
        }
    });

    /**
     * The every-30-s connection rechecks of running devices, and go2rtc stream clean-up. Kept off
     * {@link #PROBE_EXECUTOR} so that, however many cameras are rechecking, a device being added
     * or saved never waits behind them to start. Bounded to 2 threads: a recheck waits at most
     * one Connection Timeout per method, so slow cameras only delay other rechecks.
     */
    private static final ExecutorService RECHECK_EXECUTOR = Executors.newFixedThreadPool(2, new ThreadFactory() {
        private final AtomicInteger counter = new AtomicInteger(0);

        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "camera-recheck-" + counter.incrementAndGet());
            t.setDaemon(true);
            return t;
        }
    });

    private volatile Go2RtcManager go2RtcManager;

    public CameraExtensionPoint() {
        super(
            TYPE_ID,
            "Camera.Meta.DisplayName",
            "Camera.Meta.Description",
            CameraConfig.class
        );
    }

    public void setGo2RtcManager(Go2RtcManager go2RtcManager) {
        this.go2RtcManager = go2RtcManager;
    }

    @Override
    protected Device createDevice(
        DeviceContext context,
        DeviceProfileConfig profileConfig,
        CameraConfig deviceConfig) {

        return new CameraDevice(context, deviceConfig, go2RtcManager);
    }

    @Override
    public Optional<WebUiComponent> getWebUiComponent(ComponentType type) {
        return Optional.of(cameraResourceForm(TYPE_ID));
    }

    /**
     * Builds the device-connection editor form for the given extension-point
     * type ID.
     *
     * <p>One source for the add and edit forms, so they cannot drift apart.</p>
     */
    static WebUiComponent cameraResourceForm(String typeId) {
        return new ExtensionPointResourceForm(
            DeviceExtensionPoint.DEVICE_RESOURCE_TYPE,
            "Device Connection",
            typeId,
            SchemaUtil.fromType(DeviceProfileConfig.class),
            SchemaUtil.fromType(CameraConfig.class),
            Set.of()
        );
    }

    @Override
    protected void validate(CameraConfig config, Builder errors) {
        applyValidation(config, errors);
    }

    /**
     * Validation of a Camera device profile.
     */
    static void applyValidation(CameraConfig config, Builder errors) {
        // Validate IP address (required)
        String ipAddress = config.connection().ipAddress();
        if (ipAddress == null || ipAddress.trim().isEmpty()) {
            errors.check(false, "IP address is required");
        } else if (!ValidationUtil.isValidIpOrHost(ipAddress.trim())) {
            errors.check(false, "Invalid IP address or hostname: " + ipAddress);
        }

        // Validate port
        int port = config.connection().port();
        if (port < 1 || port > 65535) {
            errors.check(false, "Port must be between 1 and 65535");
        }

        // Validate timeout
        if (config.connection().timeout() < 1) {
            errors.check(false, "Connection timeout must be at least 1 second");
        }

        // Validate poll interval (0 = disabled, otherwise >= 1)
        if (config.advanced().pollInterval() < 0) {
            errors.check(false, "Poll interval must be 0 (disabled) or at least 1 second");
        }

        // Validate optional URL overrides
        String rtspUrl = config.advanced().rtspUrl();
        if (rtspUrl != null && !rtspUrl.trim().isEmpty() && !ValidationUtil.isValidRtspUrl(rtspUrl)) {
            errors.check(false, "Invalid RTSP URL format. Must start with rtsp:// or rtsps://");
        }
        String snapshotUrl = config.advanced().snapshotUrl();
        if (snapshotUrl != null && !snapshotUrl.trim().isEmpty() && !ValidationUtil.isValidUrl(snapshotUrl)) {
            errors.check(false, "Invalid Snapshot URL format. Must start with http:// or https://");
        }
        String mjpegUrl = config.advanced().mjpegUrl();
        if (mjpegUrl != null && !mjpegUrl.trim().isEmpty() && !ValidationUtil.isValidUrl(mjpegUrl)) {
            errors.check(false, "Invalid MJPEG URL format. Must start with http:// or https://");
        }
    }

    public static void registerDevice(String name, CameraDevice device) {
        REGISTRY.register(name, device);
    }

    public static void unregisterDevice(String name) {
        REGISTRY.unregister(name);
    }

    public CameraDevice getDevice(String name) {
        return REGISTRY.get(name);
    }

    public static Map<String, CameraDevice> getAllDevices() {
        return REGISTRY.getAll();
    }

    /**
     * Shared bounded executor for camera startup probes.
     * See {@link #PROBE_EXECUTOR} javadoc for rationale (P2-CD-2).
     */
    public static ExecutorService getProbeExecutor() {
        return PROBE_EXECUTOR;
    }

    /** The executor for rechecks of running devices (see {@link #RECHECK_EXECUTOR}). */
    public static ExecutorService getRecheckExecutor() {
        return RECHECK_EXECUTOR;
    }

    /**
     * Removes go2rtc streams that belong to no running Camera device (a device deleted while it
     * was disabled gets no shutdown of its own). Runs on the recheck executor.
     */
    public static void reconcileGo2RtcStreams(Go2RtcManager manager) {
        if (manager == null) {
            return;
        }
        RECHECK_EXECUTOR.execute(() -> {
            try {
                java.util.List<String> removed = manager.removeStreamsExcept(() -> REGISTRY.getAll().keySet());
                if (!removed.isEmpty()) {
                    org.slf4j.LoggerFactory.getLogger(CameraExtensionPoint.class)
                        .info("Removed go2rtc streams of cameras that no longer run: {}", removed);
                }
            } catch (Exception e) {
                org.slf4j.LoggerFactory.getLogger(CameraExtensionPoint.class)
                    .debug("go2rtc stream clean-up failed: {}", e.getMessage());
            }
        });
    }
}
