# Camera Driver 4.0.0 (GAS-477): independent review 10

Candidate: `cloud/gas-477` at `d3e97af`, diffed against `origin/main`. This is an independent
scheduled review, run on 24/12/2026 in a cloud sandbox with a local Docker daemon. The sandbox
has no signing key and no Designer. No candidate code was changed. The break-checks ran in a
throwaway clone.

Verdict: HOLD

The code and security findings from review 9 are fixed. I break-checked each fix that comes
with a test, and each test fails without its fix. A clean `./gradlew clean build` now succeeds
without contacting johnvansickle.com, and the full live suite passed 117/117 on an idle
machine. The release still cannot go out, because two of the workspace's release gates fail
on this commit. Both failures come down to the real Designer, which neither the builder nor I
had (findings 1 and 2).

## Findings

1. **Major (hold, release gate): the test gate fails on the uncovered Designer row.**
   - **Where:** `docs/TESTING.md:183`; the Designer surface changed in
     `common/src/main/resources/camera-viewer.props.json`.
   - **What is wrong:** `modules/test-gate.sh` lists this repo in `test-gate.enforced` and has
     no skip flag. Apart from the missing signed suite passes, which are expected here, it
     fails with:

     ```
     FAIL: actions with no automated test:
       - Designer: dragging the components from the palette, property editing in the Designer
     ```

     The row says "uncovered: the Designer is a Swing application this suite cannot drive".
     The workspace rule (workspace `CLAUDE.md`, "Every action is tested for real") names
     designer-drive as the way to test Designer actions, and says "A change to a surface with
     no such test is not released". 4.0.0 does change that surface. `camera-viewer.props.json`
     adds three output properties (`status`, `error`, `transport`) and rewrites the
     `showSaveButton` and `showPtzControls` descriptions. All of these show in the Designer's
     property editor.
   - **How to prove:** run `bash ../workspace-ignition/modules/test-gate.sh .` from the repo
     root.
   - **Fix:** add a designer-drive test that places a Camera Viewer from the palette and reads
     its props, including the three outputs and their defaults. Run it on a host that has the
     Designer container.

