# Ignition 2027 (beta)

What is known about Camera Driver 4.0.0 on Inductive Automation's Ignition 2027 beta. Ignition 2027 is a pre-release; the
image used here is `inductiveautomation/ignition:2027.2.0-beta4`. This page gathers what the repository records (the
CHANGELOG, [TESTING.md](TESTING.md), `docs/reviews/` and commit messages); it is not a new test run.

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

All of these runs used the unsigned 2027 file and are recorded in the commit named. The number of tests grew between them.

| Commit (date) | Run | Result |
| --- | --- | --- |
| `8313b22` (26/12/2026) | `node tests/run.js` | 122/122 |
| `9e3979e` (26/12/2026) | real-gateway suite | 122/122 |
| `bab0c7b`, `84c2dac` (26/12/2026) | real-gateway suite | 124/124 each |
| `574431d` (26/12/2026) | real-gateway suite | 125/125 |
| `279f253` (28/12/2026) | full run | 131/133: the go2rtc exit below |
| `3743852` (28/12/2026) | full run | 134/134 |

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

- No full 2027 run is recorded after `3743852`. Product code changed after that commit, so 4.0.0 as released, with
  its 140 real-gateway tests, has no recorded full run on 2027.
- No run of the signed 2027 file (`real2027` and `refusal2027` in [TESTING.md](TESTING.md#suites) are the commands), and
  so no record of installing it through certificate trust on 2027.
- No recorded result of the wrong-file checks (`tests/refusal.js`, either direction).
- The Designer suite runs on 8.3 only.
- Any 2027 beta other than beta4. The final 2027 release may need a rebuild.
