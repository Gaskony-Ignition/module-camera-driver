package com.gaskony.camera.gateway.onvif;

import com.gaskony.camera.gateway.util.CameraHttp;
import com.gaskony.camera.gateway.util.CredentialUtil;
import com.gaskony.camera.gateway.device.CameraConfig.SslValidationMode;
import com.gaskony.camera.gateway.onvif.util.XmlUtil;
import org.apache.hc.client5.http.classic.methods.HttpGet;
import org.apache.hc.client5.http.classic.methods.HttpPost;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.core5.http.ClassicHttpResponse;
import org.apache.hc.core5.http.Header;
import org.apache.hc.core5.http.HttpEntity;
import org.apache.hc.core5.http.ParseException;
import org.apache.hc.core5.http.io.entity.EntityUtils;
import org.apache.hc.core5.http.io.entity.StringEntity;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import java.io.Closeable;
import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * ONVIF Client for communicating with ONVIF-compatible devices.
 * Implements SOAP-based communication with WS-UsernameToken authentication.
 */
public class ONVIFClient implements Closeable {

    /** ContinuousMove timeout (xs:duration). See continuousMove(). */
    static final String CONTINUOUS_MOVE_TIMEOUT = "PT5S";

    private static final Logger logger = LoggerFactory.getLogger(ONVIFClient.class);

    /**
     * A SOAP request as a whole (every redirect hop, the auth challenge, the body) is given up
     * after this many device timeouts. The timeouts the HTTP client has are per step (a connection
     * from the pool, the connect, each read), so a camera that trickles its answer a byte at a
     * time, or a request stuck in the client, could otherwise last for ever, and a PTZ command
     * then held its camera's turn (PtzHandler) for ever.
     */
    static final int TOTAL_TIMEOUTS = 3;

    private static ScheduledThreadPoolExecutor deadlines;
    /** Set by shutdownDeadlines(), cleared by startDeadlines(): no timer is made while it is set. */
    private static boolean deadlinesStopped;
    /** Tests only: the timer to use instead (one that refuses work, as a pool shut down meanwhile). */
    private static ScheduledExecutorService deadlinesForTest;
    private static final Object DEADLINES_LOCK = new Object();

    /**
     * The timer that aborts a request at its deadline, or null once the module is shutting down
     * (not made again then: its thread would keep the old module's classloader after an upgrade).
     * A cancelled abort is removed at once, so it no longer holds its request (and the request's
     * WS-UsernameToken digest).
     */
    private static ScheduledExecutorService deadlines() {
        synchronized (DEADLINES_LOCK) {
            if (deadlinesStopped) {
                return null;
            }
            if (deadlinesForTest != null) {
                return deadlinesForTest;
            }
            if (deadlines == null || deadlines.isShutdown()) {
                deadlines = new ScheduledThreadPoolExecutor(1, r -> {
                    Thread t = new Thread(r, "camera-driver-soap-deadline");
                    t.setDaemon(true);
                    return t;
                });
                deadlines.setRemoveOnCancelPolicy(true);
            }
            return deadlines;
        }
    }

    /** Stops the deadline timer (module shutdown); SOAP requests fail until startDeadlines(). */
    public static void shutdownDeadlines() {
        synchronized (DEADLINES_LOCK) {
            deadlinesStopped = true;
            if (deadlines != null) {
                deadlines.shutdownNow();
                deadlines = null;
            }
        }
    }

    /** Aborts still queued (tests: that a request's abort goes once the request has ended). */
    static int pendingAborts() {
        synchronized (DEADLINES_LOCK) {
            return deadlines == null ? 0 : deadlines.getQueue().size();
        }
    }

    static void useDeadlineTimerForTest(ScheduledExecutorService timer) {
        synchronized (DEADLINES_LOCK) {
            deadlinesForTest = timer;
        }
    }

    /** Lets SOAP requests have their deadline timer again (module startup). */
    public static void startDeadlines() {
        synchronized (DEADLINES_LOCK) {
            deadlinesStopped = false;
        }
    }

