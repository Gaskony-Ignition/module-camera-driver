# Camera Driver 4.0.0: integration (GAS-477, GAS-478, GAS-480)

Integration run, 25/12/2026, cloud session. Branch `cloud/camera-4.0.0`.

## Branches

| Order | Branch | Commit | What it brings |
| ----- | ------ | ------ | -------------- |
| base | `cloud/gas-477` | `c548bad` | builder r10's response to review 10; includes the GAS-478 go2rtc one-monitor fix `68cd64d` |
| 1 | `cloud/gas-477-signed-suites` | `fb0bb24` | Suites commands set `CAMDRV_MODL` to the signed `build/CameraDriver-<version>.modl` |
| 2 | `cloud/gas-480-twofile` | `e2de86e` | `-Ptarget2027` two-file build, `real2027` suite, `tests/refusal.js` |
| 3 | `cloud/gas-477-designer` | `74f4eef` | Designer suite (`tests/designer.js`), Property Editor props check, Designer-origin fix in `CameraComponentDelegate` |

One merge commit each.

## Conflicts and how they were resolved

1. **signed-suites**: no conflicts. The junit row keeps 4.0.0's bare `./gradlew test`.
2. **gas-480-twofile**, `docs/TESTING.md`, three hunks:
   - *Release run* paragraph and *Suites* preamble: combined. They say both files are built
     (`clean build`, then `build -Ptarget2027`) and that each suite row sets `CAMDRV_MODL` to the
     signed file for its Ignition version by exact name. `--release` is described as the
     by-name alternative.
   - *Suites* rows: the six 8.3 rows keep the signed-suites form
     (`CAMDRV_MODL="$PWD/build/CameraDriver-<version>.modl"`) and now also clear
     `IGNITION_IMAGE`, so an exported 2027 image cannot send them to a 2027 gateway.
     `real2027` uses the same form with `IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4`
     and `CAMDRV_MODL="$PWD/build/CameraDriver-<version>-ignition2027.modl"`.
3. **gas-477-designer**: this branch was cut from the older `c76d41f`, so 4.0.0's text and code
   were kept wherever the two differ.
   - `docs/TESTING.md` *README screenshots*: kept 4.0.0's 1366 x 640 capture text. The Designer
     palette picture now comes from the Designer suite.
   - *Action inventory*: kept 4.0.0's rows, including their `real2027` suites. The one
     "uncovered" Designer row became the branch's five `designer` rows; the new Property Editor
     row is among them.
   - *Suites*: added `designer`. Its command is
     `env -u DZ_RIG -u IGNITION_IMAGE CAMDRV_MODL="$PWD/build/CameraDriver-<version>.modl" node tests/designer.js`.
   - `tests/rig.js` exports: the union of both sides. `findModl`, `isSigned` and `commission`
     already exist in 4.0.0's `rig.js`, and the two-file `findModl` honours `CAMDRV_MODL`.
   - `tests/designer.js` was changed so it works with two files. `--release` used to look for
     exactly one signed `CameraDriver-*.modl`, which fails now that `build/` holds two. It now
     picks the signed 8.3 file by its exact name. A set `CAMDRV_MODL` is treated as a release
     run: an unsigned file is refused, and so is `DZ_RIG`.
   - The "Two files" paragraph now says that the Designer suite runs on 8.3 only.
   - `CameraComponentDelegate`, the CHANGELOG and `gateway/build.gradle.kts` merged
     automatically. 4.0.0 had not changed the delegate since `c76d41f`.

`docs/TESTING.md` has one Suites table (junit, vitest, harness, the six 8.3 real-gateway suites,
real2027, designer). `modules/test-gate.sh` on the merged tree reports only "has not passed for
HEAD" for each suite. It reports no uncovered row, no missing test file and no suite without a
Suites row. Missing passes are expected: nothing was marked from this sandbox.

## Builds

The build environment needed one change. Maven Central answered 429, so an init script
(`~/.gradle/init.d/mirror.gradle`, not committed) puts the Google Maven Central mirror first in
`beforeSettings`, for both `pluginManagement` and `dependencyResolutionManagement`. Putting the
mirror first was not enough: a 404 on the mirror fell through to Central, and the 429 there
failed the build. The script therefore also removes `repo.maven.apache.org` once the settings
have been read.

- `./gradlew clean build` succeeded: `build/CameraDriver-4.0.0.unsigned.modl`,
  `requiredIgnitionVersion` 8.3.0.
- `./gradlew build -Ptarget2027` (no clean) succeeded:
  `build/CameraDriver-4.0.0-ignition2027.unsigned.modl`, `requiredIgnitionVersion` 2027.2.0.
- Each file's required version matches its name.
- Both files are **unsigned**: this sandbox has no signing key. Unsigned files are acceptable
  for this integration run only. No release pass was recorded.

## Runs

| Run | Result |
| --- | ------ |
| JUnit (`./gradlew clean build`) | 545/545, 0 failures, errors or skips. That is 541 plus the 4 new `CameraComponentDelegateTest` tests. `testDownloadGuard` passed |
| Vitest | 60/60 in 9 files |
| harness (`node --test tests/unit/cert-fingerprint.test.js`) | 6/6, once dockerd was started |
| Real-gateway suite on 8.3.10, `node tests/run.js` (all six files, unsigned 8.3 file) | 119/119, exit 0, about 18 min. No containers or networks were left behind |
| real2027 | not run (not asked for in this integration run) |
| designer | **cannot run here**: it needs the `win` test rig and the designer-drive container on SERVER-PC |

Environment notes for the live run:

- Docker: `dockerd` was started in the sandbox.
- Images were pulled through the sandbox proxy.
- No test container needed the internet, so the container TLS-proxy setup in
  `/root/.ccr/README.md` was not needed.
- Browser: `tests/package.json` pins Playwright 1.66.1, which expects Chromium build 1260. The
  sandbox has build 1243. `PLAYWRIGHT_BROWSERS_PATH` pointed at a scratch folder whose `-1260`
  names are symlinks to the preinstalled 1243 builds (Chromium 159). Nothing was downloaded and
  no check was changed.

No tests were skipped, no runs were retried and no checks were loosened.

## Still to do before release

- Sign both files.
- Record a pass for every Suites row on the signed files: `test-mark.sh` / `test-mark-cloud.sh`
  for the six 8.3 rows, then `real2027`, then `designer` on the win rig.
