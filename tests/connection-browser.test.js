// The Connection Browser (Connections > Camera Driver > Devices in the gateway's web UI), clicked
// through in a real browser against the simulated cameras. Runs in the rig (tests/run.js).
const test = require('node:test');
const assert = require('node:assert');
const t = require('./lib');

const D = '/data/camera-driver';
const PTZ = 'CbPtzCam';
const PLAIN = 'CbPlainCam';
let admin;
let page;

async function view(name) {
  await page.locator('nav').getByRole('button', { name, exact: true }).click();
  await page.locator('main h1, main h2').filter({ hasText: name }).first().waitFor({ timeout: 15000 });
}
async function openBrowser() {
  await page.goto(t.GW + '/app/connections/devices', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: 'Devices' }).filter({ has: page.locator('xpath=.') }).first();
  // The module's menu entry under Connections > Camera Driver.
  await page.locator('a[href="/app/camera-connection-browser"]').click();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).waitFor({ timeout: 60000 });
}
const toast = () => page.locator('#camera-driver-toast-container');
// The module's app (the gateway page also holds a hidden "Browser Not Supported" <main>).
const appMain = () => page.locator('.app-wrapper').first();
// Keyboard shortcuts are handled at document level; take focus off any input first.
const blur = () => page.evaluate(() => document.activeElement && document.activeElement.blur());
const card = (name) => page.locator('.device-card').filter({ has: page.locator('.device-card-name', { hasText: new RegExp(`^${name}$`) }) });

test.before(async () => {
  admin = await t.login();
  page = admin.page;
  await admin.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: t.GW });
  for (const [n, o] of [[PTZ, { rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1`, timeout: 10 }], [PLAIN, { rtsp: false, ip: t.ENV.otherIp }]]) {
    await t.deleteDevice(page, n);
    await t.createDevice(page, n, o);
    await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/device/${n}/status`)).json?.status === 'Running', 90000, `${n} Running`);
  }
  await openBrowser();
});
// A failed check must not leave a dialog open over the next ones.
test.afterEach(async () => {
  const cancel = page.locator('.grid-group-modal').getByRole('button', { name: 'Cancel', exact: true });
  if (await cancel.count()) await cancel.click().catch(() => {});
});
test.after(async () => {
  for (const n of [PTZ, PLAIN]) await t.deleteDevice(page, n).catch(() => {});
  await t.closeBrowser();
});

test('Sidebar: each view opens; the last view is remembered after a reload', async () => {
  for (const v of ['Cameras', 'Live View', 'Diagnostics', 'Dashboard']) await view(v);
  await view('Diagnostics');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('main h1, main h2').filter({ hasText: 'Diagnostics' }).first().waitFor({ timeout: 30000 });
});

test('Sidebar: collapse and expand with the button and with Ctrl+B', async () => {
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.getByRole('button', { name: 'Expand sidebar' }).waitFor();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await page.getByRole('button', { name: 'Collapse sidebar' }).waitFor();
  await blur();
  await page.keyboard.press('Control+b');
  await page.getByRole('button', { name: 'Expand sidebar' }).waitFor();
  await page.keyboard.press('Control+b');
  await page.getByRole('button', { name: 'Collapse sidebar' }).waitFor();
});

test('Dashboard: Refresh Devices counts the cameras; View Cameras and Open Live View navigate', async () => {
  await view('Dashboard');
  await page.getByRole('button', { name: 'Refresh Devices' }).click();
  await t.until(async () => /TOTAL DEVICES\s*2/i.test(await appMain().innerText()), 20000, 'two devices on the dashboard');
  await page.getByRole('button', { name: 'View Cameras' }).click();
  await page.locator('main h1, main h2').filter({ hasText: 'Cameras' }).first().waitFor();
  await view('Dashboard');
  await page.getByRole('button', { name: 'Open Live View' }).click();
  await page.locator('main h1, main h2').filter({ hasText: 'Live View' }).first().waitFor();
});

test('Cameras: device cards show status; Select device filters to one', async () => {
  await view('Cameras');
  await card(PTZ).waitFor();
  assert.match(await card(PTZ).locator('.device-card-badge').innerText(), /Running/i);
  await page.getByLabel('Select device').selectOption(PLAIN);
  await card(PLAIN).waitFor();
  assert.strictEqual(await card(PTZ).count(), 0);
  await page.getByLabel('Select device').selectOption('__ALL__');
  await card(PTZ).waitFor();
  // The never-populated Address field is gone.
  assert.strictEqual(await page.locator('.meta-item-label', { hasText: 'Address' }).count(), 0);
});

test('Cameras: Test connection lists each method with its result', async () => {
  await card(PTZ).getByRole('button', { name: /Test connection/ }).click();
  const list = page.getByRole('list', { name: `Connection test for ${PTZ}` });
  await list.waitFor({ timeout: 60000 });
  const txt = await list.innerText();
  assert.match(txt, /ONVIF: OK/);
  assert.match(txt, /RTSP: OK/);
});

