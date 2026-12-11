# Camera Driver Module - Testing

How the module is tested and which actions have a test. Build and install steps are in
[README.md](../README.md); the HTTP routes are in [USAGE.md](USAGE.md).

## Running the tests

Unit tests only. They run against mocks and jsdom, not a gateway, a browser or a camera.

```bash
./gradlew test                      # gateway and common, JUnit 5 + Mockito + AssertJ
cd web-ui && npm test               # Vitest + Testing Library
./gradlew checkstyleMain checkstyleTest
```

Reports: `gateway/build/reports/tests/test/index.html`. The test count is whatever
`./gradlew test` and `npm test` print; it is not recorded here so it cannot go stale.

## Testing against a gateway by hand

`scripts/demo-cameras.sh` starts synthetic RTSP/MJPEG/snapshot cameras so the module can be
exercised without hardware. Build with `./gradlew clean build`, install the `.modl` from
`build/` under Config > System > Modules, then add a Camera device under
Config > OPC UA > Device Connections. Check the module log with the `com.gaskony.camera`
logger at DEBUG when something does not connect. Nothing in this section is automated.

## Action inventory

Every action a user or caller can take, enumerated from `CameraRoutes.java`,
`web-ui/src`, `CameraConfig.java`, `CameraComponentDelegate.java`, `AddressSpaceBuilder.java`
and `ONVIFPoller.java`. A row counts as covered only when a test does the action on the real
surface (real gateway, real browser, real camera or the demo cameras) and checks the real
result. Mocked and jsdom unit tests do not count, so they appear only as the `(unit: ...)`
pointer on an uncovered row. There is no real-surface suite yet, so every row is uncovered.

