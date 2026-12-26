# Camera Driver Module — HTTP Endpoint Usage

All routes are mounted under `/data/camera-driver/*` (not `/main/data/...` as the SDK docs suggest).
Replace `your-gateway:8088` with your gateway address. Who may call each route is set out in
[Authentication](#authentication) below and in [SECURITY.md](../SECURITY.md#who-may-call-what).

---

## Device settings

All fields belong to the single **Camera** device type.

**General**: Device Name, Enabled

**Connection**: IP Address, ONVIF Port, Username, Password, Connection Timeout

**Streams** (connection methods): RTSP Stream, Snapshot, MJPEG Stream, ONVIF / PTZ

**Advanced**: RTSP URL Override, Snapshot URL Override, MJPEG URL (MJPEG is never guessed), Use HTTPS, SSL/TLS Validation Mode (Strict or Insecure, for every request to the camera), Poll Interval (ONVIF only)

## How a device checks its camera

A running device checks its camera when it starts and then every 30 seconds: each switched-on
method is tried once (an ONVIF `GetDeviceInformation`, a snapshot request, an MJPEG request
that reads only the headers, and for RTSP one frame that the bundled go2rtc pulls from the
stream). The status shows **Running** (or **Running, but:** when a method refused the login,
below), or **Error:** with the reason, and the OPC UA node
`Status/ConnectionStatus` follows it.

- **Cost.** Per camera, every 30 seconds: one short request per switched-on method; for RTSP
  that is an RTSP session and one decoded frame. A camera that does not answer holds its check
  for up to the Connection Timeout per method. Checks run on two threads of their own
  (`camera-recheck-1`, `-2`), separate from the threads that start devices, so many slow
  cameras delay each other's checks but never a device being added or saved.
- **A refused password is not retried.** A method the camera refuses (HTTP 401, an ONVIF
  "not authorised" fault, or HTTP 403) is left out of the later checks, because many cameras
  lock the account, or the gateway's address, after a few refused logins. The other methods
  are still checked every 30 seconds, so a camera that goes silent still shows Error. The
  status names the method that is no longer checked:
  - one method works: **Running, but:** with the refused method, ending "Snapshot not checked
    again until the device is saved" (common when the camera's ONVIF account is not its web
    account, so the snapshot URL refuses the ONVIF user);
  - nothing works: **Error:** with every reason, ending the same way;
  - every method refused: **Error:** ending "not checked again until the device is saved",
    and the device stops checking.

  A 403 is reported as "the camera refused (HTTP 403)", not as a wrong password: a camera can
  answer 403 to a URL it does not serve this user. Fix the password (or the URL) and save the
  device; it checks every method again at once. The Test connection button still tries every
  method when you press it.

## Endpoint Reference

### GET /snapshot

Returns a single JPEG frame from a camera.

**Auth:** Read, or a camera token for this camera  
**Parameters:**

- `device` (required) — device name as configured in Ignition
- `profile` (optional) — media profile token (e.g. `000`, `main_stream`); the device's first
  profile when omitted

```
GET /data/camera-driver/snapshot?device=FrontDoor&profile=000
```

**Responses:** `200 image/jpeg` · `400` missing or malformed params · `401`/`403` not allowed ·
`404` device not found · `429` rate limited · `503` device not connected (the message says why)

**Coalescing:** concurrent requests for the same device+profile within 4 seconds share one
in-flight fetch. Only the first caller hits the camera; others wait and get the same result.

---

### GET /stream

Returns a live video stream via a server-side fallback chain: go2rtc fMP4
(`video/mp4`, video-only) when the device has an RTSP source, then native
MJPEG proxying, then MJPEG built from snapshot polling
(`multipart/x-mixed-replace`). Check the response `Content-Type` to see which
you received. Streams self-terminate after 15 minutes (clients reconnect) so
an abandoned connection can never hold a route slot forever.

**Auth:** Read, or a camera token for this camera  
**Parameters:**

- `device` (required) — device name
- `profile` (optional) — media profile token
- `fps` (optional) — 1–30, default 10 (snapshot-polling fallback only)

```
GET /data/camera-driver/stream?device=FrontDoor&profile=000&fps=15
```

---

### POST /webrtc

WebRTC signaling (v3.1.0+): exchanges an SDP offer for go2rtc's SDP answer,
after which media flows browser ↔ go2rtc directly over ICE (port 8555) with
sub-second latency. Used automatically by the Perspective components and the
Connection Browser in `auto` mode; MSE via `/stream` is the fallback.

**Auth:** Read, or a camera token for this camera  
**Parameters:** `device` (required, query string)  
**Body:** the raw SDP offer, `Content-Type: application/sdp`

```
POST /data/camera-driver/webrtc?device=FrontDoor
Content-Type: application/sdp

v=0
o=- 46117327 2 IN IP4 127.0.0.1
...
```

**Response:** the raw SDP answer (`application/sdp`); go2rtc negotiation
errors pass through with their original status code, 502 when go2rtc is
unreachable.

