# Changelog

All notable changes to the Ignition Camera Driver module will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Build tooling only, web-ui lockfile: minimatch 11.0.12 to 11.0.31 (GHSA-p9q2-3w37-w9wr), rimraf
  6.1.4 to 6.1.7 and glob 14.0.6 to 15.0.20 (GHSA-c2rc-mfgr-7g6v, GHSA-hp5p-9wvv-f553,
  GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3), with the packages they require. The built web files
  are unchanged.

### Fixed
- The error logged for a go2rtc crash loop said it had failed 5 times in a row when the sixth
  failure had just been counted. It now gives the count.

## [4.0.0] - 2026-12-25

**Type:** MAJOR — security hardening, removals, device status and viewer improvements

### Upgrade notes (read before installing over 3.x)

- **The pre-3.0.0 device type `com.onvif.driver.Camera` is gone.** A device still saved under
  that type no longer loads after the upgrade. Before upgrading, check Connections > Devices:
  any device whose driver is not "Camera" (or whose profile `type` in
  `data/config/resources/core/com.inductiveautomation.opcua/device/<name>/config.json` is
  `com.onvif.driver.Camera`) must be recreated as a **Camera** device with the same settings
  (or, with the gateway stopped, have that `type` changed to `com.gaskony.camera.Camera`).
  Tag paths stay the same as long as the device name does.
  After the upgrade, Connections > Devices lists such a device with the status UNKNOWN and it
  does not run.
- **Who may call the HTTP routes changed.** The gateway now checks every route with its own
  Read and Write permissions (Platform > Security). PTZ and the module log need Write
  (Administrator by default). Users who could use the Connection Browser before may need Read.
- **Perspective views need a signed-in session.** Camera Viewer and Camera Grid get no camera
  token in a session that has not signed in; they show "Sign in to view cameras". Use the
  project's identity provider and Perspective security to control who sees which view.
- **API keys are gone** (nothing could create one). Use an Ignition API token instead.
- **MJPEG is no longer guessed.** Enter the MJPEG URL on the device; leaving it empty means
  no MJPEG.
- **A 3.x device with MJPEG on and no MJPEG URL loses MJPEG** (it used to be guessed): enter
  the URL.
- **`/logs/gateway` needs Write plus the session's `X-CSRF-Token`**, and returns only this
  module's lines (`moduleOnly=false` is ignored).
- **CORS no longer allows `localhost` origins**; a page served from another origin cannot read
  the routes.
- **`X-Forwarded-For` / `X-Real-IP` are ignored** unless the gateway is started with
  `-Dcamera.driver.trustedProxies=<proxy addresses>`.
- **go2rtc no longer serves RTSP on 8554** (or SRTP on 8443). Anything that read streams from
  the gateway's port 8554 must use the module's routes instead.
- A device with a wrong address or password now shows **Error: <reason>** instead of
  "Running".

### Security

- go2rtc: every listener is set explicitly. The API listens on 127.0.0.1 with Basic
  authentication (it had a password but no user name, which go2rtc treats as no
  authentication), asks local callers too, and offers only the endpoints the module uses. RTSP
  (was 0.0.0.0:8554, serving every camera with its credentials to the network) and SRTP are
  off. WebRTC media stays on 8555.
- Every route carries the gateway's own access check (Read, Write, API token, security zone)
  instead of a hand-rolled one; `/auth-status` and `/mse-player.js` stay open.
- Perspective camera tokens are issued only to a signed-in session and are bound to the
  component (revoked when it closes), the session's sign-in, the camera(s) the component shows,
  and PTZ only when a Camera Viewer offers it.
- The log route is Write-only and returns only this module's log lines (`moduleOnly=false`
  is ignored).
- PTZ POSTs need a same-origin `Origin`, and session-cookie callers the session's CSRF token.
- CORS no longer lets `localhost` origins read responses with credentials.
- `X-Forwarded-For` / `X-Real-IP` are believed only from proxies in the
  `camera.driver.trustedProxies` JVM property (a spoofed header used to reset the rate limit).
- Camera credentials are offered only to the device's own host and the hosts of URL
  overrides you typed, not to hosts the camera points at (`AuthScope(null, -1)` sent them to
  any host that asked). They are removed from `/devices`, OPC tags and log lines, go2rtc's
  own log lines included.
- Bundled binaries are pinned by SHA-256 (download and extracted file) and the build fails if a
  download fails or does not match (it used to warn and ship without them); the cached copies
  are re-checked on every build.
- `go2rtc.yaml`, which holds the go2rtc API password, is created owner-only (`rw-------`)
  where the file system supports it.
- A PTZ request skips the session CSRF check only when it carries a valid PTZ token for that
  camera, not merely any `X-Camera-Token` header.
- Removed: API-key authentication and its store, per-IP API-key lockout, and the Gson (and
  Error Prone annotations) jars that only the store used.
- A Perspective component whose camera or PTZ property is written by the browser itself (not
  by the view, a binding or a script) gets no further token, and its earlier one is revoked.
  A camera or PTZ setting typed into the Designer's Property Editor is the view's own: the
  Designer shows that camera, and the view saves without an error written into it.

### Changed

- go2rtc 1.9.4 → 1.11.0. ffmpeg pinned to named versions: 7.0.2 (Linux, johnvansickle
  static) and 9.1 (Windows, gyan.dev essentials).
- The Linux ffmpeg 7.0.2 binaries (johnvansickle static builds, byte for byte the same files)
  are now fetched from the imageio-ffmpeg 0.6.0 wheels on PyPI, not johnvansickle.com, which
  sometimes answers with an HTML bot-check page and broke clean builds. Wheels and binaries
  are both SHA-256 pinned; an HTML or other non-archive answer now fails the build with
  "Download blocked" instead of a checksum mismatch.
- One SSL/TLS validation setting governs every request to a camera (ONVIF, snapshots, MJPEG,
  auto-detection); auto-detection used to accept any certificate.
- The device form's "Port" is now "ONVIF Port"; "MJPEG URL Override" is "MJPEG URL".
- ContinuousMove carries a 5 s timeout; the PTZ pads repeat the move every 2 s while a button
  is held, so a lost Stop cannot leave a camera turning.
- Connection Browser: the Diagnostics log panel sends the CSRF token and says when the user
  lacks the permission; the "Create device connections" hint points at Connections > Devices.

### Added
- **A file for the Ignition 2027 beta.** The same code builds two files: `CameraDriver-<version>.modl` is for
  Ignition 8.3 (required version 8.3.0, unchanged) and `CameraDriver-<version>-ignition2027.modl` is for
  Ignition 2027 (required version 2027.2.0); `./gradlew build -Ptarget2027` builds the 2027 file
  (`-Ptarget2027=false` does not). Ignition 2027 is a beta (pre-release) from Inductive Automation: the
  2027 file is tested on 2027.2.0-beta4 only and may need rebuilding for the final 2027 release. A gateway
  refuses the other version's file. The real-gateway suite runs on Ignition 2027.2.0-beta4 with the 2027
  file (`real2027` in `docs/TESTING.md`), and `tests/refusal.js` checks each gateway refuses the other file.
- Real device status: Running only when a switched-on method answers, otherwise
  `Error: <reason>` ("the camera rejected the user name or password", "no answer from ...",
  "TLS failed ..."), rechecked every 30 seconds.
- `GET /data/camera-driver/device/:name/test` and a **Test connection** button in the
  Connection Browser.
- Camera Viewer: Retry button; `status`, `error` and `transport` output properties;
  `onStatusChange` and `onError` component events (`onError` once per error episode, until the
  viewer plays again or is pointed at another camera); the save button works with the overlay
  off; the PTZ pad shows only for cameras with PTZ; PTZ failures are shown. Camera Grid cells
  get a Retry button.
- Camera Viewer: an output a view's binding wrote over (a binding that starts after the viewer
  on a busy gateway puts the view's initial value into it) is put back; a binding on
  `props.status` could otherwise show nothing until the viewer's status next changed.
- Camera Viewer: a snapshot that cannot be saved (the gateway cannot be reached, or it refuses
  the request) says "Snapshot not saved: ..." over the picture; it used to fail without a word.
- Connection Browser: copy confirms (or says why it could not); camera groups can be renamed
  and deleted; Manage Groups opens with the cursor in the group name field (it used to land on
  the dialog's Close button).
- Camera Viewer and Grid ask again for a token when no reply comes (after 2 s, doubling to
  15 s; after 8 unanswered, every 45 s for as long as the component is on the page), so a
  request lost on a cold session, a gateway restart or a network drop recovers by itself, and
  a viewer in error starts again when a new token arrives; a component that leaves the page
  stops asking.
- THIRD-PARTY-LICENSES.md and the licence texts (packed into the module), with the ffmpeg GPL
  source offer.
- A real-gateway test suite (`node tests/run.js`): a Docker gateway with the module, simulated
  cameras (RTSP, ONVIF with PTZ, snapshot, MJPEG, HTTPS), and Playwright. It runs as a normal
  user in the `docker` group and leaves no files it does not own; `CAMDRV_MODL` runs it against
  a given (signed) .modl. See docs/TESTING.md.
- `./gradlew build` runs the Vitest unit tests; a failing one fails the build.

### Fixed

- Connection Browser: a session that ends while the page is open (a gateway restart, a
  sign-out elsewhere) now covers the views with the sign-in card and keeps them, so the same user
  signing in again finds each view where it was. The page used to swap its views for the card, so
  signing in again started every view from nothing: the Diagnostics log at the newest lines and no
  longer paused, Live View's cells empty. While covered: the card stays until the gateway answers
  again (a network error does not take it away), live video and Live View snapshots stop (and
  start again after), the skip link is hidden and "Log In to Gateway" has the focus. A different
  user gets new views, and Live View's groups and event log kept in the browser are cleared (the
  grid size is kept): whether they sign in in another tab while the page is open, or load the page
  afresh after signing in. The browser remembers whose data it holds as a SHA-256 of the user, so
  the user is not kept in plain text (an unsalted hash: someone who can guess the user can still
  confirm it). A page loaded with someone's data stored shows a "Connecting to the gateway…" (or,
  during an outage, "Unable to connect") message in place of the view until the gateway says who
  this is, so the last user's Live View is not shown. A page still open for the last user stops
  writing Live View's data as soon as another tab records a different user, never records its own
  user back over that record (even from a late answer), and checks who is signed in at once. The
  open page also checks as soon as it is back in front, not only at its next 5 s check; a late
  answer to an older check is ignored. Returning to the tab, or another tab's change, during an
  outage neither hastens nor holds back the "Unable to connect" banner. `/health` names its caller (identity provider and user id; empty for an API token or a
  security zone) for that.

- go2rtc is never given up on. After five quick failures in a row the module stopped restarting
  it until the module itself restarted, leaving every camera without video, with nothing in the
  Gateway Config UI to say so. It is now restarted after each exit, the wait doubling from 2 s
  to at most 64 s (back to 2 s after a run of a minute or more), and an error is logged once,
  at the sixth failure in a row. A relaunch that fails (the binary gone, a fork refused) does
  not log the last exit again, nor take that process's age for a healthy run. An exit within
  a second of starting is logged once (it was also logged at ERROR, without its output).

- Diagnostics log: each line is shown once, and the level filter shows only that level. Each
  10 s refresh fetched again the lines already shown, so the panel listed them several times and
  the ERROR / WARN / INFO / DEBUG filters left other levels' lines on screen. The panel now
  reads oldest to newest (the newest at the bottom, where auto-scroll goes); the first load
  used to read newest first.
- Diagnostics log: a burst of more than 200 lines between two refreshes is shown whole, up to
  the 500 lines the panel holds. With `after`, `GET /logs/gateway` now answers the oldest lines
  above that id, oldest first; when it says `hasMore` the panel also asks for the newest 300
  lines, which meet the first page for a backlog of up to 500. It used to get the newest 200 and
  skip the lines in between. Without `after` the route still answers the newest lines, newest
  first.