| Action | Surface | Test | Suite |
|---|---|---|---|
| GET /data/camera-driver/snapshot | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/SnapshotHandlerTest.java) |  |
| GET /data/camera-driver/stream | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/StreamHandlerTest.java) |  |
| POST /data/camera-driver/webrtc | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/WebRtcHandlerTest.java) |  |
| GET /data/camera-driver/devices | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/DeviceApiHandlerTest.java) |  |
| GET /data/camera-driver/device/:name/status | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/DeviceApiHandlerTest.java) |  |
| GET /data/camera-driver/connection-browser | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PageHandlerTest.java) |  |
| GET /data/camera-driver/health | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/DiagnosticsHandlerTest.java) |  |
| GET /data/camera-driver/diagnostics | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/DiagnosticsHandlerTest.java) |  |
| GET /data/camera-driver/player | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PageHandlerTest.java) |  |
| GET /data/camera-driver/auth-status (no authentication) | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/DiagnosticsHandlerTest.java) |  |
| GET /data/camera-driver/logs/gateway | Gateway REST | uncovered |  |
| GET /data/camera-driver/mse-player.js (no authentication) | Gateway REST | uncovered |  |
| POST /data/camera-driver/ptz/move | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PtzHandlerTest.java) |  |
| POST /data/camera-driver/ptz/stop | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PtzHandlerTest.java) |  |
| GET /data/camera-driver/ptz/status | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PtzHandlerTest.java) |  |
| GET /data/camera-driver/metrics | Gateway REST | uncovered |  |
| Request rate limit (600 per minute per IP, 429 over it) | Gateway REST | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/servlet/RateLimiterTest.java) |  |
| Sidebar: open Dashboard, Cameras, Live View, Diagnostics | Web page | uncovered |  |
| Sidebar: remembers the last view after a page reload | Web page | uncovered |  |
| Sidebar: collapse and expand (button and Ctrl+B) | Web page | uncovered |  |
| Sidebar: Open dedicated full-page view | Web page | uncovered |  |
| Status bar: CPU, heap, go2rtc, snapshot and stream counters | Web page | uncovered |  |
| Dashboard: Refresh Devices | Web page | uncovered |  |
| Dashboard: View Cameras | Web page | uncovered |  |
| Dashboard: Open Live View | Web page | uncovered |  |
| Dashboard: device cards, per-camera metrics table and memory figures | Web page | uncovered |  |
| Cameras: Refresh and Retry after a load error | Web page | uncovered |  |
| Cameras: Select device | Web page | uncovered |  |
| Cameras: View snapshot (new tab) for a profile | Web page | uncovered |  |
| Cameras: Start live stream for a profile (inline stream) | Web page | uncovered |  |
| Cameras: Copy stream URI | Web page | uncovered |  |
| Inline stream: Close | Web page | uncovered |  |
| Inline stream: Copy gateway URL and Copy direct URI | Web page | uncovered |  |
| PTZ pad: pan left/right, tilt up/down, zoom in/out (hold to move, release to stop; mouse, touch, Enter/Space) | Web page | uncovered |  |
| PTZ pad: Stop button | Web page | uncovered |  |
| Live View: grid size select (1x1 to 4x4) | Web page | uncovered |  |
| Live View: keys 1 to 4 change grid size | Web page | uncovered |  |
| Live View: camera group select | Web page | uncovered |  |
| Live View: Stream All | Web page | uncovered (unit: web-ui/src/components/LiveGridView.bulk.test.tsx) |  |
| Live View: Stop All | Web page | uncovered (unit: web-ui/src/components/LiveGridView.bulk.test.tsx) |  |
| Live View: Snapshot All | Web page | uncovered |  |
| Live View: Manage Groups opens the group modal | Web page | uncovered |  |
| Group modal: enter a name and Create (button and Enter key) | Web page | uncovered |  |
| Group modal: Cancel | Web page | uncovered |  |
| Live View cell: Select camera | Web page | uncovered (unit: web-ui/src/components/LiveGridView.bulk.test.tsx) |  |
| Live View cell: Play or Stop stream | Web page | uncovered |  |
| Live View cell: Snapshot | Web page | uncovered |  |
| Live View: events panel | Web page | uncovered |  |
| Diagnostics: Refresh | Web page | uncovered |  |
| Diagnostics: log level filter (ALL, ERROR, WARN, INFO, DEBUG) | Web page | uncovered |  |
| Diagnostics: Pause or resume live logs | Web page | uncovered |  |
| Diagnostics: Auto-scroll toggle | Web page | uncovered |  |
| Diagnostics: 5 second auto-refresh of resource and health panels | Web page | uncovered |  |
| Connection Browser page (/connection-browser): loads the app, shows the sign-in prompt when unauthenticated | Web page | uncovered |  |
| Stand-alone player page (/player): starts playback, Retry after an error | Web page | uncovered |  |
| Device form: create a Camera device | Gateway config | uncovered |  |
| Device form: edit a Camera device and save | Gateway config | uncovered |  |
| Device form: Enabled on, device starts; off, device stops and its go2rtc stream is removed | Gateway config | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/device/CameraDeviceTest.java) |  |
| Device form: IP Address, Port, Username, Password, Connection Timeout | Gateway config | uncovered |  |
| Device form: RTSP Stream toggle and RTSP URL override | Gateway config | uncovered |  |
| Device form: MJPEG Stream toggle and MJPEG URL override | Gateway config | uncovered |  |
| Device form: Snapshot toggle and Snapshot URL override | Gateway config | uncovered |  |
| Device form: ONVIF / PTZ toggle (discovery, profiles, PTZ) | Gateway config | uncovered |  |
| Device form: Use HTTPS | Gateway config | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/onvif/ONVIFClientTest.java) |  |
| Device form: SSL/TLS Validation Mode offers Strict and Insecure only | Gateway config | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/device/CameraConfigSslChoicesTest.java) |  |
| Device form: a saved Trust First Use profile loads and validates as Strict | Gateway config | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/device/CameraConfigSslChoicesTest.java) |  |
| Device form: Poll Interval | Gateway config | uncovered |  |
| Legacy device type (com.onvif.driver.Camera): existing profile loads and stays editable | Gateway config | uncovered |  |
| CameraViewer prop deviceName: Name of the camera device | Perspective | uncovered |  |
| CameraViewer prop mode: auto, webrtc, mse or snapshot transport | Perspective | uncovered (unit: web-ui/src/utils/CameraStreamEngine.test.ts) |  |
| CameraViewer prop snapshotInterval: snapshot refresh interval (1000 to 60000 ms) | Perspective | uncovered (unit: web-ui/src/utils/CameraStreamEngine.test.ts) |  |
| CameraViewer prop showOverlay: name and status overlay | Perspective | uncovered |  |
| CameraViewer prop objectFit: contain, cover or fill | Perspective | uncovered |  |
| CameraViewer prop showSaveButton: snapshot save button | Perspective | uncovered |  |
| CameraViewer prop showPtzControls: PTZ controls | Perspective | uncovered |  |
| CameraViewer: Save snapshot button | Perspective | uncovered |  |
| CameraViewer: PTZ buttons (tilt, pan, zoom, stop) | Perspective | uncovered |  |
| CameraGrid prop columns: 1 to 4 | Perspective | uncovered |  |
| CameraGrid prop rows: 1 to 4 | Perspective | uncovered |  |
| CameraGrid prop cameras: device names, left to right then top to bottom | Perspective | uncovered |  |
| CameraGrid prop mode: transport for all cells | Perspective | uncovered |  |
| CameraGrid prop snapshotInterval: snapshot refresh interval | Perspective | uncovered |  |
| CameraGrid prop showOverlays: per-cell overlay | Perspective | uncovered |  |
| CameraGrid prop showSaveButtons: per-cell save button | Perspective | uncovered |  |
| CameraGrid prop gap: cell gap, 0 to 16 px | Perspective | uncovered |  |
| CameraGrid: Save snapshot button on a cell | Perspective | uncovered |  |
| Component delegate: camera-auth-request event returns a camera-auth-token event (token and ttlMs) | Perspective | uncovered |  |
| Component delegate: token pushed at component startup | Perspective | uncovered |  |
| Session token accepted by the REST routes (Perspective auth) | Perspective | uncovered |  |
| OPC UA read: DeviceInfo (Manufacturer, Model, FirmwareVersion, SerialNumber, HardwareId) | OPC UA | uncovered |  |
| OPC UA read: Services (Namespace, XAddr, Version per service) | OPC UA | uncovered |  |
| OPC UA read: MediaProfiles (Token, Encoding, Width, Height, FrameRate, Bitrate, SnapshotUri, StreamUri, IgnitionSnapshotUrl, IgnitionStreamUrl) | OPC UA | uncovered |  |
| OPC UA read: Status (ConnectionStatus, LastUpdate, IPAddress, Port, Protocol, Endpoint, PollingActive, ErrorMessage) | OPC UA | uncovered |  |
| OPC UA read: PTZ (Pan, Tilt, Zoom, MoveStatus, LastUpdate) | OPC UA | uncovered |  |
| OPC UA write: PTZ/SetPan, SetTilt, SetZoom move the camera | OPC UA | uncovered |  |
| OPC UA read: StreamInfo for non-ONVIF devices (RtspUrl, SnapshotUrl, MjpegUrl, FrameRate, Ignition URLs, DeviceType) | OPC UA | uncovered |  |
| ONVIF poller: periodic DeviceInfo/Status/PTZ update of the OPC UA nodes | Background job | uncovered |  |
| ONVIF poller: stops and marks the device Error after repeated failures | Background job | uncovered |  |
| go2rtc stream removed at device stop even when this instance never registered it | Background job | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/device/CameraDeviceTest.java) |  |
| Connection probe on device start (async, does not block the device) | Background job | uncovered (unit: gateway/src/test/java/com/gaskony/camera/gateway/device/CameraProbeAsyncTest.java) |  |

## Suites

| Suite | Command |
|---|---|
| gateway unit tests (not a real-surface suite) | `./gradlew test` |
| web-ui unit tests (not a real-surface suite) | `cd web-ui && npm test` |

No suite is named in the inventory above because no row is covered by a real-surface test.