    /** How long a SOAP request may take in all before it is given up (TOTAL_TIMEOUTS device timeouts). */
    public long totalDeadlineMs() {
        return (long) TOTAL_TIMEOUTS * timeout;
    }

    private final String deviceUrl;
    private final String username;
    private final String password;
    private final int timeout;
    private final SslValidationMode sslValidationMode;
    private final CloseableHttpClient httpClient;

    // Service endpoints (discovered dynamically)
    private String mediaServiceUrl;
    private String ptzServiceUrl;

    /**
     * Creates a new ONVIF client.
     *
     * @param host IP address or hostname
     * @param port Port number
     * @param username ONVIF username
     * @param password ONVIF password
     * @param useHttps Use HTTPS instead of HTTP
     * @param timeout Connection timeout in seconds
     * @param sslValidationMode SSL/TLS certificate validation mode
     */
    public ONVIFClient(String host, int port, String username, String password,
                      boolean useHttps, int timeout, SslValidationMode sslValidationMode) {
        String protocol = useHttps ? "https" : "http";
        this.deviceUrl = String.format("%s://%s:%d/onvif/device_service", protocol, host, port);
        this.username = username;
        this.password = password;
        this.timeout = timeout * 1000; // Convert to milliseconds
        // TRUST_FIRST_USE (certificate pinning) was never implemented and is no longer
        // selectable, but saved profiles may still hold it. Treat it as STRICT here so
        // the hostname check is on too (only STRICT gets the real hostname verifier).
        if (sslValidationMode == SslValidationMode.TRUST_FIRST_USE) {
            logger.warn(
                "ONVIFClient for {} has a saved TRUST_FIRST_USE SSL mode, which is not "
                    + "implemented; using STRICT certificate validation.",
                this.deviceUrl);
        }
        this.sslValidationMode = sslValidationMode == null || sslValidationMode == SslValidationMode.TRUST_FIRST_USE
            ? SslValidationMode.STRICT : sslValidationMode;

        if (this.sslValidationMode == SslValidationMode.INSECURE) {
            logger.warn("ONVIFClient configured with INSECURE SSL validation for {} — accepting any "
                + "certificate. Do NOT use in production; switch to STRICT.", deviceUrl);
        }
        // Credentials go only to the configured host: a snapshot URI the camera reports on
        // another host gets no password (see CameraHttp).
        this.httpClient = CameraHttp.build(this.sslValidationMode, this.timeout, username, password,
            CameraHttp.authHosts(host), true);

        logger.info("Created ONVIF client for {}", this.deviceUrl);
    }

    /**
     * Returns true if this client is configured to bypass SSL/TLS certificate
     * validation (INSECURE mode). Callers (e.g. ONVIFPoller) use this to emit a
     * recurring WARN while the unsafe mode is active.
     *
     * @return true when SSL validation is disabled, false otherwise.
     */
    public boolean isInsecureSslMode() {
        return sslValidationMode == SslValidationMode.INSECURE;
    }

    /**
     * Tests connectivity to the ONVIF device.
     *
     * @return true if connection successful
     */
    public boolean testConnection() {
        try {
            DeviceInformation info = getDeviceInformation();
            return info != null && info.manufacturer() != null;
        } catch (Exception e) {
            logger.error("Connection test failed", e);
            return false;
        }
    }

    /**
     * Gets device information from ONVIF device.
     *
     * @return Device information
     * @throws IOException if communication fails
     */
    public DeviceInformation getDeviceInformation() throws IOException {
        String soapRequest = buildSoapEnvelope(
            "<tds:GetDeviceInformation xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\"/>"
        );

        String response = sendSoapRequest(soapRequest);
        return parseDeviceInformation(response);
    }

