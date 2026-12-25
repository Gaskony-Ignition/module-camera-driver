# Camera Driver 4.0.0: independent review 12

Candidate: `cloud/camera-4.0.0` at `7480bb826a444bc5a12726f8f737404329f56fc5`. Previous review:
review 11 (`docs/reviews/review-11.md` on `cloud/review-camera-11`, at `53a83c6`), FAIL with
findings 1-6. Commits since: `ea0498e` (findings 2-6), `a3285c0` (finding 1: Designer palette
picture recaptured by `tests/designer.js` on a real Designer), `7480bb8` (README caption).
Independent scheduled review in a cloud sandbox, 25/12/2026, with a local Docker daemon, no
signing key and no Designer. I did not write this code and changed none of it.

Verdict: FAIL

Every review-11 finding is answered, the diff is correct, the test gate shows only the expected
missing passes, the README gate passes, Vitest passes 60/60 and both refusal suites pass. The
release still cannot be built here: `./gradlew clean build` fails one JUnit test in this sandbox,
because the build does not tell `javac` that the sources are UTF-8 (finding 1). That also means
the shipped bytecode depends on the locale of whoever builds it, and the BUILD phase for signing
runs in a sandbox like this one. Part 2 (BUILD) was therefore not run.

## Findings

1. **Major, blocking (build): Java sources are compiled in the machine's default encoding, not
   UTF-8.**
   - **Where:** `build.gradle.kts:70-95` (the `subprojects { plugins.withType<JavaPlugin> { ... } }`
     block configures Checkstyle and SpotBugs but no `JavaCompile` encoding); no
     `options.encoding` anywhere in the build. Non-ASCII text sits in 17 main sources (for
     example em dashes in log messages at
     `gateway/src/main/java/com/gaskony/camera/gateway/device/AddressSpaceBuilder.java:608,620,624`)
     and in test sources, including
     `gateway/src/test/java/com/gaskony/camera/gateway/util/CredentialUtilTest.java:40`
     (`"p@ss:w/rd#?%é"`, added in `b3dffeb`).
   - **What is wrong:** this sandbox has no `LANG`/`LC_ALL`, so the Java 17 toolchain's default
     charset is ASCII. `./gradlew clean build` then fails:
     `CredentialUtilTest.testEmbedCredentials_ReservedCharactersArePercentEncoded` expected
     `...%25%C3%A9@...` but was `...%25%EF%BF%BD%EF%BF%BD@...` (the `é` read as two replacement
     characters). JUnit 544/545, BUILD FAILED, Vitest not reached. The main classes are mangled
     the same way: `AddressSpaceBuilder.class` from that build holds 4 U+FFFD sequences, 0 from a
     UTF-8 build. A module built on a machine with a non-UTF-8 locale passes nothing to show
     it is different but ships altered strings.
   - **Diagnostic, not a pass:** the same command with `LC_ALL=C.UTF-8 LANG=C.UTF-8` gave BUILD
     SUCCESSFUL, JUnit 545/545 (0 failures, 0 skipped), Vitest 60/60 in 9 files, and 0
     replacement characters in the class. So the encoding is the only cause.
   - **Fix:** in the root `subprojects` block, `tasks.withType<JavaCompile>().configureEach {
     options.encoding = "UTF-8" }` (and `Javadoc` if it is built), then rerun the build with an
     empty `LANG` to show it now passes.

No other findings. The diff since review 11 is docs and one picture; no code changed.

## Review-11 findings

| R11 # | Finding | Status | Evidence (this review) |
|---|---|---|---|
| 1 | README gate: Designer palette picture | **Fixed** | `a3285c0` replaces `docs/images/designer-perspective-palette.png` (1920x1080): the real Designer with the Perspective Component palette open on Camera Driver (Camera Grid, Camera Viewer), a Camera Viewer showing the test-pattern camera above an empty Camera Grid, and the Property Editor with the viewer's props. The caption at `README.md:52` (`7480bb8`) describes exactly that. `readme-gate.sh` passes "Screenshots are newer than the UI changes in this release". |
| 2 | Narrated history in `docs/reviews/integration-4.0.0.md:40` | **Fixed** | `docs/reviews/integration-4.0.0.md:40-42` now says what `--release` does. The gate's "No narrated history" check passes. |
| 3 | 2027 entry under `[Unreleased]` | **Fixed** | `CHANGELOG.md:10` `[4.0.0] - 2026-12-25`; the entry is the first item of 4.0.0 → Added (`CHANGELOG.md:101-107`). `[Unreleased]` is empty. |
| 4 | `tests/refusal.js` not in Suites or inventory | **Fixed** | Inventory row `docs/TESTING.md:266`, Suites rows `refusal83` and `refusal2027` (`docs/TESTING.md:305-306`) and a paragraph (`:286-290`). Checked below. |
| 5 | Stale JUnit count | **Fixed** | `docs/TESTING.md:308` says JUnit 545, matching the UTF-8 run. |
| 6 | Unit row does not name `CameraComponentDelegateTest` | **Fixed** | `docs/TESTING.md:267` names it with the rule it covers. |

