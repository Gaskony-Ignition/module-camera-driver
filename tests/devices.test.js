// The Camera device as a person sets it up in the gateway's own config UI, against the simulated
// cameras: what status it shows, the test-connection action, credential handling, TLS. Runs in
// the rig (tests/run.js).
const test = require('node:test');
const assert = require('node:assert');
const t = require('./lib');

const D = '/data/camera-driver';
let admin;
const made = [];
async function create(name, over) {
  made.push(name);
  await t.deleteDevice(admin.page, name); // left over from an interrupted run on a reused rig
  await t.createDevice(admin.page, name, over);
}
const status = async (name) => (await t.api(admin.ctx, 'GET', `${D}/device/${name}/status`)).json;
const settled = (name, ms = 90000) => t.until(async () => {
  const s = await status(name);
  return s && !/^(Initializing|Connecting|Discovering|Building)/.test(s.status) ? s : null;
}, ms, `${name} to finish starting`);

test.before(async () => { admin = await t.login(); });
test.after(async () => {
  for (const n of made) await t.deleteDevice(admin.page, n).catch(() => {});
  await t.closeBrowser();
});

test('Device form: the type list offers Camera only (the pre-3.0 alias is gone) and names the ONVIF port', async () => {
  const p = admin.page;
  await t.openDevices(p);
  await p.getByText('Create Device Connection').first().click();
  const types = await p.locator('input[type=radio]').evaluateAll((els) => els.map((e) => e.value));
  assert.ok(types.includes('com.gaskony.camera.Camera'));
  assert.ok(!types.includes('com.onvif.driver.Camera'), 'legacy alias still offered');
  await p.locator('input[type=radio][value="com.gaskony.camera.Camera"]').check();
  await p.getByRole('button', { name: /next/i }).click();
  await assert.doesNotReject(p.locator('label', { hasText: /^ONVIF Port$/ }).waitFor({ timeout: 15000 }));
});

test('right address and password: Running, in the gateway device list too', async () => {
  await create('GoodCam', { rtsp: false });
  const s = await settled('GoodCam');
  assert.strictEqual(s.status, 'Running');
  assert.strictEqual(s.onvifAvailable, true);
  assert.strictEqual(s.hasPTZ, true);
  assert.match(await t.listedStatus(admin.page, 'GoodCam'), /Running/i);
});

test('wrong password: Error with the reason, in the device list too', async () => {
  await create('BadPassCam', { rtsp: false, pass: 'not-the-password' });
  const s = await settled('BadPassCam');
  assert.match(s.status, /^Error: .*rejected the user name or password/, s.status);
  assert.match(await t.listedStatus(admin.page, 'BadPassCam'), /rejected the user name or password/i);
  // A camera in error does not hand out pictures.
  const snap = await t.api(admin.ctx, 'GET', `${D}/snapshot?device=BadPassCam`);
  assert.notStrictEqual(snap.status, 200);
});

test('wrong address: Error saying nothing answered', async () => {
  const net = t.ENV.gatewayIp.split('.').slice(0, 3).join('.');
  await create('BadIpCam', { rtsp: false, ip: `${net}.250`, timeout: 2 });
  const s = await settled('BadIpCam', 120000);
  assert.match(s.status, /^Error: .*(no answer|no route|refused)/i, s.status);
});

test('editing a device to the right password brings it to Running', async () => {
  await t.editDevice(admin.page, 'BadPassCam', { pass: t.ENV.cam.pass });
  const s = await t.until(async () => { const x = await status('BadPassCam'); return x && x.status === 'Running' ? x : null; }, 90000, 'Running after edit');
  assert.strictEqual(s.status, 'Running');
});