test('Cameras: Copy URI says it copied, and the copied URI carries no password', async () => {
  await card(PTZ).getByRole('button', { name: /Copy URI/ }).first().click();
  await toast().getByText(/copied/i).waitFor({ timeout: 5000 });
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /^rtsp:\/\//);
  assert.ok(!copied.includes('@'), `credentials in the copied URI: ${copied.replace(/:[^:@/]*@/, ':***@')}`);
});

test('Cameras: Snapshot opens a JPEG in a new tab', async () => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), card(PTZ).getByRole('button', { name: /Snapshot/ }).first().click()]);
  // The tab navigates straight to the snapshot; once loaded, its document is the image.
  await popup.waitForLoadState('load');
  assert.match(await popup.evaluate(() => document.contentType), /image\/jpeg/);
  await popup.close();
});

test('Cameras: Stream plays inline, the PTZ pad moves the camera, Stop ends it', async () => {
  await card(PTZ).getByRole('button', { name: /^Stream$/ }).first().click();
  const inline = page.locator('.inline-stream-wrapper');
  await inline.waitFor({ timeout: 30000 });
  await t.until(async () => (await inline.locator('video').evaluate((v) => v.readyState >= 2 || v.currentTime > 0).catch(() => false))
    || (await inline.locator('img').evaluate((i) => i.naturalWidth > 0).catch(() => false)), 60000, 'picture in the inline stream');
  await t.camReset();
  const right = page.getByRole('button', { name: 'Pan right' });
  await right.hover(); await page.mouse.down();
  await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'ContinuousMove'), 10000, 'ContinuousMove');
  await page.mouse.up();
  await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'Stop'), 10000, 'Stop');
  assert.ok((await t.camLog()).pan > 0);
  await t.camReset();
  await page.getByRole('button', { name: 'Stop PTZ movement' }).click();
  await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'Stop'), 10000, 'Stop button');
  await inline.getByRole('button', { name: 'Stop', exact: true }).click();
  await inline.waitFor({ state: 'detached' });
});

// A stale CSRF token (the session ended: a gateway restart, a new sign-in) on the Stop: the page's
// next Stop leaves with a wrong X-CSRF-Token, which the gateway refuses (403). The pad drops the
// token, asks the session again and sends the Stop once more, which reaches the camera.
test('Cameras: a PTZ Stop refused for a stale CSRF token is sent again with a fresh one and reaches the camera', async () => {
  await view('Cameras');
  await card(PTZ).getByRole('button', { name: /^Stream$/ }).first().click();
  const inline = page.locator('.inline-stream-wrapper');
  await inline.waitFor({ timeout: 30000 });
  const isStop = (u) => u.includes(`${D}/ptz/stop`);
  const answers = [];
  const onResponse = (r) => { if (isStop(r.url()) && r.request().method() === 'POST') answers.push({ status: r.status(), token: r.request().headers()['x-csrf-token'] }); };
  page.on('response', onResponse);
  const stopUrl = (u) => isStop(u.href);
  await page.route(stopUrl, (route) => route.continue({ headers: { ...route.request().headers(), 'x-csrf-token': 'stale-token' } }), { times: 1 });
  try {
    await t.camReset();
    await page.getByRole('button', { name: 'Stop PTZ movement' }).click();
    await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'Stop'), 10000, 'the Stop sent again reaching the camera');
    await t.until(async () => answers.length >= 2, 5000, 'two Stop answers');
    assert.deepStrictEqual(answers.map((a) => a.status), [403, 200], 'the gateway refuses the stale token, then takes the fresh one');
    assert.ok(answers[1].token && answers[1].token !== 'stale-token', 'the Stop was sent again with a fresh token');
    assert.strictEqual((await t.camLog()).log.filter((e) => e.op === 'Stop').length, 1, 'one Stop at the camera');
    assert.strictEqual(await toast().getByText(/PTZ command failed/).count(), 0, 'no failure shown for the stale token');
  } finally {
    page.off('response', onResponse);
    await page.unroute(stopUrl).catch(() => {});
  }
  await inline.getByRole('button', { name: 'Stop', exact: true }).click();
  await inline.waitFor({ state: 'detached' });
});

// Opens the PTZ camera's inline stream (its pad included) and puts the camera's log back to empty.
async function openPad() {
  await view('Cameras');
  await card(PTZ).getByRole('button', { name: /^Stream$/ }).first().click();
  const inline = page.locator('.inline-stream-wrapper');
  await inline.waitFor({ timeout: 30000 });
  await t.camReset();
  return inline;
}
async function closePad(inline) {
  if (await inline.count()) {
    await inline.getByRole('button', { name: 'Stop', exact: true }).click();
    await inline.waitFor({ state: 'detached' });
  }
}
// The camera's PTZ commands, in the order it took them.
const ptzOps = async () => (await t.camLog()).log.map((e) => e.op).filter((op) => op === 'ContinuousMove' || op === 'Stop');