## The diff `53a83c6..7480bb8`

Five files: `CHANGELOG.md` (entry moved, date set), `README.md` (one caption),
`docs/TESTING.md` (two rows, a paragraph, the count line), `docs/images/designer-perspective-palette.png`,
`docs/reviews/integration-4.0.0.md` (one sentence). I read all of it. The moved CHANGELOG text is
unchanged word for word. The new picture shows no secrets: a trial gateway named
`Ignition-92a11b89ec1a`, the `TestPattern` device and a `Test` view.

## Test gate

`bash ../workspace-ignition/modules/test-gate.sh .` exits 1 with exactly 13 lines, each
"suite '<name>' has not passed for 7480bb826a44: run it through test-mark.sh" (connection-browser,
designer, devices, harness, junit, listeners, opc, perspective, real2027, refusal2027, refusal83,
security, vitest). No uncovered row, no missing file, no suite without a Suites row.

The two new rows pick their file by exact name, with the version from
`sed -n 's/^version = "\(.*\)"$/\1/p' build.gradle.kts` (prints `4.0.0`), no glob:
`refusal83` names `build/CameraDriver-4.0.0-ignition2027.modl` on 8.3.10, `refusal2027` names
`build/CameraDriver-4.0.0.modl` on `2027.2.0-beta4`. Run here verbatim with no signed files in
`build/`, each exits 1 before any container starts: "CAMDRV_MODL must be an absolute path to an
existing .modl". With an unsigned copy placed at the signed name, `refusal83` exits 1: "CAMDRV_MODL
is not signed". `tests/rig.js` `findModl(true)` also refuses a file whose `module.xml` does not
require the other version (`tests/rig.js:77-80`).

## README gate

`git fetch --tags && bash ../workspace-ignition/modules/readme-gate.sh .`: exit 0, comparing
against `v3.3.4`; every check passed.

## Runs (at `7480bb8`, in this sandbox)

- **`./gradlew clean build`** (sandbox default, no locale): **BUILD FAILED**, JUnit 544/545,
  finding 1. Checkstyle and SpotBugs reached and clean before `:gateway:test`.
- **Vitest**, `npx vitest run` in `web-ui/`: **60/60** in 9 files.
- **Diagnostic** with `LC_ALL=C.UTF-8`: `./gradlew clean build` successful, JUnit **545/545**,
  Vitest 60/60, `CameraDriver-4.0.0.unsigned.modl`; then `./gradlew build -Ptarget2027 -x test`
  for the refusal runs: `CameraDriver-4.0.0-ignition2027.unsigned.modl`.
- **refusal83**, `env -u CAMDRV_MODL -u IGNITION_IMAGE node tests/refusal.js` (unsigned, review
  only): **PASS, exit 0.** 8.3.10 given `CameraDriver-4.0.0-ignition2027.unsigned.modl`
  (requires 2027.2.0): Modules row "Camera Driver 4.0.0 (b0) n/a FAULTED", health route 404,
  log: `Module "Camera Driver" requires Ignition 2027.2.0 (b0) and is not compatible with Ignition 8.3.10 (b2026100610)`.
- **refusal2027**, `env -u CAMDRV_MODL IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 node tests/refusal.js`:
  **PASS, exit 0.** 2027.2.0-beta4 given `CameraDriver-4.0.0.unsigned.modl` (requires 8.3.0):
  FAULTED, health 404, log: `Module "Camera Driver" requires Ignition 8.3.0 (b0) and is not compatible with Ignition 2027.2.0-beta4 (b2026121423)`.
- One run each, no retries. Sandbox set-up, not committed: a `~/.gradle/init.d` script putting
  Google's Maven Central mirror first and removing `repo.maven.apache.org`; OpenJDK 17 from apt;
  `PLAYWRIGHT_BROWSERS_PATH` at `-1260` symlinks to the pre-installed 1243 Chromium builds.
  Every container removed at the end.

## Not done

- Signed runs and `test-mark`: no signing key here.
- The six real-gateway suites, `real2027`, `designer`: not part of this review's runs.
- Part 2 (BUILD for signing): not run, because the verdict is FAIL.
