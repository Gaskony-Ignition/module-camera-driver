# Camera Driver 4.0.0: independent review 11

Candidate: `cloud/camera-4.0.0` at `53a83c64e13eedd22b2294d68e7bec3a58ac70d3`, against `main`
(`dee3190`). Tickets: GAS-477 (4.0.0 release), GAS-478 (go2rtc exited by itself: one go2rtc
monitor, `68cd64d`, and its last output at WARN), GAS-480 (a separate Ignition 2027 file through
`-Ptarget2027`). Independent scheduled review in a cloud sandbox, 25/12/2026, with a local
Docker daemon, no signing key and no Designer. I did not write this code and changed none of it;
the break-check ran in a throwaway clone.

Verdict: FAIL

The merges are correct, the code is sound, the two-file build is right, the test gate shows only
the expected missing passes, and every suite that can run here passed: JUnit 545/545, Vitest
60/60, harness 6/6, real-gateway 119/119. The release still cannot go out, because the
workspace README gate (`modules/readme-gate.sh`, run by `release.sh` and by step 2 of the BUILD
brief) fails on this commit with two issues: review 10's finding 2 (the Designer palette
screenshot) is still open, and the integration report added a line the gate counts as narrated
history (findings 1 and 2). Both block the release; neither is a code defect.

## Findings