// A keyboard hold whose keyup goes elsewhere: Enter held on Pan right, then Tab moves focus to
// the next button with Enter still down. The hold ends there: the camera gets a Stop, and no
// move after it (the 2 s repeat used to run on, the camera moving until the button was pressed
// again).
test('Cameras: a PTZ hold with Enter ends when Tab moves focus off the button: the camera gets a Stop and no move after it', async () => {
  const inline = await openPad();
  const right = page.getByRole('button', { name: 'Pan right' });
  await right.focus();
  await page.keyboard.down('Enter');
  try {
    await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'ContinuousMove');
    await page.keyboard.press('Tab');
    assert.notStrictEqual(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label')), 'Pan right', 'Tab left the focus on Pan right');
    await t.until(async () => (await ptzOps()).includes('Stop'), 10000, 'Stop when Tab moved the focus');
    // Longer than two 2 s repeats: nothing more reaches the camera after its Stop.
    await t.sleep(4500);
    const ops = await ptzOps();
    assert.strictEqual(ops[ops.length - 1], 'Stop', `a move reached the camera after its Stop: ${ops.join(', ')}`);
    assert.strictEqual(ops.filter((op) => op === 'Stop').length, 1, `one Stop: ${ops.join(', ')}`);
  } finally {
    await page.keyboard.up('Enter');
  }
  await closePad(inline);
});

// A touch hold the system cancels (a scroll gesture, a system dialog): touchstart on Pan right,
// then touchcancel. The hold ends: a Stop, and no move after it.
test('Cameras: a PTZ touch hold that is cancelled ends: the camera gets a Stop and no move after it', async () => {
  const inline = await openPad();
  const right = page.getByRole('button', { name: 'Pan right' });
  await right.dispatchEvent('touchstart');
  await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'ContinuousMove');
  await right.dispatchEvent('touchcancel');
  await t.until(async () => (await ptzOps()).includes('Stop'), 10000, 'Stop on touchcancel');
  await t.sleep(4500);
  const ops = await ptzOps();
  assert.strictEqual(ops[ops.length - 1], 'Stop', `a move reached the camera after its Stop: ${ops.join(', ')}`);
  await closePad(inline);
});

// The pad goes during a hold: Enter held on Pan right, and the stream closed without the focus
// leaving the button (a click event on the stream's Stop, as a keyboard shortcut or a script
// would close it). The pad sends a Stop as it goes; the camera is left stopped.
test('Cameras: closing the stream during a PTZ hold stops the camera', async () => {
  const inline = await openPad();
  const right = page.getByRole('button', { name: 'Pan right' });
  await right.focus();
  await page.keyboard.down('Enter');
  try {
    await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'ContinuousMove');
    await inline.getByRole('button', { name: 'Stop', exact: true }).dispatchEvent('click');
    await inline.waitFor({ state: 'detached' });
    await t.until(async () => (await ptzOps()).includes('Stop'), 10000, 'Stop when the pad went');
    await t.sleep(4500);
    const ops = await ptzOps();
    assert.strictEqual(ops[ops.length - 1], 'Stop', `a move reached the camera after its Stop: ${ops.join(', ')}`);
    assert.strictEqual((await t.camLog()).moving, false, 'the camera is still moving');
  } finally {
    await page.keyboard.up('Enter');
  }
});

