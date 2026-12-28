// The Camera Viewer and Camera Grid in a real Perspective session (the CameraTest project from
// tests/fixture.js) against the simulated cameras: the per-component token, sign-in, the
// viewer's outputs and events, PTZ, save, retry, and the grid. Runs in the rig.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const t = require('./lib');
const { CAM } = require('./fixture');

const D = '/data/camera-driver';
let admin;

async function create(name, over) {
  await t.deleteDevice(admin.page, name);
  await t.createDevice(admin.page, name, over);
}
// A fresh browser context (its own Perspective session) on a case page.
// FAST: the components' token-request pace at 1/20 (cameraAuth.ts timingScale), so checks
// that wait out a refresh or an outage take seconds. Production timings: Vitest.
const FAST = 0.05;
async function open(name, { signIn = true, gate = null, fast = false } = {}) {
  const b = await t.getBrowser();
  const ctx = await b.newContext({ viewport: t.VIEWPORT, acceptDownloads: true });
  if (fast) await ctx.addInitScript((v) => window.localStorage.setItem('camdrv.testTimingScale', String(v)), FAST);
  const page = await ctx.newPage();
  if (gate) {
    // Sits on the Perspective websocket and drops the gateway's token replies while
    // gate.drop is true, as a gateway restart or a network drop would lose them.
    await page.routeWebSocket(/./, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => server.send(m));
      server.onMessage((m) => {
        if (gate.drop && String(m).includes('camera-auth-token')) { gate.dropped++; return; }
        ws.send(m);
      });
    });
  }
  const tokens = [];
  const answered = [];
  page.on('request', (r) => { const v = r.headers()['x-camera-token']; if (v) tokens.push({ url: r.url(), token: v }); });
  page.on('response', (r) => answered.push(r.url()));
  // Token requests the page sends to the gateway over the Perspective websocket.
  const authRequests = [];
  // The gateway's token replies (a token, or the reason there is none), as received.
  const authReplies = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (f) => {
      if (String(f.payload).includes('camera-auth-request')) authRequests.push(Date.now());
    });
    ws.on('framereceived', (f) => {
      if (String(f.payload).includes('camera-auth-token')) authReplies.push(String(f.payload));
    });
  });
  await page.goto(`${t.GW}/data/perspective/client/CameraTest/c/${name}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Sign in' }).waitFor({ timeout: 60000 });
  if (signIn) {
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.locator('input[name=username]').fill('admin');
    await page.keyboard.press('Enter');
    await page.locator('input[name=password]').fill(t.ENV.adminPassword);
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Sign in' }).waitFor({ timeout: 60000 });
  }
  return { ctx, page, tokens, answered, authRequests, authReplies };
}
// The labels carry the view's custom values; find them by their meta name.
async function out(page, name) {
  return (await page.locator(`div[data-component="ia.display.label"]`).nth(LABELS.indexOf(name)).innerText()).trim();
}
const LABELS = ['Status', 'Error', 'Transport', 'Events', 'LastEvent', 'Errors'];
const waitOut = (page, name, re, ms = 60000) => t.until(async () => re.test(await out(page, name)), ms, `${name} to match ${re}`);
const lastToken = (tokens, pred = () => true) => [...tokens].reverse().find(pred)?.token;

test.before(async () => {
  admin = await t.login();
  await create(CAM.ptz, { rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1` });
  await create(CAM.noPtz, { rtsp: false, ip: t.ENV.otherIp });
  await create(CAM.bad, { rtsp: false, pass: 'wrong' });
  await create(CAM.bad2, { rtsp: false, pass: 'also-wrong' });
  await create(CAM.spaced, { rtsp: false });
  for (const n of [CAM.ptz, CAM.noPtz, CAM.spaced]) {
    await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/device/${encodeURIComponent(n)}/status`)).json?.status === 'Running', 90000, `${n} Running`);
  }
});
test.after(async () => {
  for (const n of Object.values(CAM)) await t.deleteDevice(admin.page, n).catch(() => {});
  await t.closeBrowser();
});

test('a session that has not signed in gets no camera token, and the viewer says why', async () => {
  const { page, tokens, ctx } = await open('viewer', { signIn: false });
  await waitOut(page, 'Status', /^error$/);
  assert.match(await out(page, 'Error'), /Sign in/);
  assert.strictEqual(tokens.length, 0, 'a token was used before sign-in');
  await ctx.close();
});

test('outputs overwritten by a late binding come back: props.status / props.error re-assert themselves', async () => {
  // On a busy gateway a view's bidirectional bindings can start after the viewer has written its
  // outputs, and write the view's initial (empty) values over them. The viewer must put its own
  // values back, or a binding shows nothing until the next change (the first Perspective test
  // used to time out this way now and then).
  // Not signed in: the viewer's error ("Sign in to view cameras") never changes by itself, so
  // nothing but the fix can bring the output back.
  const { page, ctx } = await open('viewer', { signIn: false });
  await waitOut(page, 'Status', /^error$/, 90000);
  await page.getByRole('button', { name: 'Clear outputs' }).click();
  // The same script marks LastEvent after clearing, so once it shows, the clear has landed.
  await waitOut(page, 'LastEvent', /^cleared$/, 10000);
  await waitOut(page, 'Status', /^error$/, 10000);
  assert.notStrictEqual(await out(page, 'Error'), '', 'props.error was not put back');
  await ctx.close();
});

test('signed in: the viewer streams, and props.status / props.transport report it', async () => {
  const { page, ctx } = await open('viewer');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  assert.match(await out(page, 'Transport'), /^(webrtc|mse|snapshot)$/);
  assert.ok(Number(await out(page, 'Events')) >= 2, 'onStatusChange did not fire');
  assert.strictEqual(await out(page, 'LastEvent'), 'streaming');
  await ctx.close();
});

// CameraAccess checks a /device/<name>/ request against the gateway's own URL-decoded path
// parameter, the value the handler then answers about (CameraAccessTest checks that it reads that
// parameter; this checks the real gateway's decoding end to end). A camera whose name the path
// must encode: its token opens its own status however the path spells the name, and the answer
// is about that camera; a spelling that decodes to another name is refused.
test('a camera whose name the URL encodes: its token opens /device/<encoded name>/status, and only that camera', async () => {
  const { page, tokens, ctx } = await open('spaced');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  let tok;
  await t.until(async () => {
    tok = lastToken(tokens);
    return tok && (await t.anon('GET', `${D}/snapshot?device=${encodeURIComponent(CAM.spaced)}`, { headers: { 'X-Camera-Token': tok } })).status === 200;
  }, 20000, 'the component\'s current token to work for its own camera');
  for (const spelt of ['Gate%20Cam%20(2)', 'Gate%20Cam%20%282%29', encodeURIComponent(CAM.spaced)]) {
    const r = await t.anon('GET', `${D}/device/${spelt}/status`, { headers: { 'X-Camera-Token': tok } });
    assert.strictEqual(r.status, 200, `/device/${spelt}/status with its own token: ${r.status}`);
    assert.strictEqual(r.json?.name, CAM.spaced, `answered about ${r.json?.name}`);
  }
  // The path and a query naming the same camera agree (a query's + is a space).
  const agreeing = await t.anon('GET', `${D}/device/Gate%20Cam%20(2)/status?device=Gate+Cam+(2)`, { headers: { 'X-Camera-Token': tok } });
  assert.strictEqual(agreeing.status, 200, `path and query naming the same camera: ${agreeing.status}`);
  // Spellings that decode to other names are not this camera.
  for (const other of ['Gate%2520Cam%2520(2)', 'Gate%20Cam%20(3)', `${encodeURIComponent(CAM.ptz)}`]) {
    const r = await t.anon('GET', `${D}/device/${other}/status`, { headers: { 'X-Camera-Token': tok } });
    assert.ok([401, 403].includes(r.status), `/device/${other}/status answered this camera's token: ${r.status}`);
  }
  await ctx.close();
});