1. **Major, blocking (release gate): the README gate still fails on the Designer screenshot**
   (review 10 #2, not answered).
   - **Where:** `docs/images/designer-perspective-palette.png`; the UI source changed since
     `v3.3.4`, including `common/src/main/resources/camera-viewer.props.json`.
   - **What is wrong:** `git fetch --tags && bash ../workspace-ignition/modules/readme-gate.sh .`
     compares against `v3.3.4` and reports
     `UI source changed since v3.3.4 but these screenshots pre-date it: docs/images/designer-perspective-palette.png`.
     `docs/reviews/integration-4.0.0.md` says the picture "now comes from the Designer suite", but
     the file in the tree is the old one: the Designer suite has not been run (it needs the `win`
     rig), so nothing recaptured it. `builder-r10.md` left this finding for the workstation and
     no later commit touches the image.
   - **Fix:** run the Designer suite (or the `readme-refresh` skill with designer-drive) on the
     workstation and commit the new picture; or a person confirms the palette looks the same and
     the release passes `--skip-readme-check`, saying so in the notes.

2. **Major, blocking (release gate, new): narrated history in `docs/reviews/integration-4.0.0.md:40`.**
   - **What is wrong:** the same gate run fails its REPO-STANDARD check "Narrated history in
     reader-facing text" on
     the sentence about what `--release` looked for before the merge (a past-tense "u-sed to"
     phrase, spelled here with a hyphen so this report does not trip the same check). Every `.md`
     under `docs/` is reader-facing to the gate. The integration report did not run this gate
     (its Runs table lists the test gate only), so it was not caught.
   - **Fix:** say what the code does now, for example "`--release` picks the signed 8.3 file by
     its exact name, since `build/` holds two signed files", or keep merge reports out of `docs/`.
     The same applies to any future review or builder report under `docs/reviews/`.

3. **Low: the 2027 file's CHANGELOG entry sits under `[Unreleased]`, not `[4.0.0]`.**
   - **Where:** `CHANGELOG.md:8-17`; the 4.0.0 heading at `CHANGELOG.md:19` is dated
     2026-12-23.
   - **What is wrong:** GAS-480 ships in 4.0.0 (the integration branch is the 4.0.0 candidate and
     `release.sh` will publish both files under v4.0.0), but the entry that tells users about
     the `-ignition2027` file is outside the 4.0.0 section. `release.sh`'s CHANGELOG gate passes
     anyway, because a `## [4.0.0]` heading exists; a reader of the 4.0.0 notes would not see the
     2027 file. The 4.0.0 date is also older than the merges it now contains.
   - **Fix:** move the entry into `[4.0.0]` → Added and set the heading's date at release.

4. **Low: `tests/refusal.js` is not in the Suites table or the Action inventory.**
   - **Where:** `tests/refusal.js`; `docs/TESTING.md:30-31, 43` describe it; `CHANGELOG.md:17`
     says "`tests/refusal.js` checks each gateway refuses the other file".
   - **What is wrong:** the check that each gateway refuses the other Ignition version's file is
     documented as a test but no Suites row runs it, so the test gate never needs a pass for it,
     and a release can go out with it failing. It is a property of the gateway as much as of the
     module, but the two-file release relies on it (installing the wrong file must not look like
     success).
   - **Fix:** an inventory row ("A gateway refuses the other Ignition version's file") and a
     Suites row per direction (8.3.10 given the 2027 file; 2027.2.0-beta4 given the 8.3 file),
     each naming its file by exact name as the other rows do. Or say in TESTING.md why it is not
     a release suite.

5. **Nit: test counts in `docs/TESTING.md:300` are stale.** "JUnit 541" is 545 at this commit
   (the 4 `CameraComponentDelegateTest` tests from the Designer branch). The Suites table text is
   right; only the count line is behind.

6. **Nit: the unit-level inventory row does not name `CameraComponentDelegateTest`.**
   `docs/TESTING.md`'s "Unit level: ..." row lists the JUnit classes by area; the delegate's
   Designer-versus-browser rule is covered by that class and, live, by the Designer rows. Adding
   "Perspective delegate: browser writes refused, Designer writes accepted" would make the unit
   coverage findable.

## Review-10 findings

| R10 # | Finding | Status | Evidence (this review) |
|---|---|---|---|
| 1 | Test gate: Designer row uncovered | **Answered in the table; not yet run** | `docs/TESTING.md:235-239`: five `designer` rows, each starting with `tests/designer.js`, and a `designer` Suites row. `modules/test-gate.sh` reports no uncovered row; `designer` needs a pass for HEAD like every other suite. The suite needs the `win` rig and designer-drive, so it could not run here. |
| 2 | README gate: Designer palette picture | **Open** | Finding 1 above |
| 3 | Live View 2x2 at 1366 x 640 | **Fixed** | connection-browser "Live View: at 1366x640 the 2x2 grid fits whole ..." passed in this run. Break-checked by the builder (`builder-r10.md` §3), not re-run by me. |
| 4 | Device Delete flake under load | **Fixed as far as this run shows** | Every device test, Delete in each cleanup, passed in one run. The break-check Gradle builds ran beside the first part of the run (connection-browser), not beside the devices suite, so this run is not a load test of the fix. `tests/lib.js` `clickRowMenuItem` waits for the menu's animation and clicks without `force`; `deviceRow` waits for the gateway's search answer. No retry or longer timeout was added. |
| 5a | `CameraAccessTest` claimed more than it checked | **Fixed** | Renamed `pathCameraIsTheContextsNameParameter`; perspective "a camera whose name the URL encodes ..." is the live check and passed here. |
| 5b | "Download blocked" untested | **Fixed** | `testDownloadGuard` ran in `./gradlew clean build`: "HTML and text answers blocked, control zip unpacked". |

## Merges (three merge commits onto `c548bad`)

For each merge I compared every file the side branch changed since the merge base with both the
side tip and the first parent.

- **`bc3ee33` (signed-suites, `fb0bb24`):** only `docs/TESTING.md`, combined. The Suites rows
  carry `CAMDRV_MODL="$PWD/build/CameraDriver-<version>.modl"`.
- **`e209dfb` (gas-480-twofile, `e2de86e`):** every file except `docs/TESTING.md` is the side's
  version unchanged (the 4.0.0 side had not touched them since `d122e8f`). `docs/TESTING.md`
  combines both: the 8.3 rows keep the signed-suites form and add `-u IGNITION_IMAGE`;
  `real2027` names the `-ignition2027` file.
- **`bb913a2` (gas-477-designer, `74f4eef`, cut from the older `c76d41f`):** the delegate, its
  test, `tests/designer-probe/`, `tests/designer-ssh/` are the side's unchanged. Combined, and
  checked hunk by hunk:
  - `CHANGELOG.md`: the side's one Security line (Designer Property Editor) is in; every 4.0.0
    line after `c76d41f` is kept.
  - `gateway/build.gradle.kts`: the side's four `testCompileOnly`/`testRuntimeOnly`
    Perspective lines are in; 4.0.0's PyPI wheel pins, `checkLooksLikeArchive` and
    `testDownloadGuard` are kept.
  - `tests/rig.js`: the export list is the union (`findModl`, `isSigned`, `commission` added to
    the two-file exports); nothing else differs from 4.0.0.
  - `tests/designer.js`: `--release` takes `modlName(false, true)` (the signed 8.3 file by exact
    name); a set `CAMDRV_MODL` is a release run through `rig.js` `findModl`, which refuses an
    unsigned file and a file whose required version is not 8.x; `DZ_RIG` is refused for either.

Nothing from either side is lost.

## Security

No route changed in the integration (`CameraRoutes`, `CameraAccess`, the token store and the
handlers are as review 10 saw them at `d3e97af` plus `c548bad`'s docs). The one security-relevant
code change is `CameraComponentDelegate.inDesigner()` (`b1b57ec`): a browser-origin write of
`deviceName`/`showPtzControls`/`cameras` is accepted when the component model is a
`DesignerComponentModel`. A running session's component is a plain `ComponentModel`, and a
browser cannot turn its session into a design session; only a Designer signed in to the gateway
gets design models, and its user can change the saved view anyway. Tokens in the Designer still
need a signed-in, authorised session. I agree with the reasoning in the code comment. The
unit test checks both directions (below).

GAS-478 (`68cd64d`) was reviewed in review 10 at `d3e97af` and has not changed since; its live
check ("go2rtc exits by itself, twice ...", listeners suite) passed here.

## Two-file build

- `build.gradle.kts:24-28`: `-Ptarget2027` (not `=false`) sets the file name
  `CameraDriver-<version>-ignition2027` and `requiredIgnitionVersion` 2027.2.0; otherwise
  `CameraDriver-<version>` and 8.3.0. `verifyModulePackaging` picks the file this build made by
  exact name and fails if `module.xml`'s required version is not the expected one.
- `./gradlew clean build` here: `build/CameraDriver-4.0.0.unsigned.modl`, `module.xml`
  `requiredIgnitionVersion` **8.3.0**, matching the name. The 2027 file was not built in this
  review: the verdict is FAIL, so Part 2 (BUILD) did not run; the integration report records
  2027.2.0 for `CameraDriver-4.0.0-ignition2027.unsigned.modl`.
- Dependencies: no `compileOnly` or `modlImplementation` changes in the integration. The only
  dependency lines added are `testCompileOnly`/`testRuntimeOnly` Perspective SDK artefacts for
  `CameraComponentDelegateTest`, which do not reach the `.modl`.

## Test gate

`bash ../workspace-ignition/modules/test-gate.sh .` exits 1 with exactly 11 lines, one per
suite, each "has not passed for 53a83c64e13e: run it through test-mark.sh" (junit, vitest,
harness, listeners, security, devices, perspective, connection-browser, opc, real2027,
designer). No uncovered row, no missing file, no suite without a Suites row. Every real-gateway
Suites command picks its file by exact name: the version comes from
`sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts`, which prints exactly `4.0.0` (one line),
so the 8.3 rows name `build/CameraDriver-4.0.0.modl`, `real2027` names
`build/CameraDriver-4.0.0-ignition2027.modl`, and `designer` names the 8.3 file. None uses a glob.

## README and CHANGELOG

- README `### 1. Install` names both files and which Ignition each is for, says 2027 is a beta
  tested on 2027.2.0-beta4 only, and that a gateway refuses the other file; the build section
  gives both commands. Correct against the build.
- CHANGELOG: 4.0.0's sections cover GAS-478 (Fixed: one monitor; last 20 lines at WARN with
  credentials removed) and the Designer Property Editor rule (Security). The 2027 entry is
  outside 4.0.0 (finding 3).

## Runs (at `53a83c6`, in this sandbox)

- **`./gradlew clean build`: BUILD SUCCESSFUL.** JUnit **545/545** (0 failures, errors or
  skips), `testDownloadGuard` passed, Vitest **60/60** in 9 files, Checkstyle and SpotBugs
  clean, output `CameraDriver-4.0.0.unsigned.modl` (required 8.3.0).
- **Harness**, `node --test tests/unit/cert-fingerprint.test.js`: **6/6**.
- **Real gateway**, `node tests/run.js` on a fresh `inductiveautomation/ignition:8.3.10`, the
  unsigned 8.3 file (review only, not a release run): **119/119**, 0 failures, 0 skipped, exit 0, about 18 min (connection-browser 18, devices, listeners 6, opc, perspective 22, security). One run, no retry. The rig removed its containers and network afterwards.
- **real2027, designer:** not run (not asked for; designer needs the `win` rig).
- Sandbox set-up, not committed: a `~/.gradle/init.d` script putting Google's Maven Central
  mirror first and removing `repo.maven.apache.org`; OpenJDK 17 installed with apt;
  `PLAYWRIGHT_BROWSERS_PATH` pointing at `-1260` symlinks to the pre-installed 1243 Chromium
  builds. No retries, no loosened checks, no skips.

## Break-check: `CameraComponentDelegateTest` (new in this integration)

Throwaway clone at `53a83c6`, `./gradlew :gateway:test --tests '*CameraComponentDelegateTest'`:

| Change to `CameraComponentDelegate.inDesigner()` (`:141`) | Result |
|---|---|
| none (control) | 4/4 pass |
| `return false;` (Designer writes treated as browser writes: the Designer-origin fix undone) | **fails** `aDesignerPropertyEditorWriteIsAccepted`: "[nothing was revoked] Expecting value to be true but was false"; the other 3 pass |
| `return true;` (every browser write trusted: the security rule undone) | **fails** `aRunningSessionsBrowserWriteIsRefused` and `theRefusalLastsForLaterRequests` ("Expecting value to be false but was true"); the other 2 pass |

Restored, the clone passed 4/4 again. Both halves of the rule have a test that fails when that
half is broken.

## Not done

- Signed runs and `test-mark`: no signing key here.
- `real2027` and `designer`: not part of this review's runs.
- Part 2 (BUILD for signing): skipped, because the verdict is FAIL. Step 2 of the BUILD brief
  (`readme-gate.sh` must pass) would also have stopped it, on findings 1 and 2.
