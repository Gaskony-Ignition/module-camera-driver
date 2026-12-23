package com.gaskony.camera.gateway.servlet.handlers;

import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.gaskony.camera.gateway.device.CameraDevice;
import com.gaskony.camera.gateway.device.CameraExtensionPoint;
import com.gaskony.camera.gateway.stream.Go2RtcManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;


/**
 * Abstract base class for all Camera Driver route handlers.
 * Provides shared dependencies and device-lookup helpers.
 *
 * <p>Handlers do no authorisation of their own: each route is mounted with a
 * {@link com.gaskony.camera.gateway.auth.CameraAccess} strategy, so the gateway has already
 * answered 401/403 before a handler runs.</p>
 */
public abstract class BaseHandler {
    protected static final Logger logger = LoggerFactory.getLogger(BaseHandler.class);

    protected final GatewayContext context;
    protected final CameraExtensionPoint cameraExtensionPoint;
    protected final Go2RtcManager go2RtcManager;
    protected final String moduleVersion;

    protected BaseHandler(GatewayContext context,
                          CameraExtensionPoint cameraExtensionPoint,
                          Go2RtcManager go2RtcManager,
                          String moduleVersion) {
        this.context = context;
        this.cameraExtensionPoint = cameraExtensionPoint;
        this.go2RtcManager = go2RtcManager;
        this.moduleVersion = moduleVersion;
    }

    /**
     * Looks up a device by name in the unified Camera registry.
     */
    protected CameraDevice findDevice(String deviceName) {
        return cameraExtensionPoint != null ? cameraExtensionPoint.getDevice(deviceName) : null;
    }

    /**
     * Ensures the device's RTSP stream is registered with go2rtc before it is
     * proxied (MP4/MJPEG stream or WebRTC signaling). Devices can connect
     * before go2rtc finishes starting, or discover their RTSP URL only after
     * initial connection (e.g. via ONVIF), so a late registration attempt is
     * made here if one has not already succeeded.
     *
     * <p>Shared by {@link StreamHandler} and {@link WebRtcHandler} so the
     * "ensure-then-proxy" ordering lives in exactly one place rather than
     * being duplicated per handler.</p>
     *
     * @param device the resolved camera device
     */
    protected void ensureGo2RtcRegistered(CameraDevice device) {
        if (!device.isGo2RtcStreamRegistered()) {
            device.tryRegisterGo2Rtc();
        }
    }
}