    /**
     * Gets available services from ONVIF device.
     *
     * @return List of available services
     * @throws IOException if communication fails
     */
    public List<ONVIFService> getServices() throws IOException {
        String soapRequest = buildSoapEnvelope(
            "<tds:GetServices xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\">" +
            "<tds:IncludeCapability>false</tds:IncludeCapability>" +
            "</tds:GetServices>"
        );

        String response = sendSoapRequest(soapRequest);
        List<ONVIFService> services = parseServices(response);

        // Cache service URLs for later use
        for (ONVIFService service : services) {
            String serviceName = service.getServiceName().toLowerCase();
            if (serviceName.contains("media")) {
                mediaServiceUrl = service.getXAddr();
                logger.info("Media service URL: {}", CredentialUtil.redactUserInfo(mediaServiceUrl));
            } else if (serviceName.contains("ptz")) {
                ptzServiceUrl = service.getXAddr();
                logger.info("PTZ service URL: {}", CredentialUtil.redactUserInfo(ptzServiceUrl));
            }
        }

        return services;
    }

    /**
     * Gets media profiles from ONVIF device.
     *
     * @return List of media profiles
     * @throws IOException if communication fails
     */
    public List<MediaProfile> getMediaProfiles() throws IOException {
        if (mediaServiceUrl == null) {
            throw new IOException("Media service not available - call getServices() first");
        }

        String soapRequest = buildSoapEnvelope(
            "<trt:GetProfiles xmlns:trt=\"http://www.onvif.org/ver10/media/wsdl\"/>"
        );

        String response = sendSoapRequest(mediaServiceUrl, soapRequest);
        return parseMediaProfiles(response);
    }

    /**
     * Gets snapshot URI for a media profile.
     *
     * @param profileToken Profile token
     * @return Snapshot URI
     * @throws IOException if communication fails
     */
    public String getSnapshotUri(String profileToken) throws IOException {
        if (mediaServiceUrl == null) {
            throw new IOException("Media service not available");
        }

        String soapRequest = buildSoapEnvelope(
            "<trt:GetSnapshotUri xmlns:trt=\"http://www.onvif.org/ver10/media/wsdl\">" +
            "<trt:ProfileToken>" + XmlUtil.escapeXml(profileToken) + "</trt:ProfileToken>" +
            "</trt:GetSnapshotUri>"
        );

        String response = sendSoapRequest(mediaServiceUrl, soapRequest);
        return parseUri(response);
    }

    /**
     * Gets stream URI for a media profile.
     *
     * @param profileToken Profile token
     * @return Stream URI
     * @throws IOException if communication fails
     */
    public String getStreamUri(String profileToken) throws IOException {
        if (mediaServiceUrl == null) {
            throw new IOException("Media service not available");
        }

        String soapRequest = buildSoapEnvelope(
            "<trt:GetStreamUri xmlns:trt=\"http://www.onvif.org/ver10/media/wsdl\">" +
            "<trt:StreamSetup>" +
            "<tt:Stream xmlns:tt=\"http://www.onvif.org/ver10/schema\">RTP-Unicast</tt:Stream>" +
            "<tt:Transport xmlns:tt=\"http://www.onvif.org/ver10/schema\">" +
            "<tt:Protocol>RTSP</tt:Protocol>" +
            "</tt:Transport>" +
            "</trt:StreamSetup>" +
            "<trt:ProfileToken>" + XmlUtil.escapeXml(profileToken) + "</trt:ProfileToken>" +
            "</trt:GetStreamUri>"
        );

        String response = sendSoapRequest(mediaServiceUrl, soapRequest);
        return parseUri(response);
    }

    /**
     * Gets PTZ status.
     *
     * @param profileToken Profile token
     * @return PTZ status
     * @throws IOException if communication fails
     */
    public PTZStatus getPTZStatus(String profileToken) throws IOException {
        if (ptzServiceUrl == null) {
            throw new IOException("PTZ service not available");
        }

        String soapRequest = buildSoapEnvelope(
            "<tptz:GetStatus xmlns:tptz=\"http://www.onvif.org/ver20/ptz/wsdl\">" +
            "<tptz:ProfileToken>" + XmlUtil.escapeXml(profileToken) + "</tptz:ProfileToken>" +
            "</tptz:GetStatus>"
        );

        String response = sendSoapRequest(ptzServiceUrl, soapRequest);
        return parsePTZStatus(response);
    }