2. **Major (hold, release gate): the README gate still fails on the Designer screenshot**
   (review 9 #2, partly fixed).
   - **Where:** `docs/images/designer-perspective-palette.png`.
   - **What is wrong:** the three web pictures were recaptured. With tags fetched,
     `modules/readme-gate.sh` compares against `v3.3.4` and fails with one issue:
     `designer-perspective-palette.png` predates the UI source change. No skip flag was used,
     which is correct.
   - **How to prove:** run `git fetch --tags && bash ../workspace-ignition/modules/readme-gate.sh .`.
   - **Fix:** recapture it with the `readme-refresh` skill (designer-drive). Alternatively, a
     person can confirm the palette looks the same and pass `--skip-readme-check`.

3. **Medium (workspace UI rule; reported by the builder, I did not judge it myself): the
   Gateway Live View 2x2 grid does not fit at 1366 x 640.**
   - **Where:** `web-ui/src/components/CamerasView.tsx` / `GridCell.tsx` (both changed in this
     diff); the evidence is `docs/images/gateway-live-view-grid.png`.
   - **What is wrong:** `builder-r9.md` §2 says that at 1366 x 640 the 2x2 Live View's bottom
     row is cut at about 40%. The workspace rules say every Ignition screen works at
     1366 x 640 with every component complete. They also say a UI change is not done until a
     scroll check passes at that size. TESTING.md has no 1366 x 640 scroll or fit check for
     the Connection Browser.
   - **How to prove:** open the Connection Browser Live View with four cameras in a
     1366 x 640 viewport and compare the bottom of the grid with the viewport height.
   - **Fix:** fix the layout, or move what does not fit (fewer tiles per page, or a scroll
     inside the grid only) before release. Add the scroll/fit check to the
     connection-browser suite. Screenshots go to the `visual-verifier` agent, which this
     sandbox does not have. That is why this finding rests on the builder's report.

4. **Low (test harness flake): device Delete is not robust under load.**
   - **Where:** `tests/lib.js:197-199` (`deleteDevice`).
   - **What is wrong:** in my run 1, `devices.test.js:157` "Enabled off: … Delete removes it"
     failed with `locator.click: Timeout 30000ms exceeded … waiting for
     locator('.MuiModal-root').getByRole('button', { name: 'Delete', exact: true })`. The
     sandbox was also running two Gradle break-check builds on its 4 cores at that moment. The
     same test passed in the idle run 2 and in both of the builder's runs. The menu item is
     clicked with `force: true` while the grid re-renders, so the click can land on a stale
     node and the confirm dialog never opens. The test then waits 30 s for a dialog that
     cannot appear.
   - **Fix:** after the menu click, wait for `.MuiModal-root` and, if it has not appeared,
     reopen the menu and click again. Do not raise the timeout.
   - **How to prove:** run the devices suite while another CPU-heavy job runs, for example
     `./gradlew test --rerun-tasks` in a second clone.

5. **Nit: two checks rest on one-off manual runs, not on tests.**
   - **(a) `CameraAccessTest.pathCameraIsTheValueTheHandlerReads`**
     (`gateway/src/test/java/com/gaskony/camera/gateway/auth/CameraAccessTest.java:42-46`)
     passes with the old `URLDecoder` code too. For `B+C%2B`, both give `B C+`, as the
     builder says. The test protects the "same value as the handler" contract only as long as
     the gateway's decoding matches `URLDecoder`. That is acceptable, but the test name claims
     more than the test checks.
   - **(b) The new "Download blocked" check** (`gateway/build.gradle.kts:170-188`,
     `checkLooksLikeArchive`) has no automated test. I checked it by hand (below) and it
     works. A small Gradle TestKit or script test, or one line in `docs/TESTING.md`, would
     keep it from regressing quietly.

## Review-9 findings

| R9 # | Finding | Status | Evidence (this review) |
|---|---|---|---|
| 1 | Clean build fails on the ffmpeg bot-check page | **Fixed** | `./gradlew clean build` from a fresh clone with no `.binary-cache`: BUILD SUCCESSFUL. The shipped `ffmpeg_linux_amd64` hashes `e7e7fb30…` and `ffmpeg_linux_arm64` hashes `6bb182d0…`, the same as the unchanged `shippedSha256` pins. Probe: I pointed the amd64 URL at a local server that answers 200 with an HTML "Please wait while your request is being verified" page. `downloadFfmpeg` then failed with `Download blocked for ffmpeg_linux_amd64: … answered with an HTML page (a bot check, login or captive portal?)`, gave no checksum-mismatch message, and left nothing at the cached path. |
| 2 | README gate (screenshots) | **Partly**: see finding 2 | gate output above |
| 3 | Token cap untested; WARN once per mint | **Fixed, break-checked** | With `TOKENS.clear()` restored, `atTheCapAnEarlierLiveTokenStillWorks` fails ("expected: 10000 but was: 3"). With the once-per-episode guard removed (`if (true)`), `capWarningIsLoggedOncePerEpisode` fails ("expected: 1 but was: 50"). |
| 4 | `architecture.html` describes removed features | **Fixed** | No `AuthenticationManager`, `ApiKeyStore`, `AccessControl`, lockout or `LegacyCameraExtensionPoint` left in `docs/architecture.html`, `docs/ARCHITECTURE.md`, `CLAUDE.md`, `README.md` or `SECURITY.md`. The remaining "Basic auth" mentions are about go2rtc's loopback API and the cameras, which are correct. `CorsManager` still exists in the code, so its node is correct. |
| 5 | Camera Grid browser-write path untested | **Fixed, break-checked** (B4 fails it; see Runs) | `tests/perspective.test.js:202` |
| 6 | `CameraAccess:65` decoded the path itself | **Fixed** | `CameraAccess.java:62` reads `ctx.getParameter("name")`, the same call as `DeviceApiHandler.java:132,207`. A disagreeing `?name=` or `?device=` still yields no camera. |
| 7 | `CameraAccessTest` stubbed only `getParameterValues` | **Fixed, break-checked** | The test now uses a real `RequestContext`. With "path wins" (`if (fromPath != null) return fromPath;`), `disagreeingParametersNameNoCamera` fails ("expected: null but was: \"B\""). |

## Whole-diff review (origin/main...d3e97af, 129 files)

- **Access control:** every route in `CameraRoutes.java` has a strategy. `/auth-status` and
  `/mse-player.js` are open. The log needs gateway Write. The camera routes need Read or a
  camera token for exactly one named camera. PTZ move and stop need Write or a PTZ token. This
  is unchanged since review 9, and I found nothing new.
- **Token delegate** (`CameraComponentDelegate.java`): the scope comes from the view's props
  and a browser-origin write revokes the component's tokens. A token needs a signed-in,
  authorised session, and the sign-in is checked again on every use. The grid gets tokens for
  at most 16 cameras (`cameraList`), the same as its 4 x 4 maximum.
- **Token store:** the episode logic is correct. The flag resets only when a mint finds the
  store below the cap, so a store that stays full logs once. Concurrent mints at the cap can
  briefly overshoot by the number of racing threads. That predates this change and does not
  matter.
- **Build pins:** the wheel digests match PyPI's published SHA-256 values, and the extracted
  binaries match the existing pins, so licence terms and version are unchanged. The magic-byte
  check runs before hashing.
- **Docs:** CHANGELOG (Changed, Fixed, Documentation), THIRD-PARTY-LICENSES (the source of the
  wheels), TESTING.md (the new row, the counts, 1366 x 640) and the README alt text are all in
  step with the code.
- **Lint gate:** the repo has no `lint-baseline.json`, so the push hook's gate does not apply.
  `standards/STANDARD.md` is not in the workspace-ignition checkout (it lives in
  `tool-standards`), so I could not check the code against it.

## Runs (at `d3e97af`, in this sandbox)

- **`./gradlew clean build`**, fresh clone, no `.binary-cache`: **BUILD SUCCESSFUL**.
  - JUnit 541/541 (0 failures, errors or skips); Vitest 60/60 in 9 files; Checkstyle and
    SpotBugs clean; output `CameraDriver-4.0.0.unsigned.modl`.
  - Sandbox only: Maven Central answered 429 here. A `~/.gradle/init.d` script put Google's
    Central mirror first and dropped `repo.maven.apache.org`, so that a 429 could not stop the
    lookup before IA's Nexus (jxbrowser) was tried. The script is not committed.
- **Live, `node tests/run.js`** (all six suites, a fresh `inductiveautomation/ignition:8.3.10`
  rig each time, unsigned module; Playwright 1.66.1 pointed at the pre-installed Chromium
  through `PLAYWRIGHT_BROWSERS_PATH` symlinks):
  - **run 1: 116/117.** The one failure is finding 4. It happened while the break-check builds
    were running.
  - **run 2: 117/117** (idle machine).
- **Unit break-checks** (throwaway clone, each restored): token store clear-all, WARN per
  mint, path wins over query. All three fail their named tests, as shown in the table.
- **Live break-check B4** (browser-write flag ignored in `CameraComponentDelegate`; perspective
  suite, `TEST_PATTERN` over the "gets no token" tests and the signed-in control):
  - The control "signed in: the viewer streams…" **passed**.
  - The viewer's "a camera named by the browser gets no token…" **failed** ("timed out
    waiting for Error to match /changed from the browser/").
  - The new "Camera Grid: a camera named by the browser gets no token…" **failed** ("timed out
    waiting for the gateway's refusal after the browser wrote cameras[1]").
  - The grid test fails at its first wait, the refusal. Its later token check (no token opens
    the browser-named camera) is covered by the builder's second break-check, not by mine.
- **Gates:** `modules/readme-gate.sh` fails with one issue (finding 2). `modules/test-gate.sh`
  fails on the uncovered Designer row (finding 1); its "suite has not passed" lines are
  expected, because there are no signed passes here.

## Not done

- **`--release` signed runs, `test-mark`:** there is no signing key in this sandbox.
- **Real-Designer suite and the Designer screenshot:** there is no Designer in this sandbox.
- **Judging the Live View picture myself:** there is no `visual-verifier` agent in this
  sandbox, so finding 3 rests on the builder's report.
