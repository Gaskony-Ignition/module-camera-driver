# Camera Driver Module - Testing

How the module is tested and which user actions have a test. Build and install steps are in
[README.md](../README.md); the HTTP routes are in [USAGE.md](USAGE.md).

## Running the tests

### Unit tests (no gateway)

```bash
./gradlew build                     # compiles, then runs JUnit and Vitest (a failure, or no npm, fails the build)
./gradlew test                      # JUnit only: gateway and common (JUnit 5 + Mockito + AssertJ)
./gradlew :web-ui:frontendTest      # Vitest only (the same as npm --prefix web-ui test)
./gradlew checkstyleMain checkstyleTest spotbugsMain
```

They run against mocks and jsdom. They do not count as coverage in the inventory below.

### Real-gateway suite (Docker and Node only)

```bash
./gradlew build                                  # makes build/CameraDriver-<version>.unsigned.modl
(cd tests && npm ci && npx playwright install chromium)
node tests/run.js                                # every tests/*.test.js
node tests/run.js devices security               # just those files
```

The suite starts its own gateway, MediaMTX and fake cameras on the local Docker daemon; nothing
needs to be running beforehand. Outside Docker it writes only temporary directories, which it
removes (and, with `KEEP_RIG=1`, the kept rig's details in the system temp directory). Containers that write to the host run as the calling user, so a normal
(non-root) user in the `docker` group can run it and is left owning every file.

**Release run.** Build and sign the release as usual, then, as a normal user in the `docker`
group: `CAMDRV_MODL=/absolute/path/to/CameraDriver-<version>.modl node tests/run.js`, twice.
The file must be signed (the run stops at once if it is not, or if `CAMDRV_MODL` is set but empty). The gateway is started without
`-Dignition.allowunsignedmodules=true`; the module is accepted the way the gateway records an
acceptance (the file in `data/var/ignition/modl/`, its `data/modules.json` entry carrying the
SHA-1 fingerprint of the signer's certificate from `certificates.p7b`); the run waits for
`/system/gwinfo` to say `ContextStatus=RUNNING`, checks the flag is absent, and fails if the
module's routes never answer. A module whose `module.xml` names a licence is refused (the
harness does not record licence acceptance). Everyday runs keep the unsigned build. The signed
route has not been run in the development sandbox, which has no signing key; the fingerprint
reading (first certificate of concatenated PEM certificates, which is what signed .modl files
carry, or of PEM PKCS#7, DER PKCS#7 or bare DER X.509) is checked against all five forms by
`tests/unit/cert-fingerprint.test.js`.

`tests/run.js` starts `tests/rig.js`: a Docker network with a throwaway
`inductiveautomation/ignition:8.3.10` gateway (unsigned module, allowed with
`-Dignition.allowunsignedmodules=true`, commissioning clicked through with Playwright), the
CameraTest Perspective project (`tests/fixture.js`), and simulated cameras:

| Container | What it is |
|---|---|
| `camdrv-rtsp` | MediaMTX (`bluenviron/mediamtx:1.23.0-ffmpeg`) with ffmpeg test patterns at `rtsp://<ip>:8554/cam1` and `/cam2`, requiring the camera password (which contains `@ : / #`) |
| `camdrv-cam` | `tests/fake_camera.py` (`python:3.15.3-alpine`): ONVIF device, media and PTZ services, JPEG snapshot, MJPEG, an HTTPS port with a self-signed certificate; checks WS-UsernameToken digests and Basic credentials for real |
| `camdrv-other` | the same fake on another address, without PTZ; records whether credentials reached it |

Everything is removed when the run ends, pass or fail. `KEEP_RIG=1` leaves it up, and
`REUSE_RIG=1` reruns the tests against a kept rig (with the module it was built with). The
gateway and camera passwords are random per run and never printed. The OPC UA test uses the
factory OPC UA user of the fresh gateway and trusts its own client certificate the way an
administrator would; the camera password, the admin password and that user exist only inside
the throwaway containers.

Some Perspective checks run the components' token-request pace at 1/20 so they take seconds:
the test page sets `localStorage['camdrv.testTimingScale'] = '0.05'`. The product honours that
exact value only (anything else means normal pace), so outside the suite it can at most make a
component refresh its token about once per 4.8 s (over the Perspective websocket, not an HTTP
route); it changes nothing the gateway grants. A unit test checks that other values are ignored. `TEST_PATTERN=<regex>` with
`node tests/run.js` runs only the matching tests.

The CameraTest project's identity provider is set in `tests/fixture-data/global-props.data.bin`,
Ignition's binary project-properties resource; `GlobalPropsGen.java` beside it regenerates it
with Ignition's own classes (compile it against the gateway SDK jars).

Suites, each run from the repository root:

| Suite | What it covers | Command |
|---|---|---|
| JUnit | gateway and common classes, against mocks | `./gradlew test` |
| Vitest | web-ui components and the token/error logic, in jsdom | `./gradlew :web-ui:frontendTest` |
| harness unit | `tests/unit/cert-fingerprint.test.js`: the release run's reading of the signer's certificate (Docker only, no gateway) | `node --test tests/unit/cert-fingerprint.test.js` |
| listeners | `tests/listeners.test.js`: go2rtc ports and interfaces, unauthenticated reads | `node tests/run.js listeners` |
| security | `tests/security.test.js`: every route refused without the right credentials | `node tests/run.js security` |
| devices | `tests/devices.test.js`: device REST routes against the simulated cameras | `node tests/run.js devices` |
| perspective | `tests/perspective.test.js`: Camera Viewer and Grid in a real browser | `node tests/run.js perspective` |
| connection-browser | `tests/connection-browser.test.js`: the gateway Connection Browser in a real browser | `node tests/run.js connection-browser` |
| opc | `tests/opc.test.js`: the camera's OPC UA nodes, read and written | `node tests/run.js opc` |

## Action inventory

Every action a user or caller can take. A row is covered only when a test does the action on
the real surface (the gateway in Docker, a real browser, the simulated cameras) and checks the
real result. "uncovered" rows say why.

### HTTP routes (`/data/camera-driver/...`)

| Action | Test |
|---|---|
| Every route refused without a session, and with a made-up camera token (15 routes) | security: "no session: ...", "made-up camera token: ..." |
| `/auth-status` and `/mse-player.js` open, and say nothing about cameras | security: "no session: GET .../auth-status ...", ".../mse-player.js ..." |
| `GET /auth-status` reflects the caller | security: "auth-status reflects the caller" |
| `GET /snapshot` (session) returns a JPEG | devices: "a password with @ : / # works for RTSP" |
| `GET /snapshot` (camera token) for its own camera; refused for another | perspective: "the token is for this component's camera only" |
| `GET /stream` (MSE/fMP4) | perspective: "signed in: the viewer streams" (transport webrtc or mse); connection-browser: "Stream plays inline" |
| `POST /webrtc` | perspective: "signed in: the viewer streams" when the transport reported is `webrtc`; otherwise uncovered in that run (the headless browser may fall back to MSE) |
| `GET /devices` never carries credentials | security: "/devices and the device status never carry credentials" |
| `GET /device/:name/status` reports Running / Error with reason | devices: "right address and password ...", "wrong password ...", "wrong address ..." |
| `GET /device/:name/status` with a token for another camera, also via `?device=` | perspective: "the token is for this component's camera only" |
| `GET /device/:name/test` | devices: "Test connection route: per-method results with reasons" |
| `GET /logs/gateway`: Write only, CSRF token, module-only even with `moduleOnly=false` | security: "log route: administrator gets only this module's lines ..." |
| `GET /logs/gateway` refused to a Read-only user | uncovered: the suite has no non-administrator gateway user yet |
| `POST /ptz/move`, `/ptz/stop` with the session's CSRF token reach the camera (Timeout PT5S) | security: "CSRF: with the session token ..." |
| `POST /ptz/move` without the CSRF token, or cross-origin, refused; camera not moved | security: "CSRF: a session-cookie PTZ POST without the CSRF token ..." |
| `POST /ptz/move` with a token from a component without PTZ refused | perspective: "the token is for this component's camera only" |
| `GET /ptz/status` | uncovered (exercised only through the OPC PTZ nodes) |
| `GET /health`, `/diagnostics`, `/metrics` answer a session | connection-browser: "Dashboard: ..." and "Diagnostics: ..." (the views load them) |
| `GET /connection-browser`, `GET /player` pages | uncovered as pages (refusal covered by security) |
| CORS: no other origin, localhost included | security: "CORS: no other origin is let in with credentials" |
| Rate limit: spoofed `X-Forwarded-For` does not dodge it | security: "X-Forwarded-For from an untrusted caller ..." |
| `camera.driver.trustedProxies` honoured | uncovered on the gateway (unit: RateLimiterTest) |
| Ignition API token and security-zone access | uncovered: the suite creates neither |

### go2rtc listeners

| Action | Test |
|---|---|
| go2rtc sockets: API on 127.0.0.1:1984 only, 8555 for WebRTC, nothing on 8554/8443 | listeners: "go2rtc listens only on loopback ..." |
| From the LAN: 1984, 8554, 8443 closed; RTSP DESCRIBE gets no stream | listeners: "from the LAN, ..." (two tests) |
| On the host: go2rtc API refuses no/wrong credentials; `/api/config` does not exist | listeners: "on the gateway host, the go2rtc API refuses ..." |

### Device form (Connections > Devices, the gateway's own UI)

| Action | Test |
|---|---|
| Create a Camera device | devices (every test creates its devices through the form) |
| Type list offers Camera only (no `com.onvif.driver.Camera`); "ONVIF Port" label | devices: "Device form: the type list offers Camera only ..." |
| Edit a device and save (password) | devices: "editing a device to the right password brings it to Running" |
| Edit SSL/TLS Validation Mode; the editor shows the saved choice | devices: "one TLS setting for every client ..." |
| Delete a device | every suite's cleanup (no assertion of its own) |
| Enabled off: device stops and its go2rtc stream is removed | uncovered (unit: CameraDeviceTest) |
| RTSP toggle and RTSP URL Override | devices: "a password with @ : / # works for RTSP" |
| Snapshot toggle and URL Override | devices: "one TLS setting ..." (HTTPS snapshot URL) |
| MJPEG toggle and MJPEG URL; no guessing without a URL | devices: "Test connection route ..." (MJPEG), "MJPEG is never guessed ..." |
| ONVIF / PTZ toggle | devices: "MJPEG is never guessed" (off), others (on) |
| Use HTTPS + ONVIF Port 443 | devices: "one TLS setting ..." |
| Credentials sent only to the device's own host | devices: "credentials go only to the camera's own host ..." |
| Connection Timeout, Poll Interval | uncovered as settings (Poll Interval exercised by opc: PTZ/Pan follows) |
| A 3.x profile saved under `com.onvif.driver.Camera` after the upgrade | uncovered: what Ignition shows for a missing device type is not tested; see the CHANGELOG upgrade note |

### Perspective (CameraTest project)

| Action | Test |
|---|---|
| Session not signed in: no token, viewer says "Sign in to view cameras" | perspective: "a session that has not signed in ..." |
| Camera Viewer streams; `status`, `transport` outputs; `onStatusChange` fires | perspective: "signed in: the viewer streams ..." |
| Token scoped to the component's camera, view routes only, no PTZ without `showPtzControls`, revoked with the component | perspective: "the token is for this component's camera only" |
| Token refused after the session signs out | perspective: "the token stops working when the Perspective session signs out" |
| PTZ pad: hold Pan right (move repeats, release stops), Tilt up, Zoom in | perspective: "PTZ pad: holding Pan right ..." |
| PTZ pad hidden for a camera without PTZ | perspective: "PTZ pad is not shown for a camera without PTZ ..." |
| Save snapshot (with and without the overlay); `showSaveButton` false hides it | perspective: "Save snapshot: ..." |
| Save snapshot that cannot reach the gateway: the viewer says "Snapshot not saved: ...", nothing downloads | perspective: "Save snapshot that cannot reach the gateway ..." (the snapshot request is blocked in the browser); unit: saveSnapshot.test.ts |
| Camera in error: `error` output, `onError`, Retry | perspective: "a camera in error: ..." |
| Browser rewrites `deviceName` / `showPtzControls`: no token for the new camera or PTZ | perspective: "a camera named by the browser gets no token ..." |
| A component that leaves the page (in-session navigation) stops asking for tokens | perspective: "a camera component that has left the page stops asking for tokens" (request pace scaled to 1/20 for the test) |
| Gateway silent past the retry cap (token replies dropped on the websocket), then back: the viewer plays again with no reload | perspective: "after a long silence from the gateway the viewer plays again by itself, no reload" (pace scaled to 1/20) |
| Token request pace: first retry 2 s, doubling to 15 s, then every 45 s after 8 unanswered; explicit request resets; dispose stops; remount restarts | unit only (web-ui/src/perspective/cameraAuth.test.ts), which also pins the production timings |
| `onError` fires once per error episode (not on each token refresh while in error) | perspective: "onError fires once per error episode ..."; Vitest: errorEpisode.test.ts |
| `onError` fires again when a failing viewer is switched to another failing camera | perspective: "onError fires again when the viewer moves to another failing camera"; Vitest: errorEpisode.test.ts |
| A stream (WebRTC) viewer in error restarts by itself when a new token arrives | perspective: "a stream viewer in error starts again by itself ..." |
| PTZ failure shown in the viewer | uncovered |
| `mode`, `snapshotInterval`, `objectFit` props | `mode=snapshot`/`auto` and `snapshotInterval` are used by the cases above; `objectFit` uncovered |
| Camera Grid: cells stream; a cell's save button | perspective: "Camera Grid: ..." |
| Camera Grid `columns`, `rows`, `gap`, `showOverlays` | uncovered as separate checks |
| Designer: dragging the components from the palette, property editing in the Designer | uncovered: the Designer is a Swing application this suite cannot drive |

### Connection Browser (Connections > Camera Driver > Devices)

| Action | Test |
|---|---|
| Sidebar: each view; last view remembered | connection-browser: "Sidebar: each view opens ..." |
| Sidebar collapse/expand (button, Ctrl+B) | connection-browser: "Sidebar: collapse and expand ..." |
| Dashboard: Refresh Devices, View Cameras, Open Live View | connection-browser: "Dashboard: ..." |
| Cameras: status badges, Select device | connection-browser: "Cameras: device cards show status ..." |
| Cameras: Test connection | connection-browser: "Cameras: Test connection ..." |
| Cameras: Copy URI (confirmation, no credentials) | connection-browser: "Cameras: Copy URI ..." |
| Cameras: Snapshot (new tab) | connection-browser: "Cameras: Snapshot opens a JPEG ..." |
| Cameras: Stream inline, PTZ pad, Stop button, Close | connection-browser: "Cameras: Stream plays inline ..." |
| PTZ pad absent for a camera without PTZ | connection-browser: "Cameras: a camera without PTZ ..." |
| Inline stream: Copy gateway URL / Copy direct URI | uncovered |
| Live View: grid size select, keys 1-4 | connection-browser: "Live View: grid size select ..." |
| Live View: cell select, Play, Snapshot, Stream All, Stop All | connection-browser: "Live View: cell select ..." |
| Live View: Snapshot All, events panel | uncovered |
| Manage Groups: create (button, Enter), rename, delete, kept after reload | connection-browser: "Live View: Manage Groups ..." |
| Diagnostics: log lines, Refresh, Pause/Resume, Auto-scroll | connection-browser: "Diagnostics: ..." |
| Diagnostics: level filter | uncovered |
| Dedicated Page | connection-browser: "Dedicated Page opens the stand-alone app ..." |

### OPC UA

| Action | Test |
|---|---|
| Read DeviceInfo | opc: "OPC UA read: DeviceInfo ..." |
| Read Status, Services | opc: "OPC UA read: Status and Services" |
| Read MediaProfiles (no credentials in URIs) | opc: "OPC UA read: MediaProfiles ..." |
| Write PTZ SetPan/SetTilt/SetZoom moves the camera; PTZ/Pan follows | opc: "OPC UA write: PTZ ..." |
| Read StreamInfo of a URL-only camera (credentials removed) | opc: "OPC UA read: StreamInfo ..." |
| ONVIF poller marks the device Error after repeated failures | uncovered |