// A short tap on a slow camera (released as soon as the move reaches the camera, as the pad's
// first command would otherwise wait for its token and be dropped for the Stop): the camera
// answers ContinuousMove 7 s after it arrives (more
// than the browser's old 5 s PTZ timeout, less than the device's 10 s, the product default,
// which the PTZ camera here is created with). The tap's Stop must
// reach the camera after the move: it is left stopped, and nothing is reported failed. A Stop
// that overtook the move (the browser giving up on it at 5 s and the gateway running the two
// side by side) left the camera moving.
test('Cameras: a short PTZ tap on a slow camera: the camera takes the move, then the Stop, and is left stopped', async () => {
  const inline = await openPad();
  await t.camConfig(undefined, { moveDelay: 7 });
  try {
    // Any failure toast while the tap runs (a toast goes after a few seconds).
    await page.evaluate(() => {
      window.__ptzFailed = false;
      window.__ptzWatch = new MutationObserver(() => {
        if (/PTZ command failed/.test(document.getElementById('camera-driver-toast-container')?.textContent || '')) window.__ptzFailed = true;
      });
      window.__ptzWatch.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const right = page.getByRole('button', { name: 'Pan right' });
    await right.hover();
    await page.mouse.down();
    // Released as soon as the camera has the move, while it is still answering it.
    await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'the move at the camera');
    const atCamera = Date.now();
    await page.mouse.up();
    await t.until(async () => (await ptzOps()).includes('Stop'), 20000, 'the Stop at the camera');
    // Past the move taking effect at the camera (7 s after it arrived).
    await t.sleep(Math.max(0, atCamera + 8000 - Date.now()));
    const log = await t.camLog();
    assert.deepStrictEqual(log.log.map((e) => e.op).filter((op) => op === 'ContinuousMove' || op === 'Stop'), ['ContinuousMove', 'Stop']);
    assert.strictEqual(log.moving, false, 'the move took effect after the Stop: the camera is still moving');
    assert.strictEqual(await page.evaluate(() => window.__ptzFailed), false, 'the slow move was given up and reported failed');
  } finally {
    await page.evaluate(() => window.__ptzWatch && window.__ptzWatch.disconnect()).catch(() => {});
    await t.camConfig(undefined, { moveDelay: 0 });
  }
  await closePad(inline);
});

// The gateway's order, without the pad: a slow move (the camera answers 7 s after it arrives),
// two more moves sent while it is being answered (a held button repeating, a second tab), then a
// Stop, each straight to the route. The camera takes the slow move, then the Stop: the two moves
// still waiting are dropped (answered superseded), the Stop waits only for the move the camera is
// answering, and the camera is left stopped. Without the order the Stop reached the camera while
// the move was still being answered, and the camera then moved; without dropping the waiting moves
// the Stop came after each of them.
test('PTZ route: moves queued behind a slow one are dropped, the Stop is the next command at the camera, and the camera is left stopped', async () => {
  await t.camReset();
  await t.camConfig(undefined, { moveDelay: 7 });
  try {
    const headers = { 'X-CSRF-Token': (await t.api(admin.ctx, 'GET', '/data/app/session')).json.csrfToken };
    const move = () => t.api(admin.ctx, 'POST', `${D}/ptz/move?device=${PTZ}&pan=0.5&tilt=0&zoom=0`, { headers });
    const first = move();
    await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'the slow move at the camera');
    const atCamera = Date.now();
    const queued = [move(), move()];
    await t.sleep(300);
    const stop = await t.api(admin.ctx, 'POST', `${D}/ptz/stop?device=${PTZ}`, { headers });
    const stopAnswered = Date.now() - atCamera;
    assert.strictEqual(stop.status, 200, `the Stop answered ${stop.status}: ${stop.text}`);
    assert.strictEqual((await first).status, 200);
    for (const q of await Promise.all(queued)) {
      assert.strictEqual(q.status, 200);
      assert.strictEqual(q.json && q.json.superseded, true, `a queued move was not dropped: ${q.text}`);
    }
    assert.ok(stopAnswered < 10000, `the Stop waited ${stopAnswered} ms: behind more than the move being answered`);
    // Past the slow move taking effect.
    await t.sleep(Math.max(0, atCamera + 8000 - Date.now()));
    const log = await t.camLog();
    assert.deepStrictEqual(log.log.map((e) => e.op).filter((op) => op === 'ContinuousMove' || op === 'Stop'), ['ContinuousMove', 'Stop']);
    assert.strictEqual(log.moving, false, 'the camera is still moving: the Stop reached it before the slow move took effect');
  } finally {
    await t.camConfig(undefined, { moveDelay: 0 });
  }
});

// Two fingers on the pad (touch events on two buttons): Pan right held, Tilt up touched, then the
// first finger lifted. Tilt up's hold runs on (its 2 s repeat reaches the camera, no Stop); lifting
// the second finger stops the camera.
test('Cameras: two fingers on the PTZ pad: lifting the first leaves the second holding; lifting the second stops the camera', async () => {
  const inline = await openPad();
  const right = page.getByRole('button', { name: 'Pan right' });
  const up = page.getByRole('button', { name: 'Tilt up' });
  await right.dispatchEvent('touchstart');
  await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'Pan right at the camera');
  await up.dispatchEvent('touchstart');
  await t.until(async () => (await t.camLog()).tilt > 0, 10000, 'Tilt up at the camera');
  await right.dispatchEvent('touchend');
  const tiltThen = (await t.camLog()).tilt;
  // Longer than one 2 s repeat: Tilt up's hold still repeats, and nothing stopped the camera.
  await t.sleep(2600);
  const held = await t.camLog();
  assert.ok(!(await ptzOps()).includes('Stop'), `lifting the first finger sent a Stop: ${(await ptzOps()).join(', ')}`);
  assert.ok(held.tilt > tiltThen, 'Tilt up stopped repeating when the first finger lifted');
  await up.dispatchEvent('touchend');
  await t.until(async () => (await ptzOps()).includes('Stop'), 10000, 'Stop when the second finger lifted');
  await t.sleep(2600);
  const ops = await ptzOps();
  assert.strictEqual(ops[ops.length - 1], 'Stop', `a move reached the camera after its Stop: ${ops.join(', ')}`);
  await closePad(inline);
});