    /**
     * Moves PTZ to absolute position.
     *
     * @param profileToken Profile token
     * @param pan Pan position (-1.0 to 1.0)
     * @param tilt Tilt position (-1.0 to 1.0)
     * @param zoom Zoom position (0.0 to 1.0)
     * @throws IOException if communication fails
     */
    public void absoluteMove(String profileToken, double pan, double tilt, double zoom) throws IOException {
        if (ptzServiceUrl == null) {
            throw new IOException("PTZ service not available");
        }

        String soapRequest = buildSoapEnvelope(
            "<tptz:AbsoluteMove xmlns:tptz=\"http://www.onvif.org/ver20/ptz/wsdl\">" +
            "<tptz:ProfileToken>" + XmlUtil.escapeXml(profileToken) + "</tptz:ProfileToken>" +
            "<tptz:Position>" +
            "<tt:PanTilt x=\"" + pan + "\" y=\"" + tilt + "\" xmlns:tt=\"http://www.onvif.org/ver10/schema\"/>" +
            "<tt:Zoom x=\"" + zoom + "\" xmlns:tt=\"http://www.onvif.org/ver10/schema\"/>" +
            "</tptz:Position>" +
            "</tptz:AbsoluteMove>"
        );

        sendSoapRequest(ptzServiceUrl, soapRequest);
    }

    /**
     * Moves PTZ continuously at the given speed until stopped.
     *
     * @param profileToken Profile token
     * @param panSpeed Pan speed (-1.0 to 1.0)
     * @param tiltSpeed Tilt speed (-1.0 to 1.0)
     * @param zoomSpeed Zoom speed (-1.0 to 1.0)
     * @throws IOException if communication fails
     */
    public void continuousMove(String profileToken, double panSpeed, double tiltSpeed, double zoomSpeed) throws IOException {
        if (ptzServiceUrl == null) {
            throw new IOException("PTZ service not available");
        }

        String soapRequest = buildSoapEnvelope(
            "<tptz:ContinuousMove xmlns:tptz=\"http://www.onvif.org/ver20/ptz/wsdl\">" +
            "<tptz:ProfileToken>" + XmlUtil.escapeXml(profileToken) + "</tptz:ProfileToken>" +
            "<tptz:Velocity>" +
            "<tt:PanTilt x=\"" + panSpeed + "\" y=\"" + tiltSpeed + "\" xmlns:tt=\"http://www.onvif.org/ver10/schema\"/>" +
            "<tt:Zoom x=\"" + zoomSpeed + "\" xmlns:tt=\"http://www.onvif.org/ver10/schema\"/>" +
            "</tptz:Velocity>" +
            // The camera stops by itself after this, so a lost Stop (browser closed, network
            // drop) cannot leave it turning for ever. The viewer repeats the move while a
            // button is held, so a long press still keeps moving.
            "<tptz:Timeout>" + CONTINUOUS_MOVE_TIMEOUT + "</tptz:Timeout>" +
            "</tptz:ContinuousMove>"
        );

        sendSoapRequest(ptzServiceUrl, soapRequest);
    }

    /**
     * Stops PTZ movement.
     *
     * @param profileToken Profile token
     * @throws IOException if communication fails
     */
    public void ptzStop(String profileToken) throws IOException {
        if (ptzServiceUrl == null) {
            throw new IOException("PTZ service not available");
        }

        String soapRequest = buildSoapEnvelope(
            "<tptz:Stop xmlns:tptz=\"http://www.onvif.org/ver20/ptz/wsdl\">" +
            "<tptz:ProfileToken>" + XmlUtil.escapeXml(profileToken) + "</tptz:ProfileToken>" +
            "<tptz:PanTilt>true</tptz:PanTilt>" +
            "<tptz:Zoom>true</tptz:Zoom>" +
            "</tptz:Stop>"
        );

        sendSoapRequest(ptzServiceUrl, soapRequest);
    }