test('the token is for this component\'s camera only', async () => {
  const { page, tokens, ctx } = await open('viewerNoPtzProp');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  // The component may renew its token right after it starts; use the one it is sending now.
  let tok;
  await t.until(async () => {
    tok = lastToken(tokens);
    return tok && (await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status === 200;
  }, 20000, 'the component\'s current token to work for its own camera');
  const other = await t.anon('GET', `${D}/snapshot?device=${CAM.noPtz}`, { headers: { 'X-Camera-Token': tok } });
  assert.ok([401, 403].includes(other.status), `another camera answered: ${other.status}`);
  // The path's camera counts: a token for PCam asking /device/NoPtzCam/status?device=PCam is
  // refused (the query used to win, so it answered about NoPtzCam).
  const sneaky = await t.anon('GET', `${D}/device/${CAM.noPtz}/status?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } });
  assert.ok([401, 403].includes(sneaky.status), `another camera's status answered: ${sneaky.status}`);
  const otherStatus = await t.anon('GET', `${D}/device/${CAM.noPtz}/status`, { headers: { 'X-Camera-Token': tok } });
  assert.ok([401, 403].includes(otherStatus.status), `another camera's status: ${otherStatus.status}`);
  for (const p of [`${D}/devices`, `${D}/logs/gateway`, `${D}/diagnostics`, `${D}/device/${CAM.ptz}/test`]) {
    const r = await t.anon('GET', p, { headers: { 'X-Camera-Token': tok } });
    assert.ok([401, 403].includes(r.status), `${p} answered a component token: ${r.status}`);
  }
  // ...and PTZ only if the component offers it (this one does not).
  await t.camReset();
  const move = await t.anon('POST', `${D}/ptz/move?device=${CAM.ptz}&pan=0.5&tilt=0&zoom=0`, { headers: { 'X-Camera-Token': tok } });
  assert.ok([401, 403].includes(move.status), `PTZ allowed: ${move.status}`);
  assert.ok(!(await t.camLog()).log.some((e) => e.op === 'ContinuousMove'));
  // The token dies with the component. Perspective keeps a page (and its components) for its
  // page timeout, 60 s on desktop by default, after the browser leaves it.
  await page.goto('about:blank');
  await t.until(async () => [401, 403].includes((await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status), 120000, 'token revoked when the component went away');
  await ctx.close();
});

// Writes a camera component's property from the browser, as any script in the page could:
// through the component's own client-side store (found via React's internal fiber).
function writeFromBrowser(page, key, value, component = 'cam.display.camera-viewer') {
  return page.evaluate(([k, v, c]) => {
    const el = document.querySelector(`[data-component="${c}"]`);
    if (!el) return `no ${c}`;
    let f = el[Object.keys(el).find((x) => x.startsWith('__reactFiber$'))];
    while (f && !(f.memoizedProps && f.memoizedProps.store && f.memoizedProps.store.props && f.memoizedProps.store.props.write)) f = f.return;
    if (!f) return 'no store';
    f.memoizedProps.store.props.write(k, v);
    return 'ok';
  }, [key, value, component]);
}

test('a camera named by the browser gets no token: rewriting deviceName client-side is refused', async () => {
  const { page, tokens, ctx } = await open('viewerNoPtzProp');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  let tok;
  await t.until(async () => {
    tok = lastToken(tokens);
    return tok && (await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status === 200;
  }, 20000, 'a working token');
  assert.strictEqual(await writeFromBrowser(page, 'deviceName', CAM.noPtz), 'ok');
  // The viewer says why, the earlier token is revoked, and nothing works for the new camera.
  await waitOut(page, 'Error', /changed from the browser/, 30000);
  await t.until(async () => [401, 403].includes((await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status), 15000, 'the old token revoked');
  for (const { token } of tokens) {
    const r = await t.anon('GET', `${D}/snapshot?device=${CAM.noPtz}`, { headers: { 'X-Camera-Token': token } });
    assert.ok([401, 403].includes(r.status), `a token works for the camera the browser named: ${r.status}`);
  }
  // ...and turning PTZ on from the browser does not get a PTZ token either.
  await t.camReset();
  assert.strictEqual(await writeFromBrowser(page, 'showPtzControls', true), 'ok');
  await page.waitForTimeout(3000);
  for (const { token } of tokens) {
    const r = await t.anon('POST', `${D}/ptz/move?device=${CAM.ptz}&pan=0.5&tilt=0&zoom=0`, { headers: { 'X-Camera-Token': token } });
    assert.ok([401, 403].includes(r.status), `PTZ allowed: ${r.status}`);
  }
  assert.ok(!(await t.camLog()).log.some((e) => e.op === 'ContinuousMove'));
  await ctx.close();
});

// A PTZ viewer's token that its component gives up (here: deviceName written from the browser,
// which revokes the component's tokens, as a camera change does) may still stop the camera it was
// for, through the mounted /ptz/stop route, and nothing else: no picture, no move, no other
// camera. The pad's Stop for the camera it leaves can be queued behind a move the camera is still
// answering, and reaches the gateway after the revocation; it was refused, and the camera moved
// until its own timeout.
test('a PTZ token its viewer gave up still stops its camera through /ptz/stop, and does nothing else', async () => {
  const { page, tokens, ctx } = await open('viewer');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  let tok;
  await t.until(async () => {
    tok = lastToken(tokens);
    return tok && (await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status === 200;
  }, 20000, 'a working token');
  assert.strictEqual(await writeFromBrowser(page, 'deviceName', CAM.noPtz), 'ok');
  await t.until(async () => [401, 403].includes((await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status), 15000, 'the token given up');
  await t.camReset();
  const stop = await t.anon('POST', `${D}/ptz/stop?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } });
  assert.strictEqual(stop.status, 200, `the Stop with the given-up token answered ${stop.status}`);
  await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'Stop'), 10000, 'the Stop at the camera');
  const move = await t.anon('POST', `${D}/ptz/move?device=${CAM.ptz}&pan=0.5&tilt=0&zoom=0`, { headers: { 'X-Camera-Token': tok } });
  assert.ok([401, 403].includes(move.status), `a move with the given-up token answered ${move.status}`);
  const other = await t.anon('POST', `${D}/ptz/stop?device=${CAM.noPtz}`, { headers: { 'X-Camera-Token': tok } });
  assert.ok([401, 403].includes(other.status), `a Stop on another camera answered ${other.status}`);
  assert.ok(!(await t.camLog()).log.some((e) => e.op === 'ContinuousMove'), 'the given-up token moved the camera');
  await ctx.close();
});

// Every token the gateway sent in its replies (they arrive as JSON inside the websocket frame,
// possibly escaped).
const tokensIn = (replies) => replies.flatMap((r) => [...r.matchAll(/token\\?"\s*:\s*\\?"([A-Za-z0-9_-]{40,})/g)].map((m) => m[1]));

test('Camera Grid: a camera named by the browser gets no token: rewriting cameras client-side, one element or the whole list, is refused', async () => {
  // CAM.bad is not on the grid. With a token for it, its snapshot route would answer past the
  // access check (404/500/503 for a camera in error); without one, 401/403.
  for (const [key, value] of [['cameras[1]', CAM.bad], ['cameras', [CAM.ptz, CAM.bad]]]) {
    const { page, tokens, authReplies, ctx } = await open('grid');
    await t.until(async () => (await page.locator('div[data-component="cam.display.camera-grid"] img[style*="block"]').count()) === 2, 90000, 'two cells streaming');
    let tok;
    await t.until(async () => {
      tok = lastToken(tokens);
      return tok && (await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status === 200;
    }, 20000, 'a working grid token');
    const before = authReplies.length;
    assert.strictEqual(await writeFromBrowser(page, key, value, 'cam.display.camera-grid'), 'ok', `writing ${key}`);
    // The gateway answers the write with a refusal of its own (and a token, were it to accept it).
    await t.until(async () => authReplies.slice(before).some((r) => r.includes('changed from the browser')), 30000, `the gateway's refusal after the browser wrote ${key}`);
    await t.until(async () => [401, 403].includes((await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status), 15000, `the old token revoked after writing ${key}`);
    const seen = new Set([...tokens.map((x) => x.token), ...tokensIn(authReplies)]);
    assert.ok(seen.size > 0);
    for (const token of seen) {
      const r = await t.anon('GET', `${D}/snapshot?device=${CAM.bad}`, { headers: { 'X-Camera-Token': token } });
      assert.ok([401, 403].includes(r.status), `after writing ${key}, a token works for the camera the browser named: ${r.status}`);
    }
    await ctx.close();
  }
});

test('the token stops working when the Perspective session signs out', async () => {
  const { page, tokens, ctx } = await open('viewerNoPtzProp');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  // First prove the token works, so the refusal afterwards means something.
  let tok;
  await t.until(async () => {
    tok = lastToken(tokens);
    return tok && (await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status === 200;
  }, 20000, 'a working token');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await t.until(async () => [401, 403].includes((await t.anon('GET', `${D}/snapshot?device=${CAM.ptz}`, { headers: { 'X-Camera-Token': tok } })).status), 30000, 'token refused after sign-out');
  await ctx.close();
});

test('PTZ pad: holding Pan right moves the camera, releasing stops it', async () => {
  const { page, ctx } = await open('viewer');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  const right = page.getByRole('button', { name: 'Pan right' });
  await right.waitFor({ timeout: 30000 });
  await t.camReset();
  await right.hover();
  await page.mouse.down();
  await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'ContinuousMove'), 10000, 'ContinuousMove');
  await page.waitForTimeout(2500); // held: the move repeats so the camera's 5 s timeout never ends it early
  await page.mouse.up();
  await t.until(async () => (await t.camLog()).log.some((e) => e.op === 'Stop'), 10000, 'Stop');
  const log = (await t.camLog()).log;
  assert.ok(log.filter((e) => e.op === 'ContinuousMove').length >= 2, 'the held move was not repeated');
  assert.ok((await t.camLog()).pan > 0, 'the camera did not pan right');
  for (const [name, check] of [['Tilt up', (s) => s.tilt > 0], ['Zoom in', (s) => s.zoom > 0]]) {
    await t.camReset();
    await page.getByRole('button', { name }).hover();
    await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
    await t.until(async () => check(await t.camLog()), 10000, name);
  }
  await ctx.close();
});

// The camera's PTZ commands, in the order it took them.
const ptzOps = async () => (await t.camLog()).log.map((e) => e.op).filter((op) => op === 'ContinuousMove' || op === 'Stop');
// Opens the viewer with its PTZ pad, the camera's log emptied.
async function viewerPad() {
  const opened = await open('viewer');
  await waitOut(opened.page, 'Status', /^streaming$/, 90000);
  const right = opened.page.getByRole('button', { name: 'Pan right' });
  await right.waitFor({ timeout: 30000 });
  await t.camReset();
  return { ...opened, right };
}
// After the hold ended: one Stop at the camera, and no move after it for longer than two repeats.
async function stoppedForGood(why) {
  await t.until(async () => (await ptzOps()).includes('Stop'), 10000, why);
  await t.sleep(4500);
  const ops = await ptzOps();
  assert.strictEqual(ops[ops.length - 1], 'Stop', `a move reached the camera after its Stop: ${ops.join(', ')}`);
  assert.strictEqual(ops.filter((op) => op === 'Stop').length, 1, `one Stop: ${ops.join(', ')}`);
}

// An Enter hold whose keyup goes elsewhere: Tab with Enter still down. The viewer's pad used to
// repeat the move every 2 s for ever (the camera never stopped).
test('PTZ pad: a hold with Enter ends when Tab moves focus off the button: one Stop, no move after it', async () => {
  const { page, ctx, right } = await viewerPad();
  await right.focus();
  await page.keyboard.down('Enter');
  try {
    await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'ContinuousMove');
    await page.keyboard.press('Tab');
    await stoppedForGood('Stop when Tab moved the focus');
  } finally {
    await page.keyboard.up('Enter');
  }
  await ctx.close();
});

// A touch hold the system cancels (a scroll gesture, a system dialog).
test('PTZ pad: a touch hold that is cancelled ends: one Stop, no move after it', async () => {
  const { ctx, right } = await viewerPad();
  await right.dispatchEvent('touchstart');
  await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'ContinuousMove');
  await right.dispatchEvent('touchcancel');
  await stoppedForGood('Stop on touchcancel');
  await ctx.close();
});

// A hold on a slow camera (it answers each move 3 s after it arrives; the fixture's devices have
// the suite's 5 s timeout). Held 6 s, the pad's 2 s repeats would queue; the Stop on release must
// wait for no more than the move the camera is answering, and the camera is left stopped with
// nothing reported failed. The viewer's pad used to send every repeat at once, and the Stop went
// to the back of the queue.
test('PTZ pad: a hold on a slow camera stops promptly on release: the Stop waits only for the move being answered', async () => {
  const { page, ctx, right } = await viewerPad();
  await t.camConfig(t.ENV.camIp, { moveDelay: 3 });
  try {
    await right.hover();
    await page.mouse.down();
    await t.until(async () => (await ptzOps()).includes('ContinuousMove'), 10000, 'ContinuousMove');
    await page.waitForTimeout(6000);
    const released = Date.now();
    await page.mouse.up();
    await t.until(async () => (await ptzOps()).includes('Stop'), 15000, 'Stop after release');
    const late = Date.now() - released;
    assert.ok(late < 4500, `the Stop reached the camera ${late} ms after release: behind more than one move`);
    await t.sleep(4000);
    const log = await t.camLog();
    const ops = log.log.map((e) => e.op).filter((op) => op === 'ContinuousMove' || op === 'Stop');
    assert.strictEqual(ops[ops.length - 1], 'Stop', `a move reached the camera after its Stop: ${ops.join(', ')}`);
    assert.strictEqual(log.moving, false, 'the camera is still moving');
    assert.strictEqual(await page.locator('[data-component="cam.display.camera-viewer"] [role=alert]', { hasText: 'PTZ failed' }).count(), 0, 'a PTZ failure was shown');
  } finally {
    await t.camConfig(t.ENV.camIp, { moveDelay: 0 });
  }
  await ctx.close();
});

test('PTZ pad: a move the camera refuses is shown over the picture, not swallowed', async () => {
  const { page, ctx } = await open('viewer');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  const right = page.getByRole('button', { name: 'Pan right' });
  await right.waitFor({ timeout: 30000 });
  await t.camReset();
  await t.camConfig(t.ENV.camIp, { ptzFault: true });
  try {
    await right.hover();
    await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
    const notice = page.locator('[data-component="cam.display.camera-viewer"] [role=alert]', { hasText: 'PTZ failed' });
    await notice.waitFor({ timeout: 15000 });
    assert.match((await notice.innerText()).trim(), /^PTZ failed \(HTTP 5\d\d\)/);
    // The camera was asked (and refused): the message is about a real attempt.
    assert.ok((await t.camLog()).log.some((e) => e.op === 'ContinuousMove'), 'the move never reached the camera');
    assert.strictEqual(await out(page, 'Status'), 'streaming', 'a PTZ failure must not stop the picture');
  } finally {
    await t.camReset();
  }
  await ctx.close();
});

test('objectFit: the picture is scaled as the property says (cover here, contain by default)', async () => {
  const fit = async (name) => {
    const { page, ctx } = await open(name);
    await waitOut(page, 'Status', /^streaming$/, 90000);
    const img = page.locator('[data-component="cam.display.camera-viewer"] img');
    await t.until(async () => img.evaluate((i) => i.naturalWidth > 0), 30000, 'a frame');
    const v = await img.evaluate((i) => getComputedStyle(i).objectFit);
    await ctx.close();
    return v;
  };
  assert.strictEqual(await fit('objectFit'), 'cover');
  assert.strictEqual(await fit('viewerNoPtzProp'), 'contain');
});

test('PTZ pad is not shown for a camera without PTZ, even with showPtzControls on', async () => {
  const { page, ctx, answered } = await open('noPtzCamera');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  // The viewer marks data-ptz once it knows whether the camera has PTZ.
  await page.locator('div[data-component="cam.display.camera-viewer"][data-ptz="false"]').waitFor({ timeout: 30000 });
  assert.strictEqual(await page.getByRole('button', { name: 'Pan right' }).count(), 0);
  await ctx.close();
});

test('Save snapshot: downloads a JPEG, with the overlay off too', async () => {
  for (const name of ['viewer', 'noOverlay']) {
    const { page, ctx } = await open(name);
    await waitOut(page, 'Status', /^streaming$/, 90000);
    // Click first, so a button something else covers fails as such, not as a missing download.
    const download = page.waitForEvent('download');
    download.catch(() => {}); // awaited below; a failed click must not leave it unhandled
    await page.getByRole('button', { name: 'Save snapshot' }).click({ timeout: 15000 });
    const dl = await download;
    const file = await dl.path();
    const head = fs.readFileSync(file).subarray(0, 3);
    assert.deepStrictEqual([...head], [0xff, 0xd8, 0xff], `${name}: not a JPEG`);
    await ctx.close();
  }
  const { page, ctx } = await open('noSave');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  assert.strictEqual(await page.getByRole('button', { name: 'Save snapshot' }).count(), 0);
  await ctx.close();
});

test('Save snapshot that cannot reach the gateway: the viewer says so, nothing downloads', async () => {
  // How the save fails: the browser's snapshot request is cut at the network (as when the
  // gateway is unreachable), the one failure that leaves the stream playing. A camera that does
  // not answer does not fail a save (the gateway takes the frame from the stream instead), and
  // signing out stops the stream along with the save button.
  const { page, ctx } = await open('viewer');
  await waitOut(page, 'Status', /^streaming$/, 90000);
  // A streaming (not snapshot-polling) viewer fetches a fresh snapshot to save; a snapshot
  // viewer saves the frame it already has, which cannot fail this way.
  assert.notStrictEqual(await out(page, 'Transport'), 'snapshot');
  let downloads = 0;
  page.on('download', () => downloads++);
  let cut = 0;
  await page.route(/\/data\/camera-driver\/snapshot/, (route) => { cut++; return route.abort('connectionrefused'); });
  await page.getByRole('button', { name: 'Save snapshot' }).click({ timeout: 15000 });
  const notice = page.locator('[data-component="cam.display.camera-viewer"] [role=alert]', { hasText: 'Snapshot not saved' });
  await notice.waitFor({ timeout: 15000 });
  assert.match((await notice.innerText()).trim(), /^Snapshot not saved: \S/);
  assert.ok(cut >= 1, 'the save never asked for a snapshot');
  await t.sleep(2000);
  assert.strictEqual(downloads, 0, 'a file was downloaded');
  await ctx.close();
});

test('a camera in error: props.error says why, onError fires, Retry tries again', async () => {
  const { page, ctx } = await open('bad');
  await waitOut(page, 'Status', /^error$/, 90000);
  assert.notStrictEqual(await out(page, 'Error'), '');
  assert.ok(Number(await out(page, 'Errors')) >= 1, 'onError did not fire');
  const before = Number(await out(page, 'Events'));
  await page.getByRole('button', { name: 'Retry' }).click();
  await t.until(async () => Number(await out(page, 'Events')) >= before + 2, 30000, 'Retry to run (loading, then error again)');
  await ctx.close();
});

test('Camera Grid: both cells stream, each cell saves its own snapshot', async () => {
  const { page, ctx } = await open('grid');
  await t.until(async () => (await page.locator('div[data-component="cam.display.camera-grid"] img[style*="block"]').count()) === 2, 90000, 'two cells streaming');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save snapshot' }).first().click()]);
  assert.match(dl.suggestedFilename(), new RegExp(`^${CAM.ptz}_.*\\.jpg$`));
  await ctx.close();
});

test('Camera Grid: columns, rows and gap lay the cells out; showOverlays false hides the names', async () => {
  const cellsOf = async (page) => {
    const grid = page.locator('div[data-component="cam.display.camera-grid"]');
    await t.until(async () => (await grid.locator('img[style*="block"]').count()) === 2, 90000, 'two cells streaming');
    return { grid, boxes: await grid.locator(':scope > div').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })) };
  };
  // Two columns, one row, overlays on (the default): side by side, names shown.
  let { page, ctx } = await open('grid');
  let { grid, boxes } = await cellsOf(page);
  assert.strictEqual(boxes.length, 2);
  assert.ok(Math.abs(boxes[0].y - boxes[1].y) < 1 && boxes[1].x > boxes[0].x + boxes[0].w - 1, `not side by side: ${JSON.stringify(boxes)}`);
  assert.ok((await grid.innerText()).includes(CAM.ptz), 'overlay name missing with showOverlays on');
  await ctx.close();
  // One column, two rows, gap 12, overlays off: stacked 12 px apart, no names.
  ({ page, ctx } = await open('gridStacked'));
  ({ grid, boxes } = await cellsOf(page));
  assert.strictEqual(boxes.length, 2);
  assert.ok(Math.abs(boxes[0].x - boxes[1].x) < 1, `not one column: ${JSON.stringify(boxes)}`);
  assert.ok(Math.abs(boxes[1].y - (boxes[0].y + boxes[0].h) - 12) < 1, `gap is not 12 px: ${JSON.stringify(boxes)}`);
  assert.ok(!(await grid.innerText()).includes(CAM.ptz), 'overlay name shown with showOverlays off');
  await ctx.close();
});

test('a camera component that has left the page stops asking for tokens', async () => {
  const { page, ctx, authRequests } = await open('viewer', { fast: true });
  await waitOut(page, 'Status', /^streaming$/, 90000);
  assert.ok(authRequests.length >= 1, 'no token request seen on the websocket (the check would prove nothing)');
  await page.getByRole('button', { name: 'Leave page' }).click();
  await page.getByText('No camera here').waitFor({ timeout: 30000 });
  const left = Date.now() + 1000; // a request already on its way may still go out
  // Twice the refresh a token schedules at 80 % of its 120 s life (96 s, scaled to 4.8 s).
  await page.waitForTimeout(2 * 96000 * FAST);
  const after = authRequests.filter((ts) => ts > left);
  assert.strictEqual(after.length, 0, `${after.length} token request(s) after the viewer left the page`);
  await ctx.close();
});

test('after a long silence from the gateway the viewer plays again by itself, no reload', async () => {
  const gate = { drop: false, dropped: 0 };
  const { page, ctx } = await open('viewerNoPtzProp', { gate, fast: true });
  await waitOut(page, 'Status', /^streaming$/, 90000);
  const loads = [];
  page.on('load', () => loads.push(Date.now()));
  // 200 s (scaled) without a token reply: past the token's refresh (at most 96 s in) plus the
  // eight quick retries after it, so the steady slow retry is what has to bring it back.
  const outage = 200000 * FAST;
  gate.drop = true;
  const silentFrom = Date.now();
  await waitOut(page, 'Status', /^error$/, outage + 30000);
  await page.waitForTimeout(Math.max(0, outage - (Date.now() - silentFrom)));
  assert.ok(gate.dropped >= 8, `only ${gate.dropped} token replies dropped (the cap was not reached)`);
  gate.drop = false;
  await waitOut(page, 'Status', /^streaming$/, 90000);
  assert.deepStrictEqual(loads, [], 'the page reloaded');
  await ctx.close();
});

test('onError fires once per error episode, not again on each token refresh', async () => {
  const { page, ctx } = await open('bad', { fast: true });
  await waitOut(page, 'Status', /^error$/, 90000);
  // Three token refreshes at the 1/20 pace (one per 4.8 s), each restarting the stream.
  const events = Number(await out(page, 'Events'));
  await page.waitForTimeout(3 * 96000 * FAST + 1000);
  assert.ok(Number(await out(page, 'Events')) > events, 'no restart happened (the check would prove nothing)');
  assert.strictEqual(await out(page, 'Errors'), '1');
  await ctx.close();
});

test('a stream viewer in error starts again by itself when a new token arrives', async () => {
  // A stream viewer (WebRTC here; this headless Chromium has no H.264 for MSE) does not poll,
  // so once in error only a restart brings it back.
  const gate = { drop: false, dropped: 0 };
  const { page, ctx } = await open('viewerStream', { fast: true, gate });
  await waitOut(page, 'Status', /^streaming$/, 90000);
  assert.strictEqual(await out(page, 'Transport'), 'webrtc');
  // Token replies lost: the gateway's next mint (its refresh, 4.8 s at this pace) revokes the
  // token the page holds, and a restart now fails: the viewer is in error.
  gate.drop = true;
  await t.until(async () => gate.dropped >= 1, 30000, 'a token reply to be dropped');
  // Restart the viewer so it needs the (revoked) token: change a property that restarts the
  // stream without changing its transport (snapshotInterval; not a token-scope property), so
  // the viewer stays WebRTC-only and cannot recover by snapshot polling.
  await page.evaluate(() => {
    const el = document.querySelector('[data-component="cam.display.camera-viewer"]');
    let f = el[Object.keys(el).find((x) => x.startsWith('__reactFiber$'))];
    while (f && !(f.memoizedProps && f.memoizedProps.store && f.memoizedProps.store.props)) f = f.return;
    f.memoizedProps.store.props.write('snapshotInterval', 2000);
  });
  await waitOut(page, 'Status', /^error$/, 60000);
  // Replies come back. Nobody presses Retry: the new token must restart the viewer.
  gate.drop = false;
  try {
    await waitOut(page, 'Status', /^streaming$/, 60000);
  } catch (e) {
    throw new Error(`${e.message}; error shown: ${await out(page, 'Error')}`);
  }
  await ctx.close();
});

test('onError fires again when the viewer moves to another failing camera', async () => {
  const { page, ctx } = await open('bad');
  await waitOut(page, 'Status', /^error$/, 90000);
  await t.until(async () => (await out(page, 'Errors')) === '1', 15000, 'the first onError');
  // Bad camera A to bad camera B: a new failure, so a new onError.
  await page.getByRole('button', { name: 'Switch camera' }).click();
  await t.until(async () => (await out(page, 'Errors')) === '2', 60000, 'onError for the second camera');
  await ctx.close();
});
