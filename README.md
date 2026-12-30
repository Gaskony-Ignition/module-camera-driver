# Ignition Camera Driver Module

A single unified **Camera** device type for Ignition 8.3 (with a separate file for the Ignition 2027 beta) that brings live video, PTZ control, and camera health straight into the platform — no separate VMS window, no vendor lock-in.

> **Not an Inductive Automation product, and not supported by Inductive Automation.** Independent work, largely built with AI tools and tested for one purpose on a limited subset of gateway versions and platforms. Take the ideas; fork and review it before it goes near production. Feedback is welcome in Issues; improvements are made where possible, but no support is guaranteed. [NOTICE.md](NOTICE.md) says more.

## Why this exists

SCADA is supervisory control and data acquisition — and in today's world, no
matter where SCADA is used, cameras are a key insight into what is going on.
Yet camera video traditionally lives in a separate VMS window, disconnected
from the SCADA screens operators actually watch. **This module makes any
commodity IP camera a first-class Ignition device**: live video and PTZ
control on the same Perspective page as the process data it relates to, and
camera health, status, and capabilities as OPC-UA tags that alarm and
historise like any other device. Standard protocols only (ONVIF, RTSP, MJPEG,
snapshot URLs) — no vendor lock-in, no cloud, no separate VMS licence.

The full purpose, definition of done, and permanent won't-do list live in
[docs/PROJECT_CHARTER.md](docs/PROJECT_CHARTER.md) — the charter drives every
release decision.

## What it looks like

Every camera pictured is synthetic: the real-gateway test suite's two ffmpeg test patterns
(colour bars and a moving test card), served by MediaMTX in Docker. No physical camera is
needed (`scripts/demo-cameras.sh` in *How to use it* stands up two).

**Cameras view** — the Connection Browser's device list: each device's status, its RTSP media
profile and the Snapshot, Stream, Copy URI and Test connection actions.

![Connection Browser Cameras view: device cards for synthetic cameras, each Running, with their media profile and actions](docs/images/camera-devices-list.png)

**Gateway Live View grid** — the Connection Browser's multi-camera grid, streaming four
devices at once.

![Gateway Live View grid with four tiles each showing live synthetic test video](docs/images/gateway-live-view-grid.png)

**Perspective `CameraViewer` and `CameraGrid` components** — the same video on a Perspective
page: a single `CameraViewer` on the left, a 2×2 `CameraGrid` on the right.

![Perspective view with a CameraViewer component on the left and a four-camera CameraGrid on the right, all showing live video](docs/images/perspective-camera-viewer-grid.png)

**Designer-scope authoring** — `CameraViewer` and `CameraGrid` are ordinary
Perspective components in the Designer's own component palette, under a Camera
Driver category, draggable onto any view. Here the same view is open in the
Designer with its `CameraViewer` selected, streaming live on the canvas too. In
the property editor a `CameraViewer` exposes its bindable properties —
`deviceName`, `mode`, `snapshotInterval`, `showOverlay`, `objectFit`,
`showSaveButton`, `showPtzControls` — the same as any built-in component.

![Ignition Designer with the Perspective component palette open on its Camera Driver category (Camera Grid, Camera Viewer) and, on the canvas, a Camera Viewer showing the test-pattern camera above an empty Camera Grid](docs/images/designer-perspective-palette.png)

## What it does

| Method | Protocol | Capabilities |
| -------- | ---------- | ------------- |
| **RTSP** | RTSP | Direct video streaming, browser playback via bundled go2rtc + ffmpeg |
| **MJPEG** | HTTP MJPEG | Direct MJPEG video streaming |
| **Snapshot** | HTTP | JPEG snapshot capture from a still-image URL |
| **ONVIF** | ONVIF SOAP | Device discovery, media profile enumeration, PTZ control, and auto-detection of stream/snapshot URLs (Profile S/T) |

A single Camera device can use any combination of the above, enabled per
device. URLs for RTSP, MJPEG, and snapshot can be entered directly or
auto-detected via ONVIF when enabled.

- Single unified **Camera** device type with per-device connection methods
- Multi-protocol camera connectivity (RTSP, MJPEG, snapshot URLs, ONVIF)
- **Sub-second live video via WebRTC** (v3.1.0+), with automatic MSE → snapshot fallback
- PTZ control from Perspective and the gateway Connection Browser
- HTTP endpoints checked by the gateway's own Read/Write permissions, plus per-camera Perspective
  tokens (see [SECURITY.md](SECURITY.md))
- Device status that says why a camera is not working, and a **Test connection** action
- Per-IP rate limiting
- Bundled go2rtc and ffmpeg for RTSP-to-browser streaming — no external media server
- Hierarchical OPC-UA address space with camera data
- Connection Browser UI in Gateway Config (dashboard, live grid, diagnostics)
- Perspective `CameraViewer` and `CameraGrid` components
- One SSL/TLS validation setting per device, for every request to that camera
- Unit tests, plus a real-gateway suite that drives a Docker gateway, a browser and simulated
  cameras ([docs/TESTING.md](docs/TESTING.md))

## How to use it

### 1. Install

Install the `.modl` for your gateway's version on its Modules page:
`CameraDriver-<version>.modl` is for Ignition 8.3, `CameraDriver-<version>-ignition2027.modl` for
Ignition 2027 (same code). To build the 2027 file yourself, run `./gradlew build -Ptarget2027`.
Ignition 2027 is a beta (pre-release) from Inductive Automation: the 2027 file is tested on
2027.2.0-beta4 and beta5 only and may need rebuilding for the final 2027 release. A gateway refuses the other
version's file: the module does not start and the gateway log says it requires another Ignition version.
Upgrading from 3.x: read
the 4.0.0 notes in [CHANGELOG.md](CHANGELOG.md) first (removed device-type alias,
removed API keys, new permissions).

