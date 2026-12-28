// The Diagnostics log panel when the gateway's log starts again: system_logs.idb is deleted and the
// gateway restarted while the panel stays open in the browser, as when a container is recreated.
// The new log's ids begin at 1. Runs in the rig (tests/run.js), after every other file (it
// restarts the gateway twice).
//
// Case 1: the panel's next poll comes while the new log is still below its cursor (newestId).
// Case 2: the new log has grown past the cursor before the poll: only logCreated (the
// logging_sys_info row the gateway writes with each new log file) can tell it is another log.
// Either way the panel must show the new log's entries and nothing of the old one, and the first
// Refresh after the restart (a 403 for the ended session's CSRF token) asks again with a fresh token.
// Before them, with no restart: more lines between two refreshes than the panel holds. It shows the
// newest at once after a gap marker, not the backlog oldest-first.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const t = require('./lib');
const { HOME } = require('./rig');

const D = '/data/camera-driver';
const LOG = `${HOME}/logs/system_logs.idb`;
// The panel's first page without a cursor, and with one (DiagnosticsView.tsx LOG_PAGE), and the
// most it holds (MAX_LOG_ENTRIES).
const LOG_PAGE = 200;
const MAX_LOG_ENTRIES = 500;
let admin;
let page;

// The gateway's log as it is on disk now: its logging_sys_info row, its newest id, and this
// module's rows (the only ones the route hands out), oldest first.
function readLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camdrv-log-'));
  try {
    t.docker('cp', `${t.ENV.container}:${LOG}`, path.join(dir, 'log.idb'));
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(dir, 'log.idb'), { readOnly: true });
    try {
      return {
        created: db.prepare('SELECT created FROM logging_sys_info ORDER BY rowid LIMIT 1').get()?.created,
        newest: Number(db.prepare('SELECT MAX(event_id) AS m FROM logging_event').get().m || 0),
        rows: db.prepare("SELECT event_id AS id, formatted_message AS message FROM logging_event WHERE logger_name LIKE 'com.gaskony.camera%' ORDER BY event_id")
          .all().map((r) => ({ id: Number(r.id), message: r.message })),
      };
    } finally { db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// One WARN line of this module's per request ("Invalid FPS parameter"), for a log that must grow.
// The route's rate limit is 600 requests a minute from one address, so a caller writing more than
// a few hundred paces itself (writeManyLogLines).
async function writeLogLines(n) {
  for (let i = 0; i < n; i++) {
    const r = await t.api(admin.ctx, 'GET', `${D}/stream?device=NoSuchCam&fps=notanumber${i}`);
    assert.strictEqual(r.status, 404, `the stream request for a camera that does not exist: ${r.status}`);
  }
}

async function writeManyLogLines(n) {
  for (let left = n; left > 0; left -= 200) {
    await writeLogLines(Math.min(200, left));
    if (left > 200) await t.sleep(61000);
  }
}

const norm = (m) => String(m).replace(/\s+/g, ' ').trim();
const logPanel = () => page.getByRole('log', { name: 'Gateway log entries' });
const shown = async () => (await logPanel().locator('.diag-logs-entry__msg').allInnerTexts()).map(norm);
const isLog = (r) => r.url().includes(`${D}/logs/gateway`);

// The header's Refresh, while the log is paused: one fetch of the log (two when it starts again:
// the reset, then the newest page). Returns every log answer it got.
async function refresh() {
  const answers = [];
  const onLog = (r) => { if (isLog(r)) answers.push(r.json().then((j) => ({ url: r.url(), status: r.status(), j }), () => ({ url: r.url(), status: r.status(), j: null }))); };
  page.on('response', onLog);
  try {
    await Promise.all([page.waitForResponse(isLog, { timeout: 15000 }), page.getByRole('button', { name: 'Refresh' }).click()]);
    // A reset asks again at once, without a cursor; give it the time one request takes.
    await t.sleep(2000);
  } finally { page.off('response', onLog); }
  return Promise.all(answers);
}

// The panel's cursor once these answers are in: the newest id it was sent, or the cursor it asked
// after if nothing newer came.
function cursorAfter(answers) {
  const ok = answers.filter((a) => a.status === 200 && a.j && a.j.success);
  assert.ok(ok.length, `a log answer: ${answers.map((a) => a.status).join(',')}`);
  return Math.max(...ok.flatMap((a) => [Number(new URL(a.url).searchParams.get('after') || 0), ...(a.j.entries || []).map((e) => e.id)]));
}

// The first Refresh after the restart sends the CSRF token of the session that ended: the gateway
// refuses it (403). The panel drops the token and, in the same Refresh, asks once more with a fresh
// one, which reads the log: no permission note, and no second Refresh needed.
async function refreshAfterRestart() {
  const answers = await refresh();
  const statuses = answers.map((a) => a.status);
  assert.strictEqual(statuses[0], 403, `the first request after the restart, with the old session's token: ${statuses.join(',')}`);
  assert.ok(statuses.length > 1 && statuses.slice(1).every((s) => s === 200), `the same Refresh asks again with a fresh token and is answered: ${statuses.join(',')}`);
  assert.strictEqual(await page.locator('.diag-logs-note').count(), 0, 'no Write-permission note for the administrator');
  return answers;
}

// Deletes the log, restarts the gateway, waits for the module and for the panel's page to show its
// sign-in card (the restart ends every session), signs in again in the panel's browser context,
// and waits for the card to go: the panel itself as it was, still paused.
async function restartWithANewLog() {
  const before = readLog().created;
  t.inGateway(`rm -f ${LOG}`);
  t.docker('restart', t.ENV.container);
  await t.until(async () => {
    const r = await fetch(`${t.GW}/StatusPing`).then((x) => x.json(), () => ({}));
    if (r.state !== 'RUNNING') return false;
    const h = await fetch(`${t.GW}${D}/health`).catch(() => null);
    return h && h.status !== 404;
  }, 300000, 'the gateway and the module up again after the restart');
  // The panel's page finds its session gone before anyone signs in again: its health check is
  // refused and it shows the sign-in card. (The order that failed the 8.3.10 run of d6436f3 by
  // chance: the app swapped its views for the card, and signing in again gave a new Diagnostics
  // panel, at the newest lines and no longer paused. Waited for here, so it happens every run.)
  const card = page.getByRole('heading', { name: 'Authentication Required' });
  await card.waitFor({ timeout: 120000 });
  const signIn = await t.login('admin', t.ENV.adminPassword, admin.ctx);
  await signIn.page.close();
  // Signed in again: the card goes at the panel's next health check, and the panel is as it was.
  await card.waitFor({ state: 'detached', timeout: 30000 });
  assert.strictEqual(await page.getByTitle('Resume live logs').count(), 1, 'the panel is no longer paused: it was mounted again');
  const after = readLog();
  assert.ok(after.created && after.created !== before, `a new log after the restart (logging_sys_info.created ${before} -> ${after.created})`);
  return after;
}

// The panel shows exactly the new log's newest entries, oldest first, up to the log's newest id
// at its last answer (later lines may have come in since), and nothing of the old log.
function assertShowsTheNewLog(got, answers) {
  const ok = answers.filter((a) => a.status === 200 && a.j && a.j.success);
  const last = ok[ok.length - 1];
  const top = Math.max(last.j.newestId || 0, ...(last.j.entries || []).map((e) => e.id));
  const expected = readLog().rows.filter((r) => r.id <= top).slice(-LOG_PAGE).map((r) => norm(r.message));
  assert.ok(expected.length > 0, 'the new log holds lines of this module');
  assert.deepStrictEqual(got, expected, 'the panel shows the new log\'s entries, oldest first, and none of the old log');
}

// The panel, opened fresh on the log as it is now, and paused: from here only Refresh polls it.
async function openPausedPanel() {
  await page.goto(t.GW + `${D}/connection-browser`, { waitUntil: 'domcontentloaded' });
  await page.locator('nav').getByRole('button', { name: 'Diagnostics', exact: true }).click();
  await t.until(async () => (await shown()).length > 0, 60000, 'the log panel\'s first lines');
  await page.getByTitle('Pause live logs').click();
  await page.getByTitle('Resume live logs').waitFor();
}

test.before(async () => {
  admin = await t.login();
  page = admin.page;
});

test.after(async () => { await t.closeBrowser(); });

test('Diagnostics log: more lines between refreshes than the panel holds: the newest at once, after a gap marker', async () => {
  await openPausedPanel();
  const cursor = cursorAfter(await refresh());
  // More of this module's lines above the cursor than the panel holds.
  await writeManyLogLines(MAX_LOG_ENTRIES + 20);
  // The gateway writes its log a moment after the line is logged: wait for the rows on disk.
  let above = [];
  await t.until(async () => (above = readLog().rows.filter((r) => r.id > cursor)).length > MAX_LOG_ENTRIES,
    30000, `more than ${MAX_LOG_ENTRIES} lines above the cursor ${cursor} in system_logs.idb`);

  const answers = await refresh();
  assert.deepStrictEqual(answers.map((a) => a.status), [200, 200, 200], `one Refresh: the page above the cursor, the newest lines, the probe: ${answers.map((a) => `${a.status} ${a.url}`).join(' | ')}`);
  const [first, tail] = answers;
  assert.match(first.url, new RegExp(`[?&]after=${cursor}(&|$)`), 'the first request asks after the cursor');
  assert.ok(!/[?&]after=/.test(tail.url), `the second asks for the newest lines: ${tail.url}`);
  const top = Math.max(...tail.j.entries.map((e) => e.id));

  // In the panel: the first page above the cursor, the marker, then the newest lines up to the top
  // the second answer had; read in one go from the panel's own rows.
  const split = await logPanel().evaluate((body) => {
    const before = []; const after = []; let gaps = 0; let gapText = '';
    for (const el of body.children) {
      if (el.getAttribute('role') === 'separator') { gaps++; gapText = el.textContent; continue; }
      const m = el.querySelector('.diag-logs-entry__msg');
      if (m) (gaps ? after : before).push(m.textContent);
    }
    return { before, after, gaps, gapText };
  });
  assert.strictEqual(split.gaps, 1, 'one gap marker in the panel');
  assert.match(split.gapText, /Lines skipped/, 'the marker says lines were skipped');
  const rows = readLog().rows;
  const tailLines = MAX_LOG_ENTRIES - LOG_PAGE;
  assert.deepStrictEqual(split.before.map(norm), above.slice(0, LOG_PAGE).map((r) => norm(r.message)), 'before the marker: the oldest lines above the cursor');
  assert.deepStrictEqual(split.after.map(norm), rows.filter((r) => r.id <= top).slice(-tailLines).map((r) => norm(r.message)), 'after the marker: the newest lines, up to the newest the gateway had');
  assert.ok(rows.filter((r) => r.id > above[LOG_PAGE - 1].id && r.id < Math.min(...tail.j.entries.map((e) => e.id))).length > 0, 'lines were skipped where the marker is');
});

test('Diagnostics log: the gateway restarted with a new log, the panel\'s next poll below its cursor: it shows the new log', async () => {
  // An old log well above where the new one will be at the panel's next poll.
  // (150: the route's rate limit is 600 requests a minute from one address.)
  await writeLogLines(150);
  await openPausedPanel();
  const cursor = cursorAfter(await refresh());
  assert.ok(cursor > 150, `the panel holds the old log up to id ${cursor}`);

  await restartWithANewLog();
  const answers = await refreshAfterRestart();
  const first = answers.find((a) => a.status === 200 && new RegExp(`[?&]after=${cursor}(&|$)`).test(a.url));
  assert.ok(first, `the panel asked after its cursor ${cursor}: ${answers.map((a) => `${a.status} ${a.url}`).join(' | ')}`);
  assert.ok(first.j.newestId < cursor, `case 1 needs the new log below the cursor at the poll: newestId ${first.j.newestId}, cursor ${cursor}`);
  assertShowsTheNewLog(await shown(), answers);
});

test('Diagnostics log: the new log has grown past the panel\'s cursor before its next poll: it still shows the new log', async () => {
  // Opened on the log case 1 left: its cursor is near that log's top, which the next new log passes
  // after a few lines.
  await openPausedPanel();
  const cursor = cursorAfter(await refresh());
  assert.ok(cursor > 0, 'the panel holds a cursor');

  await restartWithANewLog();
  // Grow the new log past the cursor before the panel asks again.
  while (readLog().newest <= cursor + 20) await writeLogLines(20);
  const answers = await refreshAfterRestart();
  const first = answers.find((a) => a.status === 200 && new RegExp(`[?&]after=${cursor}(&|$)`).test(a.url));
  assert.ok(first, `the panel asked after its cursor ${cursor}: ${answers.map((a) => `${a.status} ${a.url}`).join(' | ')}`);
  assert.ok(first.j.newestId > cursor, `case 2 needs the new log past the cursor at the poll: newestId ${first.j.newestId}, cursor ${cursor}`);
  assertShowsTheNewLog(await shown(), answers);
  await page.getByTitle('Resume live logs').click();
});
