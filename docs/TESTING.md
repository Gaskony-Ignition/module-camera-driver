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

They run against mocks and jsdom. Beside the live tests in the inventory below, they stand alone
for the token request pace at production timings (minutes of waiting live), the pinned-download
guard, the outage banner's live region and the JUnit suite's own row; every user action is
covered by a live test.

### Real-gateway suite (Docker and Node only)

```bash
./gradlew build                                  # makes build/CameraDriver-<version>.unsigned.modl
./gradlew build -Ptarget2027                     # makes build/CameraDriver-<version>-ignition2027.unsigned.modl
(cd tests && npm ci && npx playwright install chromium)
node tests/run.js                                # every tests/*.test.js, on Ignition 8.3.10 with the 8.3 file
node tests/run.js devices security               # just those files
IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 node tests/run.js   # every file, on 2027 with the 2027 file
node tests/refusal.js                            # 8.3.10 gets the 2027 file and must refuse it
IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 node tests/refusal.js   # 2027 gets the 8.3 file
```

**Two files, two Ignition versions.** The same code builds one file per Ignition version: the
2027 file differs only in `module.xml`'s `requiredIgnitionVersion` (`2027.2.0` for `8.3.0`) and its
name. `IGNITION_IMAGE` names the gateway image: unset it is `inductiveautomation/ignition:8.3.10`
and the run installs the 8.3 file; an image tagged `2027.` gets the 2027 file. Each file is picked
by its exact name (`CameraDriver-<version>.unsigned.modl`, `CameraDriver-<version>-ignition2027.unsigned.modl`,
the version read from `build.gradle.kts`), and before a container starts the rig reads that
file's required version and stops if it is not the image's major version. After the install the
rig reads the module's row on the gateway's Modules page (`/app/platform/system/modules` on both)
and stops unless it says the module is running. Ignition 2027 is Inductive Automation's beta: the
2027 file is tested on 2027.2.0-beta4 and beta5 only. `tests/refusal.js` installs the other version's file
the same way and passes (exit 0) only if the module is not running (its Modules row, and
`/data/camera-driver/health` answering 404) and the gateway's log says it requires another
Ignition version (`CAMDRV_MODL` may name a signed file for the other version instead). The
Designer suite (below) runs on 8.3 only, with the 8.3 file; no Designer check runs on 2027.

The suite starts its own gateway, MediaMTX and fake cameras on the local Docker daemon; nothing
needs to be running beforehand. Outside Docker it writes only temporary directories, which it
removes (and, with `KEEP_RIG=1`, the kept rig's details in the system temp directory).
Containers that write to the host run as the calling user, so a normal (non-root) user in the
`docker` group can run it and is left owning every file. The rig's Docker network has a fixed
subnet (10.213.77.0/24): one address in it is the reverse proxy the gateway is told to trust
(`camera.driver.trustedProxies`) and the address a test security zone covers. Before the module first
starts, the rig also puts a device saved under the 3.x type `com.onvif.driver.Camera`
(`LegacyCam`) in the gateway's configuration, as an upgraded gateway has it.

**Release run.** Build and sign the release as usual (`./gradlew clean build`, then
`./gradlew build -Ptarget2027`), so `build/` holds the signed `CameraDriver-<version>.modl` and
`CameraDriver-<version>-ignition2027.modl`, then, as a normal user in the `docker` group, run each
real-gateway suite's command from [Suites](#suites): each sets `CAMDRV_MODL` to the signed file for
its Ignition version by its exact name (`build/CameraDriver-<version>.modl` for the 8.3 rows,
`build/CameraDriver-<version>-ignition2027.modl` for `real2027`).
`node tests/run.js --release <suite>` instead finds the signed file for the gateway's version by
the same exact name (`CameraDriver-<version>-ignition2027.modl` when `IGNITION_IMAGE` names a 2027
image; it stops if that file is missing), sets `CAMDRV_MODL` to it, and refuses `REUSE_RIG` and
`TEST_PATTERN`.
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
`inductiveautomation/ignition:8.3.10` gateway (or the `IGNITION_IMAGE` one) (unsigned module, allowed with
`-Dignition.allowunsignedmodules=true`, commissioning clicked through with Playwright), the
CameraTest Perspective project (`tests/fixture.js`), and simulated cameras:

| Container | What it is |
|---|---|
| `camdrv-rtsp` | MediaMTX (`bluenviron/mediamtx:1.23.0-ffmpeg`) with ffmpeg test patterns at `rtsp://<ip>:8554/cam1` and `/cam2`, requiring the camera password (which contains `@ : / #`) |
| `camdrv-cam` | `tests/fake_camera.py` (`python:3.15.3-alpine`): ONVIF device, media and PTZ services, JPEG snapshot, MJPEG, an HTTPS port with a self-signed certificate; checks WS-UsernameToken digests and Basic credentials for real; `POST /_config` `{"moveDelay": 7}` makes a slow camera (ContinuousMove takes effect and is answered 7 s after it arrives) |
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

A failed real-gateway run keeps the gateway's own log (written to the container's stdout, so it
goes with the rig): `tests/run.js` saves `docker logs` of the gateway to a file in the temp directory
before the rig is removed, prints its path, and prints every go2rtc exit the module logged with
go2rtc's last output. Known open item: the 2027.2.0-beta4 run of 279f253 failed the two
devices.test.js go2rtc-cleanup cases once, with go2rtc's API refusing connections (go2rtc had
exited and was being restarted); it was not reproduced in at least seven 2027 runs since (one with a 3 s
go2rtc/port sampler), and that run's log was lost. The module now restarts go2rtc without ever
giving up, and the next such failure keeps its log.

The CameraTest project's identity provider is set in `tests/fixture-data/global-props.data.bin`,
Ignition's binary project-properties resource; `GlobalPropsGen.java` beside it regenerates it
with Ignition's own classes (compile it against the gateway SDK jars).

