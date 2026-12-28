# Security

How the Camera Driver module (4.0.0) protects cameras, camera credentials and the gateway, what
it listens on, what is left to you, and how to report a problem. Everything here describes the
code in this repository; where a statement depends on your gateway's configuration, it says so.

- [Threat model](#threat-model)
- [Ports and listeners](#ports-and-listeners)
- [Who may call what](#who-may-call-what)
- [Camera credentials](#camera-credentials)
- [TLS to cameras](#tls-to-cameras)
- [Browser-side protections](#browser-side-protections)
- [Bundled binaries](#bundled-binaries)
- [Hardening guide](#hardening-guide)
- [Known limitations](#known-limitations)
- [Reporting a vulnerability](#reporting-a-vulnerability)

## Threat model

**What is worth protecting**

| Asset | Why it matters |
|---|---|
| Live video and snapshots | Can show people, processes and security arrangements. |
| PTZ control | Moves a physical camera: can point it away from what it should watch. |
| Camera user names and passwords | Usually admin accounts on the camera; often reused. |
| The gateway log | Holds other modules' messages, user names and addresses. |
| The gateway host | The module starts two extra programs there (go2rtc, ffmpeg). |

**Who might attack, and what the module does about it**

| Actor | Threat | What stops it |
|---|---|---|
| Anyone on the network, not signed in | Read video, move cameras, read the log | Every route except `/auth-status` and `/mse-player.js` needs a signed-in gateway user with the gateway's Read (or Write) permission, an Ignition API token, a security zone with that permission, or a camera token (below). go2rtc's API, RTSP and SRTP are not reachable from the network. |
| Anyone on the network | Read video straight from go2rtc | go2rtc's API listens on 127.0.0.1 only and asks every caller for credentials only the module has; its RTSP (8554) and SRTP (8443) servers are switched off. The WebRTC port (8555) carries media only for sessions the gateway negotiated after checking the caller. |
| A signed-in user with Read permission | Move cameras, read the log | PTZ and the log need the gateway's Write permission (Administrator by default). |
| A Perspective user | Use the component's token for other cameras or other routes | The token covers only the camera(s) the component shows, the view routes only, and PTZ only if the component offers PTZ. It ends when the session signs out, and after two minutes. When the component closes or asks for a new one (its camera changed, or the browser wrote its properties), it ends, except that a PTZ token may still **stop** its own camera(s) for 45 seconds (see below), and nothing else. |
| A page script that kept a given-up PTZ token | Interfere with another operator's moves | For 45 seconds after its component gave the token up, the script can send Stops to that token's camera(s), while the session is signed in. It cannot view, move, or touch any other camera. |
| A Perspective project that allows anonymous users | Watch cameras without signing in | No token is issued to a session that has not signed in; the viewer says "Sign in to view cameras". |
| Another web site the user has open | Forge a PTZ request with the user's cookie | PTZ needs the gateway session's CSRF token and a same-origin `Origin`; CORS does not let any other origin read responses. |
| A caller forging `X-Forwarded-For` | Escape the rate limit | Forwarding headers are believed only from proxies you list (see [Hardening](#hardening-guide)). |
| A compromised or hostile camera | Collect the password by pointing the gateway at another host (a snapshot URI or redirect elsewhere) | Credentials are offered only to the device's own host and to hosts of URL overrides you typed. SOAP redirects to another host are refused. |
| A hostile camera | XML attacks through ONVIF replies | ONVIF XML is parsed with external entities and DTDs disabled (`XmlUtil`). |
| Someone reading the gateway log, OPC tags or `/devices` | Learn camera passwords | The module removes `user:password@` from every URL it logs, publishes as a tag or returns, including go2rtc's own log lines; in those it also masks credential query parameters (`user=`, `password=`, `token=` ...) and the go2rtc API password, which matters because the lines go2rtc printed before an unexpected exit are logged at WARN. `go2rtc.yaml` is never logged. |
| Another program on the gateway host | Read streams from go2rtc's API | The API asks local callers for its credentials too (`local_auth`) and offers only the endpoints the module uses. See [limitations](#known-limitations) for the file it keeps them in. |

## Ports and listeners

| Port | Protocol | Listens on | Opened by | Who connects | Notes |
|---|---|---|---|---|---|
| 8088 / 8043 (yours) | HTTP / HTTPS | as configured | Ignition | browsers, Designer | The module's routes live under `/data/camera-driver/`. Use HTTPS (see [Hardening](#hardening-guide)). |
| 1984 | HTTP | 127.0.0.1 only | go2rtc | the module only | Basic authentication with a user and a random password made at every go2rtc start, also asked of local callers; only `/api`, `/api/streams`, `/api/webrtc`, `/api/stream.mp4`, `/api/stream.mjpeg` and `/api/frame.jpeg` exist. |
| 8555 | TCP and UDP | all interfaces | go2rtc | browsers playing WebRTC | ICE/DTLS-SRTP media for sessions the gateway set up. Without it, viewers fall back to MSE or snapshots through the gateway. |
| 8554 | RTSP | not listening | | | go2rtc's RTSP server is switched off. |
| 8443 | SRTP | not listening | | | go2rtc's SRTP server is switched off. |

Outbound, the gateway connects to each camera on the ONVIF port you set (usually 80, or 443
with Use HTTPS), on 554 or the port in your RTSP URL, and to the snapshot and MJPEG URLs you
enter. `tests/listeners.test.js` checks the table above on a running gateway.

WebRTC candidates: go2rtc offers browsers the gateway's site-local IPv4 addresses on 8555, or
the `host:port` lines in `<data>/camera-driver/go2rtc/webrtc-candidates.txt` if you create it.

## Who may call what

The gateway itself checks each route before the module's code runs, using the gateway's own
Read and Write permissions, set under Platform > Security. "Read" means a gateway web session, an Ignition API token or a security
zone that has the Read permission; "Write" likewise with Write. Out of the box Write is the
Administrator role. A camera token is the one a Perspective camera component gets (below).

| Route | Method | Who |
|---|---|---|
| `/snapshot`, `/stream`, `/webrtc`, `/ptz/status`, `/device/:name/status` | GET (`/webrtc` POST) | Read, or a camera token for that camera |
| `/ptz/move`, `/ptz/stop` | POST | Write, or a camera token for that camera that allows PTZ; plus the CSRF checks below |
| `/devices`, `/device/:name/test`, `/health`, `/diagnostics`, `/metrics`, `/connection-browser`, `/player` | GET | Read |
| `/logs/gateway` | GET | Write. Returns only this module's log lines (`com.gaskony.camera.*`), whatever `moduleOnly` says. |
| `/auth-status`, `/mse-player.js` | GET | anyone (they say nothing about cameras) |

A refused request gets 401 or 403 from the gateway. Most routes are also limited to 600
requests a minute per client address (429 above that).

**Perspective camera tokens.** A Perspective session is not a gateway web session, so the
Camera Viewer and Camera Grid get a token from their gateway-side delegate and send it as
`X-Camera-Token` (never in the URL). The delegate issues one only when the session has signed
in. Each token:

- covers the camera named in the Viewer's `deviceName`, or the Grid's `cameras`, and no other;
  if the browser itself writes `deviceName`, `cameras` or `showPtzControls` (rather than the
  view's design, a binding or a script), the component's token is revoked and it gets no new
  one until the view is reloaded;
- allows PTZ only for a Viewer whose `showPtzControls` is on;
- is accepted only on the view routes and PTZ above, never on `/devices`, the log, diagnostics
  or the test route;
- stops working when the component closes (Perspective closes a page's components when the
  page times out after the browser leaves it, 60 seconds on desktop by default), when the
  session signs out, when the component
  asks for a new one (its camera changed), and after 120 seconds (the component renews it);
- except that a **PTZ** token given up by its component (it closed, its camera changed, or the
  browser wrote its properties) may still **stop** its own camera(s) for 45 seconds, and do
  nothing else (no picture, no move, no other camera; `ptz/stop` only). A pad's Stop for the camera
  it leaves can wait behind a move that camera is still answering, and reaches the gateway after
  the token was given up; refused, the camera would move until its own timeout. 45 seconds is the
  smallest bound that covers it: the pad waits at most 40 seconds for a move before it sends the
  Stop, and 5 seconds covers the Stop reaching the gateway. A later revocation (a token refresh,
  another camera change) does not lengthen or end it.

Who may open a view at all is Perspective's business: use the project's and views' security
settings to limit which roles see which cameras.

## Camera credentials

- Passwords are stored by Ignition as secrets (the device form's *Password* field), not by the
  module.
- For RTSP, the user name and password are percent-encoded into the URL handed to go2rtc over
  its loopback API, and only when the RTSP URL's host is the device's address or an override
  you typed.
- Credentials are offered to HTTP cameras only when the camera asks (an authentication
  challenge), and only by the device's own host or the hosts of URL overrides you entered. A
  snapshot URI the camera reports on another host is fetched without them.
- ONVIF requests carry a WS-UsernameToken password digest (see [limitations](#known-limitations)).
- No URL with `user:password@` reaches the log, OPC tags or the module's JSON.

## TLS to cameras

One setting per device, *SSL/TLS Validation Mode*, governs every HTTPS request to that camera:
ONVIF, snapshots, MJPEG and auto-detection.

- **Strict** (default): the certificate must chain to the gateway JVM's trust store and match
  the host name. A camera with a self-signed certificate fails with a message that says so.
- **Insecure**: any certificate is accepted. Use it only for a camera on a network you trust,
  as it allows interception.

Profiles saved with the retired *Trust First Use* value load and behave as Strict.

## Browser-side protections

- **CSRF.** A PTZ POST is refused if its `Origin` is not the gateway's own. A caller signed in
  with the gateway session cookie must also send the session's CSRF token in `X-CSRF-Token`
  (the gateway's own web UI does the same, and the Connection Browser reads the token from
  `GET /data/app/session`). The gateway applies the same token check to every Write route.
- **CORS.** `Access-Control-Allow-Origin` is sent only for the gateway's own origin.
  `localhost` is not special.
- **Rate limiting.** 600 requests a minute per client address, kept in memory.
  `X-Forwarded-For` and `X-Real-IP` are ignored unless the connection comes from an address
  listed in the `camera.driver.trustedProxies` JVM property.

## Bundled binaries

go2rtc 1.11.0 and ffmpeg (7.0.2 for Linux, 9.1 for Windows) are downloaded at build time,
checked against SHA-256 digests pinned in `gateway/build.gradle.kts`, and packed into the
`.modl`; the build fails if a download fails or does not match. ffmpeg is GPL; see
[THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) for the licences and the source offer.

## Hardening guide

1. **Put cameras on their own network.** A camera VLAN that only the gateway can reach keeps
   cameras' own web pages, default passwords and unencrypted protocols away from users. Allow
   gateway to cameras on the ONVIF, RTSP and HTTP ports you use; nothing the other way.
2. **Firewall port 8555** so only the client networks that view cameras can reach it, or block
   it entirely to force MSE and snapshot playback through the gateway.
3. **Use HTTPS on the gateway** (the gateway's web server settings) so session cookies, camera
   tokens and video are encrypted between browser and gateway. Use HTTPS cameras with Strict
   validation where the cameras allow it; import their CA into the gateway JVM trust store.
4. **Set the gateway's Read and Write permissions** to the roles that should see and move
   cameras, and use Perspective project and view security for operator screens. Remember that
   Read also lets a user open the Connection Browser and list devices.
5. **Behind a reverse proxy,** start the gateway with
   `-Dcamera.driver.trustedProxies=<proxy address>[,<another>]` so the rate limit sees real
   client addresses, and keep the proxy's own `X-Forwarded-For` handling (append, not pass
   through). The proxy must forward WebSocket upgrades for Perspective; WebRTC media still
   goes to port 8555 directly.
6. **Give the gateway its own camera account** with the least rights the module needs (view;
   PTZ only where used), not the camera's admin account, and change cameras' default
   passwords.
7. **Protect the gateway's data directory**: it holds go2rtc's configuration (below).
8. **Keep the module up to date**, and read the CHANGELOG's security notes when you upgrade.

## Known limitations

- **go2rtc's API password is in a file.** `<data>/camera-driver/go2rtc/go2rtc.yaml` holds the
  per-start API credentials. It is created readable by its owner (the gateway's user) only on
  Linux and macOS; on Windows it gets the folder's default permissions.
- **ONVIF uses SHA-1.** WS-UsernameToken's PasswordDigest is SHA-1 by the ONVIF standard; it
  protects the password in transit only as well as that allows. Prefer HTTPS to cameras.
- **HTTP cameras.** Over plain HTTP, Basic authentication sends the camera password in the clear
  on the camera network; Digest is used when the camera offers it.
- **Camera tokens are visible to page scripts.** Code running in the Perspective page can read
  a component's token. It is limited to that component's camera(s) and expires as above.
- **The rate limiter is per gateway and in memory**; it resets when the module restarts.
- **The test route contacts the camera** with its saved credentials when a Read user asks.

## Reporting a vulnerability

Please do not open a public issue with details. Use the repository's private vulnerability
reporting (the Security tab) if it is enabled; otherwise open an issue asking for a private
contact, without details. Include the module version, the gateway version and the steps to
reproduce. This is a personal open-source project (see [NOTICE.md](NOTICE.md)): reports are
welcome, but no response time is promised.