---

### GET /devices

Lists the enabled camera devices with their status and media profiles. URLs in the answer never
carry a user name or password.

**Auth:** Read

```
GET /data/camera-driver/devices
```

---

### GET /device/:name/status

Returns the current status of a single device. `status` is `Running` when at least one switched-on
connection method answers, or `Error: <reason>` (for example "ONVIF: the camera rejected the user
name or password (ONVIF)"); `connectionCheck` lists the last check of each method.

**Auth:** Read, or a camera token for this camera

```
GET /data/camera-driver/device/FrontDoor/status
```

---

### GET /device/:name/test

Tries each connection method the device has switched on (ONVIF, snapshot, MJPEG, RTSP through
go2rtc), now, with its saved settings, and answers
`{ "name", "status", "ok", "results": [{ "method", "ok", "detail" }] }`. `ok` is `null` for a
method that could not be checked. Does not change the device's status. The Connection
Browser's **Test connection** button calls it.

**Auth:** Read

```
GET /data/camera-driver/device/FrontDoor/test
```

---

### GET /ptz/status

Returns the current PTZ position for a camera (its default profile).

**Auth:** Read, or a camera token for this camera  
**Parameters:** `device`

```
GET /data/camera-driver/ptz/status?device=FrontDoor
```

---

### POST /ptz/move

Starts a PTZ **continuous move** (ONVIF ContinuousMove) at the given axis
speeds. The camera stops by itself 5 seconds later (the request carries ONVIF
`Timeout` `PT5S`), or at `/ptz/stop`. The UI pattern is press-and-hold: send
`/ptz/move` on press and again every 2 seconds while held, `/ptz/stop` on
release. All parameters are query-string; there is no request body. A failure
answers with an error status and a message (400 no PTZ on this device, 503 ONVIF
not connected, 500 the camera refused).

**Auth:** Write, or a camera token for this camera that allows PTZ; and, for a
caller using the gateway session cookie, the session's CSRF token in
`X-CSRF-Token` (from `GET /data/app/session`, field `csrfToken`). A browser
`Origin` other than the gateway's own is refused.  
**Parameters:**

- `device` (required) — device name
- `pan` (optional) — speed −1.0…1.0, default 0
- `tilt` (optional) — speed −1.0…1.0, default 0
- `zoom` (optional) — speed −1.0…1.0, default 0

```
POST /data/camera-driver/ptz/move?device=FrontDoor&pan=0.5&tilt=0&zoom=0
```

---

### POST /ptz/stop

Stops all PTZ movement. Parameters are query-string; no request body.

**Auth:** as `/ptz/move`  
**Parameters:** `device` (required)

```
POST /data/camera-driver/ptz/stop?device=FrontDoor
```

---

### GET /health

Module health check. Returns JVM heap, device counts, go2rtc availability, and streaming concurrency.

**Auth:** Read

```json
{
  "status": "ok",
  "version": "4.0.0",
  "deviceCount": 3,
  "runningCount": 3,
  "onvifDeviceCount": 2,
  "genericCameraCount": 1,
  "ramUsedMb": 38,
  "ramTotalMb": 512,
  "ramPercent": 7,
  "cpuPercent": 4,
  "go2rtcAvailable": true,
  "activeSnapshots": 0,
  "activeStreams": 1
}
```

> **Note:** `ramUsedMb` / `ramPercent` reflect the **JVM heap** (module-relevant), not system RAM.

---

### GET /metrics

Per-camera resource metrics. Powers the Frigate-style Dashboard table.

**Auth:** Read

```json
{
  "jvm": { "heapUsedMb": 38, "heapMaxMb": 512, "heapPercent": 7 },
  "go2rtc": { "alive": true, "processMemoryMb": 62, "processMemoryKb": 63488 },
  "cameras": {
    "FrontDoor": {
      "go2rtcConsumers": 2,
      "go2rtcBitrateKbps": 1240,
      "go2rtcProducerState": "online",
      "go2rtcProducerTracks": ["video/H264", "audio/PCMA"],
      "snapshotLastDurationMs": 83,
      "snapshotLastTimestampMs": 1750540000000,
      "snapshotTotalFetches": 47,
      "snapshotErrors": 0,
      "status": "RUNNING",
      "onvifAvailable": true,
      "go2rtcRegistered": true
    }
  },
  "timestamp": 1750540001234
}
```

---

### GET /diagnostics

Full internal diagnostics — go2rtc process info, gateway thread count, streaming counters.

**Auth:** Read

---

### GET /auth-status

Safe to call without authentication. Returns `{"authenticated": true/false}`.

**Auth:** None (open route)

```http
GET /data/camera-driver/auth-status
```

---

### GET /logs/gateway

Recent log lines of this module's own loggers (`com.gaskony.camera.*`) and nothing else; the
`moduleOnly` parameter is ignored. Parameters: `lines` (how many, 1-500, default 100), `after`
(event id, for polling), `level` (ERROR, WARN, INFO, DEBUG). Without `after` the answer holds the
newest `lines` entries, newest first; with `after`, the oldest `lines` entries above that id,
oldest first, so a poller that asks again after the last id it got while `hasMore` is true
misses none. `newestId` is the largest id in the gateway's log (any logger): when it is below
a poller's `after`, the log has started again (ids begin at 1 when `system_logs.idb` is
recreated) and the poller should drop its cursor. `logCreated` is when the gateway created its
log (the `logging_sys_info` row of `system_logs.idb`); pruning leaves it as it is, so another value
means a new log even once that log has grown past the poller's `after`, and the poller should drop
its cursor then too. When the log cannot be read (the file busy while the gateway writes, an I/O
error) the answer is 503 with `success: false` and no `newestId`: no answer, not an empty log.

