# Camera Driver 4.0.0 (GAS-477): builder response to review 9

Branch `cloud/gas-477`, from `d99ec7d`, built 24/12/2026 in a cloud sandbox: local Docker, no
signing key, no Designer. Review: `docs/reviews/review-9.md` on `cloud/review-gas-477-r9`
(HOLD).

## Summary

Six of the seven items are done. Item 2 is only partly done: the three web screenshots are
recaptured, but the README gate still fails on the Designer palette picture, which needs a
real Designer. A clean `./gradlew clean build` from a fresh clone now succeeds without
contacting johnvansickle.com. The full live suite passed twice on fresh throwaway 8.3.10
gateways (117/117 each).

| # | Review finding | Done | Commit |
|---|---|---|---|
| 1 | Clean build fails on the ffmpeg download | Done | `build: fetch Linux ffmpeg 7.0.2 from PyPI wheels…` |
| 2 | README gate (screenshots) | **Partly**: 3 web pictures recaptured; Designer picture not (no Designer) | `docs(readme): recapture…` |
| 3 | Token cap untested; WARN per mint | Done, break-checked | `fix(auth): test the token-store cap…` |
| 4 | architecture.html removed-feature claims | Done | `docs(architecture): …` |
| 5 | Camera Grid browser-write test | Done, break-checked | `test(perspective): …` |
| 6 | `CameraAccess:65` URLDecoder | Done | `fix(auth): take the device route's camera…` |
| 7 | `CameraAccessTest` stubs only `getParameterValues` | Done, break-checked | same |

## 1. ffmpeg download

- **Source.** The Linux ffmpeg 7.0.2 binaries now come from the **imageio-ffmpeg 0.6.0
  manylinux wheels on PyPI** (`files.pythonhosted.org`). PyPI never changes a file once it
  is uploaded, and it publishes each file's SHA-256. Each wheel holds the johnvansickle
  7.0.2 static build **byte for byte**. The extracted `ffmpeg-linux-x86_64-v7.0.2` hashes
  `e7e7fb30…` and `ffmpeg-linux-aarch64-v7.0.2` hashes `6bb182d0…`, the same as the existing
  `shippedSha256` pins.
- **Effect on the module.** The shipped binaries are unchanged, so the shipped pins, ffmpeg
  version and licence terms stay the same. The archive pins are now the wheels' digests
  (`c7e46fce…` amd64, `1d47bebd…` arm64, matching PyPI's). THIRD-PARTY-LICENSES.md says where
  the build takes the files from. CHANGELOG has an entry under Changed.
- **No other suitable source exists.** GitHub has no ffmpeg 7.0.2 static release I could find:
  eugeneware/ffmpeg-static stops at b6.1.1. No binaries were uploaded anywhere.
- **"Download blocked".** `fetchPinned` now checks the file's magic bytes (zip/wheel, xz,
  ELF/PE) before hashing it. An HTML or other non-archive answer fails with `Download blocked
  for <binary>: <url> answered with an HTML page (a bot check, login or captive portal?)…`.
  I checked this by pointing the amd64 pin at an HTML page and running `downloadFfmpeg`: it
  produced exactly that message, with no checksum-mismatch message.

## 2. README screenshots

- **Recaptured.** `scripts/capture-readme-screenshots.js` was run on a kept throwaway
  `inductiveautomation/ignition:8.3.10` rig (unsigned build of this branch), using Playwright
  at **1366 x 640**, 2x, with the same pages and framing. That size was requested. The script
  used 1366 x 768 before, so the script and TESTING.md now say 640.
- **Checked by a separate agent:**
  - `perspective-camera-viewer-grid.png` passes: five live videos, nothing clipped.
  - `gateway-live-view-grid.png` is a borderline pass. All four tiles show live video, but at
    640 high the 2x2 Live View's **bottom row is cut at about 40%**. The old 768 capture
    showed all four tiles whole. This is the Live View not meeting the workspace's
    1366 x 640 "every component complete" rule; it is a UI finding I have not changed.
  - `camera-devices-list.png`: two device cards fit, plus the top edge of a third. At 768,
    three fit. The alt text said "listing four devices", so I corrected it to describe what
    the picture shows.
- **Not done.** `designer-perspective-palette.png` needs a real Designer, and this sandbox
  has none. It is unchanged, and no skip flag was used.
- **Gate result.** `bash modules/readme-gate.sh <checkout>`, with tags fetched, compared
  against `v3.3.4`. It **fails with one issue**: the Designer picture predates the UI changes.
  Every other check passes. The gate's `gh release list` call is refused in this sandbox, so
  it fell back to `git describe` (v3.3.4), as it is designed to.

## 3. Token-store cap

- **New tests** in `SessionTokenStoreTest`:
  - `atTheCapAnEarlierLiveTokenStillWorks` mints to 10,000, then mints three more. It asserts
    that the store stays at 10,000, that an earlier live token still works, and that the
    newest one works.
  - `capWarningIsLoggedOncePerEpisode` checks that the WARN fires once while the store stays
    full and once more after it drops below the cap and fills again.