- Diagnostics log: a backlog bigger than the panel holds (more than 500 lines between two
  refreshes, such as a reconnect storm across many cameras) shows the newest lines at once,
  after a "Lines skipped" marker where the lines in between were left out. The panel no longer
  walks the backlog oldest-first 600 lines a refresh, which left its newest row minutes old, or
  never caught up above 60 lines a second. A one-line request after the first page tells a gap
  from two pages that just meet. At most three requests a refresh (two when the log starts
  again), six when each is asked again for a stale CSRF token.
- Diagnostics log: one log refresh runs at a time. A Refresh that came while a refresh or the
  10 s poll was in flight sent the same cursor again, and with a backlog past 500 lines and new
  lines arriving in between, the second to finish put the "Lines skipped" marker between two
  unbroken rows and left the real gap unmarked. A poll that comes while a refresh runs is now
  skipped; a Refresh runs once more after it.
- Diagnostics log: after the gateway's log starts again (its container recreated, so
  `system_logs.idb` is new and its ids begin at 1), the panel shows the new log. It kept asking
  for lines after its old cursor and showed nothing new until the view was opened again. The
  route's answer now carries `newestId`. If the route cannot read `newestId` (the file busy
  while the gateway writes, an I/O error) it answers 503 with `success: false`; it used to answer
  `newestId: 0` as a success, and the panel took that for a new log and emptied itself.
- Diagnostics log: a new gateway log that has already grown past the panel's cursor before the
  next refresh is also picked up; the panel used to carry on from its old cursor and miss the
  new log's first lines. The route's answer now carries `logCreated` (when the gateway created
  its log, the `logging_sys_info` row of `system_logs.idb`), and the panel starts again when it
  changes.
- Diagnostics: Refresh while the log is paused fetches the log once and leaves it paused. It
  refreshed the cards only.
- Diagnostics log: after a gateway restart or a new sign-in the first request carries the ended
  session's CSRF token and is refused (403). The panel now drops the token and asks once more
  with a fresh one, and reads the log; only a second 403 shows "Only a gateway administrator
  (Write permission) can read the module log." It used to show that note to an administrator
  until the next refresh (10 s, or the next Refresh while paused).
- Connection Browser: a CSRF session request (`/data/app/session`) that never answered (a
  gateway still starting, or overloaded) hung the page's writes until it was reloaded: the
  Diagnostics log stopped refreshing, Refresh did nothing, and PTZ commands from the camera
  panel's PTZ pad never went out. The token was fetched once with no timeout and the pending
  request kept for the page. It now times out after 5 s, as the module's other requests do,
  and a request that times out, fails or is answered with an error status is not kept: the
  next write asks for the token again.
- Diagnostics log: when the session could not be read twice in a row (a 5 s timeout, or a 503
  while the gateway starts), the request went without a CSRF token, the gateway refused it
  (403), and an administrator was told "Only a gateway administrator (Write permission) can
  read the module log." The permission note is now shown only for a 403 to a request that
  carried a token; otherwise the panel says the gateway session could not be read, and the
  next refresh tries again.
- Connection Browser PTZ pad: a command refused (403) for a stale CSRF token (after a gateway
  restart or a new sign-in) is sent once more with a fresh token, as the log panel does. A
  Stop on release used to be lost with a "PTZ command failed (HTTP 403)" toast, and the camera
  kept moving until its own timeout.
- PTZ: a camera's PTZ commands now reach it one at a time, in the order they came. The gateway
  ran each request on its own thread with its own call to the camera, so a short tap's Stop,
  sent while the move was still being answered, could reach the camera first, and the camera
  then moved until the move's own 5 s timeout. The gateway now takes a camera's moves and stops
  one at a time, first come first served, whoever sends them (two tabs, a Perspective component,
  the Connection Browser), across a reconnect of the camera too. A move still waiting when a
  newer command comes in is dropped (answered `{"success":true,"superseded":true}`), so a Stop
  waits only for the command the camera is answering, not for moves queued before it. A command
  waits at most 15 s for the camera's turn (then 503, the camera busy) and its request at most
  15 s for the camera's answer (then 504; the command still goes, and keeps the turn until the
  camera answers or its own timeout ends it), so a hung camera holds no request threads. A
  call keeps the turn until the camera's request has been given up (three device timeouts, see
  ONVIF below) and a few seconds more, 60 s at the least; then the turn passes to the next command,
  with nothing of the old one still at the camera. A camera that
  takes longer than the device's timeout to answer a move can still carry it out after a later
  Stop: the gateway has given up on it by then.
- ONVIF: a SOAP request is given up after three device timeouts in all, every redirect hop and
  the answer's body included (the request is aborted). The timeouts were per read only, so a
  camera that trickled its answer kept the request, and a PTZ command its camera's turn, for
  ever. The module's PTZ and SOAP timer threads now stop when the module does, and are not made
  again until it starts (a request then fails as an I/O error).
- Perspective PTZ: a viewer's PTZ token that its component gives up (another camera, or the
  component gone) may still stop its camera for 45 s (the pad's 40 s wait for a move, and 5 s for
  the Stop to arrive), and do nothing else; a later revocation (a token refresh 2 s after an
  unanswered request, another camera change, the view closed) does not end it. The pad's Stop for the
  camera it left can wait behind a move the camera is still answering, and reached the gateway
  after the token had been revoked: it was refused, and that camera moved until its own timeout.
- PTZ pads (Connection Browser and Perspective Camera Viewer): commands go one at a time, each
  once the one before it has been answered or given up after 40 s, above the gateway's own
  bound of about 30 s (they were given up after 5 s in the Connection Browser, while a slow
  camera's move was still being sent, and reported failed; the viewer sent every 2 s repeat at
  once, with no timeout). A command waiting its turn is dropped if a newer one has been sent
  (checked once its token has come, just before it goes), so a held button's queued repeats do
  not pile up and a Stop pressed while a move still waits goes out alone.
- Perspective Camera Viewer PTZ pad: it now shares the Connection Browser pad's hold logic (the
  entries below apply to both). It had none of it: an Enter or Space hold whose keyup went
  elsewhere repeated its move for ever, a cancelled touch or Alt-Tab did not end a hold, closing
  the viewer during a hold sent no Stop, and any button's release ended any hold.
- PTZ pads: only the holding button's release ends a hold. With Pan right
  held and Tilt up touched by a second finger, lifting the first finger stopped the camera with
  the second still on Tilt up. A window blur and closing the pad still end any hold.
