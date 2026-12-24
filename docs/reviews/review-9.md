# Camera Driver 4.0.0 (GAS-477): independent review 9

Candidate: `cloud/gas-477` at `d99ec7d`. Independent scheduled review, 24/12/2026, run in a
cloud sandbox with a local Docker daemon, no signing key and no Designer. No candidate code was
changed; the break-checks and probes ran in throwaway clones.

## Verdict: HOLD

The security fixes from reviews 7 and 8 hold. All three security break-checks, plus a fourth,
fail the named tests, and the full live suite passed twice (116/116 each). The candidate still
fails three release conditions:

1. a clean `./gradlew clean build` does not complete here (ffmpeg download);
2. the README gate fails;
3. the token-store cap fix has no test that fails without it.

## Findings

| # | Severity | Where | Finding |
|---|---|---|---|
| 1 | **Major (hold)** | `gateway/build.gradle.kts:136-142` (pins), `:178` (`ant get`) | **`./gradlew clean build` from a clean checkout fails.** johnvansickle.com intermittently answers the ffmpeg 7.0.2 URLs with HTTP 200 and an HTML bot-check page ("Please wait while your request is being verified..."). `downloadFfmpeg` hashes that page and stops with "SHA-256 mismatch": **3 of 3 clean builds failed**, each with a different hash (`c788bd4d…`, `3ce2bc01…`, …) against the pin `abda8d77…`. curl got the same page too. The pins themselves are now right: when the site let curl through, the amd64 archive hashed `abda8d77…` and the arm64 one `f4149bb2…`, and the extracted binaries match `e7e7fb30…` and `6bb182d0…`. So the review-7/8 checksum hold is fixed in substance: the build fails closed, as it should. But a release build cannot be relied on, and the builder also had to fetch these archives by hand (`dfce93b` message). Suggested fix: serve the pinned archives from a host the build controls (for example a release asset of this repo), keep the SHA-256 pins, and report an HTML response as "download blocked" rather than a checksum mismatch. |
| 2 | **Major (hold, release gate)** | `docs/images/*.png`; `web-ui/src/components/CamerasView.tsx`, `GridCell.tsx`, `web-ui/src/utils/deviceStatus.ts` | **README gate fails** (`modules/readme-gate.sh`, with tags fetched): those UI files changed in `dfce93b` (24/12 02:07 UTC), after all four screenshots (three last committed 23/12 21:09; `designer-perspective-palette.png` 26/11). The gate wants them recaptured, or `--skip-readme-check` after a person has confirmed the UI looks identical. The review-7 change counts "Running, but: …" as Running on the device cards, so a badge may well look the same; that call is for whoever releases. Without fetched tags the gate passes, because it finds no tag to compare against. |
| 3 | **Medium (hold: an earlier hold not closed with a test)** | `gateway/src/main/java/com/gaskony/camera/gateway/auth/SessionTokenStore.java:79-84` | The 10,000-token cap now drops the tokens closest to expiry instead of clearing every token. That part is fixed, but **no test covers it**. With the old `TOKENS.clear()` put back (break B5), `SessionTokenStoreTest` and the whole JUnit suite still pass. A unit test needs to mint up to the cap and assert that an earlier live token still works. Also, the WARN at line 83 is logged once per mint while the store is full, which can flood the log under sustained load; log once per episode. |
| 4 | Minor | `docs/architecture.html:133-136`, `:169-170` | The interactive architecture map still describes what 4.0.0 removed: "Session · ApiKey · Lockout", `AuthenticationManager.java`, `ApiKeyStore.java`, `AccessControl.java`, "SHA-256 API keys", "account lockout", and `LegacyCameraExtensionPoint.java` ("hidden pre-v3 legacy alias"). None of these exist in the code any more. Removing these claims is part of the 4.0.0 scope. |
| 5 | Minor (test coverage) | `tests/perspective.test.js:163`; TESTING.md row "Browser rewrites `deviceName` / `showPtzControls`" | Only the Camera Viewer's browser-write path is tested. The Camera Grid's `cameras` (an element or the whole array) is not. I probed it live (below) and the candidate refuses it, so this is a coverage gap, not a defect. My probe could be added to the suite as it is. |
| 6 | Low (not verified) | `gateway/src/main/java/com/gaskony/camera/gateway/auth/CameraAccess.java:65` | `requestedCamera` decodes the `/device/:name/` segment with `URLDecoder`, which turns `+` into a space. The handler reads `:name` through the gateway's own path-parameter decoding. If the two ever differ, the token check and the handler would name different devices (status only). Comparing against `ctx.getParameter("name")`, the value the handler uses, would remove the doubt. I did not check whether Ignition allows `+` in a device name. |
| 7 | Nit | `gateway/src/test/java/com/gaskony/camera/gateway/auth/CameraAccessTest.java:13-19` | The mock stubs only `getParameterValues`. A regression to `getParameter("device")` (break B1's form) passes this unit test; only the live test catches it. Stub `getParameter` too, or use a real request object. |

## Earlier holds (reviews 7/8)

| Hold | Status | Evidence |
|---|---|---|
| No 4.0.0 CHANGELOG entry or upgrade note for the removals | **Fixed** | `CHANGELOG.md` `[4.0.0]`, "Upgrade notes": alias type, API keys, MJPEG guessing, permissions, CORS, proxies, 8554 |
| Perspective tokens minted with no camera role | **Fixed as designed**: a token needs a signed-in, authorised session (`CameraComponentDelegate.java:101,125-131`), and which cameras a user sees is left to view security (CHANGELOG upgrade note) | Break B2 (sign-in check removed): "a session that has not signed in gets no camera token" **failed** ("timed out waiting for Status to match /^error$/"); control "signed in: the viewer streams" passed |
| Token scope from client-writable props | **Fixed** | Break B4 (browser-write flag ignored): "a camera named by the browser gets no token" **failed**. Probe: the grid element and whole-array writes and the write-then-request race got only 403 on the candidate, and 404 (token accepted) on the B4 build |
| A token for one camera reads another camera's status through `?device=` | **Fixed** | Break B1 (query wins over path): "the token is for this component's camera only" **failed** ("another camera's status answered: 200") |
| Pinned ffmpeg download no longer matched its checksum | **Pin fixed, build still fails**: see finding 1 | Archives fetched by curl match the pins; the extracted binaries match the shipped pins |
| No test that go2rtc's own API refuses unauthenticated calls | **Fixed** | Break B3 (`username` and `local_auth` removed from the go2rtc config): "on the gateway host, the go2rtc API refuses callers without its credentials" **failed** ("go2rtc API answered without valid credentials"); control "go2rtc listens only on loopback" passed |
| Stale spotbugs excludes | **Fixed** | Every class and method in `config/spotbugs/*.xml` exists; `spotbugsMain` is clean in the build |
| Token store cleared everything at 10,000 | **Code fixed, untested**: see finding 3 | Break B5 (clear-all restored): unit suite still passes |
| go2rtc monitor (review 8) | **Fixed** | Live "go2rtc killed twice: ... exactly one go2rtc" passed in both full runs; `Go2RtcMonitorTest` passes |

## Security review: token, role and device-scope paths

- **Routes** (`CameraRoutes.java`): every route has a `CameraAccess` strategy. `/auth-status` and `/mse-player.js` are open; `/devices`, `/device/:name/test`, the pages, health, diagnostics and metrics need gateway Read; the log needs Write; the camera routes need Read or a camera token for that camera; PTZ move and stop need Write or a PTZ token.
- **Token store**: 256-bit `SecureRandom` tokens, taken from the header only. Each grant is bound to its owner (revoked on component shutdown and on every refresh), to the session (the sign-in is checked on every use), to its cameras and to its scope, and expires after 120 s. No weakness found beyond finding 3.
- **Device scope**: `requestedCamera` takes the union of the path `:name`, every `device=` value and every `name=` value, and grants only when exactly one camera is named. Repeated or disagreeing parameters therefore grant nothing. The handlers read the same `device` / `name` parameters. Finding 6 is the one remaining doubt.
- **PTZ CSRF** (`PtzHandler.csrfOk`): a foreign `Origin` is refused. A valid PTZ token for that camera skips the session CSRF check; a cookie session needs `X-CSRF-Token`, compared in constant time.
- **Delegate**: the scope is read only from view-origin properties. A browser write to `deviceName`, `cameras` or `showPtzControls` revokes the component's tokens and stops any more being issued (checked live for the viewer and the grid).
- **go2rtc**: the API is on 127.0.0.1 with user, password and `local_auth`; RTSP and SRTP are off. Checked live from the LAN and on the host, and break-checked (B3).

## Runs (all at `d99ec7d`, in this sandbox)

- `./gradlew clean build` from a fresh clone: **failed 3/3** at `downloadFfmpeg` (finding 1). This sandbox also needed a Gradle init script pointing Maven Central at Google's mirror, because repo.maven.apache.org returned 429 here; that is outside the repo. I then seeded `.binary-cache/ffmpeg-7.0.2-9.1/ffmpeg/` with the two Linux binaries extracted from the curl-fetched archives that matched the pins (the build re-checks them against `shippedSha256`). `./gradlew clean build` then gave **BUILD SUCCESSFUL**: JUnit 539/539 (0 failures, 0 errors, 0 skipped), Vitest 60/60 in 9 files, Checkstyle and SpotBugs clean. It made `CameraDriver-4.0.0.unsigned.modl`.
- `./gradlew test --rerun-tasks`: pass.
- `node --test tests/unit/cert-fingerprint.test.js`: 6/6.
- Live, `node tests/run.js` (all six suites, a fresh `inductiveautomation/ignition:8.3.10` rig each time, unsigned module):
  - **run 1: 116/116 pass (17m57s)**;
  - **run 2: 116/116 pass (17m46s)**.
- Break-checks (one throwaway build with B1-B5, `TEST_PATTERN` over perspective and listeners): B1, B2, B3 and B4 failed their named tests; both controls passed. B5: unit suite passed (finding 3).
- Probes (reviewer-only test file `zprobe.test.js`, not committed to the candidate):
  - on the candidate, the grid `cameras[1]` write, the whole-`cameras` write and the viewer write-then-request race all got only 403 for the browser-named camera;
  - on the B4 build, each got 404, meaning a token was accepted. That shows the probe detects the fault.
  - The probe's second check, counting the delegate's refusal line in `wrapper.log`, was wrong (it reads 0 even where the suite proves a refusal) and is not counted.
- README gate: **fails** (finding 2).

## Not done

- **`--release` signed runs**: there is no signing key here. Everyday unsigned runs only, as the builder's.
- **Real-Designer suite**: there is no Designer container in this sandbox, so it was skipped. TESTING.md's Designer row is still "uncovered".
- `modules/test-gate.sh`: not run (not asked; there are no signed passes to record).