    /**
     * Builds a complete SOAP envelope with authentication.
     *
     * @param body SOAP body content
     * @return Complete SOAP envelope XML
     */
    private String buildSoapEnvelope(String body) {
        String authHeader = ONVIFAuth.generateUsernameToken(username, password);

        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>" +
            "<soap:Envelope " +
            "xmlns:soap=\"http://www.w3.org/2003/05/soap-envelope\" " +
            "xmlns:tds=\"http://www.onvif.org/ver10/device/wsdl\" " +
            "xmlns:tt=\"http://www.onvif.org/ver10/schema\">" +
            "<soap:Header>" + authHeader + "</soap:Header>" +
            "<soap:Body>" + body + "</soap:Body>" +
            "</soap:Envelope>";
    }

    /**
     * Sends SOAP request to ONVIF device.
     *
     * @param soapRequest SOAP envelope XML
     * @return SOAP response XML
     * @throws IOException if communication fails
     */
    private String sendSoapRequest(String soapRequest) throws IOException {
        return sendSoapRequest(deviceUrl, soapRequest);
    }

    /**
     * Sends SOAP request to specific service URL.
     *
     * @param url Service URL
     * @param soapRequest SOAP envelope XML
     * @return SOAP response XML
     * @throws IOException if communication fails
     */
    private String sendSoapRequest(String url, String soapRequest) throws IOException {
        // Apache HttpClient does not follow redirects for POST automatically.
        // ONVIF cameras sometimes redirect HTTP→HTTPS (302) or change paths, so we handle
        // 3xx responses manually and re-POST to the Location URL (up to 3 hops).
        //
        // SECURITY (H3): only follow a redirect when the Location host matches the
        // originally-configured device host (same-origin check). A compromised or
        // malicious camera must not be able to redirect the SOAP request — which
        // contains a WS-UsernameToken — to an attacker-controlled external host.
        final String originalHost;
        try {
            originalHost = new URL(url).getHost();
        } catch (Exception e) {
            throw new IOException("Cannot parse device URL for origin check: " + url, e);
        }

        String currentUrl = url;
        long totalMs = (long) TOTAL_TIMEOUTS * timeout;
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(totalMs);
        for (int redirects = 0; redirects <= 3; redirects++) {
            HttpPost post = new HttpPost(currentUrl);
            post.setHeader("Content-Type", "application/soap+xml; charset=utf-8");
            post.setEntity(new StringEntity(soapRequest, StandardCharsets.UTF_8));

            long remainingMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
            if (remainingMs <= 0) {
                throw new IOException("No answer from the camera within " + (totalMs / 1000) + " s: " + currentUrl);
            }
            // Aborts the request (connect, send, or a body still arriving) at the deadline.
            ScheduledExecutorService timer = deadlines();
            if (timer == null) {
                throw new IOException("SOAP request refused: the module is shutting down");
            }
            ScheduledFuture<?> abort;
            try {
                abort = timer.schedule(post::cancel, remainingMs, TimeUnit.MILLISECONDS);
            } catch (RejectedExecutionException e) {
                throw new IOException("SOAP request refused: the module is shutting down", e);
            }
            try (ClassicHttpResponse response = httpClient.execute(post)) {
                int statusCode = response.getCode();

                if (statusCode >= 300 && statusCode < 400) {
                    Header location = response.getFirstHeader("Location");
                    EntityUtils.consume(response.getEntity());
                    if (location == null) {
                        throw new IOException("SOAP redirect (HTTP " + statusCode
                            + ") with no Location header from: " + currentUrl);
                    }
                    String redirectUrl = location.getValue();

                    // Same-origin check: reject cross-host redirects to prevent SSRF /
                    // credential theft via a compromised camera sending a 302 to an
                    // attacker-controlled host.
                    final String redirectHost;
                    try {
                        redirectHost = new URL(redirectUrl).getHost();
                    } catch (Exception e) {
                        throw new IOException("SOAP redirect (HTTP " + statusCode
                            + ") contains an unparseable Location URL '" + redirectUrl
                            + "' from: " + currentUrl);
                    }
                    if (!originalHost.equalsIgnoreCase(redirectHost)) {
                        logger.warn("ONVIF SOAP redirect (HTTP {}) rejected: Location host '{}' "
                            + "does not match configured device host '{}' — possible SSRF attempt. "
                            + "Redirect URL: {}", statusCode, redirectHost, originalHost, redirectUrl);
                        throw new IOException("SOAP redirect (HTTP " + statusCode
                            + ") rejected: cross-host redirect from '" + originalHost
                            + "' to '" + redirectHost + "' is not permitted");
                    }

                    logger.debug("ONVIF SOAP redirect (HTTP {}) {} -> {}", statusCode, CredentialUtil.redactUserInfo(currentUrl), CredentialUtil.redactUserInfo(redirectUrl));
                    currentUrl = redirectUrl;
                    continue;
                }

                HttpEntity entity = response.getEntity();
                if (entity != null) {
                    String responseBody;
                    try {
                        responseBody = EntityUtils.toString(entity);
                    } catch (ParseException e) {
                        throw new IOException("Failed to parse SOAP response body from: " + currentUrl, e);
                    }
                    if (statusCode != 200) {
                        // ONVIF answers a bad WS-UsernameToken with a NotAuthorized fault
                        // (usually HTTP 400); some cameras use HTTP 401. Say so plainly, as
                        // it is the commonest set-up mistake.
                        if (statusCode == 401 || responseBody.contains("NotAuthorized")) {
                            throw new CameraAuthException("the camera rejected the user name or password (ONVIF)");
                        }
                        throw new IOException("SOAP request failed with status " + statusCode + ": " + responseBody);
                    }
                    return responseBody;
                } else {
                    throw new IOException("Empty response from ONVIF device");
                }
            } catch (IOException e) {
                if (post.isCancelled()) {
                    logger.error("SOAP request to {} given up: no answer within {} s", CredentialUtil.redactUserInfo(currentUrl), totalMs / 1000);
                    throw new IOException("No answer from the camera within " + (totalMs / 1000) + " s: " + currentUrl, e);
                }
                logger.error("Failed to send SOAP request to {}", CredentialUtil.redactUserInfo(currentUrl), e);
                throw e;
            } finally {
                abort.cancel(false);
            }
        }
        throw new IOException("Too many SOAP redirects from: " + url);
    }

