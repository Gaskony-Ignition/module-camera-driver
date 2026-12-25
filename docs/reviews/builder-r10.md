# Camera Driver 4.0.0 (GAS-477): builder response to review 10

Branch `cloud/gas-477`, from `d3e97af`, built 24-25/12/2026 in a cloud sandbox: local Docker,
no signing key, no Designer. Review: `docs/reviews/review-10.md` on `cloud/review-gas-477-r10`
(HOLD).

## Summary

| # | Review finding | Done |
|---|---|---|
| 1 | Test gate: Designer row uncovered | **Not touched** (needs the real Designer; done later from the workstation). TESTING.md's Designer row is unchanged. |
| 2 | README gate: Designer palette picture | **Not touched** (same reason) |
| 3 | Live View 2x2 does not fit at 1366 x 640 | Done: layout fixed, fit/scroll test added and break-checked, all three web pictures recaptured |
| 4 | device Delete flake | Done: two real causes found and fixed; no retries, timeouts or loosened checks |
| 5 | One-off manual checks | Done: both are now tests (a) live, (b) in the build; (a) break-checked live, (b) break-checked |

After these fixes, the only failures left in both gates are findings 1 and 2.

## 3. Live View at 1366 x 640

**Cause.** The bottom row being cut off was the visible symptom. The cause was in the app shell.
The gateway's outlet sizes itself from its content, and `.app-wrapper` (`height: 100%`) grew to
its content's height: 865 px inside a 608 px section at 1366 x 640. The gateway's own `<main>`
then scrolled, the module's status bar went off-screen with it, and the module's
`.content-area` scroll never took effect. Below that, the 16:9 tiles, the separate toolbar card
and the event log under the grid added up to far more height than a laptop has.

**What changed.**
- `App.scss`: `.app-wrapper` has `contain: size`, so it is exactly the height the gateway gives
  it. Measured at 1366 x 640 on the rig, that is 544 px under the unlicensed gateway's banner.
- `LiveGridView`:
  - The toolbar moved into a one-row header (`PageHeader compact`).
  - The grid card takes all the height left. Its rows are `minmax(120px, 1fr)`, and the tiles
    are no longer fixed 16:9 boxes. A larger window therefore makes the tiles bigger.
  - The event log moved to a panel over the grid, opened from the header's **Events** button
    (`aria-expanded`, a Close button).
  - "Manage Groups" shows **Groups**. Its accessible name is still "Manage Groups", so label in
    name still holds. This keeps the header to one row at 1366 px.
  - A 3x3 or 4x4 grid whose rows cannot all get 120 px scrolls inside its card, never the page.
- Measured on the rig (2x2): the grid now runs from 122 to 515 px of a 640 px window, with no
  scroll bar anywhere. Each tile is about 414 x 192 px. At 1920 x 1080 each tile is about
  690 x 412 px.
- **Knock-on fix, Diagnostics.** Once the app was bounded, the Diagnostics flex column shrank
  its log panel to 2 px, covering Pause. Live run 1 caught it (2 failures). The cards above the
  log now keep their size, and the panel has a 300 px floor. Below that, the view scrolls inside
  itself, as its CSS always intended.
- **Test.** connection-browser now has "Live View: at 1366x640 the 2x2 grid fits whole with no
  page or inner scroll; at 1920x1080 the room goes to the tiles". It runs in the gateway's own
  page, banner included, and checks:
  - the page does not scroll;
  - no element shows a scroll bar (any overflow auto/scroll with more content than room);
  - the grid's bottom is at or above the viewport, its card and the content area;
  - every tile is inside the card and the viewport, with a header and a picture of at least
    200 x 120 px;
  - at 1920 x 1080 the picture area grows (more than 1.5x taller and 1.3x wider).
- **Break-check.** I ran the test against the old layout on a rig still running the `d3e97af`
  module. It **fails** with "1366x640: scroll bars inside the page", which is the gateway
  `<main>` at 929/608. The old grid's bottom was at 740 px of 640.
- **Screenshots.** All three web pictures were recaptured at 1366 x 640 with
  `scripts/capture-readme-screenshots.js` on a kept rig of the final build. All three needed
  it, because the README gate compares every web picture with the UI source change. The capture
  now also hides the gateway's banner list once its trial banner is hidden; the empty list had
  left a 12 px strip. A separate agent judged the pictures; the images were kept out of this
  session:
  - Live View: PASS. Four complete tiles with live video, the header on one row, no scroll bar.
  - Devices list: PASS. One card whole, a second card cut by the list's own scroll, status bar
    visible.
  - Perspective: PASS. Five live panes.
  - The README alt texts still match.
- **Not in scope, noted.** At 1366 x 640 the Cameras, Dashboard and Diagnostics views still
  scroll. Each now scrolls inside the module (its content area, or its own view for
  Diagnostics) instead of the gateway page. Their content is taller than a laptop screen. That
  was true before, and these views were not part of this finding.