**Ports.** Besides the gateway's own web port, the module opens one port to the
network: **8555** (TCP and UDP), where the bundled go2rtc carries WebRTC video to
browsers. go2rtc's API listens on 127.0.0.1:1984 only, and its RTSP and SRTP
servers are off. Docker *bridge*-network deployments must publish
`-p 8555:8555 -p 8555:8555/udp` and list the host-reachable IP in
`data/camera-driver/go2rtc/webrtc-candidates.txt` (one `host:port` per line).
If WebRTC cannot connect, playback falls back to MSE through the gateway. The
full table and a hardening guide are in [SECURITY.md](SECURITY.md).

### 2. Configure a device

1. Gateway web UI → **Connections → Devices → Create Device Connection**
2. Select **Camera**
3. Enter the camera IP address, ONVIF port, username, and password
4. Enable the connection methods the camera supports (RTSP, MJPEG, Snapshot, ONVIF)
5. For RTSP and snapshots, enter URLs or let ONVIF find them; MJPEG needs its URL entered
6. Save. The device list shows **Running**, or **Error:** with the reason (wrong
   password, no answer, certificate not trusted). The Connection Browser
   (Connections → Camera Driver → Devices) has a **Test connection** button.

Don't have a camera handy? The screenshots above were captured against
synthetic RTSP sources — no hardware required to try the module:

```bash
scripts/demo-cameras.sh up       # two synthetic cameras
scripts/demo-cameras.sh status   # running? is anything actually watching?
scripts/demo-cameras.sh down     # finished — leaves nothing behind
```

That publishes `rtsp://127.0.0.1:8556/cam1` (test pattern) and
`rtsp://127.0.0.1:8556/cam2` (colour bars, so a two-tile CameraGrid is
obviously showing two cameras) on port 8556.

Then create a Camera device as above with RTSP enabled, Snapshot/MJPEG/ONVIF
disabled, and **RTSP URL Override** set to `rtsp://127.0.0.1:8556/cam1` (and,
for a second device, `rtsp://127.0.0.1:8556/cam2`).

One container holds the whole demo, and encoding runs only while something is
reading a stream. **Run `down` when you are done** — an idle encoder otherwise
keeps running indefinitely.

### 3. Put it on a Perspective page

Drag a `CameraViewer` (single camera) or `CameraGrid` (multi-camera) component
onto a view and set `deviceName` (or `cameras: []` for the grid) to the device
name(s) created above. See **[docs/USAGE.md](docs/USAGE.md)** for the full
HTTP endpoint and component reference, and
**[docs/TESTING.md](docs/TESTING.md)** for complete testing instructions.

---

## Reference

- Device settings (every field of the **Camera** device type) and the HTTP endpoints at
  `/data/camera-driver/*`: [docs/USAGE.md](docs/USAGE.md).
- Who may call which endpoint, ports and listeners, hardening: [SECURITY.md](SECURITY.md).

## Current Status

**Version**: 4.0.0

The gateway UI, the standalone dedicated page and the Perspective `CameraViewer`/`CameraGrid` components meet WCAG 2.1 AA, with one recorded exception in [a11y.json](a11y.json): Chromium never draws a focus ring on the standalone page's content frame once it holds a loaded document.

## Documentation

| Document | Description |
| ---------- | ------------- |
| [CHANGELOG.md](CHANGELOG.md) | Version history |
| [docs/PROJECT_CHARTER.md](docs/PROJECT_CHARTER.md) | Purpose, definition of done, won't-do list |
| [docs/USAGE.md](docs/USAGE.md) | HTTP endpoint usage guide |
| [SECURITY.md](SECURITY.md) | Threat model, ports and listeners, who may call what, hardening guide |
| [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md) | Bundled software, its licences, and the ffmpeg (GPL) source offer |
| [docs/TESTING.md](docs/TESTING.md) | How to run the unit and real-gateway tests; the action inventory |
| [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) | Known issues |
| [docs/IGNITION-2027.md](docs/IGNITION-2027.md) | The Ignition 2027 (beta) file: what differs, what was tested and what was not |

## Camera Resources

### RTSP / Streaming

- **go2rtc**: <https://github.com/AlexxIT/go2rtc> (bundled for RTSP-to-browser streaming)

### ONVIF

- **ONVIF Official**: <https://www.onvif.org/>
- **ONVIF Specifications**: <https://www.onvif.org/profiles/>

## Building

```bash
./gradlew clean build        # Build module
./gradlew test               # Run tests
./gradlew clean build test   # Build and test
# Output: build/CameraDriver-4.0.0.modl (CameraDriver-4.0.0.unsigned.modl without a signing key)
./gradlew build -Ptarget2027 # the Ignition 2027 file: build/CameraDriver-4.0.0-ignition2027.modl
```

## License

Apache License 2.0 — see [LICENSE](LICENSE) for details.

Copyright (c) 2025 Gaskony

- **GitHub**: <https://github.com/Gaskony-Ignition/module-camera-driver>
- **Issues**: <https://github.com/Gaskony-Ignition/module-camera-driver/issues>
- **Security Policy**: See [SECURITY.md](SECURITY.md)