    /**
     * Parses GetDeviceInformation response.
     *
     * @param xml SOAP response XML
     * @return Device information
     */
    private DeviceInformation parseDeviceInformation(String xml) {
        try {
            Document doc = parseXml(xml);

            String manufacturer = getTextContent(doc, "Manufacturer");
            String model = getTextContent(doc, "Model");
            String firmwareVersion = getTextContent(doc, "FirmwareVersion");
            String serialNumber = getTextContent(doc, "SerialNumber");
            String hardwareId = getTextContent(doc, "HardwareId");

            DeviceInformation info = new DeviceInformation(
                manufacturer, model, firmwareVersion, serialNumber, hardwareId
            );

            logger.info("Parsed device info: {}", info);
            return info;

        } catch (Exception e) {
            logger.error("Failed to parse device information", e);
            return null;
        }
    }

    /**
     * Parses GetServices response.
     *
     * @param xml SOAP response XML
     * @return List of services
     */
    private List<ONVIFService> parseServices(String xml) {
        List<ONVIFService> services = new ArrayList<>();

        try {
            Document doc = parseXml(xml);
            // Match on local name, not a hardcoded "tds:" prefix — the SOAP element
            // prefix is chosen by the camera and varies by vendor. Hardcoding "tds:"
            // silently dropped every service (and with it PTZ/media discovery) on any
            // camera that used a different prefix. This now mirrors parseMediaProfiles.
            NodeList allNodes = doc.getElementsByTagName("*");

            for (int i = 0; i < allNodes.getLength(); i++) {
                if (!(allNodes.item(i) instanceof Element)) {
                    continue;
                }
                Element serviceElement = (Element) allNodes.item(i);
                if (!"Service".equals(serviceElement.getLocalName())) {
                    continue;
                }

                String namespace = getChildTextContent(serviceElement, "Namespace");
                String xAddr = getChildTextContent(serviceElement, "XAddr");

                // Get version
                Element versionElement = findElement(serviceElement, "Version");
                String version = "Unknown";
                if (versionElement != null) {
                    String major = getChildTextContent(versionElement, "Major");
                    String minor = getChildTextContent(versionElement, "Minor");
                    version = major + "." + minor;
                }

                ONVIFService service = new ONVIFService(namespace, xAddr, version);
                services.add(service);
                logger.debug("Found service: {}", service);
            }

            logger.info("Parsed {} services", services.size());

        } catch (Exception e) {
            logger.error("Failed to parse services", e);
        }

        return services;
    }