**Auth:** Write (Administrator by default). The gateway asks a caller using the session cookie
for its CSRF token (`X-CSRF-Token`) on this route, GET included.

---

### GET /connection-browser

The React Connection Browser UI served as a web page. The same app appears in the gateway's
web UI under Connections > Camera Driver > Devices.

**Auth:** Read

---

### GET /player

Stand-alone video player page.

**Auth:** Read

---

## Authentication

The gateway checks every route before the module runs, with its own Read and Write permissions
(Platform > Security). Accepted:

**1. Gateway session.** A browser signed in to the gateway's web UI; its cookie is sent
automatically. Write routes also need `X-CSRF-Token` (see `/ptz/move`).

**2. Ignition API token.** Create one in the gateway with the permission the route needs and
send it the way Ignition documents for its API tokens. (The real-gateway suite does not cover
this method yet; see docs/TESTING.md.)

**3. Security zone.** A zone the gateway grants Read or Write.

**4. Perspective camera token** (Camera Viewer and Camera Grid only). The component's
gateway-side delegate issues it to a signed-in Perspective session and the component sends it
in `X-Camera-Token`. It covers only that component's camera(s), PTZ only when the component
offers PTZ, and ends with the component, the session's sign-in, or after 120 seconds (the
component renews it). Nothing to configure.

There is no module API key, no Basic authentication and no `?apiKey=` parameter (4.0.0 removed
the unused API-key code).

---

## Rate limiting

- **600 requests/minute per client address** on most routes — high enough for Perspective
  polling many cameras.
- Returns `HTTP 429` when the limit is exceeded.
- `X-Forwarded-For` and `X-Real-IP` are believed only from proxies listed in the
  `camera.driver.trustedProxies` JVM property (comma-separated addresses); otherwise the
  connection's own address counts.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| ------- | ------------ | --- |
| 404 on all routes | Wrong URL prefix | Use `/data/camera-driver/`, not `/main/data/...` |
| 401/403 in Perspective | Session not signed in, or a request for a camera the component does not show | Sign the session in; use Camera Viewer/Grid (they handle tokens) |
| 403 on `/ptz/*` or `/logs/gateway` from the browser | Missing Write permission or `X-CSRF-Token` | Use an administrator (or grant Write), send the session's CSRF token |
| 404 device not found | Name mismatch | Check the exact name under Connections > Devices (case-sensitive) |
| 503 device not connected | Camera unreachable or credentials wrong | Read the device status (Connections > Devices, or `/device/:name/status`); use **Test connection** |
| 429 rate limited | Too many requests | Reduce polling interval, or consolidate components |
| Snapshot returns HTML | Camera error page passed through | Check camera credentials; JPEG-header validation rejects these but logs the error |

---

## Camera compatibility

The module supports two ways of connecting a camera: **ONVIF** (Profile S/T —
auto-discovers stream/snapshot URLs, media profiles, PTZ, device info) and
**direct URLs** (RTSP/MJPEG/snapshot entered by hand, no ONVIF required).

Cameras with proper ONVIF Profile S certification (Axis, Hikvision, Dahua,
Hanwha Techwin, and similar enterprise brands) work across all ONVIF
features. Some manufacturers — notably Reolink and other budget cameras —
claim ONVIF support but do not correctly implement `GetSnapshotUri`, so the
snapshot endpoint returns an error for those devices even though the camera
is otherwise connected. RTSP streaming is unaffected, because it does not
depend on that ONVIF call.

**If HTTP snapshots fail on an ONVIF camera:**

- Use the device's RTSP stream instead — it's in the device's OPC UA node
  `MediaProfiles/<profile>/StreamUri` (without credentials) and works
  regardless of snapshot support.
- Or switch that device to direct URLs and supply the camera's own snapshot
  URL, bypassing the ONVIF call entirely.

**Checking a camera before relying on ONVIF:** create the device and press
**Test connection** in the Connection Browser, or check the OPC browser for
`[DeviceName]/MediaProfiles/*` — at least one profile with a
populated `StreamUri` confirms ONVIF discovery is working; a populated
`SnapshotUri` does not guarantee the snapshot endpoint will actually succeed
against that camera.