## 4. Device Delete flake

I reproduced it under load: 12 busy loops on 4 cores, with create then `deleteDevice` in a
loop.
- Old `lib.js`: 2 of 16 deletes failed with the review's exact error.
- Fixed: 0 of 10 failed.

I found two real causes:

1. **The menu click landed mid-transition.** MUI opens the row menu with a Grow transition. The
   paper fades in from opacity 0 and scales up from 75 %, so the items slide down as it opens:
   I measured Delete at y=436 at first and y=570 once open. Playwright counts an opacity-0
   element as visible, so `waitFor('visible')` returned at once. `click({ force: true })` then
   clicked the box measured at that moment. On a loaded machine the menu kept moving before the
   click was dispatched, so the click hit another item or the backdrop, and the confirm dialog
   never opened. **Fix:** `clickRowMenuItem` waits until the menu paper has no running
   animations, is fully opaque and has no transform, then clicks the item **without** `force`,
   so Playwright's own hit-target check applies. `shownTls` (Edit) had the same pattern and uses
   it too.
2. **The row was clicked before the search had applied.** `deviceRow` typed the name into the
   list's search box and returned at once. The search runs on the gateway: a
   `…/device?…&search=<name>` request about 0.5 s later, after which the grid re-renders its
   rows. The row was already in the unfiltered list, so a caller could click a row node that was
   about to be replaced; the menu then never opened. I saw this one fail as well. **Fix:**
   `deviceRow` waits for the gateway's answer to that search and then for the grid to show
   exactly the names in it.

No retries, longer timeouts or looser assertions were added. The existing 30 s waits are
unchanged.

## 5. One-off checks turned into tests

- **(a) `CameraAccessTest`.**
  - The unit test is renamed `pathCameraIsTheContextsNameParameter`, which is what it checks.
    Its comment says it cannot tell the gateway's decoding from `URLDecoder`'s.
  - The "same value as the handler" contract is now tested **live**. perspective.test.js "a
    camera whose name the URL encodes…" uses a real device `Gate Cam (2)` viewed by a real
    component:
    - its token opens `/device/<name>/status` for three spellings of the encoded name, and the
      answer's `name` is that camera;
    - a `?device=Gate+Cam+(2)` that agrees with the path is accepted;
    - spellings that decode to other names (`%2520`, `(3)`, another camera) are refused.
  - **Break-check:** a module whose `CameraAccess` reads the raw path segment instead of the
    gateway's parameter **fails** it ("/device/Gate%20Cam%20(2)/status with its own token:
    403"). The control test "signed in: the viewer streams" passed in the same run.
- **(b) "Download blocked".** A new Gradle task, `testDownloadGuard`, runs as part of
  `./gradlew test`, and so of `build`. It starts a loopback HTTP server and calls the real
  `fetchPinned`:
  - a 200 answer with a bot-check HTML page fails with "Download blocked … an HTML page";
  - a 200 answer with plain text fails with "… not the expected archive";
  - neither gives a checksum-mismatch message, and neither leaves a file at the shipped path;
  - a real zip is the control: it is verified and unpacked.
  - **Break-check:** with the magic-byte check disabled, the task **fails** ("wrong failure for
    /bot/tool.whl: SHA-256 mismatch").
- Both have rows in TESTING.md's inventory.

## Runs

- **`./gradlew clean build`: BUILD SUCCESSFUL.**
  - JUnit 541/541 (0 failures or errors); `testDownloadGuard` passed; Vitest 60/60 in 9 files.
  - Output: `CameraDriver-4.0.0.unsigned.modl`. Version stays 4.0.0 (unreleased); the CHANGELOG
    has entries under Fixed and Documentation.
- **Harness, `node --test tests/unit/cert-fingerprint.test.js`:** 6/6.
- **Live, `node tests/run.js`** (all six suites, a fresh `inductiveautomation/ignition:8.3.10`
  rig each time, unsigned module):
  - run 1 (before the Diagnostics fix): 117/119; the 2 failures were the Diagnostics
    regression above;
  - **run 2 (final build): 119/119**;
  - **run 3 (final build): 119/119**.
  - Runs 2 and 3 ran the final code; the only later commits change the capture script and docs, which the suites do not run.
  - All rigs were removed afterwards.
- **Gates:**
  - `modules/test-gate.sh` fails only on the Designer row (finding 1), plus the expected
    "suite has not passed" lines (no signed passes here).
  - `modules/readme-gate.sh` (tags fetched) fails only on `designer-perspective-palette.png`
    (finding 2).
- **Sandbox-only set-up, not committed:**
  - a `~/.gradle/init.d` script putting Google's Maven Central mirror first, because Central
    answered 429;
  - `PLAYWRIGHT_BROWSERS_PATH` symlinks to the pre-installed Chromium.

## Not done

- Findings 1 and 2: these need the real Designer and are left for the workstation.
- `--release` signed runs and `test-mark`: there is no signing key here.