    /**
     * Parses XML string into Document with XXE protection.
     * Delegates to XmlUtil for secure parsing.
     */
    private Document parseXml(String xml) throws Exception {
        return XmlUtil.parseXml(xml);
    }

    /**
     * Gets text content of first element with given tag name.
     * Delegates to XmlUtil.
     */
    private String getTextContent(Document doc, String tagName) {
        return XmlUtil.getTextContent(doc, tagName).orElse(null);
    }

    /**
     * Gets text content of child element.
     * Delegates to XmlUtil.
     */
    private String getChildTextContent(Element parent, String childName) {
        return XmlUtil.getChildTextContent(parent, childName).orElse(null);
    }

    /**
     * Parses GetProfiles response.
     */
    private List<MediaProfile> parseMediaProfiles(String xml) {
        List<MediaProfile> profiles = new ArrayList<>();

        try {
            Document doc = parseXml(xml);
            NodeList profileNodes = doc.getElementsByTagName("*");

            for (int i = 0; i < profileNodes.getLength(); i++) {
                if (profileNodes.item(i) instanceof Element) {
                    Element element = (Element) profileNodes.item(i);
                    if (element.getLocalName().equals("Profiles")) {
                        MediaProfile profile = new MediaProfile();
                        profile.setToken(element.getAttribute("token"));
                        profile.setName(getChildTextContent(element, "Name"));

                        // Parse video encoder configuration
                        Element videoEncoder = findElement(element, "VideoEncoderConfiguration");
                        if (videoEncoder != null) {
                            profile.setEncoding(getChildTextContent(videoEncoder, "Encoding"));

                            Element resolution = findElement(videoEncoder, "Resolution");
                            if (resolution != null) {
                                String width = getChildTextContent(resolution, "Width");
                                String height = getChildTextContent(resolution, "Height");
                                if (width != null) {
                                    profile.setWidth(Integer.parseInt(width));
                                }
                                if (height != null) {
                                    profile.setHeight(Integer.parseInt(height));
                                }
                            }

                            String frameRate = getChildTextContent(videoEncoder, "FrameRate");
                            String bitrate = getChildTextContent(videoEncoder, "Bitrate");
                            if (frameRate != null) {
                                profile.setFrameRate(Integer.parseInt(frameRate));
                            }
                            if (bitrate != null) {
                                profile.setBitrate(Integer.parseInt(bitrate));
                            }
                        }

                        // A profile carrying a PTZConfiguration is the authoritative ONVIF
                        // signal that PTZ is usable on it — some cameras advertise PTZ this
                        // way rather than (or in addition to) a discrete PTZ service.
                        if (findElement(element, "PTZConfiguration") != null) {
                            profile.setHasPtz(true);
                        }

                        profiles.add(profile);
                        logger.debug("Parsed media profile: {}", profile);
                    }
                }
            }

            logger.info("Parsed {} media profiles", profiles.size());

        } catch (Exception e) {
            logger.error("Failed to parse media profiles", e);
        }

        return profiles;
    }

    /**
     * Parses URI response (for snapshot or stream URI).
     */
    private String parseUri(String xml) {
        try {
            Document doc = parseXml(xml);
            String uri = getTextContent(doc, "Uri");
            logger.debug("Parsed URI: {}", CredentialUtil.redactUserInfo(uri));
            return uri;
        } catch (Exception e) {
            logger.error("Failed to parse URI", e);
            return null;
        }
    }