test('Test connection route: per-method results with reasons', async () => {
  const good = await t.api(admin.ctx, 'GET', `${D}/device/GoodCam/test`);
  assert.strictEqual(good.status, 200, good.text);
  const by = Object.fromEntries(good.json.results.map((r) => [r.method, r]));
  assert.strictEqual(by.ONVIF.ok, true, JSON.stringify(by));
  assert.strictEqual(by.Snapshot.ok, true, JSON.stringify(by));
  await create('MjpegWrong', { rtsp: false, onvif: false, snapshot: false, mjpeg: true, mjpegUrl: `http://${t.ENV.camIp}/mjpeg`, pass: 'nope' });
  await settled('MjpegWrong');
  const bad = await t.api(admin.ctx, 'GET', `${D}/device/MjpegWrong/test`);
  const m = bad.json.results.find((r) => r.method === 'MJPEG');
  assert.strictEqual(m.ok, false);
  assert.match(m.detail, /rejected the user name or password/);
});

test('a password with @ : / # works for RTSP (encoded into the URL go2rtc gets)', async () => {
  assert.match(t.ENV.cam.pass, /[@:/#]/);
  await create('RtspCam', { onvif: false, snapshot: false, rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1` });
  const r = await t.until(async () => {
    const x = await t.api(admin.ctx, 'GET', `${D}/snapshot?device=RtspCam`);
    return x.status === 200 ? x : null;
  }, 90000, 'a frame from the RTSP camera');
  assert.match(r.headers['content-type'], /image\/jpeg/);
  const test1 = await t.api(admin.ctx, 'GET', `${D}/device/RtspCam/test`);
  assert.strictEqual(test1.json.results.find((x) => x.method === 'RTSP').ok, true, test1.text);
});

test('MJPEG is never guessed: no URL entered, no MJPEG requests to the camera', async () => {
  // The camera on the other address: no earlier test's device points at it, and every device
  // rechecks its own camera every 30 s, so any request it sees here is this device's.
  await t.camReset(t.ENV.otherIp);
  await create('NoGuessCam', { ip: t.ENV.otherIp, onvif: false, snapshot: false, rtsp: false, mjpeg: true, mjpegUrl: '' });
  await settled('NoGuessCam');
  const gets = (await t.camLog(t.ENV.otherIp)).log.filter((e) => e.op === 'GET').map((e) => e.path);
  assert.deepStrictEqual(gets, [], `the camera was probed: ${gets.join(', ')}`);
  const dev = (await t.api(admin.ctx, 'GET', `${D}/devices`)).json.devices.find((d) => d.name === 'NoGuessCam');
  assert.ok(!dev.mjpegUrl, 'an MJPEG URL appeared');
});

test('credentials go only to the camera\'s own host, not to a host the camera points at', async () => {
  await t.camReset(); await t.camReset(t.ENV.otherIp);
  await t.camConfig(t.ENV.camIp, { snapshotHost: t.ENV.otherIp });
  try {
    await create('RedirectCam', { rtsp: false });
    await settled('RedirectCam');
    await t.api(admin.ctx, 'GET', `${D}/snapshot?device=RedirectCam`);
    const other = (await t.camLog(t.ENV.otherIp)).log.filter((e) => e.op === 'GET');
    assert.ok(other.length > 0, 'the gateway never asked the other host (the test proves nothing)');
    assert.ok(other.every((e) => e.scheme === ''), `credentials sent to the other host: ${JSON.stringify(other)}`);
  } finally {
    await t.camConfig(t.ENV.camIp, { snapshotHost: null });
  }
});

test('one TLS setting for every client: Strict refuses the self-signed camera, Insecure accepts it', async () => {
  const https = { rtsp: false, https: true, port: 443, snapshotUrl: `https://${t.ENV.camIp}/snapshot.jpg` };
  await create('TlsCam', { ...https, tls: 'Strict' });
  // Each choice saves and reads back as chosen (Insecure is checked after the edit below).
  assert.match(await t.shownTls(admin.page, 'TlsCam'), /^Strict/);
  const strict = (await t.api(admin.ctx, 'GET', `${D}/device/TlsCam/test`)).json.results;
  for (const m of ['ONVIF', 'Snapshot']) {
    const r = strict.find((x) => x.method === m);
    assert.strictEqual(r.ok, false, `${m} accepted a self-signed certificate under Strict`);
    assert.match(r.detail, /TLS|certificate|PKIX/i, r.detail);
  }
  await t.editDevice(admin.page, 'TlsCam', { tls: 'Insecure' });
  // The editor shows the saved choice (it used to show "Select" for every saved device).
  assert.match(await t.shownTls(admin.page, 'TlsCam'), /^Insecure/);
  const insecure = await t.until(async () => {
    const r = (await t.api(admin.ctx, 'GET', `${D}/device/TlsCam/test`)).json;
    return r && r.results.every((x) => x.ok) ? r.results : null;
  }, 60000, 'Insecure to accept the certificate');
  assert.deepStrictEqual(insecure.map((x) => x.method).sort(), ['ONVIF', 'Snapshot']);
});

// go2rtc's stream names, read through its API on the gateway host with the module's own
// credentials (from go2rtc.yaml). Only the names leave the container: the stream sources carry
// camera credentials and are never printed.
function go2rtcStreams() {
  const out = t.inGateway(String.raw`f=/usr/local/bin/ignition/data/camera-driver/go2rtc/go2rtc.yaml
u=$(sed -n 's/^ *username: *//p' $f | head -1 | tr -d '"'); p=$(sed -n 's/^ *password: *//p' $f | head -1 | tr -d '"')
a=$(printf '%s:%s' "$u" "$p" | base64 -w0)
exec 3<>/dev/tcp/127.0.0.1/1984 && printf 'GET /api/streams HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Basic %s\r\n\r\n' "$a" >&3 && cat <&3 | sed '1,/^\r$/d' | tr -d '\n' | grep -o '"[^"]*":{' | sed 's/":{$//; s/^"//' | sort -u`);
  return out.split('\n').filter(Boolean);
}

test('Enabled off: the device stops serving and its go2rtc stream is removed; on again brings both back; Delete removes it', async () => {
  await create('EnCam', { rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1` });
  await t.until(async () => (await status('EnCam'))?.status === 'Running', 90000, 'EnCam Running');
  await t.until(async () => go2rtcStreams().includes('EnCam'), 30000, 'the go2rtc stream for EnCam');
  assert.strictEqual((await t.api(admin.ctx, 'GET', `${D}/snapshot?device=EnCam`)).status, 200);
  await t.editDevice(admin.page, 'EnCam', { enabled: false });
  await t.until(async () => !go2rtcStreams().includes('EnCam'), 30000, 'the go2rtc stream removed');
  await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/snapshot?device=EnCam`)).status !== 200, 30000, 'snapshots to stop');
  assert.ok(!(await t.api(admin.ctx, 'GET', `${D}/devices`)).text.includes('"EnCam"'), 'a disabled device is still offered in /devices');
  await t.editDevice(admin.page, 'EnCam', { enabled: true });
  await t.until(async () => (await status('EnCam'))?.status === 'Running', 90000, 'EnCam Running again');
  await t.until(async () => go2rtcStreams().includes('EnCam'), 30000, 'the go2rtc stream back');
  // Deleting the device removes its stream too (the stream's source URL holds the credentials).
  await t.deleteDevice(admin.page, 'EnCam');
  await t.until(async () => !go2rtcStreams().includes('EnCam'), 30000, 'the go2rtc stream removed with the device');
});

test('Connection Timeout bounds how long a check waits for a camera that does not answer', async () => {
  // A paused container keeps its address but answers nothing, so every connection attempt waits
  // for the timeout. (An unrouted address fails at once here: Docker answers "unreachable".)
  const timed = async (secs) => {
    if (secs !== 2) await t.editDevice(admin.page, 'SlowCam', { timeout: secs });
    const t0 = Date.now();
    const r = (await t.api(admin.ctx, 'GET', `${D}/device/SlowCam/test`, { timeout: 120000 })).json;
    const ms = Date.now() - t0;
    assert.ok(r.results.every((x) => !x.ok), JSON.stringify(r.results));
    return ms;
  };
  await create('SlowCam', { ip: t.ENV.otherIp, rtsp: false, timeout: 2 });
  await t.until(async () => (await status('SlowCam'))?.status === 'Running', 90000, 'SlowCam Running');
  t.docker('pause', 'camdrv-other');
  let short; let long;
  try {
    short = await timed(2);
    long = await timed(8);
  } finally {
    t.docker('unpause', 'camdrv-other');
  }
  assert.ok(short >= 2000, `with a 2 s timeout the check gave up after ${short} ms (it did not wait at all)`);
  assert.ok(long >= 8000, `with an 8 s timeout the check gave up after ${long} ms`);
  // A check can take more than one attempt (4 s for 2 s here), but none waits past the setting.
  assert.ok(short < 7000, `with a 2 s timeout the check took ${short} ms (8 s took ${long} ms)`);
  await t.until(async () => (await status('SlowCam'))?.status === 'Running', 90000, 'SlowCam Running again');
});

test('a camera that stops answering after it started shows Error with the reason, and Running when back', async () => {
  // The camera on the other address, so the cameras the other tests use carry on.
  await create('GoneCam', { ip: t.ENV.otherIp, rtsp: false, timeout: 2 });
  await t.until(async () => (await status('GoneCam'))?.status === 'Running', 90000, 'GoneCam Running');
  t.docker('pause', 'camdrv-other');
  try {
    // Rechecked every 30 s whatever the status (it used to be only while in error).
    const s = await t.until(async () => { const x = await status('GoneCam'); return /^Error/.test(x?.status || '') ? x : null; }, 75000, 'Error after the camera went away');
    assert.match(s.status, /no answer|timed out|timeout|connect/i, s.status);
  } finally {
    t.docker('unpause', 'camdrv-other');
  }
  await t.until(async () => (await status('GoneCam'))?.status === 'Running', 75000, 'Running when the camera is back');
});

test('a refused password is not retried until the device is saved (cameras lock accounts)', async () => {
  // The camera on the other address, whose log only this device's logins reach.
  await create('LockCam', { ip: t.ENV.otherIp, rtsp: false, pass: 'not-the-password' });
  const s = await t.until(async () => { const x = await status('LockCam'); return /not checked again until the device is saved/.test(x?.status || '') ? x : null; }, 90000, 'the status to say it will not retry');
  assert.match(s.status, /^Error: .*rejected the user name or password/);
  await t.camReset(t.ENV.otherIp);
  await t.sleep(70000); // two recheck periods
  // Logins only (ONVIF SOAP calls with a wrong password); the snapshot GETs another test's device
  // sends this camera without credentials are not logins.
  const refused = (await t.camLog(t.ENV.otherIp)).log.filter((e) => e.op !== 'GET' && e.auth === false);
  assert.strictEqual(refused.length, 0, `${refused.length} refused logins after the first check: ${[...new Set(refused.map((e) => e.op))].join(', ')}`);
  // Saving the device (the right password) checks again.
  await t.editDevice(admin.page, 'LockCam', { pass: t.ENV.cam.pass });
  await t.until(async () => (await status('LockCam'))?.status === 'Running', 90000, 'Running after the password is fixed');
});

test('one method refused, one working: Running says so, and a camera that goes silent still shows Error', async () => {
  // ONVIF with the right password works; the snapshot URL answers 401 to that user, as on a
  // camera whose web account is not its ONVIF account. The refused method is not retried, but
  // the device goes on checking ONVIF every 30 s (GAS-478 review 7, item 1).
  await create('PartCam', { ip: t.ENV.otherIp, rtsp: false, snapshotUrl: `http://${t.ENV.otherIp}/refused.jpg`, timeout: 2 });
  const s = await t.until(async () => { const x = await status('PartCam'); return /^Running/.test(x?.status || '') ? x : null; }, 90000, 'PartCam Running');
  await t.camReset(t.ENV.otherIp);
  t.docker('pause', 'camdrv-other');
  try {
    const e = await t.until(async () => { const x = await status('PartCam'); return /^Error/.test(x?.status || '') ? x : null; }, 75000, 'PartCam Error after the camera went silent');
    assert.match(e.status, /ONVIF: no answer/, e.status);
    assert.match(e.status, /Snapshot not checked again until the device is saved$/, e.status);
  } finally {
    t.docker('unpause', 'camdrv-other');
  }
  await t.until(async () => /^Running, but: /.test((await status('PartCam'))?.status || ''), 75000, 'PartCam Running again');
  // Checked after the pause, so the pause is what fails when the checks have stopped.
  assert.match(s.status, /^Running, but: Snapshot: .*rejected the user name or password.*; Snapshot not checked again until the device is saved$/, s.status);
  // The refused snapshot URL was not asked again while ONVIF was being checked.
  const again = (await t.camLog(t.ENV.otherIp)).log.filter((x) => x.path === '/refused.jpg');
  assert.strictEqual(again.length, 0, `${again.length} requests to the refused snapshot URL after the first check`);
});

test('a 403 is reported as a 403, not as a wrong password', async () => {
  await create('DenyCam', { ip: t.ENV.otherIp, rtsp: false, snapshotUrl: `http://${t.ENV.otherIp}/forbidden.jpg` });
  const s = await t.until(async () => { const x = await status('DenyCam'); return /^Running/.test(x?.status || '') ? x : null; }, 90000, 'DenyCam Running');
  assert.match(s.status, /^Running, but: Snapshot: the camera refused \(HTTP 403\) at .*forbidden\.jpg; Snapshot not checked again until the device is saved$/, s.status);
  assert.doesNotMatch(s.status, /user name or password/, s.status);
});

test('a dozen cameras that do not answer: a new device still starts promptly', async () => {
  // Every running device rechecks its camera every 30 s. A camera that does not answer keeps a
  // recheck waiting for its Connection Timeout on each method: three methods at 10 s each is
  // 30 s per recheck, so a dozen of them would keep a shared pool of 4 threads busy all the
  // time, and a device being added would queue behind them.
  const dozen = Array.from({ length: 12 }, (_, i) => `QuietCam${String(i + 1).padStart(2, '0')}`);
  t.docker('pause', 'camdrv-other');
  try {
    for (const n of dozen) {
      await create(n, { ip: t.ENV.otherIp, rtsp: false, snapshot: true, snapshotUrl: `http://${t.ENV.otherIp}/snapshot.jpg`,
        mjpeg: true, mjpegUrl: `http://${t.ENV.otherIp}/mjpeg`, timeout: 10 });
    }
    // All twelve past their own start-up (probing a silent camera takes a while), so only their
    // rechecks remain.
    await t.until(async () => {
      for (const n of dozen) if (!/^Error/.test((await status(n))?.status || '')) return false;
      return true;
    }, 300000, 'all twelve in Error');
    await t.sleep(35000); // a full recheck period under way
    const t0 = Date.now();
    await create('PromptCam', { rtsp: false });
    await t.until(async () => (await status('PromptCam'))?.status === 'Running', 60000, 'PromptCam Running');
    const ms = Date.now() - t0;
    console.log(`PromptCam started in ${ms} ms`);
    assert.ok(ms < 15000, `a new device took ${ms} ms to start beside a dozen silent cameras`);
  } finally {
    t.docker('unpause', 'camdrv-other');
  }
});

// go2rtc.yaml as go2rtc keeps it (it writes the streams added through its API there): whether a
// stream name appears. Only a count leaves the container; the file holds camera passwords.
const yamlMentions = (name) => Number(t.inGateway(`grep -c -- ${JSON.stringify(name)} /usr/local/bin/ignition/data/camera-driver/go2rtc/go2rtc.yaml || true`).trim() || '0');

// A device whose start-up is still probing a camera that does not answer: ONVIF on and an RTSP
// URL Override, so the stream would be added once the probe gives up.
async function stillDiscovering(name) {
  await create(name, { rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1`, onvif: true, snapshot: false, timeout: 5 });
  const s = (await status(name))?.status || '';
  assert.match(s, /^(Discovering|Connecting|Initializing)/, `${name} was not still starting (${s}): the test would prove nothing`);
}
// After the probe has given up (the camera answers again), the stream must never appear.
async function neverAdded(name) {
  for (let i = 0; i < 15; i++) {
    assert.ok(!go2rtcStreams().includes(name), `go2rtc holds a stream for ${name}, which no longer runs`);
    await t.sleep(2000);
  }
  assert.strictEqual(yamlMentions(name), 0, `go2rtc.yaml still names ${name}`);
}

test('deleted while still starting: no go2rtc stream (with its password) is left behind', async () => {
  t.docker('pause', 'camdrv-cam');
  try {
    await stillDiscovering('RaceCam');
    await t.deviceRow(admin.page, 'RaceCam'); // the list open and filtered, so Delete is quick
    assert.match((await status('RaceCam'))?.status || '', /^(Discovering|Connecting|Initializing)/, 'RaceCam finished starting before the delete');
    await t.deleteDevice(admin.page, 'RaceCam');
  } finally {
    t.docker('unpause', 'camdrv-cam');
  }
  await neverAdded('RaceCam');
});

test('disabled while still starting, then deleted: no go2rtc stream is left behind', async () => {
  t.docker('pause', 'camdrv-cam');
  try {
    await stillDiscovering('RaceCam2');
    assert.match((await status('RaceCam2'))?.status || '', /^(Discovering|Connecting|Initializing)/, 'RaceCam2 finished starting before the edit');
    await t.editDevice(admin.page, 'RaceCam2', { enabled: false });
  } finally {
    t.docker('unpause', 'camdrv-cam');
  }
  await neverAdded('RaceCam2');
  await t.deleteDevice(admin.page, 'RaceCam2');
  await neverAdded('RaceCam2');
});

test('a go2rtc stream no running camera owns is removed when a camera starts', async () => {
  // As one left behind by an earlier version, or by a camera deleted while disabled.
  const put = t.inGateway(String.raw`f=/usr/local/bin/ignition/data/camera-driver/go2rtc/go2rtc.yaml
u=$(sed -n 's/^ *username: *//p' $f | head -1 | tr -d '"'); p=$(sed -n 's/^ *password: *//p' $f | head -1 | tr -d '"')
a=$(printf '%s:%s' "$u" "$p" | base64 -w0)
exec 3<>/dev/tcp/127.0.0.1/1984 && printf 'PUT /api/streams?name=OrphanCam&src=rtsp://127.0.0.1:1/x HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Basic %s\r\n\r\n' "$a" >&3 && head -1 <&3`);
  assert.match(put, / 200 /, 'go2rtc did not take the test stream');
  assert.ok(go2rtcStreams().includes('OrphanCam'));
  await create('ReconcileCam', { rtsp: false });
  await t.until(async () => !go2rtcStreams().includes('OrphanCam'), 30000, 'the orphan stream removed');
});

test('a device saved by 3.x under com.onvif.driver.Camera: the gateway lists it as UNKNOWN and does not run it; Camera devices run', async () => {
  // tests/rig.js put LegacyCam on disk as an upgraded gateway has it (see CHANGELOG upgrade note).
  const res = await t.api(admin.ctx, 'GET', '/data/api/v1/resources/find/com.inductiveautomation.opcua/device/LegacyCam');
  assert.strictEqual(res.status, 200, 'the 3.x device is gone from the configuration');
  assert.strictEqual(res.json.name, 'LegacyCam');
  // The module does not run it: no status, not in its device list.
  assert.strictEqual((await t.api(admin.ctx, 'GET', `${D}/device/LegacyCam/status`)).status, 404);
  assert.ok(!(await t.api(admin.ctx, 'GET', `${D}/devices`)).text.includes('LegacyCam'));
  // The gateway still lists it, so the administrator can see what to recreate.
  const row = await t.deviceRow(admin.page, 'LegacyCam');
  await row.waitFor({ timeout: 30000 });
  // Ignition shows a device whose type no module provides as UNKNOWN.
  assert.match((await row.innerText()).replace(/\s+/g, ' '), /UNKNOWN/);
  // ...and a Camera device beside it runs.
  await create('NewCam', { rtsp: false });
  await t.until(async () => (await status('NewCam'))?.status === 'Running', 90000, 'NewCam Running');
});