- **Code change.** `SessionTokenStore` now logs the WARN once per episode, from the first
  mint that finds the store full until a mint finds it below the cap. The cap constant and
  two counters are package-private, for the tests.
- **Break-check.** With `TOKENS.clear()` put back, `atTheCapAnEarlierLiveTokenStillWorks`
  **fails** ("expected: 10000 but was: 3").

## 4. architecture.html

- **Removed:** the "Authentication" node (Session · ApiKey · Lockout, `AuthenticationManager`,
  `ApiKeyStore`, `AccessControl`, SHA-256 API keys, account lockout, and an invented
  "periodic sweep") and `LegacyCameraExtensionPoint` ("hidden pre-v3 legacy alias").
- **Replaced with:** an "Access control" node with `CameraAccess` and `SessionTokenStore`,
  described as the code is.
- **Also corrected:** the RateLimiter node now says forwarded headers are believed only from
  `camera.driver.trustedProxies`.
- The page loads in Chromium with no script errors.

## 5. Camera Grid browser-write test

- **The reviewer's probe was not in the review branch,** so I wrote the test from the
  review's description.
- **What the test does.** `tests/perspective.test.js` "Camera Grid: a camera named by the
  browser gets no token: rewriting cameras client-side, one element or the whole list, is
  refused" runs in fresh sessions. In each, it writes `cameras[1]` (then the whole `cameras`
  list) from the browser through the component's store. It then:
  - waits for the gateway's "changed from the browser" refusal;
  - checks that the earlier token is revoked;
  - checks that no token, whether seen in the page's requests or in the gateway's token
    replies, opens the browser-named camera.
- **Break-check: the B4 build** (browser-write flag ignored) **fails** it ("timed out waiting
  for the gateway's refusal after the browser wrote cameras[1]").
- **Second break-check:** with that wait replaced by "any reply", it fails on the token check
  ("a token works for the camera the browser named: 503", past the access check).
- TESTING.md has an inventory row for it.

## 6 and 7. CameraAccess

- **Check before changing.** I read the 8.3.10 gateway's `Route.service` (gateway-8.3.10.jar).
  It URL-decodes each path segment, puts it in the `RequestContext` with `putParameter`, and
  only then runs the access strategies. `RequestContext.getParameter` answers that map first,
  then the query string.
- **The change.** `requestedCamera` now takes the `/device/:name/` camera from
  `ctx.getParameter("name")`, the same call `DeviceApiHandler` makes. In 8.3.10 the old
  decoding and the gateway's agree (both `URLDecoder`), so this removes the doubt rather than
  fixing a known fault. A break-check cannot tell the two apart on a real request.
- **The test.** `CameraAccessTest` now uses a real `RequestContext`, puts the path parameter
  the way `Route` does, and stubs `getParameter` to agree with `getParameterValues`. It adds a
  `?name=` disagreement case.
- **Break-check: the B1 form** (`ctx.getParameter("device")` wins) now **fails**
  `disagreeingParametersNameNoCamera` ("expected: null but was: A"). The old mock-only test
  passed it.

## Runs (at `27545fa` plus this report and the count update)

- **`./gradlew clean build`** from a fresh clone with no `.binary-cache`: **BUILD
  SUCCESSFUL** (1 of 1). Every binary was downloaded and verified, including both ffmpeg
  wheels from PyPI.
  - JUnit 541/541 (0 failures, errors or skips); Vitest 60/60 in 9 files; Checkstyle and
    SpotBugs clean.
  - Output: `CameraDriver-4.0.0.unsigned.modl`.
- **`./gradlew test`:** pass, 541/541.
- **`node --test tests/unit/cert-fingerprint.test.js`:** 6/6.
- **Live, `node tests/run.js`** (all six suites, each run on a fresh throwaway
  `inductiveautomation/ignition:8.3.10` rig, unsigned module from the clean clone):
  - **run 1: 117/117 pass (17m53s)**;
  - **run 2: 117/117 pass (17m25s)**.
  - Both rigs were removed afterwards. No retries, raised timeouts, skips or loosened
    assertions.
- **Sandbox-only set-up** (not in the repo, as in review 9):
  - Maven Central answers 429 here, so a Gradle init script points it at Google's Maven
    Central mirror.
  - `tests/` pins Playwright 1.66.1, which expects Chromium build 1260. Instead of installing
    browsers, `PLAYWRIGHT_BROWSERS_PATH` pointed at symlinks to the pre-installed Chromium
    (159.0.8154.112).

## Not done / for whoever releases

- **Designer palette screenshot:** needs a real Designer, so the README gate stays red on
  that one picture.
- **Live View at 1366 x 640:** the 2x2 grid's bottom row does not fit (item 2). This is a
  laptop-size UI issue, not changed here.
- **Not run:**
  - `--release` signed suites (no signing key here);
  - `modules/test-gate.sh` / `test-mark` (no signed passes to record);
  - the real-Designer suite (no Designer).
