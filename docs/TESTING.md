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

They run against mocks and jsdom. The inventory below cites them only for the token request
pace at production timings (minutes of waiting live) and as the JUnit suite's own row; every
user action is covered by a live test.

### Real-gateway suite (Docker and Node only)

```bash
./gradlew build                                  # makes build/CameraDriver-<version>.unsigned.modl
(cd tests && npm ci && npx playwright install chromium)
node tests/run.js                                # every tests/*.test.js
node tests/run.js devices security               # just those files
```

The suite starts its own gateway, MediaMTX and fake cameras on the local Docker daemon; nothing
needs to be running beforehand. Outside Docker it writes only temporary directories, which it
removes (and, with `KEEP_RIG=1`, the kept rig's details in the system temp directory).
Containers that write to the host run as the calling user, so a normal (non-root) user in the
`docker` group can run it and is left owning every file. The rig's Docker network has a fixed
subnet (10.213.77.0/24): one address in it is the reverse proxy the gateway is told to trust
(`camera.driver.trustedProxies`) and the address a test security zone covers. Before the module first
starts, the rig also puts a device saved under the 3.x type `com.onvif.driver.Camera`
(`LegacyCam`) in the gateway's configuration, as an upgraded gateway has it.

**Release run.** Build and sign the release as usual, so `build/` holds one signed
`CameraDriver-<version>.modl`, then, as a normal user in the `docker` group, run each
real-gateway suite's command from [Suites](#suites) (it sets `CAMDRV_MODL` to the signed
`build/CameraDriver-<version>.modl`).
`node tests/run.js --release <suite>` instead finds the one signed `CameraDriver-*.modl` in
`build/` (stopping if there is none or more than one), sets `CAMDRV_MODL` to it, and refuses
`REUSE_RIG` and `TEST_PATTERN`.
`CAMDRV_MODL=/absolute/path/to/a.modl node tests/run.js` does the same for a file elsewhere.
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
`node tests/run.js` runs only the matching tests. Name the suites the tests are in as well
(`TEST_PATTERN='...' node tests/run.js devices`): a file in which no test matches still runs
its set-up, and one such run (connection-browser) sat idle after it until stopped.

The CameraTest project's identity provider is set in `tests/fixture-data/global-props.data.bin`,
Ignition's binary project-properties resource; `GlobalPropsGen.java` beside it regenerates it
with Ignition's own classes (compile it against the gateway SDK jars).