test('Inline stream: Copy gateway URL and Copy direct URI copy the URLs shown, without credentials', async () => {
  await view('Cameras');
  await card(PTZ).getByRole('button', { name: /^Stream$/ }).first().click();
  const inline = page.locator('.inline-stream-wrapper');
  await inline.waitFor({ timeout: 30000 });
  const shown = (tag) => inline.locator('.uri-row', { has: page.locator('.uri-label-tag', { hasText: tag }) }).locator('.uri-value').innerText();
  // Clear the clipboard first, so a copy that did nothing cannot pass on an earlier value.
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await inline.getByTitle('Copy gateway URL').click();
  await toast().getByText(/copied/i).last().waitFor({ timeout: 5000 });
  const gw = await page.evaluate(() => navigator.clipboard.readText());
  assert.strictEqual(gw, t.GW + (await shown('Gateway')));
  // The copied gateway URL works for a signed-in user: it is the live stream, so read the
  // status and type and hang up rather than wait for an endless body.
  const cookie = (await admin.ctx.cookies(t.GW)).map((c) => `${c.name}=${c.value}`).join('; ');
  const ac = new AbortController();
  const r = await fetch(gw, { headers: { cookie }, signal: ac.signal });
  ac.abort();
  assert.strictEqual(r.status, 200, `the copied gateway URL answered ${r.status}`);
  assert.match(r.headers.get('content-type') || '', /^video\/mp4/);
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await inline.getByTitle('Copy direct URI').click();
  await t.until(async () => (await page.evaluate(() => navigator.clipboard.readText())) !== '', 5000, 'the direct URI copied');
  const direct = await page.evaluate(() => navigator.clipboard.readText());
  assert.strictEqual(direct, await shown('Direct'));
  assert.ok(direct.includes(t.ENV.camIp), `not the camera's own URI: ${direct.replace(/:[^:@/]*@/, ':***@')}`);
  assert.ok(!direct.includes('@'), `credentials in the copied URI: ${direct.replace(/:[^:@/]*@/, ':***@')}`);
  await inline.getByRole('button', { name: 'Stop', exact: true }).click();
  await inline.waitFor({ state: 'detached' });
});

test('Cameras: a camera without PTZ gets no PTZ pad', async () => {
  await card(PLAIN).getByRole('button', { name: /^Stream$/ }).first().click();
  await page.locator('.inline-stream-wrapper').waitFor();
  // The pad's presence comes from the device list already on screen (hasPTZ), so it is decided
  // in the same render as the inline stream; the PTZ camera's card proves the pad would show.
  assert.strictEqual(await page.getByRole('button', { name: 'Pan right' }).count(), 0);
  await page.locator('.inline-stream-wrapper').getByRole('button', { name: 'Stop', exact: true }).click();
});

test('Live View: grid size select and keys 1-4 change the grid', async () => {
  await view('Live View');
  const cells = () => page.getByLabel('Select camera').count();
  await page.getByTitle('Grid size').selectOption('3x3');
  await t.until(async () => (await cells()) === 9, 5000, '9 cells');
  await blur();
  await page.keyboard.press('1');
  await t.until(async () => (await cells()) === 1, 5000, '1 cell');
  await page.keyboard.press('2');
  await t.until(async () => (await cells()) === 4, 5000, '4 cells');
});

// The workspace's laptop-first rule: at 1366 x 640 the 2x2 Live View shows every tile whole, the
// page does not scroll and nothing scrolls inside it; at 1920 x 1080 the extra room goes to the
// tiles. Measured in the gateway's own page (its header, nav and banners included; the nav's own
// scroll bar is the gateway's and is not counted).
async function liveViewLayout() {
  return page.evaluate(() => {
    const r = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }; };
    const grid = document.querySelector('.app-wrapper .camera-grid');
    const card = document.querySelector('.app-wrapper .grid-container-card');
    const content = document.querySelector('.app-wrapper .content-area');
    // Anything that would show a scroll bar: overflow auto/scroll with more content than room. The
    // gateway's own left navigation (nav.main-nav) is left out: it is Inductive Automation's, not the
    // module's, and on Ignition 2027 its longer menu scrolls at 640 px (608 px of menu in 528).
    const scrolling = [...document.querySelectorAll('*')].filter((e) => {
      if (e.closest('nav.main-nav') && !e.closest('.app-wrapper')) return false;
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      return (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 1)
        || (/(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 1);
    }).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ').join('.')} (${e.scrollHeight}/${e.clientHeight})`);
    const root = document.scrollingElement;
    return {
      viewport: { width: innerWidth, height: innerHeight },
      pageScrolls: root.scrollHeight > root.clientHeight + 1 || root.scrollWidth > root.clientWidth + 1,
      scrolling,
      grid: r(grid), card: r(card), content: r(content),
      cells: [...document.querySelectorAll('.app-wrapper .grid-cell')].map((c) => ({
        box: r(c), header: r(c.querySelector('.grid-cell-header')), body: r(c.querySelector('.grid-cell-body')),
      })),
    };
  });
}
function assertFits(l, label) {
  assert.strictEqual(l.pageScrolls, false, `${label}: the page scrolls`);
  assert.deepStrictEqual(l.scrolling, [], `${label}: scroll bars inside the page`);
  assert.ok(l.grid.bottom <= l.viewport.height, `${label}: grid bottom ${l.grid.bottom} below the viewport (${l.viewport.height})`);
  assert.ok(l.grid.bottom <= l.content.bottom && l.grid.bottom <= l.card.bottom, `${label}: grid bottom ${l.grid.bottom} past its card (${l.card.bottom}) or the content area (${l.content.bottom})`);
  assert.strictEqual(l.cells.length, 4, `${label}: ${l.cells.length} tiles`);
  for (const [i, c] of l.cells.entries()) {
    const inside = c.box.top >= l.card.top && c.box.bottom <= l.card.bottom && c.box.left >= l.card.left && c.box.right <= l.card.right
      && c.box.bottom <= l.viewport.height && c.box.right <= l.viewport.width;
    assert.ok(inside, `${label}: tile ${i + 1} is cut (${JSON.stringify(c.box)}, card ${JSON.stringify(l.card)})`);
    // Complete: its header and a picture area, not just a sliver.
    assert.ok(c.header.height >= 24 && c.body.height >= 120 && c.body.width >= 200, `${label}: tile ${i + 1} too small: header ${c.header.height}, picture ${c.body.width}x${c.body.height}`);
  }
}

