# Review: 4.0.0 Diagnostics log panel fix (e3ea266..d389ddd)

Independent review of commit `d389ddd` on `cloud/camera-4.0.0` ("log panel polls after the
newest id and holds each entry once"). The reviewer did not write it. Reviewed 26/12/2026.

## Verdict: PASS

The fix addresses the real cause with a small change, and both new tests fail when the fix is
reverted. Nothing blocks the release. The findings below are non-blocking: two predate this
change and the rest are nits.

## Cause confirmed

`GatewayLogHandler.java:92,108` selects `event_id > after ... ORDER BY event_id DESC LIMIT lines`,
so the newest row comes first. The old panel used `newEntries[length-1]` (the oldest row) as its
cursor. Each poll then moved the cursor forward by about one id and fetched the rows it already
held again, and the panel appended them with duplicate `key={entry.id}`. `DiagnosticsView.tsx:94`
now uses the largest id seen. `:95-97` merges by id and sorts oldest first.

The cursor change alone fixes the cause. The merge by id is still justified: Refresh during an
in-flight poll sends two requests with the same cursor, and the merge keeps those overlapping
answers from showing a row twice. The sort is needed because the route answers newest first.
After the sort the panel reads oldest to newest and auto-scrolls to the newest. Before, the
first batch read newest first.

## Route behaviour (checked on a live 8.3.10 container)

- `logging_event.event_id` is `INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT` in
  `system_logs.idb`. Ids are unique and never reused, even after old rows are pruned.
- After a gateway restart the ids carry on (1..390, then 1..640 after the restart; no reset).
- `system_logs.idb` lives in `/usr/local/bin/ignition/logs`, which is outside the image's data
  volume. When the container is recreated, or the file is deleted, the ids start again at 1.

## Findings

1. **Non-blocking, pre-existing. Ids going backwards stall the panel.**
   `DiagnosticsView.tsx:70-71,94`. The cursor only ever rises. After a container is recreated
   (or `system_logs.idb` is reset), an open panel keeps asking for `after=<old max>`, gets
   nothing, and shows no new lines until the user leaves the Diagnostics view and comes back.
   The old code behaved the same way. A possible fix: when a poll with `after` returns
   nothing, poll once without `after` and reset the cursor if the max id is lower.
2. **Non-blocking, pre-existing. A burst of more than 200 lines leaves a gap.**
   `GatewayLogHandler.java:108` and `DiagnosticsView.tsx:70,94`. With `after` the route returns
   the newest 200 rows above the cursor, not the oldest. When more than 200 module lines arrive
   between polls (an error storm, or resuming after a long pause), the cursor jumps to the max
   and the lines in between are never shown. The panel ignores `hasMore` (`:67`). It is bounded
   and only cosmetic.
3. **Nit, pre-existing. Refresh while paused does not refresh the log.**
   `DiagnosticsView.tsx:68`. `fetchLogs` returns early when paused, so the Refresh button
   refreshes the cards only. This is arguably intended.
4. **Nit. The real-gateway count check assumes fewer than 500 entries.**
   `tests/connection-browser.test.js:384`. It compares the rows shown with every id the route
   sent. Above `MAX_LOG_ENTRIES` (500, `DiagnosticsView.tsx:24`) the panel trims the oldest, and
   the test would fail falsely. It cannot pass falsely. A fresh rig sends about 110 entries.
5. **Nit. The CHANGELOG line does not mention the order change.** `CHANGELOG.md:141`. The first
   load used to read newest first and now reads oldest first, which matches auto-scroll.

## Checked, no finding

- **Memory:** the panel holds at most 500 entries (the route's own cap per request is 200).
  Each poll rebuilds a Map of at most 500 entries and spreads at most 200 ids into `Math.max`.
  Memory stays bounded over a long session.
- **Pause and resume:** a paused poll returns early. On resume the next poll asks for what came
  after the cursor (subject to finding 2).
- **React keys:** `key={entry.id || idx}` (`:352`) is now unique, because the ids are
  AUTOINCREMENT and the panel holds each id once.
- **Tests do not pass by construction:** the Vitest test asserts `after=6` and six rows after a
  second fetch. The real-gateway test waits for a poll that carries `after=`, then checks that
  the rows shown equal the set of ids the route sent, and only then filters.

## Test results

| Run | Result | Exit |
| --- | ------ | ---- |
| `./gradlew clean build` (JDK 17, LANG/LC_ALL unset) | BUILD SUCCESSFUL; JUnit 545 tests, 0 failures, 0 errors, 0 skipped; Vitest 10 files, 61 tests passed | 0 |
| `vitest run DiagnosticsView.test.tsx`, fixed | 1/1 passed | 0 |
| same, `DiagnosticsView.tsx` reverted to e3ea266 | 1 failed: `expected ... to contain 'after=6'`, received `...&after=1` | 1 |
| `TEST_PATTERN='level filter' node tests/run.js connection-browser`, 8.3.10, only `DiagnosticsView.tsx` reverted (the reverted bundle was checked to lack the merge code) | not ok: `timed out waiting for each of the 111 entries the route sent shown once` | 1 |
| same, fixed build, run 1 | 1/1 ok | 0 |
| same, fixed build, run 2 | 1/1 ok | 0 |
| `node tests/run.js connection-browser`, full file, 8.3.10, fixed build | 18/18 passed | 0 |

Not run: Ignition 2027 (real2027), where the original failure was seen. The signed release
route was not run either: the sandbox has no signing key.