    /**
     * Parses PTZ status response.
     */
    private PTZStatus parsePTZStatus(String xml) {
        try {
            Document doc = parseXml(xml);
            PTZStatus status = new PTZStatus();

            // Find PanTilt element
            Element panTilt = findElementByName(doc, "PanTilt");
            if (panTilt != null) {
                String panStr = panTilt.getAttribute("x");
                String tiltStr = panTilt.getAttribute("y");
                if (panStr != null && !panStr.isEmpty()) {
                    status.setPan(Double.parseDouble(panStr));
                }
                if (tiltStr != null && !tiltStr.isEmpty()) {
                    status.setTilt(Double.parseDouble(tiltStr));
                }
            }

            // Find Zoom element
            Element zoom = findElementByName(doc, "Zoom");
            if (zoom != null) {
                String zoomStr = zoom.getAttribute("x");
                if (zoomStr != null && !zoomStr.isEmpty()) {
                    status.setZoom(Double.parseDouble(zoomStr));
                }
            }

            // Find move status
            String moveStatus = getTextContent(doc, "MoveStatus");
            if (moveStatus != null) {
                status.setMoveStatus(moveStatus);
            } else {
                status.setMoveStatus("IDLE");
            }

            logger.debug("Parsed PTZ status: {}", status);
            return status;

        } catch (Exception e) {
            logger.error("Failed to parse PTZ status", e);
            return new PTZStatus();
        }
    }

    /**
     * Finds element by local name.
     */
    private Element findElementByName(Document doc, String localName) {
        return XmlUtil.findElement(doc, localName).orElse(null);
    }

    /**
     * Finds child element by local name.
     * Delegates to XmlUtil.
     */
    private Element findElement(Element parent, String localName) {
        return XmlUtil.findElement(parent, localName).orElse(null);
    }

    /**
     * Gets a snapshot image from the camera as a byte array.
     * This method retrieves the snapshot URI and then fetches the actual JPEG image.
     *
     * @param profileToken Profile token to get snapshot from
     * @return JPEG image as byte array
     * @throws IOException if snapshot retrieval fails
     */
    public byte[] getSnapshot(String profileToken) throws IOException {
        // Get snapshot URI from camera
        String snapshotUri = getSnapshotUri(profileToken);

        if (snapshotUri == null || snapshotUri.isEmpty()) {
            throw new IOException("Snapshot URI not available for profile: " + profileToken);
        }

        logger.debug("Fetching snapshot from: {}", CredentialUtil.redactUserInfo(snapshotUri));

        // Create HTTP GET request
        HttpGet httpGet = new HttpGet(snapshotUri);

        // try-with-resources on the response guarantees the pooled connection is
        // released back to the manager on every path (success, non-200, or
        // exception) — HttpClient 5's request objects no longer expose a
        // releaseConnection() method, so closing the response is the mechanism.
        try (ClassicHttpResponse response = httpClient.execute(httpGet)) {
            HttpEntity entity = response.getEntity();

            int statusCode = response.getCode();

            if (statusCode != 200) {
                // FIX H4: consume the entity before throwing so the pooled connection
                // is returned to the pool rather than left in an unusable state.
                EntityUtils.consumeQuietly(entity);
                String errorMsg = String.format("Snapshot request failed with status %d: %s",
                    statusCode, response.getReasonPhrase());
                logger.error(errorMsg);
                throw new IOException(errorMsg);
            }

            if (entity == null) {
                throw new IOException("No content in snapshot response");
            }

            // Read image bytes
            byte[] imageBytes = EntityUtils.toByteArray(entity);

            logger.debug("Retrieved snapshot: {} bytes", imageBytes.length);

            return imageBytes;

        } catch (IOException e) {
            logger.error("Failed to retrieve snapshot from {}: {}", CredentialUtil.redactUserInfo(snapshotUri), e.getMessage());
            throw e;
        }
    }

    @Override
    public void close() throws IOException {
        if (httpClient != null) {
            httpClient.close();
        }
    }
}