test('Live View: at 1366x640 the 2x2 grid fits whole with no page or inner scroll; at 1920x1080 the room goes to the tiles', async () => {
  await view('Live View');
  await page.getByTitle('Grid size').selectOption('2x2');
  await t.until(async () => (await page.getByLabel('Select camera').count()) === 4, 5000, '4 cells');
  try {
    await page.setViewportSize({ width: 1366, height: 640 });
    await t.sleep(500);
    const small = await liveViewLayout();
    assertFits(small, '1366x640');
    await page.setViewportSize({ width: 1920, height: 1080 });
    await t.sleep(500);
    const big = await liveViewLayout();
    assertFits(big, '1920x1080');
    assert.ok(big.cells[0].body.height > small.cells[0].body.height * 1.5 && big.cells[0].body.width > small.cells[0].body.width * 1.3,
      `the larger window did not go to the tiles: ${small.cells[0].body.width}x${small.cells[0].body.height} -> ${big.cells[0].body.width}x${big.cells[0].body.height}`);
  } finally {
    await page.setViewportSize(t.VIEWPORT);
  }
});

test('Live View: cell select, Play, Snapshot; Stream All and Stop All', async () => {
  await page.getByLabel('Select camera').first().selectOption(PTZ);
  await page.getByRole('button', { name: 'Play stream' }).first().click();
  await page.getByRole('button', { name: 'Stop stream' }).first().waitFor({ timeout: 30000 });
  // A cell's snapshot opens the JPEG in a new tab.
  const [shot] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Capture snapshot' }).first().click()]);
  await shot.waitForLoadState('load');
  assert.match(await shot.evaluate(() => document.contentType), /image\/jpeg/);
  await shot.close();
  await page.getByRole('button', { name: 'Stop All' }).click();
  await t.until(async () => (await page.getByRole('button', { name: 'Stop stream' }).count()) === 0, 10000, 'all stopped');
  await page.getByRole('button', { name: 'Stream All' }).click();
  await t.until(async () => (await page.getByRole('button', { name: 'Stop stream' }).count()) >= 1, 30000, 'streams started');
  await page.getByRole('button', { name: 'Stop All' }).click();
});

test('Live View: Snapshot All opens each assigned cell\'s JPEG; the events panel records the actions', async () => {
  await view('Live View');
  await blur();
  await page.keyboard.press('2');
  await t.until(async () => (await page.getByLabel('Select camera').count()) === 4, 5000, '4 cells');
  for (let i = 0; i < 4; i++) await page.getByLabel('Select camera').nth(i).selectOption('');
  await page.getByLabel('Select camera').nth(0).selectOption(PTZ);
  await page.getByLabel('Select camera').nth(1).selectOption(PLAIN);
  const tabs = [];
  const onPage = (p) => tabs.push(p);
  admin.ctx.on('page', onPage);
  try {
    await page.getByRole('button', { name: 'Snapshot All' }).click();
    await t.until(async () => tabs.length >= 2, 15000, 'a tab per assigned cell');
    await t.sleep(1000);
    assert.strictEqual(tabs.length, 2, `${tabs.length} tabs for 2 assigned cells`);
    const shot = [];
    for (const tab of tabs) {
      await tab.waitForLoadState('load');
      assert.match(await tab.evaluate(() => document.contentType), /image\/jpeg/);
      shot.push(new URL(tab.url()).searchParams.get('device'));
      await tab.close();
    }
    assert.deepStrictEqual(shot.sort(), [PLAIN, PTZ].sort());
  } finally {
    admin.ctx.off('page', onPage);
  }
  // Newest first: Snapshot All, then the two assignments. The log is a panel opened from the header.
  const toggle = page.getByRole('button', { name: /^Events/ });
  await toggle.click();
  assert.strictEqual(await toggle.getAttribute('aria-expanded'), 'true');
  await page.getByRole('region', { name: 'Events' }).waitFor();
  const events = await page.locator('.grid-event').allInnerTexts();
  await page.getByRole('button', { name: 'Close events' }).click();
  await page.getByRole('region', { name: 'Events' }).waitFor({ state: 'detached' });
  assert.match(events[0], /All\s*Snapshot All captured/);
  assert.ok(events.some((e) => e.includes(PLAIN) && /assigned to cell 2/.test(e)), events.slice(0, 4).join(' | '));
  assert.ok(events.some((e) => e.includes(PTZ) && /assigned to cell 1/.test(e)), events.slice(0, 4).join(' | '));
});