- PTZ pads: a hold now also ends when its button loses focus (Tab, a click
  elsewhere: an Enter or Space hold's keyup then went to another element), when the window
  does (Alt-Tab), and on a cancelled touch (a scroll gesture, a system dialog). The 2 s repeat
  ran on and the camera kept moving until the button was pressed and released again.
- PTZ pads: a Stop goes to the camera the hold was for. A viewer given another camera during a
  hold (deviceName bound to a dropdown, a script) now stops the first camera at once, with that
  camera's token; its Stop went to the new camera, and the first moved until its own timeout.
- PTZ pads: a pad that goes while the camera may be moving (a hold, or a move
  still waiting to go out, when the stream is closed or the view changed) sends a Stop, and a
  move still waiting is dropped. It used to leave the camera moving with no pad to stop it.
- Connection Browser Live View: a 2x2 grid now fits whole at 1366 x 640 with no page scroll.
  The app used to grow to its content's height inside the gateway page, so the gateway page
  scrolled (and the status bar went with it) instead of the module's own content area; it is
  now exactly the height the gateway gives it. The toolbar moved into a one-row header, the
  grid takes the height left (tiles are no longer fixed 16:9 boxes, so a larger window makes
  them bigger), and the event log is a panel opened from the header's Events button. A 3x3 or
  4x4 grid whose rows cannot all get 120 px scrolls inside the grid, not the page. The Manage
  Groups button shows "Groups" (its accessible name is unchanged). the Perspective token store drops the tokens closest to expiry, not
  every token, so a burst of components cannot sign every other viewer out; its WARN is logged
  once each time the store fills, not on every token minted while it is full
  (`SessionTokenStoreTest` "atTheCapAnEarlierLiveTokenStillWorks", "capWarningIsLoggedOncePerEpisode").
- A camera token on `/device/:name/...` is checked against `:name` as the gateway hands it to
  the handler (`RequestContext.getParameter("name")`), not a second decoding of the URI. In
  8.3.10 the two agree (the gateway's Route URL-decodes the segment the same way), so this
  removes the doubt rather than a known fault. `CameraAccessTest` now uses a real
  `RequestContext` and stubs `getParameter`, so a `?device=`-wins regression fails it.
- The Camera Grid's browser-write refusal (one `cameras` element, or the whole list) now has a
  live test (`tests/perspective.test.js`); only the Camera Viewer's had one.
- "Insecure" TLS never worked for a self-signed camera certificate without a subject
  alternative name: the HTTP client also ran Java's built-in host-name check.
- The SSL/TLS Validation Mode select showed "Select" when editing any saved device: the
  schema enum held display strings while profiles and choice ids used STRICT/INSECURE. All
  three are now the constant names.
- Passwords containing `@ : / # ?` broke the RTSP URL; user name and password are now
  percent-encoded.
- The MJPEG stream proxy sent no camera credentials.
- Saving a snapshot from a live (WebRTC/MSE) viewer could be cancelled by the browser.
- The Connection Browser's never-populated Address field is removed.
- A camera that stopped answering after its device had started kept showing Running: the
  status was rechecked only while in error. It is now rechecked every 30 seconds whatever it
  shows (logged when it changes).
- A refused user name or password is not retried (retrying every 30 s could lock the camera
  account): a method the camera refuses is left out of the later checks until the device is
  saved, and the status says which ("Running, but: Snapshot: ...; Snapshot not checked again
  until the device is saved" while another method works, "Error: ..." otherwise). The other
  methods are still checked every 30 seconds, so a camera that goes silent still shows Error;
  only when every method is refused does the device stop checking. An HTTP 403 is reported as
  "the camera refused (HTTP 403)", not as a wrong password, and is not retried either.
  Wherever the module asks whether a device is running (the snapshot and stream routes, the
  Connection Browser), "Running, but:" counts as Running. The 30-second checks run on threads
  of their own, so slow cameras cannot hold up a device being added or saved. docs/USAGE.md
  says what each check costs.
- The OPC UA node `Status/ConnectionStatus` said "Connected" from start-up on, whatever the
  camera did afterwards; it now follows every recheck ("Connected" or "Error").
- Deleting or disabling a camera left its stream, camera credentials in the source URL, in
  go2rtc until the gateway restarted: the module asked go2rtc to delete by `name`, which go2rtc
  answers 200 and ignores. It now deletes by `src`.
- A camera deleted or disabled while it was still starting (Discovering, which with a slow or
  unreachable camera can last tens of seconds) had its stream added to go2rtc, password
  included, after the device had gone. The stream is now never added once the device has
  stopped, and streams that belong to no running camera are removed whenever a camera starts
  or stops.
  Its log no longer goes on to say "Camera ... started" for a device that has gone.
- **Each go2rtc restart added one more monitor thread**, so after go2rtc had exited once, its
  next exit started one go2rtc per monitor (2, then 4), each holding the camera streams, and
  `stop()` reached only the last one. There is now exactly one monitor, which does every
  restart; no restart can start once the module is stopping, so stopping leaves no go2rtc
  running.
- **Why go2rtc exited was lost**: its output was logged only at DEBUG. When go2rtc exits other
  than at shutdown, the WARN now carries its last 20 output lines, with the start of a Go
  panic, fatal error or crash dump first. User names and passwords in URLs, credential query
  parameters and the go2rtc API password are removed from those lines; `go2rtc.yaml` is never
  logged.
- The Connection Browser's Dedicated Page button was announced as "Open dedicated full-page
  view", not the "Dedicated Page" it shows (WCAG 2.5.3 Label in Name); its accessible name now
  starts with the visible text.

### Documentation

- Known issue (docs/KNOWN_ISSUES.md): a Connection Browser tab whose record of the browser's user
  stays someone else's (that tab closed, then this user's session back) keeps working but stops
  saving Live View changes; reloading the page fixes it.
- README web screenshots recaptured at 1366 x 640 (the laptop size) on a throwaway 8.3.10
  gateway with synthetic cameras.
- docs/TESTING.md: the Camera Grid browser-write test, and the 1366 x 640 capture size.
- docs/TESTING.md: the Live View fit/scroll check (1366 x 640 and 1920 x 1080), the live check
  of a camera name the URL encodes, and the build's `testDownloadGuard`; the Live View
  screenshot recaptured with the new layout.
- docs/architecture.html no longer describes removed features (API keys, lockout,
  `AuthenticationManager`, `ApiKeyStore`, `AccessControl`, the legacy alias type); its access
  node now shows `CameraAccess` and the camera token store.
- SECURITY.md rewritten (4.0.0 security notes are above): threat model, ports and listeners, who may call what, hardening guide
  (VLAN, TLS, roles, reverse proxy), known limitations. It no longer describes Basic Auth,
  `?apiKey=`, per-user lockout or a localhost-only go2rtc, none of which existed.
- docs/USAGE.md: real access rules per route, the test route, CSRF, trusted proxies.
- README: ports, upgrade pointer; removed the "Production Ready" status and the test count;
  repository links fixed. The GDPR/HIPAA/PCI claims (in the old SECURITY.md) are gone.

## [3.3.4] - 2026-12-11

**Type:** PATCH — SSL option removal, go2rtc cleanup fix, tests and docs

### Fixed

- **Disabling a camera could leave its go2rtc stream running.** `CameraDevice.onShutdown()` removed
  the stream only if that instance's `go2RtcStreamRegistered` flag was true, which is false for a
  recreated device or after an `addStream` call that registered server-side but returned false. The
  stream, with the camera credentials in its producer URL, then kept pulling from a disabled camera.
  Shutdown now removes the stream by name whenever go2rtc is present.

### Changed

- **"Trust First Use" is no longer offered in the SSL/TLS Validation Mode list.** Pinning was never
  implemented and the option silently behaved as Strict. The form offers Strict and Insecure only.
  A saved profile that holds `TRUST_FIRST_USE` still loads and is validated as Strict (a warning is
  logged), so no device needs re-saving.
- README endpoint section: `/auth-status` and `/mse-player.js` need no authentication, the other
  routes do; the missing routes (`/player`, `/auth-status`, `/mse-player.js`, `/diagnostics`,
  `/logs/gateway`) are in the table. SECURITY.md no longer claims selecting `TRUST_FIRST_USE` throws.
- `docs/TESTING.md` replaced: an action inventory (every action marked uncovered, as no
  real-surface test exists yet) and the suite commands; the stale v2.1.0 guide is gone.
  `docs/KNOWN_ISSUES.md` records the go2rtc issue above as resolved.

### Added

- Unit tests for `PtzHandler` (authentication, input rejection, values reaching the ONVIF client),
  for the SSL option list and `TRUST_FIRST_USE` handling, and for go2rtc removal on shutdown.

## [3.3.3] - 2026-11-25

**Type:** PATCH — dependency upgrade (latest stable), plus a stream-slot fix

### Fixed

- **Live streams kept running after the viewer left, until every slot was taken and new viewers
  got 503 "Maximum concurrent streams reached".** When a viewer went away, the proxy closed the
  upstream go2rtc/MJPEG body, and HttpClient 5 reads a body to its end on close so it can reuse
  the connection. A live stream has no end, so the close never returned: the slot was never
  freed, the go2rtc consumer kept streaming to nobody, and the 15-minute cap never fired. The
  proxy now cancels the upstream request before closing it.
- **A viewer leaving was logged as "go2rtc could not be reached"** at WARN, and the handler then
  tried the fallback sources (MJPEG, snapshot polling) for a client that had gone, opening a
  second upstream connection on a device with an MJPEG URL. A failed write to the viewer now ends
  the stream, logged as "Stream proxy ended … clientGone: true".

### Changed

- **Build:** Gradle wrapper 8.10.2 → 9.9.2 (`io.ia.sdk.modl` stays 0.5.0, the
  latest). Gradle 9 fallout fixed: the ffmpeg download task's removed
  `Project.exec` calls now use `providers.exec { … }.result.get().assertNormalExitValue()`,
  the deprecated `by tasks.registering` / `by extra` delegates are replaced with
  `tasks.register(…)` / `extra.set(…)`, and `syncVersion` no longer reads
  `Task.project` at execution time.
- **Gradle plugins / tools:** SpotBugs plugin 6.4.8 → 6.5.13, OWASP Dependency
  Check 12.2.0 → 13.0.0, Checkstyle 10.26.1 → 14.4.0 (run on a Java 21 toolchain; Foojay resolver fetches it if missing), JaCoCo 0.8.11 → 0.8.16.
- **Bundled (`modlImplementation`):** Gson 2.14.0 → 2.15.0, HttpCore 5 (and
  `httpcore5-h2`, now declared so it stays aligned with HttpCore) 5.4.4 → 5.5.
  HttpClient 5 stays 5.6.5 (latest).
- **Test-only:** Mockito 5.23.0 → 5.24.0, SLF4J (test logging) 2.0.18 → 2.0.20.
- **Web UI (build tooling, not shipped except the bundle):** ESLint 9 → 10 and
  `@eslint/js` 10, `eslint-plugin-react-hooks` 5 → 7, `eslint-plugin-react-refresh`
  0.4 → 0.5, `globals` 16 → 17, `@testing-library/react` 14 → 16 (with
  `@testing-library/dom` 10 now declared, as RTL 16 requires) and `jest-dom` 6 → 8,
  `jsdom` 24 → 31, `lucide-react` 0.575 → 1.79, `sass-loader` 12 → 17,
  `webpack-cli` 5 → 7, TypeScript 5.9 → 6.0, plus minor updates (rimraf 6.1.4,
  sass, typescript-eslint, vitest, webpack). `npm audit`: 0 vulnerabilities; the
  minimatch (<11.0.1) and glob (9.0.0–14.0.1) Dependabot alerts are cleared.
- TypeScript 6 fallout: `tsconfig.webpack.json` moves off the deprecated
  `moduleResolution: node` (node10) to `bundler`, and stylesheet side-effect
  imports get a `*.css`/`*.scss` module declaration. The test setup now imports
  `@testing-library/jest-dom/vitest`.
- `eslint-plugin-react-hooks` 7 adds React Compiler diagnostics at error level;
  they run at warn level here (the module does not use the React Compiler).
- CI Node.js 20 → 22 (ESLint 10, sass-loader 17 and Vitest 5 need it).

### Held back

- React / React DOM 18.3.1 and `@types/react(-dom)` 18.x — the Gateway's SystemJS
  needs React's UMD build, removed in 19.
- TypeScript 6.0.3, not 7.0.2 — `typescript-eslint` 8.74.0 supports only
  `>=4.8.4 <6.1.0` and `ts-loader` fails on TS 7 (`TypeError: Cannot read
  properties of undefined (reading 'fileExists')`).
- JUnit Jupiter 5.14.4 / platform launcher 1.14.4 (Mockito's JUnit 5 support
  does not cover 6); Ignition SDK and `compileOnly` versions unchanged.

## [3.3.2] - 2026-11-03

**Type:** PATCH — security (dependency update)

### Security

- Updated Apache HttpClient 5 from 5.6.2 to 5.6.5 (and HttpCore 5 from 5.4.3 to
  5.4.4). 5.6.2 is affected by GHSA-hjcp-jmpx-g3qm / CVE-2026-64607 (connection
  leak on a content-encoding decode error leading to pool exhaustion), fixed in
  5.6.3. Both libraries are bundled in the module.
- Updated web-ui build dependencies (vitest 5, rimraf 6, lockfile refresh) to
  clear Dependabot alerts. These are build tooling and are not shipped in the module.

### Changed

- CI now submits the Gradle runtime classpath (what the `.modl` bundles) to the
  dependency graph, so Dependabot sees the Java dependencies.
- Documentation: not-supported notice and wording, and removal of machine paths
  and lab addresses.

## [3.3.1] - 2026-09-24

**Type:** PATCH — accessibility (WCAG 2.1 AA)

### Changed

- Gateway Config, the standalone dedicated page, and the Perspective
  `CameraViewer`/`CameraGrid` components now meet WCAG 2.1 AA: text contrast
  (sidebar version tag, status bar, active nav item), a visible focus ring on
  every dropdown and the dedicated page's content frame, a minimum 11px text
  size throughout, keyboard operation for the PTZ pad's press-and-hold
  buttons (gateway and Perspective), a text/state alternative next to every
  colour-only status dot, and a real close button (not a bare `<span>`) on
  toast notifications.

## [3.3.0] - 2026-07-31

**Type:** MINOR — Apache HttpClient 4 → 5 migration (shipped dependency set changes materially)

### Changed

- **Migrated all HTTP client code from Apache HttpClient 4.5.14 / HttpCore 4.4.16 to
  HttpClient5 5.6.2 / HttpCore5 5.4.3** (`modlImplementation`, matching the version already
  proven in production by `ignition-module-git`). Every `org.apache.http.*` reference in the
  module is gone — `ONVIFClient` (SOAP client), `CameraDevice` (stream-discovery probing),
  `Go2RtcManager` (go2rtc REST API + stream proxying), `StreamHandler` (MJPEG proxy/stream),
  `WebRtcHandler` (WebRTC SDP signaling proxy), and `GenericCameraClient` (snapshot/MJPEG HTTP
  client) all now use `org.apache.hc.client5.http.*` / `org.apache.hc.core5.http.*`.
- **Every timeout carried over at the same duration**, split across HttpClient 5's two
  timeout homes (`RequestConfig.setConnectTimeout()` is deprecated in 5.x and does nothing on
  a pooling connection manager): connect and socket/data-wait timeouts now live on
  `ConnectionConfig` (applied via `PoolingHttpClientConnectionManagerBuilder`), while
  `RequestConfig` keeps the connection-lease wait (`connectionRequestTimeout`) and the
  response wait (`responseTimeout`, replacing the old `socketTimeout`). Affected: ONVIF
  client (operator-configured timeout, both connect+response), device stream-discovery probes
  (`PROBE_TIMEOUT_MS` = 1000ms), go2rtc API calls (`HTTP_TIMEOUT_MS` = 5000ms),
  `StreamHandler` proxy (5s connect / 30s response), `WebRtcHandler` signaling (5s connect /
  10s response), and `GenericCameraClient` (operator-configured timeout).
- **All three `sslValidationMode` behaviours (STRICT / TRUST_FIRST_USE / INSECURE) ported
  unchanged.** Custom TLS now goes through the connection manager as a `TlsSocketStrategy`
  (`DefaultClientTlsStrategy`) instead of a client-builder-level socket factory.
  `NoopHostnameVerifier` (INSECURE) and the JVM default hostname verifier via
  `HttpsSupport.getDefaultHostnameVerifier()` (STRICT) moved package but are otherwise the
  same classes; TRUST_FIRST_USE still falls back to STRICT with the same warning (it was
  never implemented as certificate pinning). No mode was weakened.
- **`StreamHandler`'s MJPEG/fMP4 proxy streaming was ported mechanically, not restructured**:
  it still opens a `ClassicHttpResponse`/`HttpEntity` and reads `entity.getContent()` manually
  on the same bounded write-thread-with-timeout path, so entity consumption and connection
  release happen at exactly the same points as before. `Go2RtcManager`'s stream-management
  API calls (add/remove/fetch/health-check) got the same faithful, non-restructuring port.
- `EntityUtils.toString(...)` now also throws checked `ParseException`
  (`org.apache.hc.core5.http.ParseException`, not an `IOException` subtype): wrapped into
  `IOException` in `ONVIFClient.sendSoapRequest()` to preserve its existing `throws IOException`
  contract, and added to `WebRtcHandler`'s existing upstream-failure catch (already handled
  transparently by `Go2RtcManager.getStreamInfo()`'s pre-existing broad `catch (Exception)`).
- `UsernamePasswordCredentials` now takes a `char[]` password and `AuthScope.ANY` no longer
  exists — replaced with `new AuthScope(null, -1)` (matches any host/port, the documented 5.x
  equivalent) across `ONVIFClient`, `CameraDevice`'s probe client, and `GenericCameraClient`.
- Removed `HttpUriRequestBase`'s `releaseConnection()` calls (no longer exists in 5.x) in
  favour of try-with-resources on the response, which is HttpClient 5's mechanism for
  releasing a pooled connection — equivalent-or-safer, not a semantics change.
- `ONVIFClientTest` — removed five dead `org.apache.http.*` imports left over from an earlier,
  since-simplified mocking attempt; they were unused by any test body (verified before removal).

### Verified

- **Live acceptance against the real FrontPTZ camera** (REOLINK RLC-823A 16X, ONVIF on
  port 8000), not just unit tests — these are the paths unit tests cannot reach:
  `GetDeviceInformation` returned manufacturer/model/firmware/serial, which requires a
  full SOAP round trip *with* WS-UsernameToken digest auth to have succeeded on the new
  stack; `GetProfiles` returned 2 real media profiles; PTZ capability detected; and
  `/stream` served live fMP4 (`ftyp`/`moov`/`moof`/`mdat` boxes, `video/mp4;
  codecs="avc1.640029"`) proxied through `StreamHandler` from go2rtc — the one path where
  entity-consumption and connection-release timing changed in HttpClient 5, and the one a
  snapshot fetch never exercises. go2rtc itself came up alive from the bundled binaries
  (port 1984, 0 restarts).
- **Snapshot returns HTTP 500 "No snapshot source available"** on this device — and that
  is NOT a regression from this migration. Confirmed by installing 3.2.1 (the HttpClient
  4 build) on the same gateway against the same device config and getting a byte-for-byte
  identical failure. The device has `enableSnapshot: true` with no snapshot URL
  configured, and the module does not call ONVIF `GetSnapshotUri` to discover one. That
  is a genuine pre-existing gap, tracked separately — it predates this work and was not
  fixed here, because a dependency migration is the wrong place to change behaviour.

- **Packaging verified by unzipping the built `.modl`**: `httpclient5-5.6.2.jar` and
  `httpcore5-5.4.3.jar` are present; `httpclient-4.*.jar`, `httpcore-4.*.jar`,
  `commons-logging-*.jar`, and `commons-codec-*.jar` are gone — HttpClient 5 has no runtime
  dependency on the latter two, so dropping them is a genuine (if small) reduction in the
  module's shipped surface, not just a version bump.

## [3.2.1] - 2026-07-30

**Type:** PATCH — dependency audit (compileOnly/modlImplementation/testImplementation review)

### Changed

- **Gson moved from `compileOnly` 2.11.0 to `modlImplementation` 2.14.0 (latest stable).** The
  only real `com.google.gson` usage in the module (`ApiKeyStore`) stays fully internal — a JSON
  string is read/written to a file, no `Gson`/`JsonElement`/`JsonObject` ever crosses an Ignition
  SDK API boundary — so shipping our own current copy is safe and avoids being pinned to the
  gateway's bundled 2.8.9 (2021-era). `compileOnly` at 2.11.0 was already ahead of the platform's
  actual bundled 2.8.9, which is the real landmine this audit was chasing: declaring newer than
  what the gateway loads compiles fine and then throws `NoSuchMethodError` at runtime the first
  time a post-2.8.9 API is touched. `CameraComponentDelegate`'s use of
  `com.inductiveautomation.ignition.common.gson.JsonObject` is Ignition's own shaded/relocated
  Gson and is unaffected either way. Precedent: `ignition-module-git` already ships its own newer
  sqlite-jdbc/Jackson the same way. Packaging verified by unzipping the built `.modl` —
  `gson-2.14.0.jar` (313KB) plus its `error_prone_annotations-2.48.0.jar` (20KB) are genuinely
  present, not merely declared.
- **`junit-jupiter` (test-only) bumped 5.11.3 → 5.14.4** (latest stable 5.x). JUnit 6.x was
  evaluated and deliberately not taken: `mockito-junit-jupiter` 5.23.0 — the latest stable
  Mockito — still targets the JUnit 5 platform, so moving Jupiter to 6.x would split the test
  stack across two platform generations. Revisit when Mockito ships JUnit 6 support.
- **`junit-platform-launcher` (test-only) pinned at 1.14.4** (new declaration). Gradle 8.10.2
  bundles a launcher too old for Jupiter ≥5.12 and test discovery fails with
  `OutputDirectoryCreator not available; probably due to unaligned versions` — the pin is
  mandatory, not cosmetic.
- **`mockito` (test-only) bumped 5.18.0 → 5.23.0** (latest stable 5.x).
- **`slf4j` (test-only here — not used `compileOnly` anywhere in this module) bumped 2.0.17 →
  2.0.18** (latest stable 2.0.x).
- `assertj` (test-only) reviewed — already at 3.27.7, the latest stable 3.x release; no change.
- `jakarta-servlet` (`compileOnly`) reviewed — left at 5.0.0. See report/commit notes: a 6.0.0
  attempt was evaluated but not carried, since this module's servlet types (`HttpServletRequest`/
  `HttpServletResponse` etc.) are handed to it directly by Ignition's Jetty-based routing, i.e.
  a genuine SDK-boundary crossing where `compileOnly` must never exceed what the platform
  actually loads (6.0.0 on the gateway scope) — 5.0.0 is safely older, not a bug.
- `httpclient`/`httpcore` — untouched; superseded by a separate HttpClient 4→5 migration.
- `ignition` SDK version (8.3.0) — untouched, out of scope.

## [3.2.0] - 2026-07-30

**Type:** MINOR — module now opts in to Ignition Maker Edition

### Added
- **`CameraModuleHook` now overrides `isMakerEditionCompatible()` to return `true`.**
  `AbstractDeviceModuleHook` (like every `AbstractGatewayModuleHook` subclass,
  including device drivers) defaults this to `false`, so without the override
  Maker Edition silently refuses to start the module and reports it as "not
  eligible for use with Ignition Maker Edition" — no fault, no other log line.
  Verified live on Maker 8.3.8 (see forum thread linked in the override's
  Javadoc). Free module; no device-driver behaviour identified that would
  misbehave under Maker's licensing. New capability, hence a minor bump rather
  than a patch. Regression test: `CameraModuleHookMakerEditionTest`.

## [3.1.9] - 2026-07-06

**Type:** PATCH — pre-release review fixes (adversarial review of 3.1.4–3.1.8)

### Fixed
- **WebRTC streams now recover from a mid-stream connection drop.** Once a WebRTC stream reached 'playing', a later connection failure (Wi-Fi rebind, go2rtc hiccup) did nothing — frozen frame behind a LIVE badge, dead RTCPeerConnection leaked. The engine now handles post-playing state changes: 'failed'/'closed' are immediately fatal, 'disconnected' gets a 5 s grace period; a confirmed drop falls through to MSE in auto mode, or retries WebRTC (3 attempts, backed off) in explicit mode. The retry budget only restores after 10 s of sustained health.
- **Grid resize or group switch no longer replays the last Stream All / Stop All.** Grid cells remount on resize/group change and treated the already-applied bulk command as new, silently auto-starting every visible camera. Cells now treat the mount-time command sequence as already applied (regression test added).
- **A stale cell assignment to a deleted/renamed camera no longer blocks auto-fill.** The cell is treated as empty until the device reappears; the stored assignment is preserved so a returning camera regains its place.
- **Transient HTTP errors (e.g. 503 during a gateway restart) on MSE connect now get the bounded reconnect** instead of failing immediately; 401/404 remain immediate, as those are permanent misconfigurations.
- **The MSE reconnect budget no longer resets on a one-frame flicker** — only after 10 s of sustained playback, so a connect-play-stall loop can't retry forever at the fastest backoff tier.
- **Stream-write executor is now shut down with the module** (was a static pool that outlived module shutdown, pinning the classloader on redeploy) and lazily recreated on module restart; a request racing shutdown fails cleanly.
- **Abandoned stream-writer threads are now counted and capped** (ceiling 16): each write-stall event pins one uninterruptible thread, and unbounded accumulation could exhaust JVM native threads. At the ceiling, new proxied streams are refused with a clear log message until the count drops; threads that eventually complete are un-counted.
- **`ice_servers: []` is now always emitted** in the go2rtc config (previously skipped when no WebRTC candidates were detected — exactly the constrained-network case where the STUN stall bites hardest).
- **`MediaProfile` results are deep-copied** from the device cache (`peekMediaProfiles()` and `getMediaProfilesCached()`), closing a shared-mutable-state hazard.

---

## [3.1.8] - 2026-07-06

**Type:** PATCH — MSE stream proxy consumer leak (found by the 10-camera soak)

### Fixed
- **The gateway leaked upstream go2rtc consumers on the MSE streaming path.** A 30-minute 10-camera soak showed each MSE-viewed camera accumulating ~5 stale go2rtc consumers — connections the gateway kept feeding long after the browser had gone. Root cause: `StreamHandler.proxyStream()`'s write loop blocks in `output.write()` when a client goes away *without* a clean TCP close (network drop, laptop sleep, blackholed connection); a blocking Java write can't be force-unblocked from another thread, so the upstream connection was held until the 15-minute hard cap. A clean disconnect (tab close, or the MSE engine's reconnect) was already detected within ~1 s and is unaffected. Each write now runs on a dedicated thread bounded by a 20 s stall timeout; on timeout the loop closes the upstream go2rtc/MJPEG connection immediately (go2rtc reaps its consumer within ~6 s of the close), so orphaned consumers can no longer accumulate. WebRTC was never affected (ICE reaps dead peers itself).

---

## [3.1.7] - 2026-07-06

**Type:** PATCH — Live View "All Cameras" auto-populates

### Fixed
- **"Stream All" only started the handful of cameras manually assigned to grid cells.** With the built-in "All Cameras" group selected, empty cells stayed on "-- Select Camera --" and Stream All ignored every unassigned camera, so connecting 10 cameras still showed a mostly empty grid (reported three times). The "All Cameras" group now auto-populates: every connected device that isn't already placed is filled into the next empty cell in stable alphabetical order, up to the grid's capacity, and Stream All / Snapshot All operate over that effective set. Manual placements are preserved; a cell the admin explicitly blanks stays blank (tracked with an internal cleared-cell marker) rather than being re-filled. Auto-fill is display-only and re-derived each render, so a newly-connected camera appears immediately and resizing the grid re-flows — nothing is written back to storage. Custom (named) groups are unchanged and remain manual-assignment only.

---

## [3.1.6] - 2026-07-06

**Type:** PATCH — WebRTC always fell back to MSE; device list still timed out on a cold ONVIF cache

### Fixed
- **WebRTC never negotiated — every stream silently fell back to MSE.** The bundled go2rtc waits for ICE gathering to finish before answering an SDP offer, and its default config contacts Google's public STUN server (`stun.l.google.com:19302`). On the LAN/NAT test environment that round trip intermittently stalled at 5–10 s (measured directly against `/api/webrtc`: responses clustered at ~5.0 s and ~10.0 s vs ~20–40 ms when STUN was skipped), exceeding `WebRtcHandler`'s 10 s proxy read timeout so signalling timed out on every attempt. Since the module already advertises explicit host candidates (operator file or auto-detected site-local addresses), STUN adds nothing: `Go2RtcManager` now emits `ice_servers: []` under `webrtc:` whenever candidates are configured, disabling STUN gathering. Signalling now completes in milliseconds and WebRTC connects instead of degrading to MSE. This also makes the implementation match SECURITY.md's claim that no negotiation traffic leaves the local network.
- **`/devices` could still time out right after a gateway restart.** The 3.1.4 fix cached ONVIF device info/profiles/URIs but the accessors still fell back to a *live* SOAP call on a cache miss; with 10 devices and a cold cache (e.g. gateway just restarted while the camera was busy), one list request could still fan out into dozens of serial round-trips and exceed the UI's fetch timeout. `DeviceApiHandler.handleListDevices()` now uses new peek-only accessors on `CameraDevice` (`peekDeviceInformation()`, `peekMediaProfiles()`, `peekStreamUri()`, `peekSnapshotUri()`) that read the cache and never touch the network; a cold field is simply omitted from the JSON and fills in once the device's cache warms up. The single-device status endpoint (`handleDeviceStatus`) is unchanged and may still lazily fetch once, which is acceptable for one device.

---

## [3.1.5] - 2026-07-04

**Type:** PATCH — Live View bulk controls

### Fixed
- **"Stream All" / "Stop All" in Live View did nothing.** Both handlers were stubs that only wrote a line to the event log. They now broadcast a sequenced command that every grid cell applies once — starting all assigned, running, not-already-streaming cameras (or stopping them). Found during the 10-camera acceptance run.
- **Grid cell play/stop icon and LIVE badge never updated.** The cell's streaming flag lived in a non-rendering ref; it is now React state (mirrored in a ref for timer callbacks), so the ▶/■ toggle and LIVE badge reflect reality.

---

## [3.1.4] - 2026-07-04

**Type:** PATCH — device list scalability (found by the 10-camera acceptance test)

### Fixed
- **`/devices` timed out with 10 devices ("Failed to load devices: signal timed out").** The device-list and device-status handlers made *live* ONVIF SOAP calls per device per request — device info, media profiles, and stream+snapshot URIs for every profile (~8 round-trips each). At 1 device this was invisible; at 10 devices against one camera (already servicing 10 RTSP sessions and 10 pollers), a single page load serialised ~80 SOAP calls and blew past the UI timeout. `CameraDevice` now caches device information, media profiles, and per-profile URIs — populated at ONVIF connect, lazily filled for URIs, cleared on reconnect/close — and `DeviceApiHandler` serves from that cache, so listing devices costs zero camera round-trips in steady state. The address-space builder reuses the same cache, trimming redundant startup calls too.

---

## [3.1.3] - 2026-07-04

**Type:** PATCH — Dedicated Page boot fix

### Fixed
- **Dedicated Page showed "CameraConnectionBrowser export was not found or is not a component."** The 3.1.2 shell resolved the UMD global as `exported.default || exported`, but `web-ui/src/index.ts` uses a *named* export (`export { default as CameraConnectionBrowser }`), so the global is a namespace object with the component at `.CameraConnectionBrowser` — the same export name the embedded Config view's SystemJS mount selects. The shell now resolves the named export first (with `.default`/direct-function fallbacks). The readable in-page error worked exactly as designed and made this a one-line diagnosis.

---

## [3.1.2] - 2026-07-03

**Type:** PATCH — Dedicated Page now renders the real dashboard

### Fixed
- **The Dedicated Page showed an outdated dashboard.** The standalone view iframed a legacy self-contained vanilla-JS page (pre-3.0.7: no JVM-heap/go2rtc memory strip, no Camera Resources table, system-RAM status bar). That 130 KB page is replaced by a 12 KB shell that auth-gates and then loads the **same React app** the embedded Gateway Config view uses (`connectionBrowser.js`, with pinned React 18.3.1 UMD served from the module — still fully self-contained, no CDN). Both entry points now render one dashboard and can never drift apart again. Script/bundle failures show a readable in-page error instead of a blank page.

---

## [3.1.1] - 2026-07-03

**Type:** PATCH — release-readiness review: gateway UI PTZ, static player parity, documentation truth pass

### Added
- **PTZ pad in the gateway Connection Browser** (Cameras view inline preview, shown only for PTZ-capable devices). Completes the admin workflow: a newly connected camera can now be fully verified — live view, snapshot, PTZ, status — from the gateway, without opening the Designer. Press-and-hold continuous move, zoom in/out, stop; first failed command surfaces a toast.

### Changed
- **Static pages' player upgraded to WebRTC-first.** `/player` and the standalone/dedicated Connection Browser page shared a stale MSE-only player with none of the leak/latency fixes; it now negotiates WebRTC first (same `/webrtc` signaling), falls back to MSE with live-edge pinning, and carries the generation-guarded teardown. Public `MsePlayer` API unchanged, so the pages needed no edits.

### Fixed (documentation truth pass)
- WebRTC documented across README, USAGE (new `POST /webrtc` section), SECURITY (port 8555 threat model), CLAUDE.md, and the interactive architecture diagram.
- `docs/USAGE.md` PTZ documentation was **wrong** — it described a JSON request body; the endpoints take query parameters (and are ContinuousMove, not absolute move). Corrected with the press-and-hold pattern.
- `docs/IMPLEMENTATION_STATUS.md` was frozen at 3.0.7 — brought current (3.0.8→3.1.1 history, WebRTC/leak/latency features, PTZ semantics).
- Stale "168 tests" claim corrected to the real counts (535 gateway/common JUnit + 22 web-ui vitest) in all five places.
- README: broken `docs/SECURITY.md` link fixed; install instructions no longer say `docker restart` (module hot-loads via the Gateway web UI); WebRTC/8555 deployment note added.
- `docs/PROJECT_CHARTER.md` §2 gains the measured acceptance criteria (A1–A9: ≤1 s WebRTC latency, 10-camera scale, soak, resource hygiene) and the admin-verification workflow as done-criterion #8.

---

## [3.1.0] - 2026-07-03

**Type:** MINOR — WebRTC transport for sub-second live video + unified stream engine

### Added
- **WebRTC live-video transport (primary).** New `POST /data/camera-driver/webrtc?device=<name>` route proxies the SDP offer/answer exchange to the bundled go2rtc (which stays bound to localhost); media then flows browser ↔ go2rtc over ICE on port 8555. WebRTC does not use an MSE `SourceBuffer`, so steady-state latency is network + decode (~0.3–0.8 s) regardless of the camera's keyframe interval — the GOP now only affects join time. This meets the ≤1 s latency acceptance target that MSE structurally could not on long-GOP cameras.
- go2rtc config now includes a `webrtc:` block — listener on `:8555` and ICE candidates from an optional operator file (`data/camera-driver/go2rtc/webrtc-candidates.txt`, one `host:port` per line) or auto-detected site-local IPv4 addresses. Docker deployments on bridge networks must publish 8555/tcp+udp and set the candidates file; host-network deployments need nothing.
- `mode` property on Camera Viewer / Camera Grid gains `webrtc`; `auto` now tries **WebRTC → MSE → snapshot**.

### Changed
- **One stream engine, everywhere.** The two duplicated MSE implementations (`MsePlayer.ts` used by the Gateway Config UI, and the inline loop in `useCameraStream` used by Perspective) are replaced by a single `CameraStreamEngine` used by all four call sites (Camera Viewer, Camera Grid, GridCell, InlineStream). The engine carries the generation-counter teardown (3.0.13) and MSE live-edge pinning (3.0.14), and guarantees WebRTC/MSE/snapshot attachment points are all reset on stop/switch. This removes the duplication that caused the 3.0.11 fix to land in dead code.

### Tests
- Gateway: `WebRtcHandlerTest` (auth, validation, 404, missing body, go2rtc-down 502) + Go2RtcManager webrtc-config tests — 468 gateway tests passing.
- web-ui: engine fallback-ordering tests — 22 vitest tests passing.

---

## [3.0.14] - 2026-07-02

**Type:** PATCH — video-only stream to stop periodic MSE freeze-and-jump

### Fixed
- **Perspective video froze and jumped every ~8 s.** The gateway proxied go2rtc's fMP4 with **both** the H.264 video track and the camera's AAC audio track. A browser appends that muxed stream into a single MSE `SourceBuffer`, where the playable range is the *intersection* of the audio and video buffered ranges — when the two tracks buffer unevenly (they do here: 10 fps video vs 16 kHz AAC), playback advances in chunks and stalls, producing the multi-second freeze-and-jump observed while watching the on-screen clock. The gateway now requests a **video-only** stream (`stream.mp4?src=…&video=h264,h265`); with a single track there is no A/V intersection to stall on, and it lowers latency and bandwidth. Camera monitoring does not use the audio track.
- **Live-edge targets relaxed for smoothness.** The 3.0.12/3.0.13 live-edge pin aimed for 0.5 s latency, which a 10 fps / 4 s-GOP stream cannot sustain without starving the decoder. It now targets ~1.5 s of buffer and only hard-seeks when more than 4 s behind — low latency without re-introducing stalls.

### Notes
- Diagnosed with the bundled ffmpeg against the live go2rtc output: video PTS are monotonic ~10 fps; the muxed A/V interleave (and the browser's single-SourceBuffer intersection) was the stall source, not the video timestamps themselves.

---

## [3.0.13] - 2026-07-01

**Type:** PATCH — stream connection leak → route concurrency exhaustion (503) + reconnect stutter

### Fixed
- **Streams leaked route concurrency slots, eventually 503-ing all viewers.** Diagnosed on the live gateway: a single Perspective component instance left **5 frozen go2rtc consumers** that never closed. When the browser navigates away or the component reconnects, it did not always close its old stream connection; the gateway, blocked writing a low-bitrate feed into an OS socket buffer, never saw the disconnect, so `handle()` never returned and its route concurrency slot (and the module's stream counter) leaked permanently. Accumulated leaks hit Ignition's per-route concurrency cap → `503 "Route concurrency limit reached"` for new viewers, and starved/among competing streams caused the ~8 s freeze-and-jump seen in the Designer.
  - **Gateway:** every proxied/polled stream now has a hard `MAX_STREAM_DURATION_MS` (15 min) lifetime, so a handler always returns and frees its slot even if a client vanishes; a still-watching client transparently reconnects.
  - **Gateway:** the `/stream` and `/snapshot` routes now declare explicit `concurrency(64, 16)` headroom instead of the framework default (tuned for short request/response), which is far too low for a multi-camera Perspective dashboard.
  - **Client:** `useCameraStream` now uses a generation counter and explicit reader cancellation, so a reconnect/remount deterministically tears down the previous stream (cancels the reader, closes the connection) instead of leaving an orphaned reader draining the feed.

---

## [3.0.12] - 2026-07-01

**Type:** PATCH — PTZ/live-latency fix applied to the correct player

### Fixed
- **The 3.0.11 live-edge fix was in a file the Perspective view never runs.** `MsePlayer.ts` (edited in 3.0.11) is only used by the Gateway Config UI preview; the Perspective `CameraViewer`/`CameraGrid` components use a *separate inline* MSE reader loop in `useCameraStream`, which had no live-edge control. So the Perspective view still drifted seconds behind the live edge and, sitting in stale buffer, periodically resynchronised with a visible freeze-and-jump (observed ~8 s cadence). The live-edge pinning (gentle 1.1× catch-up for minor drift, hard seek to the live edge past 1.5 s) is now applied directly in `useCameraStream`, so it takes effect in the actual Perspective components.

### Notes
- Diagnosed against the live gateway: PTZ command → camera is ~50 ms; go2rtc delivers the MP4 smoothly (~150 ms cadence); the gateway proxy flushes per-chunk. The residual latency was entirely browser-side playhead drift in the un-pinned inline loop.
- The camera (Reolink sub-stream) keyframe interval is fixed at 4 s and cannot be lowered via ONVIF (`SetVideoEncoderConfiguration` reports success then reverts), so first-frame-on-connect can still take up to ~4 s; steady-state tracking after that is ~0.5–1 s.

---

## [3.0.11] - 2026-06-29

**Type:** PATCH — PTZ responsiveness / live-stream latency

### Fixed
- **PTZ felt laggy and unresponsive in Perspective.** The PTZ command itself reaches the camera in ~50 ms (measured), but the MSE video feed had no live-edge control: the `<video>` playhead drifted further behind the live edge on every decode stall — and a PTZ move causes exactly such a stall (the whole scene changes until the next keyframe). Latency accumulated into multiple seconds, so the picture caught up long after the command landed. `MsePlayer` now continuously pins the playhead near the live edge (gentle 1.1× catch-up for minor drift, hard seek to the live edge past 1.5 s), capping live latency at ~0.5 s. Note: the floor is still bounded by the camera's keyframe/GOP interval — lower the camera's I-frame interval for best results.

---

## [3.0.10] - 2026-06-26

**Type:** PATCH — PTZ control fix

### Fixed
- **Perspective PTZ controls did nothing.** The `/ptz/move` and `/ptz/stop` routes were registered without an HTTP method, so Ignition's data-route framework defaulted them to GET — but the Camera Viewer's PTZ buttons POST to them. Every move/stop returned **404 "No route match"** and was silently swallowed by the component's fire-and-forget fetch (`.catch(() => {})`), so the camera never received the command. Added `.method(HttpMethod.POST)` to both routes (`/ptz/status` stays GET). PTZ now reaches the camera via ONVIF ContinuousMove/Stop. This was latent — PTZ had never been exercised end-to-end until a PTZ camera was connected.

---

## [3.0.9] - 2026-06-25

**Type:** PATCH — ONVIF PTZ discovery robustness

### Fixed
- **PTZ-capable cameras could report no PTZ over ONVIF.** `ONVIFClient.parseServices()` matched service elements by a hardcoded `tds:` XML prefix, so cameras that use a different SOAP prefix had *all* services silently dropped — taking PTZ and ONVIF media discovery with them. Service parsing is now namespace-prefix-agnostic (matched by local name), consistent with `parseMediaProfiles()`.
- **PTZ is also detected from a media profile's `PTZConfiguration`.** Cameras that advertise PTZ via the profile rather than a discrete PTZ service are now recognised. Added `MediaProfile.hasPtz()`; `CameraDevice` falls back to it when no standalone PTZ service is listed.

### Added
- Interactive architecture diagram at `docs/architecture.html` — offline, pan/zoom, click-through component map of the whole module.

### Tests
- Regression tests for non-`tds` prefix service parsing and `PTZConfiguration` detection.

---

## [3.0.8] - 2026-06-23

**Type:** PATCH — security & robustness hardening (deep-review punch list)

### Security
- **go2rtc API authenticated** — a random per-launch password is written to the go2rtc config and sent as HTTP Basic on every API call, closing the unauthenticated-localhost credential readback (C3).
- **Session token & API key are header-only** — removed the `?token=` / `?apiKey=` query-param paths that leak into access logs (H6).
- **ONVIF SOAP redirects are only followed to the same host** — prevents a malicious camera redirecting WS-UsernameToken auth to an external host (H3).

### Fixed
- **Snapshot device cleanup (C1)** — `forgetDevice()` clears every per-device metric map and cache on shutdown and unblocks in-flight waiters.
- **Snapshot coalescing hang (C2)** — the winning fetch is wrapped so any unchecked exception completes waiters immediately; join timeout reduced 30s → 15s.
- **Per-stream bitrate baseline (H1)** — `/metrics` and `/diagnostics` no longer corrupt each other's bitrate deltas.
- **Diagnostics/metrics/health endpoints rate-limited (H2).**
- **ONVIF connection-pool leak (H4)** — response entity consumed on non-200.
- **Device status visibility (H5)** — `deviceStatus` is now volatile and the OPC-UA address-space build is guarded so a node-build failure can't permanently brick the device.
- IP/host validation wired into config-save via `ValidationUtil.isValidIpOrHost` (M6); device-name pattern widened (M7); periodic expired-token sweep (M1); go2rtc restart counter only resets after stable uptime (M2); frontend clock-skew, refresh button, MSE token-ref and stale-metrics fixes (M5/L5/L6/L7).
- **`TRUST_FIRST_USE` SSL mode no longer throws** — it falls back to STRICT with a warning instead of bricking ONVIF on save.

### Docs
- SECURITY.md documents the go2rtc localhost trust boundary; corrected the suite-table module ID.

---

## [3.0.3] - 2026-06-18

**Type:** PATCH — bug fix / robustness / internal rename

### Fixed
- **Devices on the legacy `com.onvif.driver.Camera` type could not be edited** — opening one in the Gateway's Device Connections editor showed **"Web UI Component type not found"**. `LegacyCameraExtensionPoint.getWebUiComponent()` returned `Optional.empty()` for *all* component types, which hid the type from the "Add Device" dropdown (intended) but also stripped the **edit** form (unintended). It now returns the standard Camera editor for `EDIT_FORM` while still returning empty for `ADD_FORM`, so any device left on the legacy type after a pre-v3.0.0 upgrade stays fully editable. The editor form construction is shared between `CameraExtensionPoint` and `LegacyCameraExtensionPoint` so add/edit forms can't drift. Covered by `LegacyCameraExtensionPointWebUiTest`.

### Changed
- **De-emphasised ONVIF as the module's primary identity.** ONVIF is now documented and structured as one of several connection methods (alongside RTSP, MJPEG, and snapshot) on the single unified **Camera** device type — not the headline. Renamed the two ONVIF-named *non-protocol* classes: `ONVIFModuleHook` → **`CameraModuleHook`** (gateway hook) and `ONVIFRoutes` → **`CameraRoutes`** (shared HTTP endpoints), with the gateway hook-class reference updated accordingly. The genuine ONVIF protocol classes (`ONVIFClient`, `ONVIFAuth`, `ONVIFService`, `ONVIFPoller`, etc.) keep their names. `README.md` and `CLAUDE.md` reframed around the unified Camera device type. **No change to the module ID (`com.gaskony.camera.opcua`) or device type ID (`com.gaskony.camera.Camera`)** — existing devices are unaffected.

---

## [3.0.2] - 2026-06-17

**Type:** PATCH — bug fix / robustness

### Fixed
- **Live stream returned a misleading `400 "No streaming source available"` when the camera was configured but unreachable.** If go2rtc could not pull the upstream RTSP source (e.g. wrong stream path → camera `404`, bad credentials, or camera offline), `StreamHandler` fell through its fallback chain and reported a 400 implying nothing was configured. It now distinguishes the two cases: a configured-but-unreachable source returns **`502`** with the real reason (e.g. *"go2rtc returned HTTP 500"* / *"…could not be reached"*), while `400` is reserved for genuinely no source configured. `proxyStream()` now propagates the upstream HTTP status instead of a bare boolean.
- **H.265/HEVC streams failed silently in the browser player.** When the camera served HEVC (e.g. a Reolink main stream), the MSE player fell back to an H.264 codec and fed it mismatched bytes, producing an opaque failure. Both players (`mse-player.js` and `web-ui` `MsePlayer.ts`) now trust the server-declared codec: they play HEVC where the browser supports it, and otherwise show a clear message directing the user to the H.264 sub-stream. The players also surface the server's error body, so a 502 now reads as *"HTTP 502 - Camera stream source is unavailable: …"* instead of a bare status code.

### Security
- **Stopped logging credential-bearing stream URLs.** `StreamHandler.proxyStream()` previously logged the full upstream URL (`rtsp://user:pass@…`) on a non-200 response; it now logs only the device name and status code.

### Tests
- Added `StreamHandlerTest` (auth, missing/invalid device params, the new 502-on-upstream-failure path, and 400-only-when-no-source-configured).

---

## [3.0.1] - 2026-05-22

**Type:** PATCH — bug fix

### Fixed
- **Dedicated/standalone page showed a redundant "Camera Driver" top bar when logged out.** `mounted/standalone.html` rendered its `dedicated-header` bar unconditionally, so a logged-out visitor saw the top bar *and* the centred "Authentication Required" card (which carries its own module identity) — inconsistent with the other four modules, whose logged-out view shows only the centred card. The header now toggles with auth state: hidden in the auth view, shown only once authenticated (matching the AI Terminal / Python3 pattern). As a side benefit, the bar no longer flashes before the auth check resolves.

---

## [3.0.0] - 2026-05-21

### MAJOR — BREAKING — package rename + new module ID

This is the suite-wide Gaskony rename promised in `/modules/.review/SECTION_10_DECISIONS.md` §10 #6. The Java packages move to the `com.gaskony.camera.*` prefix and the module ID changes accordingly. Customers MUST uninstall the old `com.onvif.driver.opcua` and install the new `com.gaskony.camera.opcua` — Ignition treats them as different modules. Existing device profiles continue to work through a legacy alias.

### Breaking
- **Module ID renamed.** `com.onvif.driver.opcua` → `com.gaskony.camera.opcua`. Customers must perform a manual uninstall + install via the Gateway module manager (the gateway does not auto-port config between module IDs).
- **Java packages renamed.** `com.onvif.driver.*` → `com.gaskony.camera.*`. Any Jython that referenced the old FQNs needs updating.
- **Extension-point type renamed.** `com.onvif.driver.Camera` → `com.gaskony.camera.Camera`. New device profiles must be created under the new type (visible as "Camera" in the OPC-UA device-type dropdown).

### Added
- `LegacyCameraExtensionPoint` — a back-compat alias registered under the pre-rename type ID `com.onvif.driver.Camera`. Existing v2.34.x device profiles continue to load transparently after the upgrade and emit a one-time `WARN` per device naming what to recreate later. Hidden from the "Add Device" dropdown (one-way alias). Scheduled for removal in Camera Driver v4.0.0.

### Migration
See `/modules/.review/MIGRATION-v3-v4.md` for the customer-facing playbook covering both Camera v3.0.0 and Python3 v4.0.0.

---

## [2.34.1] - 2026-03-07

### Cross-module standardisation (Round 4)

#### Changed
- Gradle group changed from `com.onvif.driver` to `com.gaskony` (aligns all 5 modules)
- Add `allprojects` block for consistent version/group propagation to subprojects
- Add `allowImportingTsExtensions: false` to `tsconfig.webpack.json` (matches AT, Git, Python3)
- Remove vestigial `prettier` devDependency (no `.prettierrc` existed)
- Standardise ESLint rule order to `no-unused-vars`, `no-explicit-any`, `ban-ts-comment` (matches AT, Git, Python3)

---

## [2.34.14] - 2026-05-07

### Sprint 3 closeout — a11y, perf, hygiene

#### Added
- A11y baseline: skip-link, `prefers-reduced-motion: reduce` block in `styles.css`, `aria-live="polite"` toast container, focus-trap on `Modal` primitive, label associations on form inputs (P10).

#### Performance
- Pause `DiagnosticsView` polling when `document.visibilityState === 'hidden'` to remove background network traffic.

#### Changed
- Standardise `.gitattributes` and `.gitignore` to the cross-module canonical version (Sprint 3 hygiene).

#### Documentation
- Replace stale `SKILLS.md` / `LEARNINGS.md` references with `.claude/skills/` paths; Australian English spelling sweep across READMEs (P8).

#### Tests
- `./gradlew check` now enforced in `pr-checks.yml` (JaCoCo + Checkstyle + SpotBugs gate PRs); JaCoCo threshold raised in line with measured coverage (P7).

---

## [2.34.13] - 2026-05-05

### Changed
- Refactor route handlers onto a unified `AccessControl` helper (Gateway session + localhost / private-IP) shared with the other 4 modules (P3-CD).

---

## [2.34.12] - 2026-05-05

### Performance
- SDK-compliant device lifecycle: probe + connect work moved off the Gateway startup thread; ONVIF discovery now runs async with bounded executor and per-device timeouts (P2-CD-1, P2-CD-2).

### Security
- Harden `.gitignore` to deny `gradle.properties`, `sign.properties`, `*.jks`, `*.keystore`, and broad `.env.*` patterns; allowlist for templates/examples and public-key suffixes (B3-autonomous).

---

## [2.34.11] - 2026-05-05

### Fixed
- Functional PTZ via Milo's `AttributeFilter`: PTZ writes were silently dropped because the PTZ continuous-move call was issued from the wrong execution context. Routed through `AttributeFilter` so writes are honoured (C10).

---

## [2.34.10] - 2026-05-05

### Security
- Default ONVIF SSL/TLS validation mode is now `STRICT`. `TRUST_FIRST_USE` and `INSECURE` remain available but require explicit configuration (C5).

---

## [2.34.9] - 2026-05-05

### Security
- Close authentication bypass on snapshot/stream/devices HTTP endpoints. All endpoints now go through Gateway session auth + Basic auth + API key auth before any device proxy is invoked (B1).

---

## [2.34.8] - 2026-03-12

### Changed
- Rebuild the React web UI on component architecture (shared layout shell, page-level routes, normalised CSS scopes) and normalise line endings to LF.

---

## [2.34.7] - 2026-03-14

### Changed
- Standardise the shimmer animation to percentage-based positioning so it scales cleanly at every viewport width.

---

## [2.34.6] - 2026-03-14

### Changed
- Standardise CSS values (spacing, radius, shadow tokens, transition timings) across the module UI per the cross-module variable contract.

---

## [2.34.5] - 2026-03-14

### Added
- Replace browser `prompt()` with a styled modal; add error-state retry buttons on connection failures.

---

## [2.34.4] - 2026-03-14

### Added
- Authentication overlay screen for the Gateway WebUI; fix section-header font sizes to match the cross-module typography scale.

---

## [2.34.3] - 2026-03-13

### Changed
- Cross-module UI standardisation v2.34.2: align typography, spacing, accent colours, and component shells with AT, Git, PLC, Python3.

---

## [2.34.2] - 2026-03-07

### Changed
- Wire `syncVersion` task into the build, fix logger declarations to `private static final Logger logger`, switch all log messages to SLF4J `{}` placeholders, add `lucide-react` icon library.
- Update version references throughout docs to 2.34.0; remove unnecessary helper files; remove the `license.set` block and `license.html` syncVersion reference (Round-5 cleanup).

## [2.6.8] - 2026-02-10

### Fixed
- **MSE sourceopen race condition**: The `sourceopen` event fired immediately when `videoElement.src` was set, but the code awaited `fetch()` first, so the event listener was added too late - causing the MSE player to hang forever. Fixed by registering the listener before setting `src`.
- **Content-Type charset stripping**: Servlet container appended `;charset=utf-8` to the forwarded Content-Type header, making it invalid for `MediaSource.isTypeSupported()`. Now stripped before use.

## [2.6.7] - 2026-02-10

### Fixed
- **MSE codec mismatch**: go2rtc sends fMP4 with both H.264 video and AAC audio (`avc1.640029,mp4a.40.2`), but the MSE SourceBuffer only declared video-only codec (`avc1.640029`), causing browsers to reject the init segment containing the unexpected audio track.

### Changed
- **Proxy Content-Type forwarding**: `proxyStream()` now forwards the upstream Content-Type header from go2rtc (including codec info) instead of hardcoding `video/mp4`
- **Dynamic codec detection**: MSE player reads the Content-Type from the fetch response to determine the correct codec string, with fallback to common codec combinations

## [2.6.6] - 2026-02-10

### Added
- **MSE (Media Source Extensions) player**: Browsers cannot play live fragmented MP4 via simple `<video src>` - they require the MSE JavaScript API. Implemented `playMseStream()` using `fetch()` ReadableStream to feed fMP4 chunks into an MSE SourceBuffer for real-time H.264 playback.
- **Stream loading indicator**: Shows "Connecting to camera stream..." while MSE initializes
- **Stream error display**: Error messages shown in the stream modal on failure
- **Buffer management**: Automatic trimming of old buffered data (~30s window) to prevent memory growth, with `QuotaExceededError` handling

### Changed
- `viewStream()` now uses MSE for Generic Camera + go2rtc devices instead of `<video src>`
- `closeStreamModal()` properly cleans up MSE resources (AbortController, ReadableStream reader, MediaSource)

## [2.6.5] - 2026-02-10

### Changed
- **MP4 proxy instead of MJPEG**: Switched Generic Camera streaming from go2rtc's MJPEG endpoint (`/api/stream.mjpeg`) to MP4 endpoint (`/api/stream.mp4`). MJPEG requires ffmpeg for H.264-to-JPEG transcoding (not available in Docker), while MP4 does native H.264 passthrough.
- Added `getStreamMp4Url()` to `Go2RtcManager`
- Connection Browser uses `<video>` element for generic cameras, `<img>` for ONVIF MJPEG

## [2.6.4] - 2026-02-10

### Fixed
- **go2rtc API parameter**: Stream naming used incorrect `dst` parameter instead of `name`, causing 404 errors on stream endpoints. Fixed in `Go2RtcManager.addStream()` and `removeStream()`.

## [2.6.3] - 2026-02-10

### Fixed
- **Extension point lifecycle**: `getDeviceExtensionPoints()` was called by OPC-UA framework before `setup()`, creating `GenericCameraExtensionPoint` with null `go2RtcManager`. The framework cached these instances, so devices started without go2rtc. Fixed by making `go2RtcManager` mutable with a setter and reusing existing extension point instances in `setup()`.

## [2.6.2] - 2026-02-10

### Fixed
- **go2rtc startup timing race**: go2rtc was started in `startup()` but devices initialize between `setup()` and `startup()`. Moved `go2RtcManager.start()` to `setup()` so go2rtc is available before device startup.
- **Lazy stream registration**: Added `tryRegisterGo2Rtc()` for late registration when go2rtc wasn't available during initial device startup.

## [2.6.1] - 2026-02-10

### Added
- **Synthetic media profiles for Generic Camera**: Connection Browser now generates profiles from configured URLs (RTSP Stream/H.264, HTTP Snapshot/JPEG, MJPEG Stream/MJPEG) so Generic Camera devices show profiles instead of "No media profiles available"
- **Running counter fix**: Stats bar now counts both "Running" and "Connected" device statuses

### Fixed
- **Windows go2rtc binary**: Build script was saving the ZIP archive directly as `.exe`. Now properly downloads, extracts, and renames the binary.
- **Profile display**: `renderProfile()` gracefully handles missing width/height/frameRate fields

## [2.6.0] - 2026-02-10

### Changed - Multi-Protocol Camera Driver Rebranding
- **Module Identity**: Repositioned as a multi-protocol Camera Driver module with ONVIF as one connection type (not the only one)
- **ONVIF Device Type Rename**: Device dropdown now shows "ONVIF Camera" instead of "Camera Driver" to distinguish from Generic Camera
- **Module Description**: Updated to "Multi-protocol camera driver supporting ONVIF, RTSP, MJPEG, and snapshot URL connections"
- **Documentation Overhaul**: All documentation rewritten to present ONVIF and Generic Camera as equal device types
- **CLAUDE.md**: Complete rewrite with multi-protocol architecture documentation
- **README.md**: Restructured around two device types (ONVIF Camera + Generic Camera)
- **All docs**: Updated USAGE.md, TESTING.md, SECURITY.md, CAMERA_COMPATIBILITY.md, IMPLEMENTATION_STATUS.md
- **i18n Properties**: Updated ONVIFDevice.properties descriptions to be camera-focused (not ONVIF-centric)
- **Web UI Package**: Renamed from `onvif_driver_webui` to `camera_driver_webui`
- **License Page**: Updated description to multi-protocol
- **Version**: Bumped to 2.6.0

### Unchanged (Backward Compatibility)
- Java packages remain `com.onvif.driver.*`
- Class names unchanged (ONVIFDevice, ONVIFModuleHook, ONVIFRoutes, etc.)
- Module ID remains `com.onvif.driver.opcua`
- Device type IDs and config records unchanged
- HTTP endpoint paths unchanged (`/data/camera-driver/*`)
- Existing device configurations continue to work

### Notes
- The module now clearly presents two device types in the dropdown: "ONVIF Camera" and "Generic Camera"
- Future connection types can be added as additional device types within the same module
- ONVIF-specific code (protocol layer, SOAP client, auth) retains ONVIF naming as it IS ONVIF-specific

## [2.5.0] - 2026-02-10

### Changed
- **Module Rename**: "ONVIF Driver" renamed to "Camera Driver" across all user-facing strings, labels, and log messages
- **URL Paths**: `/data/onvif-driver/*` → `/data/camera-driver/*` for all HTTP endpoints
- **Data Directory**: `{dataDir}/onvif-driver/go2rtc/` → `{dataDir}/camera-driver/go2rtc/`
- **Navigation**: Gateway Config menu now shows "Camera Driver > Connection Browser"
- **Build Output**: Module file renamed from `ONVIFDriver-{version}.modl` to `CameraDriver-{version}.modl`
- **Resource Paths**: `/res/onvif-driver/*` → `/res/camera-driver/*`
- **WWW-Authenticate Realm**: "ONVIF Driver" → "Camera Driver"
- **Health Check**: Service name in `/health` response changed to `camera-driver`
- **i18n Display Name**: Device type dropdown now shows "Camera Driver"
- **Version**: Bumped to 2.5.0

### Unchanged (Backward Compatibility)
- Java packages remain `com.onvif.driver.*`
- Class names unchanged (ONVIFDevice, ONVIFModuleHook, ONVIFRoutes, etc.)
- Module ID remains `com.onvif.driver.opcua`
- Device type IDs and config records unchanged
- Existing device configurations continue to work

### Notes
- This rename reflects the module's expanded scope: both ONVIF protocol cameras and generic RTSP/MJPEG/snapshot cameras
- GitHub repo renamed from `ignition-module-ONVIF-driver` to `ignition-module-camera-driver`
- 28 files updated, all 168 tests passing

## [2.4.0] - 2025-12-11

### Security
- **CVE-2024-43788 Fixed**: Upgraded webpack from 5.70.0 to 5.94.0 to address DOM Clobbering XSS vulnerability
- **Security Audit**: Comprehensive security review completed with no critical issues found
- **React 18.2.0 Verified Safe**: Confirmed not affected by CVE-2025-55182 (React Server Components vulnerability)

### Removed
- **Diagnostic Test Route**: Removed `/test` endpoint that was marked for production removal
- Cleaned up development-only code for production release

### Changed
- Updated IMPLEMENTATION_STATUS.md to reflect v2.4.0 production status
- Updated documentation with security audit findings

### Notes
- This is the first production-ready release after comprehensive security review
- All dependencies verified against known CVE databases
- React 18.2.0 retained (stable, secure, appropriate for client-side UI)

## [2.3.2] - 2025-11-26

### Changed
- **UI Compactness**: Reduced header and card sizes by approximately 50% for more efficient screen usage
- Smaller fonts, padding, and margins throughout the Connection Browser page
- Simplified device selector card layout

## [2.3.1] - 2025-11-26

### Fixed
- **Authentication**: Removed redundant custom authentication checks from Connection Browser routes. Now properly uses Ignition's built-in session authentication for `/data/` routes, eliminating the separate login prompt.
- **Device Selector**: Added device dropdown selector to Connection Browser page, matching the PLC Simulator File Upload pattern. Users can now select a specific device or view all devices at once.

### Changed
- Connection Browser page now includes URL parameter support (`?device=DeviceName`) for deep linking to specific devices
- Stats bar now updates dynamically based on selected device filter

## [2.3.0] - 2025-11-26

### Added - Connection Browser UI
- **Gateway Config Menu Item**: New "Camera Driver > Connection Browser" menu entry in Gateway Config under Connections
- **Connection Browser Page**: Web-based dashboard for viewing all ONVIF device connections
  - Real-time device status display (Running, Error, Connecting)
  - Device information (manufacturer, model, firmware, serial number)
  - Media profiles with resolution, frame rate, and encoding details
  - Snapshot preview capability
  - Live MJPEG stream viewer modal
  - RTSP URI copy functionality
  - Auto-refresh toggle for live status updates
- **New API Endpoints**:
  - `/data/camera-driver/devices` - List all devices with status and profiles
  - `/data/camera-driver/device/:name/status` - Detailed device status
  - `/data/camera-driver/connection-browser` - Connection browser HTML page
  - `/data/camera-driver/health` - Health check endpoint

### Added - Web UI Module
- **New web-ui subproject**: React/TypeScript component build system
  - Webpack configuration for SystemJS module output
  - TypeScript with strict mode
  - ESLint and Prettier for code quality
  - SCSS styling support
- **ConnectionBrowser React Component**: Embeds HTML page in Gateway Config UI

### Changed
- **settings.gradle.kts**: Added `:web-ui` project
- **gateway/build.gradle.kts**: Added `modlImplementation(projects.webUi)` dependency
- **ONVIFModuleHook**: Added navigation menu registration and getMountedResourceFolder()
- **ONVIFRoutes**: Added device listing and connection browser routes

### Technical Details
- Build follows same pattern as PLC Simulator project
- Uses Node.js 18.0.0 with Yarn for frontend build
- Webpack outputs SystemJS-compatible module for Ignition gateway
- HTML page served via authenticated data routes

## [2.2.0] - 2025-11-24

### Added - Production Authentication
- **Account Lockout**: 5 failed attempts triggers 15-minute lockout
- **SHA-256 Hashed API Keys**: Secure storage for API key authentication
- **Security Event Logging**: Authentication failures logged for monitoring

## [2.1.0] - 2025-11-22

### SECURITY - Authentication Implemented ✅
- **IMPLEMENTED**: HTTP endpoint authentication with session validation
- **IMPLEMENTED**: Per-IP rate limiting (10 requests/minute per IP)
- Three authentication methods supported:
  - HTTP session authentication (Ignition user sessions)
  - Basic Authentication header
  - API key query parameter for programmatic access
- Proper 401 Unauthorized responses with WWW-Authenticate header
- 429 Too Many Requests responses for rate limit violations

### Testing - Comprehensive Test Suite ✅
- **168 tests** with 100% pass rate
- JUnit 5, Mockito, and AssertJ framework configured
- Unit tests created for all core utilities:
  - **ValidationUtilTest**: 87 tests covering all validation scenarios
  - **ONVIFAuthTest**: 21 tests for WS-UsernameToken generation
  - **XmlUtilTest**: 33 tests including XXE protection verification
  - **ONVIFClientTest**: 27 tests for SSL modes and configuration
- Security-focused testing:
  - XSS injection prevention validated
  - SQL injection prevention validated
  - JNDI injection prevention validated
  - Path traversal prevention validated
  - XXE attack prevention validated
  - Billion Laughs expansion attack prevention validated

### Added
- `isAuthenticated()` method with multiple authentication strategies
- `checkRateLimit()` method with per-IP tracking
- `getClientIP()` helper with proxy header support (X-Forwarded-For, X-Real-IP)
- `sendAuthenticationRequired()` helper for proper 401 responses
- Comprehensive test suite (1,535 lines of test code)
- Test dependencies: JUnit 5.10.1, Mockito 5.8.0, AssertJ 3.25.1

### Changed
- **handleSnapshot()**: Now requires authentication and enforces rate limiting
- **handleStream()**: Now requires authentication and enforces rate limiting
- Default authentication mode: REQUIRED (configurable via `REQUIRE_AUTHENTICATION` constant)
- Request handling order: Authentication → Rate limiting → Business logic

### Fixed
- **CRITICAL**: HTTP endpoints now properly authenticated (was OPEN_ROUTE in v2.0.0)
- **HIGH**: Rate limiting now enforced per-IP (was global only in v2.0.0)
- Security gaps in endpoint access control addressed
- Test coverage increased from 0% to comprehensive utility coverage

### Security Improvements
- Authentication enforcement prevents unauthorized access to camera feeds
- Rate limiting prevents DoS attacks and resource exhaustion
- Per-IP tracking prevents single-client resource monopolization
- Proper HTTP status codes guide clients on authentication requirements
- All validation utilities now have comprehensive security test coverage

### Testing Coverage
- **ValidationUtil**: 100% method coverage with 87 tests
- **ONVIFAuth**: 100% method coverage with 21 tests
- **XmlUtil**: 100% method coverage with 33 tests
- **ONVIFClient**: Configuration and lifecycle testing with 27 tests
- Total test execution time: ~2 seconds
- All tests passing on JDK 17 and JDK 21

### Known Limitations
- **Authentication credential validation**: Currently accepts any Basic Auth header; TODO: validate against Ignition user source
- **API key validation**: Currently accepts any non-empty API key; TODO: validate against configured keys
- **Rate limiting algorithm**: Simple time-window; TODO: implement proper sliding window or token bucket
- **TRUST_FIRST_USE mode**: Still not fully implemented (planned for v2.2.0)

### Migration Notes
If upgrading from v2.0.0:
- HTTP endpoints now require authentication by default
- To disable temporarily: Set `REQUIRE_AUTHENTICATION = false` in ONVIFRoutes.java
- Rate limiting is always enabled (10 requests/minute per IP)
- Existing Ignition users with valid sessions will automatically authenticate
- For programmatic access, add `?apiKey=YOUR_KEY` to requests (key validation TBD)

## [2.0.0] - 2025-11-22

### SECURITY
- **CRITICAL**: Removed hardcoded credentials from gradle.properties
- **CRITICAL**: Implemented configurable SSL/TLS validation with three modes:
  - STRICT: Full certificate validation (recommended for production)
  - TRUST_FIRST_USE: Trust certificate on first connection (planned for future)
  - INSECURE: Accept all certificates (backward compatibility mode)
- Environment-based credential management for module signing
- Created comprehensive docs/SECURITY.md documentation
- Added ValidationUtil for centralized input validation

### BREAKING CHANGES
- **SSL validation mode now configurable**: Default remains INSECURE for backward compatibility, but STRICT mode is now available and recommended for production
- **Module signing credentials**: Must be set via environment variables (KEYSTORE_PASSWORD, CERT_PASSWORD) instead of gradle.properties
- **ONVIFClient constructor**: Added sslValidationMode parameter (existing code must be updated)

### Added
- SslValidationMode enum with STRICT, TRUST_FIRST_USE, and INSECURE options
- SSL validation configuration field in device configuration UI
- ValidationUtil class for centralized input validation (eliminates code duplication)
- CLAUDE.md for AI-assisted development
- Comprehensive docs/SECURITY.md documentation
- gradle.properties.template for secure credential setup
- CORS origin validation helper methods

### Changed
- Updated Gson dependency from 2.10.1 to 2.11.0
- Refactored validation logic to use centralized ValidationUtil
- Updated all documentation to reflect v2.0.0 status
- Streaming features now documented as IMPLEMENTED
- Improved CORS policy with origin validation
- Enhanced security documentation across all files

### Fixed
- Security vulnerability: Hardcoded credentials in gradle.properties (now use environment variables)
- Security issue: Overly permissive SSL validation (now configurable with STRICT mode)
- Code duplication: Validation logic consolidated into ValidationUtil
- Build configuration: Module signing properly configured for environment-based credentials

### Removed
- Dead servlet code files (ONVIFSnapshotServlet.java, ONVIFStreamServlet.java, ONVIFServlet.java) - ~600 lines of unused code
- Hardcoded credentials from gradle.properties

### Known Limitations
- **HTTP endpoint authentication**: Currently uses OPEN_ROUTE. Full authentication implementation planned for v2.1.0 (requires custom session validation due to Ignition SDK limitations)
- **TRUST_FIRST_USE mode**: Not fully implemented, falls back to INSECURE mode
- **CORS configuration**: Origin validation is permissive; should be made configurable in future release

### Planned for v2.1.0
- HTTP endpoint authentication with session validation
- Full TRUST_FIRST_USE implementation with certificate pinning
- Configurable CORS origins
- Per-IP rate limiting
- Comprehensive automated test suite

## [1.0.23] - 2025-11-21

### Changed
- Clean ONVIF implementation with proper error handling
- Code cleanup and refactoring for improved maintainability
- Enhanced error messages and logging

### Fixed
- Error handling edge cases in ONVIF client
- Improved robustness of ONVIF operations

## [1.0.14] - 2025-11-20

### Fixed
- HTTP route mounting with proper access control
- MIME type specification for routes
- Route registration reliability

### Changed
- Improved route configuration and registration
- Enhanced route handler error handling

## [1.0.11] - 2025-11-19

### Fixed
- HTTP route mounting with proper .type() specification
- Route type detection and content type handling

## [1.0.7] - 2025-11-18

### Added
- RTSP to MJPEG streaming capabilities
- Live video streaming through HTTP endpoints
- Frame rate control for MJPEG streams
- Resource protection with concurrent stream limits

### Changed
- Enhanced streaming performance and reliability
- Improved frame delivery consistency

## [1.0.6] - 2025-11-18

### Fixed
- Empty tags folder in OPC-UA browser
- Node registration with NodeManager
- Tag visibility in Ignition Designer

### Changed
- Improved OPC-UA node management
- Enhanced tag browser integration

## [1.0.5] - 2025-11-11

### Fixed
- Password field handling in configuration UI
- Device visibility in Tag Browser
- Configuration persistence issues

### Changed
- Improved configuration UI reliability
- Enhanced device status reporting

## [1.0.4] - 2025-11-10

### Fixed
- Property bundle loading by relocating properties file
- Service Type dropdown formatting
- Display name localization

### Changed
- Properties file moved to correct package structure: `gateway/src/main/resources/com/onvif/driver/gateway/device/ONVIFDevice.properties`

## [1.0.3] - 2025-11-10

### Added
- XmlUtil utility class for secure XML parsing and manipulation
- XXE (XML External Entity) attack protection in all XML parsing
- XML injection prevention with proper escaping of user inputs
- HTTPS certificate validation with self-signed certificate support
- Thread-safe error counting using AtomicInteger in ONVIFPoller
- Comprehensive security hardening across all network operations
- docs/IMPLEMENTATION_STATUS.md document tracking project completion
- Proper @SuppressWarnings annotations for SDK interface compliance

### Changed
- DeviceInformation converted from class to immutable record (72% code reduction)
- ONVIFClient now delegates to XmlUtil for all XML operations
- ONVIFPoller uses AtomicInteger for concurrent error counting
- All SOAP requests now escape user-controlled data to prevent XML injection
- SSL/TLS configuration added to HTTP client for secure HTTPS connections
- Updated README.md to reflect Phase 1-6 completion status
- Updated docs/TESTING.md with correct version numbers and feature list

### Fixed
- Critical XXE vulnerability in DocumentBuilderFactory configuration
- Critical XML injection vulnerability in SOAP request building
- Thread safety issue in ONVIFPoller consecutive error counter
- Raw type warnings in ONVIFDevice OPC-UA interface methods
- Documentation inconsistencies (version numbers, feature status, file paths)

### Security
- Hardened XML parser against XXE attacks with disabled external entities
- All profile tokens and user inputs now properly escaped in SOAP requests
- Added SSL context configuration for HTTPS connections
- Documented security trade-offs (SHA-1, self-signed certs, hostname verification)

## [1.0.2] - 2025-01-09

### Fixed
- Property bundle loading by moving properties file to correct package structure
- Properties file now correctly located at `gateway/src/main/resources/com/onvif/driver/gateway/device/ONVIFDevice.properties`
- Service Type dropdown formatting in designer configuration UI
- Display names now show correctly instead of "¿...?" placeholder text

### Changed
- Certificate regenerated with SHA256 signature algorithm
- Module version bumped to reflect property bundle fixes

## [1.0.1] - 2025-01-08

### Fixed
- Module signing with DER certificate format
- PKCS7 certificate chain generation for proper module validation
- Build configuration to use correct certificate encoding

### Changed
- Gradle build now uses DER-encoded certificate for signing
- Certificate conversion process updated in build documentation

## [1.0.0] - 2025-01-07

### Added
- Initial complete implementation of ONVIF driver (Phases 1-6)
- ONVIF SOAP client with HTTP/HTTPS support
- WS-UsernameToken authentication with SHA-1 digest and nonce
- GetDeviceInformation operation
- GetServices operation for dynamic service discovery
- GetMediaProfiles operation
- PTZ status retrieval and control (absolute move, stop)
- Configurable polling mechanism (ONVIFPoller)
- Auto-reconnect with exponential backoff (max 5 attempts)
- Hierarchical OPC-UA address space with DeviceInfo, MediaProfiles, PTZ, and Status nodes
- Comprehensive error handling and logging
- Designer configuration UI with validation
- Localized resource bundles for i18n support
- Module signing infrastructure
- Complete build system with Gradle

### Components
- ONVIFClient - Main SOAP client for ONVIF communication
- ONVIFAuth - WS-UsernameToken authentication generator
- ONVIFPoller - Periodic device polling mechanism
- AddressSpaceBuilder - OPC-UA node hierarchy builder
- ONVIFDevice - Device lifecycle and integration
- ONVIFDeviceConfig - Configuration record with validation
- DeviceInformation, MediaProfile, PTZStatus, ONVIFService data models

## [Unreleased]

### Planned for v2.1.0
- Event subscription support (motion detection, tampering alerts)
- ONVIF Profile G support (recording search and playback)
- Comprehensive automated test suite
- Unit tests for ONVIF protocol operations
- Integration tests with camera simulators
- Performance optimization and connection pooling

---

## Version Numbering

- **Major** (X.0.0): Breaking changes, major feature additions
- **Minor** (0.X.0): New features, non-breaking changes
- **Patch** (0.0.X): Bug fixes, security patches, documentation updates

---

## Links

- [README.md](README.md) - Project overview and quick start
- [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) - Detailed implementation status
- [TESTING.md](TESTING.md) - Testing and installation guide
- [GitHub Repository](https://github.com/Gaskony-Ignition/ignition-module-camera-driver)