The suites and the command for each are in [Suites](#suites) below.

### README screenshots

The three web pictures in `docs/images` (`camera-devices-list.png`, `gateway-live-view-grid.png`,
`perspective-camera-viewer-grid.png`) come from a kept test rig, so they show the current UI
and only synthetic cameras: `KEEP_RIG=1 node tests/run.js listeners`, then
`node scripts/capture-readme-screenshots.js`. It creates four devices on the rig's two test
patterns, adds a showcase view to the CameraTest project, captures a 1366 x 640 window at 2x
(the unlicensed gateway's trial banner, and its then-empty banner list, hidden) and removes the devices again.
`designer-perspective-palette.png` needs a real Designer and is captured by hand.

## Action inventory

Every action a user or caller can take, one table (the release gate, `modules/test-gate.sh` in the
workspace, reads it). A row is covered only when the test named does the action on the real
surface (the gateway in Docker, a real browser, the simulated cameras) and checks the real
result; each Test cell starts with the file that holds it. An "uncovered" row says why.

| Action | Surface | Test | Suite |
| ------ | ------- | ---- | ----- |
| Every route refused without a session, and with a made-up camera token (15 routes) | HTTP API | `tests/security.test.js` "no session: ... is refused", "made-up camera token: ... is refused" | security |
| `/auth-status` and `/mse-player.js` open, and say nothing about cameras | HTTP API | `tests/security.test.js` "no session: GET .../auth-status answers ...", ".../mse-player.js ..." | security |
| `GET /auth-status` reflects the caller | HTTP API | `tests/security.test.js` "auth-status reflects the caller" | security |
| `GET /snapshot` (session) returns a JPEG | HTTP API | `tests/devices.test.js` "a password with @ : / # works for RTSP ..." | devices |
| `GET /snapshot` (camera token) for its own camera; refused for another | HTTP API | `tests/perspective.test.js` "the token is for this component's camera only" | perspective |
| `GET /stream` (MSE/fMP4) | HTTP API | `tests/connection-browser.test.js` "Inline stream: Copy gateway URL and Copy direct URI ..." (the copied gateway URL answers 200 video/mp4) | connection-browser |
| `POST /webrtc` | HTTP API | `tests/perspective.test.js` "a stream viewer in error starts again by itself when a new token arrives" (a WebRTC-only viewer, transport asserted `webrtc`) | perspective |
| `GET /devices` never carries credentials | HTTP API | `tests/security.test.js` "/devices and the device status never carry credentials" | security |
| `GET /device/:name/status` reports Running / Error with reason | HTTP API | `tests/devices.test.js` "right address and password ...", "wrong password ...", "wrong address ..." | devices |
| `GET /device/:name/status` with a token for another camera, also via `?device=` | HTTP API | `tests/perspective.test.js` "the token is for this component's camera only" | perspective |
| `GET /device/:name/status` for a camera whose name the path encodes (`Gate Cam (2)`): its token works however the path spells it, a spelling that decodes to another name is refused | HTTP API | `tests/perspective.test.js` "a camera whose name the URL encodes: its token opens /device/<encoded name>/status, and only that camera" (the gateway's real path decoding; unit: `CameraAccessTest` "pathCameraIsTheContextsNameParameter") | perspective |
| `GET /device/:name/test` | HTTP API | `tests/devices.test.js` "Test connection route: per-method results with reasons" | devices |
| `GET /logs/gateway`: Write only, CSRF token, module-only even with `moduleOnly=false` | HTTP API | `tests/security.test.js` "log route: administrator gets only this module's lines, even with moduleOnly=false" | security |
| `GET /logs/gateway` refused to a caller with Read but not Write | HTTP API | `tests/security.test.js` "Ignition API tokens: Read lets a token view cameras but not read the log ..."; "security zone: ... not read the log" | security |
| `POST /ptz/move`, `/ptz/stop` with the session's CSRF token reach the camera (Timeout PT5S) | HTTP API | `tests/security.test.js` "CSRF: with the session token the move reaches the camera, with a 5 s timeout" | security |
| `POST /ptz/move` without the CSRF token, or cross-origin, refused; camera not moved | HTTP API | `tests/security.test.js` "CSRF: a session-cookie PTZ POST without the CSRF token is refused ..." | security |
| `POST /ptz/move` with a token from a component without PTZ, or a Read-only API token, refused | HTTP API | `tests/perspective.test.js` "the token is for this component's camera only"; security: "Ignition API tokens: ..." | perspective |
| `GET /ptz/status` | HTTP API | `tests/security.test.js` "GET /ptz/status reports the camera's position and movement" | security |
| `GET /health`, `/diagnostics`, `/metrics` answer a session | HTTP API | `tests/connection-browser.test.js` "Dashboard: ..." and "Diagnostics: ..." (the views load them) | connection-browser |
| `GET /connection-browser`, `GET /player` pages | HTTP API | `tests/security.test.js` "GET /connection-browser and /player serve their pages to a signed-in user" | security |
| CORS: no other origin, localhost included | HTTP API | `tests/security.test.js` "CORS: no other origin is let in with credentials, localhost included" | security |
| Rate limit: spoofed `X-Forwarded-For` does not dodge it | HTTP API | `tests/security.test.js` "X-Forwarded-For from an untrusted caller does not dodge the rate limit" | security |
| `camera.driver.trustedProxies` honoured | HTTP API | `tests/security.test.js` "camera.driver.trustedProxies: forwarded addresses are believed from the trusted proxy only" | security |
| Ignition API token access (Read and Write levels) | HTTP API | `tests/security.test.js` "Ignition API tokens: Read lets a token view cameras but not read the log or move PTZ; Write gets the log" | security |
| Security-zone access | HTTP API | `tests/security.test.js` "security zone: a zone given Read lets its address view cameras without signing in, not read the log" | security |
| go2rtc sockets: API on 127.0.0.1:1984 only, 8555 for WebRTC, nothing on 8554/8443 | go2rtc | `tests/listeners.test.js` "go2rtc listens only on loopback for its API and on 8555 for WebRTC media" | listeners |
| From the LAN: 1984, 8554, 8443 closed; RTSP DESCRIBE gets no stream | go2rtc | `tests/listeners.test.js` "from the LAN, go2rtc API, RTSP and SRTP ports are closed", "from the LAN, an RTSP DESCRIBE ..." | listeners |
| On the host: go2rtc API refuses no/wrong credentials; `/api/config` does not exist | go2rtc | `tests/listeners.test.js` "on the gateway host, the go2rtc API refuses callers without its credentials" | listeners |
| `go2rtc.yaml` readable by its owner only | go2rtc | `tests/listeners.test.js` "go2rtc.yaml, which holds the API password, is readable by its owner only" | listeners |
| go2rtc exits by itself, twice: exactly one go2rtc is started again each time, it holds the API port, the stream plays; each exit is logged at WARN with go2rtc's last output (the head of a crash dump first), and no camera or go2rtc API password reaches the log | go2rtc | `tests/listeners.test.js` "go2rtc killed twice: the module restarts exactly one go2rtc, and the camera still streams" (SIGKILL, then SIGQUIT, whose goroutine dump and exit code 2 stand in for a Go panic); unit: `Go2RtcMonitorTest` (one monitor after two kills, `stop()` leaves no process) | listeners |
| Create a Camera device | Device form | `tests/devices.test.js` every test creates its devices through the form, e.g. "right address and password: Running, ..." | devices |
| Type list offers Camera only (no `com.onvif.driver.Camera`); "ONVIF Port" label | Device form | `tests/devices.test.js` "Device form: the type list offers Camera only ..." | devices |
| Edit a device and save (password) | Device form | `tests/devices.test.js` "editing a device to the right password brings it to Running" | devices |
| Edit SSL/TLS Validation Mode; the editor shows the saved choice | Device form | `tests/devices.test.js` "one TLS setting for every client: ..." | devices |
| Delete a device | Device form | `tests/devices.test.js` every test's cleanup (waits until the row has left the device list) | devices |
| Enabled off: device stops and its go2rtc stream is removed; on again | Device form | `tests/devices.test.js` "Enabled off: the device stops serving and its go2rtc stream is removed; on again brings both back" | devices |
| Delete, or disable then delete, a device while it is still starting: no go2rtc stream or go2rtc.yaml entry left | Device form | `tests/devices.test.js` "deleted while still starting: ...", "disabled while still starting, then deleted: ..." | devices |
| A go2rtc stream no running camera owns is removed (a device deleted while disabled has no shutdown) | Device form | `tests/devices.test.js` "a go2rtc stream no running camera owns is removed when a camera starts" | devices |
| RTSP toggle and RTSP URL Override | Device form | `tests/devices.test.js` "a password with @ : / # works for RTSP ..." | devices |
| Snapshot toggle and URL Override | Device form | `tests/devices.test.js` "one TLS setting ..." (HTTPS snapshot URL) | devices |
| MJPEG toggle and MJPEG URL; no guessing without a URL | Device form | `tests/devices.test.js` "Test connection route ..." (MJPEG), "MJPEG is never guessed ..." | devices |
| ONVIF / PTZ toggle | Device form | `tests/devices.test.js` "MJPEG is never guessed ..." (off), the others (on) | devices |
| Use HTTPS + ONVIF Port 443 | Device form | `tests/devices.test.js` "one TLS setting ..." | devices |
| Credentials sent only to the device's own host | Device form | `tests/devices.test.js` "credentials go only to the camera's own host, ..." | devices |
| Connection Timeout | Device form | `tests/devices.test.js` "Connection Timeout bounds how long a check waits for a camera that does not answer" | devices |
| Poll Interval | Device form | `tests/opc.test.js` "Poll Interval: the device polls the camera at the interval set (Status/LastUpdate)" | opc |
| A camera that stops answering after it started: status Error with reason, Running when back | Device status | `tests/devices.test.js` "a camera that stops answering after it started shows Error with the reason, and Running when back" | devices |
| A refused password is not retried until the device is saved; the status says so | Device status | `tests/devices.test.js` "a refused password is not retried until the device is saved (cameras lock accounts)" | devices |
| One method refused, one working: Running says which method is not checked; the other is still checked every 30 s, so a camera that goes silent shows Error; the refused URL is not asked again | Device status | `tests/devices.test.js` "one method refused, one working: Running says so, and a camera that goes silent still shows Error" | devices |
| An HTTP 403 is reported as a 403, not as a wrong password | Device status | `tests/devices.test.js` "a 403 is reported as a 403, not as a wrong password" | devices |
| A new device starts promptly beside a dozen cameras that do not answer (rechecks on their own threads) | Device status | `tests/devices.test.js` "a dozen cameras that do not answer: a new device still starts promptly" | devices |
| A 3.x device saved under `com.onvif.driver.Camera` after the upgrade | Device form | `tests/devices.test.js` "a device saved by 3.x under com.onvif.driver.Camera: ..." (not break-checked: what it checks is the gateway's own behaviour, which no change to the module can break) | devices |
| Session not signed in: no token, viewer says "Sign in to view cameras" | Perspective | `tests/perspective.test.js` "a session that has not signed in gets no camera token, ..." | perspective |
| Outputs written over by a late binding are put back (`status`, `error`, `transport`) | Perspective | `tests/perspective.test.js` "outputs overwritten by a late binding come back: ..." (the fixture's Clear outputs button does what a late binding does) | perspective |
| Camera Viewer streams; `status`, `transport` outputs; `onStatusChange` fires | Perspective | `tests/perspective.test.js` "signed in: the viewer streams, ..." | perspective |
| Token scoped to the component's camera, view routes only, no PTZ without `showPtzControls`, revoked with the component | Perspective | `tests/perspective.test.js` "the token is for this component's camera only" | perspective |
| Token refused after the session signs out | Perspective | `tests/perspective.test.js` "the token stops working when the Perspective session signs out" | perspective |
| PTZ pad: hold Pan right (move repeats, release stops), Tilt up, Zoom in | Perspective | `tests/perspective.test.js` "PTZ pad: holding Pan right moves the camera, releasing stops it" | perspective |
| PTZ failure shown in the viewer | Perspective | `tests/perspective.test.js` "PTZ pad: a move the camera refuses is shown over the picture, not swallowed" | perspective |
| PTZ pad hidden for a camera without PTZ | Perspective | `tests/perspective.test.js` "PTZ pad is not shown for a camera without PTZ, ..." | perspective |
| Save snapshot (with and without the overlay); `showSaveButton` false hides it | Perspective | `tests/perspective.test.js` "Save snapshot: downloads a JPEG, with the overlay off too" | perspective |
| Save snapshot that cannot reach the gateway: "Snapshot not saved: ...", nothing downloads | Perspective | `tests/perspective.test.js` "Save snapshot that cannot reach the gateway: ..." (request blocked in the browser); unit: web-ui saveSnapshot.test.ts | perspective |
| Camera in error: `error` output, `onError`, Retry | Perspective | `tests/perspective.test.js` "a camera in error: props.error says why, onError fires, Retry tries again" | perspective |
| Browser rewrites `deviceName` / `showPtzControls`: no token for the new camera or PTZ | Perspective | `tests/perspective.test.js` "a camera named by the browser gets no token: ..." | perspective |
| Browser rewrites the Camera Grid's `cameras` (one element, or the whole list): refused, the earlier token revoked, no token for the new camera | Perspective | `tests/perspective.test.js` "Camera Grid: a camera named by the browser gets no token: ..." | perspective |
| A component that leaves the page stops asking for tokens | Perspective | `tests/perspective.test.js` "a camera component that has left the page stops asking for tokens" (request pace scaled to 1/20) | perspective |
| Gateway silent past the retry cap, then back: the viewer plays again with no reload | Perspective | `tests/perspective.test.js` "after a long silence from the gateway the viewer plays again by itself, no reload" (pace scaled to 1/20) | perspective |
| Token request pace: first retry 2 s, doubling to 15 s, then every 45 s after 8 unanswered; explicit request resets; dispose stops | Perspective | `web-ui/src/perspective/cameraAuth.test.ts` the production timings, unit level (jsdom) | vitest |
| `onError` once per error episode, again for another failing camera | Perspective | `tests/perspective.test.js` "onError fires once per error episode, ...", "onError fires again when the viewer moves to another failing camera"; unit: errorEpisode.test.ts | perspective |
| A stream (WebRTC) viewer in error restarts by itself when a new token arrives | Perspective | `tests/perspective.test.js` "a stream viewer in error starts again by itself when a new token arrives" | perspective |
| `mode`, `snapshotInterval` props | Perspective | `tests/perspective.test.js` every case: `snapshot` with `snapshotInterval` 1000, `auto`, `webrtc` (fixture views in tests/fixture.js) | perspective |
| `objectFit` prop | Perspective | `tests/perspective.test.js` "objectFit: the picture is scaled as the property says (cover here, contain by default)" | perspective |
| Camera Grid: cells stream; a cell's save button | Perspective | `tests/perspective.test.js` "Camera Grid: both cells stream, each cell saves its own snapshot" | perspective |
| Camera Grid `columns`, `rows`, `gap`, `showOverlays` | Perspective | `tests/perspective.test.js` "Camera Grid: columns, rows and gap lay the cells out; showOverlays false hides the names" | perspective |
| Designer: dragging the components from the palette, property editing in the Designer | Designer | uncovered: the Designer is a Swing application this suite cannot drive (the components' properties are covered through the Perspective rows above) |  |
| Sidebar: each view; last view remembered | Connection Browser | `tests/connection-browser.test.js` "Sidebar: each view opens; the last view is remembered after a reload" | connection-browser |
| Sidebar collapse/expand (button, Ctrl+B) | Connection Browser | `tests/connection-browser.test.js` "Sidebar: collapse and expand with the button and with Ctrl+B" | connection-browser |
| Dashboard: Refresh Devices, View Cameras, Open Live View | Connection Browser | `tests/connection-browser.test.js` "Dashboard: Refresh Devices counts the cameras; ..." | connection-browser |
| Cameras: status badges, Select device | Connection Browser | `tests/connection-browser.test.js` "Cameras: device cards show status; Select device filters to one" | connection-browser |
| Cameras: Test connection | Connection Browser | `tests/connection-browser.test.js` "Cameras: Test connection lists each method with its result" | connection-browser |
| Cameras: Copy URI (confirmation, no credentials) | Connection Browser | `tests/connection-browser.test.js` "Cameras: Copy URI says it copied, and the copied URI carries no password" | connection-browser |
| Cameras: Snapshot (new tab) | Connection Browser | `tests/connection-browser.test.js` "Cameras: Snapshot opens a JPEG in a new tab" | connection-browser |
| Cameras: Stream inline, PTZ pad, Stop button, Close | Connection Browser | `tests/connection-browser.test.js` "Cameras: Stream plays inline, the PTZ pad moves the camera, Stop ends it" | connection-browser |
| Inline stream: Copy gateway URL / Copy direct URI | Connection Browser | `tests/connection-browser.test.js` "Inline stream: Copy gateway URL and Copy direct URI copy the URLs shown, without credentials" | connection-browser |
| PTZ pad absent for a camera without PTZ | Connection Browser | `tests/connection-browser.test.js` "Cameras: a camera without PTZ gets no PTZ pad" | connection-browser |
| Live View: grid size select, keys 1-4 | Connection Browser | `tests/connection-browser.test.js` "Live View: grid size select and keys 1-4 change the grid" | connection-browser |
| Live View: cell select, Play, Snapshot, Stream All, Stop All | Connection Browser | `tests/connection-browser.test.js` "Live View: cell select, Play, Snapshot; Stream All and Stop All" | connection-browser |
| Live View: Snapshot All, events panel (opened and closed from the header) | Connection Browser | `tests/connection-browser.test.js` "Live View: Snapshot All opens each assigned cell's JPEG; the events panel records the actions" | connection-browser |
| Live View layout: 2x2 fits whole at 1366 x 640 (every tile inside the viewport and its card, no page scroll, no inner scroll bar); at 1920 x 1080 the room goes to the tiles | Connection Browser | `tests/connection-browser.test.js` "Live View: at 1366x640 the 2x2 grid fits whole with no page or inner scroll; at 1920x1080 the room goes to the tiles" (in the gateway's own page, banners included) | connection-browser |
| Manage Groups: create (button, Enter), rename, delete, kept after reload | Connection Browser | `tests/connection-browser.test.js` "Live View: Manage Groups creates (button and Enter), renames and deletes a group" | connection-browser |
| Diagnostics: log lines, Refresh, Pause/Resume, Auto-scroll | Connection Browser | `tests/connection-browser.test.js` "Diagnostics: the administrator sees this module's log; Refresh, pause and auto-scroll work" | connection-browser |
| Diagnostics: level filter | Connection Browser | `tests/connection-browser.test.js` "Diagnostics: the level filter shows only that level" | connection-browser |
| Dedicated Page | Connection Browser | `tests/connection-browser.test.js` "Dedicated Page opens the stand-alone app in a new tab" (found by its accessible name, which starts with the visible text; unit: web-ui Sidebar.test.tsx) | connection-browser |
| Read DeviceInfo | OPC UA | `tests/opc.test.js` "OPC UA read: DeviceInfo holds what the camera reported" | opc |
| Read Status, Services | OPC UA | `tests/opc.test.js` "OPC UA read: Status and Services" | opc |
| Read MediaProfiles (no credentials in URIs) | OPC UA | `tests/opc.test.js` "OPC UA read: MediaProfiles carry the stream details, and URIs carry no credentials" | opc |
| Write PTZ SetPan/SetTilt/SetZoom moves the camera; PTZ/Pan follows | OPC UA | `tests/opc.test.js` "OPC UA write: PTZ SetPan, SetTilt and SetZoom move the camera" | opc |
| Read StreamInfo of a URL-only camera (credentials removed) | OPC UA | `tests/opc.test.js` "OPC UA read: StreamInfo of a URL-only camera, with credentials removed from the URL" | opc |
| `Status/ConnectionStatus` turns Error when the camera stops answering, Connected when back | OPC UA | `tests/opc.test.js` "OPC UA read: Status/ConnectionStatus turns Error when the camera stops answering, Connected when back" | opc |
| Release run: the signer's certificate read from `certificates.p7b` (five forms); a module naming a licence refused | Test harness | `tests/unit/cert-fingerprint.test.js` "fingerprint from ..." (five tests), "a module that names a licence is refused ..." | harness |
| Build: a pinned binary's download answered with an HTML page (bot check, captive portal) or other text fails "Download blocked", with no checksum-mismatch message and nothing at the shipped path | Build (Gradle) | `gateway/build.gradle.kts` task `testDownloadGuard` (run by `./gradlew test`): `fetchPinned` against a loopback HTTP server, with a real zip as the control | junit |
| Unit level: access strategies, token store, CORS, rate limiter, credential encoding, ONVIF client and auth, go2rtc config, go2rtc restart monitor and output redaction | Gateway (JUnit) | `gateway/src/test/java/com/gaskony/camera/gateway/auth/SessionTokenStoreTest.java` and the other classes under gateway/src/test and common/src/test | junit |

## Suites

Each command runs from the repository root with bash and exits 0 only when every test in the
suite passed. The real-gateway suites are the release run, on the signed file: each sets
`CAMDRV_MODL` to `build/CameraDriver-<version>.modl`, the version read from `build.gradle.kts`,
so it names exactly one path (never `*.unsigned.modl`, never the `-ignition2027` file, never
another version's file left in `build/`). `tests/rig.js` then installs that file, stops at once if
it is missing or unsigned, and starts the gateway without `-Dignition.allowunsignedmodules=true`;
`env -u` clears `REUSE_RIG` and `TEST_PATTERN`, so a pass covers every test on a fresh gateway.
Everyday runs use `node tests/run.js <suite>` and the unsigned build.

| Suite | Command |
| ----- | ------- |
| junit | `./gradlew test` (also runs the build's `testDownloadGuard`) |
| vitest | `./gradlew :web-ui:frontendTest` |
| harness | `node --test tests/unit/cert-fingerprint.test.js` |
| listeners | `env -u REUSE_RIG -u TEST_PATTERN CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js listeners` |
| security | `env -u REUSE_RIG -u TEST_PATTERN CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js security` |
| devices | `env -u REUSE_RIG -u TEST_PATTERN CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js devices` |
| perspective | `env -u REUSE_RIG -u TEST_PATTERN CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js perspective` |
| connection-browser | `env -u REUSE_RIG -u TEST_PATTERN CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js connection-browser` |
| opc | `env -u REUSE_RIG -u TEST_PATTERN CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js opc` |

Counts at 4.0.0 (review 10 fix): JUnit 541 (gateway and common) plus the build's
`testDownloadGuard`, Vitest 60 in 9 files, harness 6, real-gateway 119 across the six suites
(listeners 6, one of them the go2rtc restart check; perspective 22; connection-browser 18).