The suites and the command for each are in [Suites](#suites) below.

### Designer suite (the real Designer)

```bash
./gradlew build
node tests/designer.js              # the unsigned build in build/
node tests/designer.js --release    # the signed CameraDriver-<version>.modl in build/ (the 8.3 file, by name)
```

The release run is the `designer` row in [Suites](#suites): it sets `CAMDRV_MODL` to the signed
8.3 file by name and clears `DZ_RIG`; with `CAMDRV_MODL` set the suite refuses an unsigned file
and a kept rig, as `--release` does.

`tests/designer.js` opens the real Ignition 8.3 Designer (the Swing application, in the
`ignition-designer-web` container of the designer-drive tool) on a throwaway gateway on the `win`
test rig, with the module installed, a MediaMTX test pattern beside it and a Camera device
(`TestPattern`, RTSP only) reading it. Every step is X input into the Designer: it opens the
palette, drags both components onto a view, checks the Property Editor lists the viewer's props
with the defaults in `common/src/main/resources/camera-viewer.props.json`, types properties into
it and saves. `DESIGNER_DOCKER_HOST=ssh://win-host` runs the Designer container on SERVER-PC
instead of this machine; the win rig slot is reachable from there too.
Each check reads the saved `view.json` on the gateway; the last one signs in to a real
Perspective session (Playwright) and waits for the viewer to stream `TestPattern`. The rig, the
MediaMTX container and the Designer container (if the run started it) are removed at the end,
pass or fail. It stops at once if the Designer container is already running, so it never closes
someone else's Designer. `DZ_SHOTS=<dir>` saves a screenshot after each check; with
`DZ_README=1` as well it writes `docs/images/designer-perspective-palette.png`.

### README screenshots

The three web pictures in `docs/images` (`camera-devices-list.png`, `gateway-live-view-grid.png`,
`perspective-camera-viewer-grid.png`) come from a kept test rig, so they show the current UI
and only synthetic cameras: `KEEP_RIG=1 node tests/run.js listeners`, then
`node scripts/capture-readme-screenshots.js`. It creates four devices on the rig's two test
patterns, adds a showcase view to the CameraTest project, captures a 1366 x 640 window at 2x
(the unlicensed gateway's trial banner, and its then-empty banner list, hidden) and removes the devices again.
`designer-perspective-palette.png` comes from the Designer suite: `DZ_SHOTS=<dir> DZ_README=1 node tests/designer.js`.

## Action inventory

Every action a user or caller can take, one table (the release gate, `modules/test-gate.sh` in the
workspace, reads it). A row is covered only when the test named does the action on the real
surface (the gateway in Docker, a real browser, the simulated cameras) and checks the real
result; each Test cell starts with the file that holds it. An "uncovered" row says why.

| Action | Surface | Test | Suite |
| ------ | ------- | ---- | ----- |
| Every route refused without a session, and with a made-up camera token (15 routes) | HTTP API | `tests/security.test.js` "no session: ... is refused", "made-up camera token: ... is refused" | security, real2027 |
| `/auth-status` and `/mse-player.js` open, and say nothing about cameras | HTTP API | `tests/security.test.js` "no session: GET .../auth-status answers ...", ".../mse-player.js ..." | security, real2027 |
| `GET /auth-status` reflects the caller | HTTP API | `tests/security.test.js` "auth-status reflects the caller" | security, real2027 |
| `GET /health` names its caller: `idp:<user id>` for each signed-in user, two users differently; `""` for an Ignition API token | HTTP API | `tests/security.test.js` "/health names its caller: each signed-in user by their own id, two users differently", "Ignition API tokens: Read lets a token view cameras ..." | security, real2027 |
| Another user's session becoming the browser's (no sign-out between): the open Connection Browser starts its views afresh and clears Live View's per-user keys | Connection Browser | `tests/security.test.js` "Connection Browser: another user signing in in the same browser gets fresh views, none of the first user's"; `web-ui/src/App.test.tsx` "another user signing in clears what the last one left in this browser ...", "another user who signed in in another tab is noticed as soon as this tab is back ...", "a page loaded by another user (a full sign-in) clears what the last user left ...", "an answer older than one already handled is dropped ...", "a failure older than an answer already handled is dropped ...", "returning to the tab during an outage is not a failed attempt ...", "returning to the tab / another tab recording a user every 4 s during an outage neither hastens nor holds back the banner ..." (two cases), "held through an outage: the place of the view says what the banner says ...", "a late answer for this tab's user, after another tab recorded someone else, does not write this user back ...", "while another tab's record stays someone else and this tab's answers stay its own user: exactly 3 quick rechecks at 1 s, then the usual 5 s", "a second episode of another tab's record differing, after a match, gets its quick rechecks again", "after this tab's user really changes, a new episode ... gets its quick rechecks again", "a storage event that finds the record differing, while a timed check is pending, rechecks at 1 s ...", "another tab recording a different user is acted on at once ...", "a page with someone's data stored shows no view until the first answer ...", "the browser keeps only a SHA-256 of who used the page ..."; `web-ui/src/components/LiveGridView.bulk.test.tsx` "writes its events while the stored data is its own user's, and stops once another tab records someone else"; `web-ui/src/constants/storage.test.ts` (SHA-256 against the FIPS vectors and WebCrypto) | security, real2027 |
| The gateway cannot be reached: the banner's text goes into a polite `status` region that was already there, empty (the same element, and the only status carrying it); the region stays, empty again, once the gateway answers | Connection Browser | `web-ui/src/App.test.tsx` "the outage is announced by a live region that was there, empty, before it: the same element gets the text, and it is the only status with it" (jsdom; no screen reader is driven) | vitest |
| The test's second gateway user (SCIM) is removed and the Administrator role restored whatever fails: the work inside, a setup step after the user is made, a lost POST answer (user found by name), a DELETE that throws (the restore still runs, the test's own error surfaces) | Test harness | `tests/security.test.js` "second-user helper: a failure inside it leaves no user behind ...", "... a setup failure after the user is made (no such role) ...", "... a POST that made the user but did not answer 201 ...", "... a DELETE that throws neither skips the role restore ..." | security, real2027 |
| `GET /snapshot` (session) returns a JPEG | HTTP API | `tests/devices.test.js` "a password with @ : / # works for RTSP ..." | devices, real2027 |
| `GET /snapshot` (camera token) for its own camera; refused for another | HTTP API | `tests/perspective.test.js` "the token is for this component's camera only" | perspective, real2027 |
| `GET /stream` (MSE/fMP4) | HTTP API | `tests/connection-browser.test.js` "Inline stream: Copy gateway URL and Copy direct URI ..." (the copied gateway URL answers 200 video/mp4) | connection-browser, real2027 |
| `POST /webrtc` | HTTP API | `tests/perspective.test.js` "a stream viewer in error starts again by itself when a new token arrives" (a WebRTC-only viewer, transport asserted `webrtc`) | perspective, real2027 |
| `GET /devices` never carries credentials | HTTP API | `tests/security.test.js` "/devices and the device status never carry credentials" | security, real2027 |
| `GET /device/:name/status` reports Running / Error with reason | HTTP API | `tests/devices.test.js` "right address and password ...", "wrong password ...", "wrong address ..." | devices, real2027 |
| `GET /device/:name/status` with a token for another camera, also via `?device=` | HTTP API | `tests/perspective.test.js` "the token is for this component's camera only" | perspective, real2027 |
| `GET /device/:name/status` for a camera whose name the path encodes (`Gate Cam (2)`): its token works however the path spells it, a spelling that decodes to another name is refused | HTTP API | `tests/perspective.test.js` "a camera whose name the URL encodes: its token opens /device/<encoded name>/status, and only that camera" (the gateway's real path decoding; unit: `CameraAccessTest` "pathCameraIsTheContextsNameParameter") | perspective, real2027 |
| `GET /device/:name/test` | HTTP API | `tests/devices.test.js` "Test connection route: per-method results with reasons" | devices, real2027 |
| `GET /logs/gateway`: Write only, CSRF token, module-only even with `moduleOnly=false` | HTTP API | `tests/security.test.js` "log route: administrator gets only this module's lines, even with moduleOnly=false" | security, real2027 |
| `GET /logs/gateway` refused to a caller with Read but not Write | HTTP API | `tests/security.test.js` "Ignition API tokens: Read lets a token view cameras but not read the log ..."; "security zone: ... not read the log" | security, real2027 |
| `POST /ptz/move`, `/ptz/stop` with the session's CSRF token reach the camera (Timeout PT5S) | HTTP API | `tests/security.test.js` "CSRF: with the session token the move reaches the camera, with a 5 s timeout" | security, real2027 |
| `POST /ptz/move` without the CSRF token, or cross-origin, refused; camera not moved | HTTP API | `tests/security.test.js` "CSRF: a session-cookie PTZ POST without the CSRF token is refused ..." | security, real2027 |
| `POST /ptz/move` with a token from a component without PTZ, or a Read-only API token, refused | HTTP API | `tests/perspective.test.js` "the token is for this component's camera only"; security: "Ignition API tokens: ..." | perspective, real2027 |
| `GET /ptz/status` | HTTP API | `tests/security.test.js` "GET /ptz/status reports the camera's position and movement" | security, real2027 |
| `GET /health`, `/diagnostics`, `/metrics` answer a session | HTTP API | `tests/connection-browser.test.js` "Dashboard: ..." and "Diagnostics: ..." (the views load them) | connection-browser, real2027 |
| `GET /connection-browser`, `GET /player` pages | HTTP API | `tests/security.test.js` "GET /connection-browser and /player serve their pages to a signed-in user" | security, real2027 |
| CORS: no other origin, localhost included | HTTP API | `tests/security.test.js` "CORS: no other origin is let in with credentials, localhost included" | security, real2027 |
| Rate limit: spoofed `X-Forwarded-For` does not dodge it | HTTP API | `tests/security.test.js` "X-Forwarded-For from an untrusted caller does not dodge the rate limit" | security, real2027 |
| `camera.driver.trustedProxies` honoured | HTTP API | `tests/security.test.js` "camera.driver.trustedProxies: forwarded addresses are believed from the trusted proxy only" | security, real2027 |
| Ignition API token access (Read and Write levels) | HTTP API | `tests/security.test.js` "Ignition API tokens: Read lets a token view cameras but not read the log or move PTZ; Write gets the log" | security, real2027 |
| Security-zone access | HTTP API | `tests/security.test.js` "security zone: a zone given Read lets its address view cameras without signing in, not read the log" | security, real2027 |
| go2rtc sockets: API on 127.0.0.1:1984 only, 8555 for WebRTC, nothing on 8554/8443 | go2rtc | `tests/listeners.test.js` "go2rtc listens only on loopback for its API and on 8555 for WebRTC media" | listeners, real2027 |
| From the LAN: 1984, 8554, 8443 closed; RTSP DESCRIBE gets no stream | go2rtc | `tests/listeners.test.js` "from the LAN, go2rtc API, RTSP and SRTP ports are closed", "from the LAN, an RTSP DESCRIBE ..." | listeners, real2027 |
| On the host: go2rtc API refuses no/wrong credentials; `/api/config` does not exist | go2rtc | `tests/listeners.test.js` "on the gateway host, the go2rtc API refuses callers without its credentials" | listeners, real2027 |
| `go2rtc.yaml` readable by its owner only | go2rtc | `tests/listeners.test.js` "go2rtc.yaml, which holds the API password, is readable by its owner only" | listeners, real2027 |
| go2rtc exits by itself, twice: exactly one go2rtc is started again each time, never given up on after failures in a row (back-off capped at 64 s), it holds the API port, the stream plays; each exit is logged at WARN with go2rtc's last output (the head of a crash dump first), and no camera or go2rtc API password reaches the log | go2rtc | `tests/listeners.test.js` "go2rtc killed twice: the module restarts exactly one go2rtc, and the camera still streams" (SIGKILL, then SIGQUIT, whose goroutine dump and exit code 2 stand in for a Go panic); unit: `Go2RtcMonitorTest` (one monitor after two kills, `stop()` leaves no process; "failingManyTimesInARow_isStillRestarted_untilItRuns": seven failures in a row and it still runs; "crashLoop_logsOneError_atTheSixthFailureInARow": the one ERROR is logged when the sixth failure in a row is handled, gives that count (6) in its message, and is not logged again for the seventh or eighth; "backOff_doublesAndIsCappedAt32TimesTheBase": the exact waits up to the cap; "backOff_isResetByARunThatLivedPastTheThreshold"; "failedLaunches_keepBackingOffToTheCap_andTheExitIsLoggedOnce": a binary that is gone after one run) | listeners, real2027, junit |
| Create a Camera device | Device form | `tests/devices.test.js` every test creates its devices through the form, e.g. "right address and password: Running, ..." | devices, real2027 |
| Type list offers Camera only (no `com.onvif.driver.Camera`); "ONVIF Port" label | Device form | `tests/devices.test.js` "Device form: the type list offers Camera only ..." | devices, real2027 |
| Edit a device and save (password) | Device form | `tests/devices.test.js` "editing a device to the right password brings it to Running" | devices, real2027 |
| Edit SSL/TLS Validation Mode; the editor shows the saved choice | Device form | `tests/devices.test.js` "one TLS setting for every client: ..." | devices, real2027 |
| Delete a device | Device form | `tests/devices.test.js` every test's cleanup (waits until the row has left the device list) | devices, real2027 |
| Enabled off: device stops and its go2rtc stream is removed; on again | Device form | `tests/devices.test.js` "Enabled off: the device stops serving and its go2rtc stream is removed; on again brings both back" | devices, real2027 |
| Delete, or disable then delete, a device while it is still starting: no go2rtc stream or go2rtc.yaml entry left | Device form | `tests/devices.test.js` "deleted while still starting: ...", "disabled while still starting, then deleted: ..." | devices, real2027 |
| A go2rtc stream no running camera owns is removed (a device deleted while disabled has no shutdown) | Device form | `tests/devices.test.js` "a go2rtc stream no running camera owns is removed when a camera starts" | devices, real2027 |
| RTSP toggle and RTSP URL Override | Device form | `tests/devices.test.js` "a password with @ : / # works for RTSP ..." | devices, real2027 |
| Snapshot toggle and URL Override | Device form | `tests/devices.test.js` "one TLS setting ..." (HTTPS snapshot URL) | devices, real2027 |
| MJPEG toggle and MJPEG URL; no guessing without a URL | Device form | `tests/devices.test.js` "Test connection route ..." (MJPEG), "MJPEG is never guessed ..." | devices, real2027 |
| ONVIF / PTZ toggle | Device form | `tests/devices.test.js` "MJPEG is never guessed ..." (off), the others (on) | devices, real2027 |
| Use HTTPS + ONVIF Port 443 | Device form | `tests/devices.test.js` "one TLS setting ..." | devices, real2027 |
| Credentials sent only to the device's own host | Device form | `tests/devices.test.js` "credentials go only to the camera's own host, ..." | devices, real2027 |
| Connection Timeout | Device form | `tests/devices.test.js` "Connection Timeout bounds how long a check waits for a camera that does not answer" | devices, real2027 |
| Poll Interval | Device form | `tests/opc.test.js` "Poll Interval: the device polls the camera at the interval set (Status/LastUpdate)" | opc, real2027 |
| A camera that stops answering after it started: status Error with reason, Running when back | Device status | `tests/devices.test.js` "a camera that stops answering after it started shows Error with the reason, and Running when back" | devices, real2027 |
| A refused password is not retried until the device is saved; the status says so | Device status | `tests/devices.test.js` "a refused password is not retried until the device is saved (cameras lock accounts)" | devices, real2027 |
| One method refused, one working: Running says which method is not checked; the other is still checked every 30 s, so a camera that goes silent shows Error; the refused URL is not asked again | Device status | `tests/devices.test.js` "one method refused, one working: Running says so, and a camera that goes silent still shows Error" | devices, real2027 |
| An HTTP 403 is reported as a 403, not as a wrong password | Device status | `tests/devices.test.js` "a 403 is reported as a 403, not as a wrong password" | devices, real2027 |
| A new device starts promptly beside a dozen cameras that do not answer (rechecks on their own threads) | Device status | `tests/devices.test.js` "a dozen cameras that do not answer: a new device still starts promptly" | devices, real2027 |
| A 3.x device saved under `com.onvif.driver.Camera` after the upgrade | Device form | `tests/devices.test.js` "a device saved by 3.x under com.onvif.driver.Camera: ..." (not break-checked: what it checks is the gateway's own behaviour, which no change to the module can break) | devices, real2027 |
| Session not signed in: no token, viewer says "Sign in to view cameras" | Perspective | `tests/perspective.test.js` "a session that has not signed in gets no camera token, ..." | perspective, real2027 |
| Outputs written over by a late binding are put back (`status`, `error`, `transport`) | Perspective | `tests/perspective.test.js` "outputs overwritten by a late binding come back: ..." (the fixture's Clear outputs button does what a late binding does) | perspective, real2027 |
| Camera Viewer streams; `status`, `transport` outputs; `onStatusChange` fires | Perspective | `tests/perspective.test.js` "signed in: the viewer streams, ..." | perspective, real2027 |
| Token scoped to the component's camera, view routes only, no PTZ without `showPtzControls`, revoked with the component | Perspective | `tests/perspective.test.js` "the token is for this component's camera only" | perspective, real2027 |
| Token refused after the session signs out | Perspective | `tests/perspective.test.js` "the token stops working when the Perspective session signs out" | perspective, real2027 |
| PTZ pad: hold Pan right (move repeats, release stops), Tilt up, Zoom in | Perspective | `tests/perspective.test.js` "PTZ pad: holding Pan right moves the camera, releasing stops it" | perspective, real2027 |
| PTZ failure shown in the viewer | Perspective | `tests/perspective.test.js` "PTZ pad: a move the camera refuses is shown over the picture, not swallowed" | perspective, real2027 |
| PTZ pad hidden for a camera without PTZ | Perspective | `tests/perspective.test.js` "PTZ pad is not shown for a camera without PTZ, ..." | perspective, real2027 |
| PTZ pad (Perspective): the same hold logic as the Connection Browser pad (usePtzHold): the camera token on each command; a short tap's Stop not sent before the move's answer; a move answered after 8 s waited for; a held button's repeats on a slow camera dropped, the Stop next; a hold ended by its button's blur (Tab), the window's blur, touchcancel, with one Stop and no more repeats; two fingers; a Stop when the pad goes during a hold, nothing from one that never moved; a new camera during a hold stops the held camera with its own token; a refused command shown once | Perspective | `tests/perspective.test.js` "PTZ pad: a hold with Enter ends when Tab moves focus off the button ...", "PTZ pad: a touch hold that is cancelled ends ...", "PTZ pad: a hold on a slow camera stops promptly on release ..." (fake camera `moveDelay` 3; the Stop at the camera within 4.5 s of release, the camera stopped, no PTZ failed notice); `web-ui/src/perspective/components/CameraViewer.ptz.test.tsx` (12; "a new camera during a hold stops the camera that was held, with its token ...", "a new camera while the held camera's move is still unanswered ..." (the client side only: the Stop waits for that move and carries the old token, the precondition the gateway's stop grace is for; the grace itself is proven by the gateway tests in the PTZ route order row)) | perspective, real2027, vitest |
| PTZ route order: one command at a time per camera (keyed by the device, so across a reconnect); a move still waiting when a newer command comes in dropped (200, superseded) so a Stop waits only for the command the camera is answering; the camera's turn waited for 15 s at most (503), its answer 15 s at most (504, the turn kept until it answers); the client read once (503 when it is gone); another camera not held; a call that never ends (one that ignores an interrupt, as a socket read does) gives the turn back at its hold bound, which is above the client's SOAP deadline; a call's hold timer goes when it ends; after a shutdown no pool is made again (503) until startup; a PTZ token its component gave up still stops its camera for 45 s through the mounted `/ptz/stop` route (on the real gateway), with a move in flight, and after a second revocation, but does not view, move, or stop another camera; a failed move gives it back at once; module shutdown ends the PTZ call threads; a SOAP request given up after three device timeouts in all (a camera trickling its answer); no abort left queued once a request is answered; no deadline timer made again after shutdown (an IOException) until startup | HTTP API | `tests/connection-browser.test.js` "PTZ route: moves queued behind a slow one are dropped, the Stop is the next command at the camera, and the camera is left stopped" (fake camera `moveDelay` 7; a slow move, two more and a Stop straight to the route); `gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PtzHandlerTest.java` "stop_DuringASlowMove_...", "stop_OnAnotherCamera_...", "stop_AfterMovesQueuedBehindASlowOne_...", "stop_WhileTheCameraHangs_IsRefusedWith503...", "move_SlowerThanTheCallBound_Is504...", "move_WhenTheClientGoesBetween..._Is503...", "stop_OnANewClientAfterAReconnect_...", "stop_AfterACallThatNeverEnds_GetsTheTurnAtTheHoldBound", "stop_AfterAMoveThatFailed_ReachesTheCameraAtOnce", "shutdownCalls_InterruptsARunningCallAndEndsItsPool", "holdBound_IsAboveTheClientsSoapDeadline", "holdTimer_IsCancelledWhenTheCallEnds", "stop_WithATokenRevokedWhileAMoveIsInFlight_StillStopsThatCamera"; `gateway/src/test/java/com/gaskony/camera/gateway/onvif/ONVIFClientTest.java` "sendSoapRequest_ToACameraThatTricklesItsAnswer_IsGivenUpAtTheTotalDeadline", "shutdownDeadlines_RefusesRequestsUntilStartDeadlines", "sendSoapRequest_LeavesNoAbortQueuedOnceAnswered"; `SessionTokenStoreTest` "revokeOwner_LeavesAPtzTokenOnlyAStopOnItsCamerasForAWhile", "revokeOwner_Twice_KeepsTheStopRightOfAGivenUpToken", "revokeOwner_Again_DoesNotRenewTheStopGrace", "stopGrace_IsTheDocumented45Seconds"; `CameraAccessTest` "aGivenUpPtzTokenPassesTheStopCheckOnlyForItsCamera"; `tests/perspective.test.js` "a PTZ token its viewer gave up still stops its camera through /ptz/stop, and does nothing else" (the route as mounted); "holdTimer_SetAfterTheCallEnded_IsStillCancelled" (the race held open by test hooks); `ONVIFClientTest` "sendSoapRequest_WhenTheDeadlineTimerRefuses_FailsAsAnIOException" | connection-browser, real2027, junit |
| Save snapshot (with and without the overlay); `showSaveButton` false hides it | Perspective | `tests/perspective.test.js` "Save snapshot: downloads a JPEG, with the overlay off too" | perspective, real2027 |
| Save snapshot that cannot reach the gateway: "Snapshot not saved: ...", nothing downloads | Perspective | `tests/perspective.test.js` "Save snapshot that cannot reach the gateway: ..." (request blocked in the browser); unit: web-ui saveSnapshot.test.ts | perspective, real2027 |
| Camera in error: `error` output, `onError`, Retry | Perspective | `tests/perspective.test.js` "a camera in error: props.error says why, onError fires, Retry tries again" | perspective, real2027 |
| Browser rewrites `deviceName` / `showPtzControls`: no token for the new camera or PTZ | Perspective | `tests/perspective.test.js` "a camera named by the browser gets no token: ..." | perspective, real2027 |
| Browser rewrites the Camera Grid's `cameras` (one element, or the whole list): refused, the earlier token revoked, no token for the new camera | Perspective | `tests/perspective.test.js` "Camera Grid: a camera named by the browser gets no token: ..." | perspective, real2027 |
| A component that leaves the page stops asking for tokens | Perspective | `tests/perspective.test.js` "a camera component that has left the page stops asking for tokens" (request pace scaled to 1/20) | perspective, real2027 |
| Gateway silent past the retry cap, then back: the viewer plays again with no reload | Perspective | `tests/perspective.test.js` "after a long silence from the gateway the viewer plays again by itself, no reload" (pace scaled to 1/20) | perspective, real2027 |
| Token request pace: first retry 2 s, doubling to 15 s, then every 45 s after 8 unanswered; explicit request resets; dispose stops | Perspective | `web-ui/src/perspective/cameraAuth.test.ts` the production timings, unit level (jsdom) | vitest |
| `onError` once per error episode, again for another failing camera | Perspective | `tests/perspective.test.js` "onError fires once per error episode, ...", "onError fires again when the viewer moves to another failing camera"; unit: errorEpisode.test.ts | perspective, real2027 |
| A stream (WebRTC) viewer in error restarts by itself when a new token arrives | Perspective | `tests/perspective.test.js` "a stream viewer in error starts again by itself when a new token arrives" | perspective, real2027 |
| `mode`, `snapshotInterval` props | Perspective | `tests/perspective.test.js` every case: `snapshot` with `snapshotInterval` 1000, `auto`, `webrtc` (fixture views in tests/fixture.js) | perspective, real2027 |
| `objectFit` prop | Perspective | `tests/perspective.test.js` "objectFit: the picture is scaled as the property says (cover here, contain by default)" | perspective, real2027 |
| Camera Grid: cells stream; a cell's save button | Perspective | `tests/perspective.test.js` "Camera Grid: both cells stream, each cell saves its own snapshot" | perspective, real2027 |
| Camera Grid `columns`, `rows`, `gap`, `showOverlays` | Perspective | `tests/perspective.test.js` "Camera Grid: columns, rows and gap lay the cells out; showOverlays false hides the names" | perspective, real2027 |
| Designer: Camera Viewer and Camera Grid in the Perspective component palette, under Camera Driver | Designer | `tests/designer.js` "Palette: the Camera Driver group lists Camera Viewer and Camera Grid" | designer |
| Designer: drag Camera Viewer and Camera Grid from the palette onto a view and save | Designer | `tests/designer.js` "Palette: Camera Viewer dragged onto the view and saved lands in view.json", "Palette: Camera Grid dragged ..." | designer |
| Designer: a dropped Camera Viewer shows every prop of its schema in the Property Editor, each with its default | Designer | `tests/designer.js` "Property Editor: a dropped Camera Viewer shows every prop of its schema, with its default" | designer |
| Designer: Property Editor edits saved (viewer `objectFit`, grid `columns`) | Designer | `tests/designer.js` "Property Editor: the viewer's objectFit and the grid's columns, saved" | designer |
| Designer: `deviceName` set in the Property Editor is saved with no error in the view, and a session shows that camera | Designer | `tests/designer.js` "Property Editor: a deviceName set in the Designer is saved as the view's own, ...", "Session: the view saved from the Designer shows its camera in a signed-in session"; unit: CameraComponentDelegateTest | designer |
| Sidebar: each view; last view remembered | Connection Browser | `tests/connection-browser.test.js` "Sidebar: each view opens; the last view is remembered after a reload" | connection-browser, real2027 |
| Sidebar collapse/expand (button, Ctrl+B) | Connection Browser | `tests/connection-browser.test.js` "Sidebar: collapse and expand with the button and with Ctrl+B" | connection-browser, real2027 |
| Dashboard: Refresh Devices, View Cameras, Open Live View | Connection Browser | `tests/connection-browser.test.js` "Dashboard: Refresh Devices counts the cameras; ..." | connection-browser, real2027 |
| Cameras: status badges, Select device | Connection Browser | `tests/connection-browser.test.js` "Cameras: device cards show status; Select device filters to one" | connection-browser, real2027 |
| Cameras: Test connection | Connection Browser | `tests/connection-browser.test.js` "Cameras: Test connection lists each method with its result" | connection-browser, real2027 |
| Cameras: Copy URI (confirmation, no credentials) | Connection Browser | `tests/connection-browser.test.js` "Cameras: Copy URI says it copied, and the copied URI carries no password" | connection-browser, real2027 |
| Cameras: Snapshot (new tab) | Connection Browser | `tests/connection-browser.test.js` "Cameras: Snapshot opens a JPEG in a new tab" | connection-browser, real2027 |
| Cameras: Stream inline, PTZ pad, Stop button, Close | Connection Browser | `tests/connection-browser.test.js` "Cameras: Stream plays inline, the PTZ pad moves the camera, Stop ends it" | connection-browser, real2027 |
| PTZ pad: a command refused (403) for a stale CSRF token is sent once more with a fresh token; a Stop on release reaches the camera, no failure shown; a Stop refused with the fresh token too is sent no more and the 403 is shown; commands one at a time (a short tap's Stop not sent before the move's answer; a move refused while its Stop waits not sent again); a Stop released while a refused move waits for its fresh token, or while a move waits for its first token, goes out alone and last; a hold ends on the button's blur (Enter), the window's blur (Space, mouse) and touchcancel, with a Stop and no more repeats, and a blur with no hold sends nothing; a pad that goes during a hold or while a move waits sends a Stop (the waiting move dropped), and one that goes after its Stop or never moved sends nothing; only the holding button's release, blur, keyup or touchcancel ends a hold (two fingers: lifting the first leaves the second's hold running), a window blur ends any; a move answered after 8 s is waited for (PTZ POSTs give up after 40 s, not apiFetch's 5 s) | Connection Browser | `tests/connection-browser.test.js` "Cameras: a PTZ Stop refused for a stale CSRF token is sent again with a fresh one and reaches the camera" (the page's Stop leaves with a wrong `X-CSRF-Token`, which the real gateway refuses; the camera's log shows one Stop), "Cameras: a PTZ hold with Enter ends when Tab moves focus off the button ..." (Enter held, Tab pressed; the camera's log ends in its one Stop 4.5 s later), "Cameras: a PTZ touch hold that is cancelled ends ...", "Cameras: closing the stream during a PTZ hold stops the camera" (Enter held, the stream closed by a click event that leaves the focus; the log ends in Stop, the camera not moving), "Cameras: a short PTZ tap on a slow camera: the camera takes the move, then the Stop, and is left stopped" (the fake camera's `moveDelay` 7 s; the PTZ camera created with the default 10 s timeout), "Cameras: two fingers on the PTZ pad: lifting the first leaves the second holding; lifting the second stops the camera" (touch events on Pan right, then Tilt up); `web-ui/src/components/PtzPad.test.tsx` (18, the `apiFetch` mock giving up at its timeout as `apiFetch` does: "a Stop on release refused for a stale token ...", "a Stop refused with the fresh token as well ...", "a move refused while its Stop waits ...", "a Stop released while a refused move waits for its fresh token ...", "a Stop released while a move waits for its first token ...", "a Stop on a short tap is not sent before the move has been answered ...", "a pad that goes during a hold ...", "a pad that goes while a move waits for its token ...", "a pad that goes after its Stop ...", four "... ends: a Stop, and the 2 s repeat stops", "a slow camera: a move answered after 8 s is waited for ...", "two fingers ...", "another button's mouseup, mouseleave, blur, keyup or touchcancel ...", "a new camera during a hold stops the camera that was held ...", "a blur with no hold sends nothing"); `gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/PtzHandlerTest.java` "stop_DuringASlowMove_ReachesTheCameraOnlyAfterTheMove", "stop_OnAnotherCamera_IsNotHeldByASlowMove" | connection-browser, real2027, vitest, junit |
| Inline stream: Copy gateway URL / Copy direct URI | Connection Browser | `tests/connection-browser.test.js` "Inline stream: Copy gateway URL and Copy direct URI copy the URLs shown, without credentials" | connection-browser, real2027 |
| PTZ pad absent for a camera without PTZ | Connection Browser | `tests/connection-browser.test.js` "Cameras: a camera without PTZ gets no PTZ pad" | connection-browser, real2027 |
| Live View: grid size select, keys 1-4 | Connection Browser | `tests/connection-browser.test.js` "Live View: grid size select and keys 1-4 change the grid" | connection-browser, real2027 |
| Live View: cell select, Play, Snapshot, Stream All, Stop All | Connection Browser | `tests/connection-browser.test.js` "Live View: cell select, Play, Snapshot; Stream All and Stop All" | connection-browser, real2027 |
| Live View: Snapshot All, events panel (opened and closed from the header) | Connection Browser | `tests/connection-browser.test.js` "Live View: Snapshot All opens each assigned cell's JPEG; the events panel records the actions" | connection-browser, real2027 |
| Live View layout: 2x2 fits whole at 1366 x 640 (every tile inside the viewport and its card, no page scroll, no inner scroll bar); at 1920 x 1080 the room goes to the tiles | Connection Browser | `tests/connection-browser.test.js` "Live View: at 1366x640 the 2x2 grid fits whole with no page or inner scroll; at 1920x1080 the room goes to the tiles" (in the gateway's own page, banners included; the gateway's own left nav is not counted: on 2027 its menu scrolls at 640 px) | connection-browser, real2027 |
| Manage Groups: create (button, Enter), rename, delete, kept after reload | Connection Browser | `tests/connection-browser.test.js` "Live View: Manage Groups creates (button and Enter), renames and deletes a group" | connection-browser, real2027 |
| Diagnostics: log lines, Refresh (also while paused: one fetch, stays paused), Pause/Resume, Auto-scroll | Connection Browser | `tests/connection-browser.test.js` "Diagnostics: the administrator sees this module's log; Refresh, pause and auto-scroll work"; `web-ui/src/components/DiagnosticsView.test.tsx` "Refresh while paused ..." | connection-browser, real2027 |
| Diagnostics log: a burst of more than one page between refreshes shown whole, up to the 500 the panel holds (456, 500 lines); a bigger backlog (501, 1994 lines) shows the newest at once after a gap marker; the log starting again (ids from 1) picked up, by `newestId` alone when `logCreated` is missing or unchanged, and by `logCreated` once the new log has passed the panel's cursor; a log that cannot be read answers 503, not `newestId` 0; a gap marker cleared when the log starts again, and dropped once the lines before it have scrolled out; a log that starts again between the first page and the newest lines, or before the probe, mixes nothing in and is shown on the next refresh; one refresh at a time (a Refresh during one runs after it, the marker where the lines were skipped; a 10 s poll during one is skipped, not run after it); a CSRF session request that never answers times out at 5 s and is not kept, nor one answered with an error status or failing on the network: the log route refuses a request without the token (403, as the gateway does), the panel asks the session again and sends the request once more with the token; two failed session requests in a row give the session note, not the permission note, and the next refresh loads the log; a stale-token 403 asked again once with a fresh token and no permission note at any point, a second 403 shows the permission note, gone once a refresh is answered | Connection Browser, HTTP API | `gateway/src/test/java/com/gaskony/camera/gateway/servlet/handlers/GatewayLogHandlerTest.java` (the route on a real SQLite file: oldest first above `after`, paging while `hasMore`, `newestId`, `logCreated` the same past pruning and new for a recreated file, "whenTheLogCannotBeRead_noSuccessAndNoNewestId" with the file held by `BEGIN EXCLUSIVE`); `web-ui/src/components/DiagnosticsView.test.tsx` "a burst ...", "a backlog of exactly what the panel holds ...", "a backlog of one more ...", "a backlog bigger than the panel holds ...", "after the gateway's log starts again ...", "the log starts again (ids from 1) with logCreated missing ...", "... unchanged ...", "a new log that has grown past the cursor ...", "the log starts again after a gap ...", "500 more lines after a gap ...", "the log starts again between the first page and the newest lines ...", "the log starts again between the newest lines and the probe ...", "a Refresh while a refresh is in flight waits for it ...", "a 403 from a stale CSRF token ...", "a 403 with a fresh token as well ..."; `web-ui/src/components/DiagnosticsView.timers.test.tsx` (fake timers, the real `apiClient`, `fetch` stubbed, the log route refusing a request without the token) "a session request that never answers times out and is not kept ...", "two session requests in a row that never answer ...", "two session requests in a row answered with an error status ...", "a 10 s poll that comes while a Refresh is held is skipped ..."; `web-ui/src/utils/apiClient.test.ts` (a token kept for the page; a session with no token kept; one that times out, is answered 503 or fails on the network unavailable and asked again; the 5 s timeout); `tests/connection-browser.test.js` "Diagnostics: when the gateway session cannot be read the administrator gets the session note ..." (on the real gateway: one log request with a wrong token, then the session answered 503; both refused) | junit, vitest, connection-browser, real2027 |
| Diagnostics log on a real gateway: 520 lines between two refreshes (more than the panel holds); one Refresh shows the first page above the cursor, a "Lines skipped" marker, then the newest 300, each checked against `system_logs.idb` | Connection Browser | `tests/log-restart.test.js` "Diagnostics log: more lines between refreshes than the panel holds: the newest at once, after a gap marker" (paced at 200 lines a minute for the rate limit) | log-restart, real2027 |
| Diagnostics log across a gateway restart with a new log: `system_logs.idb` deleted and the gateway restarted with the panel open (paused, polled by Refresh), the panel's page shows its sign-in card (its health check refused) before anyone signs in again, and after signing in again in the same browser the card goes and the panel is the same one, still paused; the panel shows exactly the new log's entries. Case 1: the next poll comes while the new log is below the panel's cursor; case 2: the new log is grown past the cursor first. Each case asserts its own condition from the poll's `newestId`. The first Refresh after the restart gets a 403 for the ended session's CSRF token and, in the same Refresh, asks again with a fresh one: no permission note | Connection Browser | `web-ui/src/App.test.tsx` (a session that ends after the app was connected keeps the views mounted under the card; signed out from the start, the card alone; a network error while covered leaves the card up; another user signing in gets new views; live video stopped while covered and started again; no skip link and the focus on the card's link while covered; the focus taken once, not taken back by later checks), `web-ui/src/components/GridCell.session.test.tsx` (no snapshot refresh while signed out; a playing cell's stream stopped and started again; a cell gone while signed out not started again), `web-ui/src/components/InlineStream.session.test.tsx` (stopped while signed out and started after; closed while signed out, not started again), `DiagnosticsHandlerTest` "callerOf_aWebSessionUser_isItsIdpAndUserId", "callerOf_noWebSession_isEmpty"; `tests/log-restart.test.js` "Diagnostics log: the gateway restarted with a new log, the panel's next poll below its cursor ...", "... the new log has grown past the panel's cursor before its next poll ..." (runs after every other file: it restarts the gateway) | log-restart, real2027 |
| Diagnostics: level filter | Connection Browser | `tests/connection-browser.test.js` "Diagnostics: the level filter shows only that level" | connection-browser, real2027 |
| Dedicated Page | Connection Browser | `tests/connection-browser.test.js` "Dedicated Page opens the stand-alone app in a new tab" (found by its accessible name, which starts with the visible text; unit: web-ui Sidebar.test.tsx) | connection-browser, real2027 |
| Read DeviceInfo | OPC UA | `tests/opc.test.js` "OPC UA read: DeviceInfo holds what the camera reported" | opc, real2027 |
| Read Status, Services | OPC UA | `tests/opc.test.js` "OPC UA read: Status and Services" | opc, real2027 |
| Read MediaProfiles (no credentials in URIs) | OPC UA | `tests/opc.test.js` "OPC UA read: MediaProfiles carry the stream details, and URIs carry no credentials" | opc, real2027 |
| Write PTZ SetPan/SetTilt/SetZoom moves the camera; PTZ/Pan follows | OPC UA | `tests/opc.test.js` "OPC UA write: PTZ SetPan, SetTilt and SetZoom move the camera" | opc, real2027 |
| Read StreamInfo of a URL-only camera (credentials removed) | OPC UA | `tests/opc.test.js` "OPC UA read: StreamInfo of a URL-only camera, with credentials removed from the URL" | opc, real2027 |
| `Status/ConnectionStatus` turns Error when the camera stops answering, Connected when back | OPC UA | `tests/opc.test.js` "OPC UA read: Status/ConnectionStatus turns Error when the camera stops answering, Connected when back" | opc, real2027 |
| Release run: the signer's certificate read from `certificates.p7b` (five forms); a module naming a licence refused | Test harness | `tests/unit/cert-fingerprint.test.js` "fingerprint from ..." (five tests), "a module that names a licence is refused ..." | harness |
| Build: a pinned binary's download answered with an HTML page (bot check, captive portal) or other text fails "Download blocked", with no checksum-mismatch message and nothing at the shipped path | Build (Gradle) | `gateway/build.gradle.kts` task `testDownloadGuard` (run by `./gradlew test`): `fetchPinned` against a loopback HTTP server, with a real zip as the control | junit |
| A gateway refuses the other Ignition version's file: 8.3.10 given the 2027 file, 2027.2.0-beta4 given the 8.3 file; the module does not run (Modules row, `/data/camera-driver/health` 404) and the gateway's log says it requires another version | Install | `tests/refusal.js` (one run per direction) | refusal83, refusal2027 |
| Unit level: access strategies, token store, CORS, rate limiter, credential encoding, ONVIF client and auth, go2rtc config, go2rtc restart monitor and output redaction, Perspective delegate (browser writes refused, Designer writes accepted: `CameraComponentDelegateTest`) | Gateway (JUnit) | `gateway/src/test/java/com/gaskony/camera/gateway/auth/SessionTokenStoreTest.java` and the other classes under gateway/src/test and common/src/test | junit |

## Suites

Each command runs from the repository root with bash and exits 0 only when every test in the
suite passed. The real-gateway suites are the release run, on the signed file for their Ignition
version: each sets `CAMDRV_MODL` to that file by its exact name, the version read from
`build.gradle.kts` — `build/CameraDriver-<version>.modl` for the seven 8.3 rows,
`build/CameraDriver-<version>-ignition2027.modl` for `real2027` — so it names exactly one path
(never `*.unsigned.modl`, never the other Ignition version's file, never another version's file
left in `build/`; `build/*.modl` would also match the 2027 file). `tests/rig.js` then installs that
file, stops at once if it is missing, unsigned or requires another Ignition major than the image,
and starts the gateway without `-Dignition.allowunsignedmodules=true`; `env -u` clears
`REUSE_RIG` and `TEST_PATTERN` (and, on the 8.3 rows, `IGNITION_IMAGE`, so they run on 8.3.10),
so a pass covers every test on a fresh gateway. `real2027` is every real-gateway test file (those
of the seven rows above) in one run on Ignition 2027.2.0-beta4 with the signed 2027 file
(`./gradlew build -Ptarget2027`); 2027 is Inductive Automation's beta. Run the real-gateway rows
one after the other: each starts its own gateway. Everyday runs use `node tests/run.js <suite>`
and the unsigned build.
`refusal83` and `refusal2027` are the exception that names the other version's file on purpose:
each gives `tests/refusal.js` the signed file for the other Ignition version by its exact name
(`build/CameraDriver-<version>-ignition2027.modl` on 8.3.10, `build/CameraDriver-<version>.modl` on
2027.2.0-beta4) and exits 1 if that file is missing, unsigned or not the other version's, or if the
gateway runs it.

| Suite | Command |
| ----- | ------- |
| junit | `./gradlew test` |
| vitest | `./gradlew :web-ui:frontendTest` |
| harness | `node --test tests/unit/cert-fingerprint.test.js` |
| listeners | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js listeners` |
| security | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js security` |
| devices | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js devices` |
| perspective | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js perspective` |
| log-restart | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js log-restart` |
| connection-browser | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js connection-browser` |
| opc | `env -u REUSE_RIG -u TEST_PATTERN -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/run.js opc` |
| real2027 | `env -u REUSE_RIG -u TEST_PATTERN IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts)-ignition2027.modl" node tests/run.js` |
| designer | `env -u DZ_RIG -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/designer.js` |
| refusal83 | `env -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts)-ignition2027.modl" node tests/refusal.js` |
| refusal2027 | `env IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 CAMDRV_MODL="$PWD/build/CameraDriver-$(sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts).modl" node tests/refusal.js` |

Counts after GAS-632: JUnit 582 (gateway and common) plus the build's
`testDownloadGuard`, Vitest 150 in 18 files, harness 6, real-gateway 140 across the seven suites
(security 51; listeners 6, one of them the go2rtc restart check; perspective 26;
connection-browser 26; log-restart 3).
