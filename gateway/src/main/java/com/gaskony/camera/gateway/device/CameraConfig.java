package com.gaskony.camera.gateway.device;

import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.DefaultValue;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Description;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.FormCategory;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.FormChoices;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.FormField;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Label;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Required;
import com.inductiveautomation.ignition.gateway.secrets.SecretConfig;
import com.inductiveautomation.ignition.gateway.web.nav.FormFieldType;

/**
 * Unified configuration for the Camera device type.
 * Replaces both ONVIFDeviceConfig and GenericCameraConfig.
 *
 * Minimal required fields: just IP address.
 * The module auto-detects ONVIF, RTSP, snapshot, and MJPEG capabilities.
 * Advanced URL overrides let users bypass auto-detection when needed.
 */
public record CameraConfig(General general, Connection connection, Streams streams, Advanced advanced) {

    public record General(
        @FormCategory("GENERAL")
        @Label("Enabled")
        @FormField(FormFieldType.CHECKBOX)
        @Description("Enable or disable this device")
        @DefaultValue("true")
        boolean enabled
    ) {}

    public record Connection(
        @FormCategory("CONNECTION")
        @Label("IP Address")
        @FormField(FormFieldType.TEXT)
        @Description("IP address or host name of the camera (e.g., 192.168.1.100). The camera's password is only ever sent to this host and to the hosts of URL overrides you enter.")
        @Required
        String ipAddress,

        @FormCategory("CONNECTION")
        @Label("ONVIF Port")
        @FormField(FormFieldType.NUMBER)
        @Description("Port of the camera's ONVIF web service, usually 80 (443 with Use HTTPS). Snapshot auto-detection uses it too. RTSP is found on 554 or set by the RTSP URL Override.")
        @DefaultValue("80")
        int port,

        @FormCategory("CONNECTION")
        @Label("Username")
        @FormField(FormFieldType.TEXT)
        @Description("Camera authentication username (optional)")
        String username,

        @FormCategory("CONNECTION")
        @Label("Password")
        @FormField(FormFieldType.SECRET)
        @Description("Camera authentication password (optional)")
        SecretConfig password,

        @FormCategory("CONNECTION")
        @Label("Connection Timeout (seconds)")
        @FormField(FormFieldType.NUMBER)
        @Description("Timeout for connecting to the camera")
        @DefaultValue("10")
        int timeout
    ) {}

    public record Streams(
        @FormCategory("STREAMS")
        @Label("RTSP Stream")
        @FormField(FormFieldType.CHECKBOX)
        @Description("Enable RTSP video streaming (auto-detected on port 554)")
        @DefaultValue("true")
        boolean enableRtsp,

        @FormCategory("STREAMS")
        @Label("Snapshot")
        @FormField(FormFieldType.CHECKBOX)
        @Description("Enable HTTP snapshot capture")
        @DefaultValue("true")
        boolean enableSnapshot,

        @FormCategory("STREAMS")
        @Label("MJPEG Stream")
        @FormField(FormFieldType.CHECKBOX)
        @Description("Enable MJPEG video streaming from the MJPEG URL below")
        @DefaultValue("true")
        boolean enableMjpeg,

        @FormCategory("STREAMS")
        @Label("ONVIF / PTZ")
        @FormField(FormFieldType.CHECKBOX)
        @Description("Enable ONVIF protocol for PTZ control and service discovery")
        @DefaultValue("true")
        boolean enableOnvif
    ) {}

    public record Advanced(
        @FormCategory("ADVANCED")
        @Label("RTSP URL Override")
        @FormField(FormFieldType.TEXT)
        @Description("Override RTSP stream URL (leave empty for auto-detection via ONVIF)")
        String rtspUrl,

        @FormCategory("ADVANCED")
        @Label("Snapshot URL Override")
        @FormField(FormFieldType.TEXT)
        @Description("Override snapshot URL (leave empty for auto-detection via ONVIF)")
        String snapshotUrl,

        @FormCategory("ADVANCED")
        @Label("MJPEG URL")
        @FormField(FormFieldType.TEXT)
        @Description("MJPEG stream URL. MJPEG is used only when a URL is entered here; it is not auto-detected.")
        String mjpegUrl,

        @FormCategory("ADVANCED")
        @Label("Use HTTPS")
        @FormField(FormFieldType.CHECKBOX)
        @Description("Connect using HTTPS instead of HTTP")
        @DefaultValue("false")
        boolean useHttps,

        @FormCategory("ADVANCED")
        @Label("SSL/TLS Validation Mode")
        @FormField(FormFieldType.SELECT)
        @Description("Certificate checking for every HTTPS request to this camera: ONVIF, snapshots, MJPEG and auto-detection. Strict is recommended.")
        // ids are the enum constant names, which is what a saved profile holds
        // ("sslValidationMode": "INSECURE"). With the display strings as ids (before 4.0.0)
        // the editor matched no choice and showed "Select" for every saved device.
        @FormChoices(
            ids = {"STRICT", "INSECURE"},
            labels = {
                "Strict - Full certificate validation (production)",
                "Insecure - Accept any certificate (development only)"})
        @DefaultValue("STRICT")
        SslValidationMode sslValidationMode,

        @FormCategory("ADVANCED")
        @Label("Poll Interval (seconds)")
        @FormField(FormFieldType.NUMBER)
        @Description("How often to poll the camera for data updates (ONVIF only, 0 to disable)")
        @DefaultValue("5")
        int pollInterval
    ) {}

    /**
     * SSL/TLS certificate validation modes.
     *
     * TRUST_FIRST_USE is not offered in the form (see the {@code @FormChoices} on
     * {@code sslValidationMode}) because pinning was never implemented. The constant
     * stays so profiles saved with it still deserialise; ONVIFClient treats it as STRICT.
     */
    public enum SslValidationMode {
        STRICT("strict", "Strict - Full certificate validation (production)"),
        TRUST_FIRST_USE("trust_first", "Trust First Use - Accept and pin self-signed on first connection"),
        INSECURE("insecure", "Insecure - Accept any certificate (development only)");

        private final String key;
        private final String displayName;

        SslValidationMode(String key, String displayName) {
            this.key = key;
            this.displayName = displayName;
        }

        public String getKey() {
            return key;
        }
        public String getDisplayName() {
            return displayName;
        }

        // No toString() override: the form schema's "enum" is built from toString(), and it
        // must hold the constant names that profiles save and the choice ids use (it held the
        // display strings until 4.0.0, so the three disagreed).
    }
}
