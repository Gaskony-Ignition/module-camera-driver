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
  await t.camReset();
  await create('NoGuessCam', { onvif: false, snapshot: false, rtsp: false, mjpeg: true, mjpegUrl: '' });
  await settled('NoGuessCam');
  const gets = (await t.camLog()).log.filter((e) => e.op === 'GET').map((e) => e.path);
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
