# Ignition 2027 (beta)

What is known about Camera Driver 4.0.0 on Inductive Automation's Ignition 2027 beta. Ignition 2027 is a pre-release; the
images used are `inductiveautomation/ignition:2027.2.0-beta4` and `:2027.2.0-beta5`. This page gathers what the
repository records (the CHANGELOG, [TESTING.md](TESTING.md), `docs/reviews/` and commit messages), and the runs of the
signed 4.0.0 files on 29/12/2026, whose records are kept outside the repository.

## Two files

The same code builds one file per Ignition version. The 2027 file differs in `module.xml`'s `requiredIgnitionVersion` and
its name; a gateway refuses the other version's file.

| File | Build | Requires | For |
| --- | --- | --- | --- |
| `CameraDriver-<version>.modl` | `./gradlew clean build` | 8.3.0 | Ignition 8.3 |
| `CameraDriver-<version>-ignition2027.modl` | `./gradlew build -Ptarget2027` (after the 8.3 build, without `clean`) | 2027.2.0 | Ignition 2027 |

Without a signing key each build makes the `.unsigned.modl` form of the name. Suites pick their file by exact name
(`tests/rig.js`; [TESTING.md](TESTING.md#suites)).

## What was tested on 2027

### 4.0.0 as released, signed

Both files were built from `v4.0.0` (`a023f6c`), signed, and run on 29/12/2026 with unsigned modules not allowed; the
gateway accepted the module through its signing certificate.

| Run ([TESTING.md](TESTING.md#suites)) | Gateway | Result |
| --- | --- | --- |
| `real2027` with the signed 2027 file | 2027.2.0-beta4 | passed |
| `real2027` with the signed 2027 file | 2027.2.0-beta5 | 140/140 |
| `refusal2027`: the signed 8.3 file | 2027.2.0-beta4 and beta5 | refused |
| `refusal83`: the signed 2027 file | 8.3.10 | refused |

The beta5 runs were a compatibility check, with the image as the only change to the commands. The files run were:

- `CameraDriver-4.0.0-ignition2027.modl`, sha256 `57c3781ae74dbcd126b3842ec7268332dcaa9e5477f60c175820178bb3aa9e85`
- `CameraDriver-4.0.0.modl`, sha256 `a2d227134702e402c77409d2036e45fe4f935336e0fa841a0b1d2ef593fa9f26`

### Earlier runs

The earlier full real-gateway runs on record, with the 2027 file. The number of tests grew between
them. "Unsigned" is marked only where the record says so; the other records do not say which form was used.

| Code run | Recorded in | Result | Unsigned |
| --- | --- | --- | --- |
| the `cloud/2027-gas-480` work (23/12/2026) | `840f716` | two runs: 112/113 (one Diagnostics level-filter timeout, not reproduced), then 113/113 | not stated |
| `8313b22` (26/12/2026) | `8313b22` | 122/122 | yes |
| `9e3979e` (26/12/2026) | `9e3979e` | 122/122 | yes |
| `bab0c7b`, `84c2dac` (26/12/2026) | each its own commit | 124/124 each | yes |
| `574431d` (26/12/2026) | `574431d` | 125/125 | yes |
| `279f253` (28/12/2026) | `3743852` | 131/133: the go2rtc exit below | not stated |
| `3743852` (28/12/2026) | `d6436f3` | 134/134 | not stated |

`840f716` is on `cloud/2027-gas-480` and is not an ancestor of the released code.

The wrong-file checks passed in both directions on 25/12/2026, at `7480bb8` with unsigned files: 8.3.10 refused the 2027
file and 2027.2.0-beta4 refused the 8.3 file (module `FAULTED`, `/data/camera-driver/health` 404, the gateway log naming
the required version). Recorded in `docs/reviews/review-12.md`, which is on branch `cloud/review-camera-12` only.

Two things earlier 2027 runs turned up:

- The gateway's own left navigation scrolls at 1366 x 640 on 2027. It is not the module's, so the Live View layout check
  leaves it out (test code only, `e2de86e`).
- An intermittent failure of the Diagnostics level-filter test was a fault in the log panel (it fetched entries it already
  held). Fixed in `d389ddd`.

## The go2rtc exit seen once

In the full 2027 run of `279f253`, two `tests/devices.test.js` go2rtc-cleanup cases failed because go2rtc's API refused
connections on 127.0.0.1:1984. The reading then was that go2rtc had exited and was being restarted. That run's gateway log
went with the rig, so neither the exit nor its cause was seen. No product cause was found, and the kernel log showed no
out-of-memory kill.

The same two cases had failed the same way once before, on 8.3.10 (`dfce93b`, 24/12/2026: run 1 113/115, not reproduced
in runs 2 to 4), so the symptom is not known to be particular to 2027.

It was not reproduced. The evidence is the commit messages of `3743852`, `d6436f3` and `6e4d0e2`
(`git log --all --grep=go2rtc`), all dated 28/12/2026. They give these 2027 runs, but not the command lines or the logs:

| Run | Result |
| --- | --- |
| Full run of `3743852`, with a go2rtc process and port sample every 3 s | 134/134; the only go2rtc exits were the two the listeners test causes |
| `devices` suite alone | 21/21 |
| `connection-browser` and `devices`, three times in a row | 47/47 each; no unexpected go2rtc exit in the gateway's log |

`6e4d0e2` and [TESTING.md](TESTING.md) say "seven runs"; the rows above account for five. `3743852` also records the
`devices` suite alone passing 21/21 on the `279f253` build, which may be the run in the second row or a sixth. The rest
are not itemised in the repository.

Since then the module restarts go2rtc without ever giving up (`6e7b9f7`; it used to stop after five quick failures), and a
failed real-gateway run keeps the gateway's log and prints every go2rtc exit (`d6436f3`).

## Not tested, or not recorded

- The Designer suite runs on 8.3 only.
- Any 2027 beta other than beta4 and beta5. The final 2027 release may need a rebuild.
