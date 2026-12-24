# Camera Driver 4.0.0 (GAS-477): independent review 9

Candidate: `cloud/gas-477` at `d99ec7d`. Independent scheduled review, 24/12/2026, in a cloud
sandbox with a local Docker daemon (no signing key, no Designer).

**Verdict: in progress** (interim; this file is updated as the review runs).

## Interim findings

1. **`./gradlew clean build` from a clean checkout fails** — `gateway/build.gradle.kts:137` and
   `:174`. johnvansickle.com intermittently answers the ffmpeg 7.0.2 URLs with HTTP 200 and an
   HTML bot-check page ("Please wait while your request is being verified"), so `downloadFfmpeg`
   hashes the HTML and stops: 3 of 3 clean builds failed (got `c788bd4d…`, `3ce2bc01…`, …, a
   different hash each time, against the pin `abda8d77…`). The pin itself is right: the same URL
   fetched by curl when the site let it through hashed `abda8d77…` (amd64) and `f4149bb2…`
   (arm64). The build fails closed, which is correct, but a release build cannot be done reliably
   (the builder also fetched these archives by hand, per `dfce93b`'s message).
2. **README gate fails** (`modules/readme-gate.sh`): `web-ui/src/components/CamerasView.tsx`,
   `GridCell.tsx` and `web-ui/src/utils/deviceStatus.ts` changed in `dfce93b` (24/12 02:07) after
   all four screenshots (last 23/12 21:09; the Designer one 26/11).