test('Live View: Manage Groups creates (button and Enter), renames and deletes a group', async () => {
  await page.getByRole('button', { name: 'Manage Groups' }).click();
  // Typing straight after opening goes into the name field (focus used to land on Close).
  await t.until(async () => page.evaluate(() => document.activeElement && document.activeElement.id === 'grid-group-name-input'), 5000, 'focus in the name field');
  await page.keyboard.type('Lobby');
  assert.strictEqual(await page.getByLabel('New group name').inputValue(), 'Lobby');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await t.until(async () => (await page.getByTitle('Camera group').inputValue()) !== '__default__', 5000, 'switched to the new group');
  assert.ok((await page.getByTitle('Camera group').locator('option').allInnerTexts()).includes('Lobby'));
  await page.getByRole('button', { name: 'Manage Groups' }).click();
  await page.getByLabel('New group name').fill('Yard');
  await page.getByLabel('New group name').press('Enter');
  await t.until(async () => (await page.getByTitle('Camera group').locator('option').allInnerTexts()).includes('Yard'), 5000, 'Yard by Enter');
  await page.getByRole('button', { name: 'Manage Groups' }).click();
  await page.getByRole('button', { name: 'Rename Lobby' }).click();
  await page.getByLabel('New name for Lobby').fill('Front Lobby');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Yard' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const names = await page.getByTitle('Camera group').locator('option').allInnerTexts();
  assert.ok(names.includes('Front Lobby'), names.join(','));
  assert.ok(!names.includes('Lobby') && !names.includes('Yard'), names.join(','));
  // Groups survive a reload (they live in the browser's local storage).
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTitle('Camera group').waitFor({ timeout: 30000 });
  assert.ok((await page.getByTitle('Camera group').locator('option').allInnerTexts()).includes('Front Lobby'));
  await page.getByTitle('Camera group').selectOption({ label: 'All Cameras' });
});

test('Diagnostics: the administrator sees this module\'s log; Refresh, pause and auto-scroll work', async () => {
  await view('Diagnostics');
  const log = page.getByRole('log', { name: 'Gateway log entries' });
  await t.until(async () => /gaskony|Camera/i.test(await log.innerText()), 30000, 'log lines');
  await page.getByRole('button', { name: 'Refresh' }).click();
  const pause = page.getByTitle('Pause live logs');
  await pause.click();
  await page.getByTitle('Resume live logs').waitFor();
  // Refresh while paused still fetches the log once, and the log stays paused.
  await Promise.all([
    page.waitForResponse((r) => r.url().includes(`${D}/logs/gateway`) && r.status() === 200, { timeout: 5000 }),
    page.getByRole('button', { name: 'Refresh' }).click(),
  ]);
  assert.ok(await page.getByTitle('Resume live logs').isVisible(), 'Refresh resumed the paused log');
  await page.getByTitle('Resume live logs').click();
  await page.getByTitle(/Auto-scroll enabled/).click();
  await page.getByTitle(/Auto-scroll disabled/).waitFor();
  await page.getByTitle(/Auto-scroll disabled/).click();
});

// The session could not be read (here 503, as while the gateway starts): the panel's request goes
// without a CSRF token and the gateway refuses it (403). That says nothing about the permission:
// an administrator gets the session note, not the permission note, and the next Refresh, with
// the session readable again, shows the log. The page's cached token is first made stale (one
// log request with a wrong token, refused), so the panel asks the session.
test('Diagnostics: when the gateway session cannot be read the administrator gets the session note, not the permission note, and the next Refresh loads the log', async () => {
  await view('Diagnostics');
  const log = page.getByRole('log', { name: 'Gateway log entries' });
  await t.until(async () => /gaskony|Camera/i.test(await log.innerText()), 30000, 'log lines');
  const pause = page.getByTitle('Pause live logs');
  await pause.click();
  await page.getByTitle('Resume live logs').waitFor();
  const isLog = (u) => u.includes(`${D}/logs/gateway`);
  const isSession = (u) => u.pathname === '/data/app/session';
  const answers = [];
  const onResponse = (r) => { if (isLog(r.url())) answers.push(r.status()); };
  const logUrl = (u) => isLog(u.href);
  await page.route(logUrl, (route) => route.continue({ headers: { ...route.request().headers(), 'x-csrf-token': 'stale-token' } }), { times: 1 });
  await page.route(isSession, (route) => route.fulfill({ status: 503, body: 'starting' }));
  page.on('response', onResponse);
  try {
    await page.getByRole('button', { name: 'Refresh' }).click();
    const note = page.locator('.diag-logs-note[role="status"]');
    await note.getByText('The gateway session could not be read').waitFor({ timeout: 15000 });
    assert.deepStrictEqual(answers, [403, 403], 'the stale token and then no token, each refused');
    assert.strictEqual(await page.getByText('Only a gateway administrator (Write permission) can read the module log.').count(), 0);
    await page.unroute(isSession);
    await Promise.all([
      page.waitForResponse((r) => isLog(r.url()) && r.status() === 200, { timeout: 10000 }),
      page.getByRole('button', { name: 'Refresh' }).click(),
    ]);
    await note.waitFor({ state: 'detached', timeout: 5000 });
  } finally {
    page.off('response', onResponse);
    await page.unroute(logUrl).catch(() => {});
    await page.unroute(isSession).catch(() => {});
    await page.getByTitle('Resume live logs').click().catch(() => {});
  }
});

test('Diagnostics: the level filter shows only that level', async () => {
  // A camera nobody answers for logs a WARN line ("... is not reachable").
  const dead = 'CbDeadCam';
  await t.deleteDevice(page, dead);
  await t.createDevice(page, dead, { ip: '192.0.2.1', timeout: 2 });
  try {
    await t.until(async () => /^Error/.test((await t.api(admin.ctx, 'GET', `${D}/device/${dead}/status`)).json?.status || ''), 60000, `${dead} in Error`);
    // Every entry the log route hands this page, by id.
    const sent = new Map();
    const polls = [];
    const onLog = (r) => {
      if (!r.url().includes(`${D}/logs/gateway`)) return;
      polls.push(r.json().then((j) => { for (const e of j.entries || []) sent.set(e.id, e.message); }, () => {}));
    };
    // The panel holds the newest MAX_LOG_ENTRIES (DiagnosticsView.tsx) entries, each once, oldest
    // first: what it should show is that many of the sent entries, by id.
    const MAX_LOG_ENTRIES = 500;
    const norm = (m) => String(m).replace(/\s+/g, ' ').trim();
    const expected = () => [...sent.keys()].sort((a, b) => a - b).slice(-MAX_LOG_ENTRIES).map((id) => norm(sent.get(id)));
    page.on('response', onLog);
    try {
      await openBrowser();
      await view('Diagnostics');
      const log = page.getByRole('log', { name: 'Gateway log entries' });
      const levels = () => log.locator('.diag-logs-entry__level').allInnerTexts();
      const pill = (lv) => page.locator('.diag-logs-pill', { hasText: new RegExp(`^${lv}$`) });
      await t.until(async () => (await log.innerText()).includes(`${dead} is not reachable`), 60000, 'the WARN line');
      // Filter only after a later poll (every 10 s) has come in: the panel once asked again for
      // the entries it held, showed them twice, and filtering left the repeats on screen.
      await page.waitForResponse((r) => r.url().includes(`${D}/logs/gateway`) && /[?&]after=\d/.test(r.url()), { timeout: 30000 });
      const shown = async () => (await log.locator('.diag-logs-entry__msg').allInnerTexts()).map(norm);
      await t.until(async () => { await Promise.all(polls); return JSON.stringify(await shown()) === JSON.stringify(expected()); }, 5000, `each of the newest ${Math.min(sent.size, MAX_LOG_ENTRIES)} of the ${sent.size} entries the route sent shown once, in id order`);
      await check(log, levels, pill);
    } finally {
      page.off('response', onLog);
    }
  } finally {
    await t.deleteDevice(page, dead).catch(() => {});
    await openBrowser();
  }
  async function check(log, levels, pill) {
    const all = await levels();
    assert.ok(all.includes('WARN') && all.includes('INFO'), `need two levels to filter: ${[...new Set(all)].join(',')}`);
    await pill('WARN').click();
    await t.until(async () => { const l = await levels(); return l.length > 0 && l.every((x) => x === 'WARN'); }, 10000, 'WARN lines only');
    assert.ok((await log.innerText()).includes(`${dead} is not reachable`));
    await pill('INFO').click();
    await t.until(async () => { const l = await levels(); return l.length > 0 && l.every((x) => x === 'INFO'); }, 10000, 'INFO lines only');
    assert.ok(!(await log.innerText()).includes(`${dead} is not reachable`));
    await pill('ALL').click();
    await t.until(async () => new Set(await levels()).size >= 2, 10000, 'every level again');
  }
});

test('Dedicated Page opens the stand-alone app in a new tab', async () => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: /^Dedicated Page/ }).click()]);
  await popup.waitForLoadState('domcontentloaded');
  assert.match(popup.url(), /standalone\.html/);
  // The stand-alone page holds the app in a frame.
  await popup.frameLocator('iframe').getByRole('button', { name: 'Dashboard', exact: true }).waitFor({ timeout: 30000 });
  await popup.close();
});
