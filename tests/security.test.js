// Access control on every /data/camera-driver route, on a real gateway: who gets in, who does
// not, and what the module will not do for a caller it should not trust. Runs in the rig.
const test = require('node:test');
const assert = require('node:assert');
const t = require('./lib');

const DEV = 'SecCam';
const D = '/data/camera-driver';
let admin;

// Every route the module mounts, with the method it answers to. The query names a real device
// so a refusal cannot be a 404 in disguise.
const ROUTES = [
  ['GET', `${D}/snapshot?device=${DEV}`],
  ['GET', `${D}/stream?device=${DEV}`],
  ['POST', `${D}/webrtc?device=${DEV}`],
  ['GET', `${D}/devices`],
  ['GET', `${D}/device/${DEV}/status`],
  ['GET', `${D}/device/${DEV}/test`],
  ['GET', `${D}/connection-browser`],
  ['GET', `${D}/health`],
  ['GET', `${D}/diagnostics`],
  ['GET', `${D}/player`],
  ['GET', `${D}/logs/gateway`],
  ['POST', `${D}/ptz/move?device=${DEV}&pan=0.5&tilt=0&zoom=0`],
  ['POST', `${D}/ptz/stop?device=${DEV}`],
  ['GET', `${D}/ptz/status?device=${DEV}`],
  ['GET', `${D}/metrics`],
];
const OPEN = [['GET', `${D}/auth-status`], ['GET', `${D}/mse-player.js`]];

test.before(async () => {
  admin = await t.login();
  await t.createDevice(admin.page, DEV, { rtsp: false });
  await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/device/${DEV}/status`)).json?.status === 'Running', 60000, 'device Running');
});
test.after(async () => {
  await t.deleteDevice(admin.page, DEV).catch(() => {});
  await t.closeBrowser();
});

for (const [method, path] of ROUTES) {
  test(`no session: ${method} ${path.split('?')[0]} is refused`, async () => {
    await t.camReset();
    const r = await t.anon(method, path, method === 'POST' ? { body: 'v=0', headers: { 'Content-Type': 'application/sdp' } } : {});
    assert.ok(r.status === 401 || r.status === 403, `got ${r.status}: ${r.text.slice(0, 200)}`);
    assert.doesNotMatch(r.text, /FakeCam|SN-0001|camuser/, 'camera data in a refused response');
    const log = await t.camLog();
    assert.ok(!log.log.some((e) => /Move|Stop/.test(e.op)), 'the camera was moved by an anonymous caller');
  });
  test(`made-up camera token: ${method} ${path.split('?')[0]} is refused`, async () => {
    const r = await t.anon(method, path, { headers: { 'X-Camera-Token': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } });
    assert.ok(r.status === 401 || r.status === 403, `got ${r.status}`);
  });
}
for (const [method, path] of OPEN) {
  test(`no session: ${method} ${path} answers and says nothing about cameras`, async () => {
    const r = await t.anon(method, path);
    assert.strictEqual(r.status, 200);
    assert.doesNotMatch(r.text, new RegExp(DEV));
  });
}

test('auth-status reflects the caller', async () => {
  assert.strictEqual((await t.anon('GET', `${D}/auth-status`)).json.authenticated, false);
  assert.strictEqual((await t.api(admin.ctx, 'GET', `${D}/auth-status`)).json.authenticated, true);
});

test('log route: administrator gets only this module\'s lines, even with moduleOnly=false', async () => {
  // The gateway asks a session caller for its CSRF token on Write-permission routes, GET included.
  const bare = await t.api(admin.ctx, 'GET', `${D}/logs/gateway`);
  assert.strictEqual(bare.status, 403, 'log route answered a session GET without the CSRF token');
  const r = await t.api(admin.ctx, 'GET', `${D}/logs/gateway?moduleOnly=false&lines=500`, { headers: { 'X-CSRF-Token': await csrf() } });
  assert.strictEqual(r.status, 200, r.text.slice(0, 200));
  assert.ok(r.json.entries.length > 0, 'no log lines at all');
  const foreign = r.json.entries.filter((e) => !String(e.logger).startsWith('com.gaskony.camera'));
  assert.deepStrictEqual(foreign.map((e) => e.logger).slice(0, 5), [], 'other loggers returned');
});

test('CORS: no other origin is let in with credentials, localhost included', async () => {
  for (const origin of ['http://evil.example', 'http://localhost:3000', 'http://127.0.0.1:9999']) {
    const r = await t.api(admin.ctx, 'GET', `${D}/snapshot?device=${DEV}`, { headers: { Origin: origin } });
    assert.strictEqual(r.headers['access-control-allow-origin'], undefined, `ACAO for ${origin}`);
  }
});

test('CSRF: a session-cookie PTZ POST without the CSRF token is refused and the camera does not move', async () => {
  await t.camReset();
  const r = await t.api(admin.ctx, 'POST', `${D}/ptz/move?device=${DEV}&pan=0.5&tilt=0&zoom=0`);
  assert.strictEqual(r.status, 403, r.text.slice(0, 200));
  const cross = await t.api(admin.ctx, 'POST', `${D}/ptz/move?device=${DEV}&pan=0.5&tilt=0&zoom=0`,
    { headers: { Origin: 'http://evil.example', 'X-CSRF-Token': await csrf() } });
  assert.strictEqual(cross.status, 403, 'cross-origin POST with a token');
  const log = await t.camLog();
  assert.ok(!log.log.some((e) => e.op === 'ContinuousMove'), 'camera moved');
});

async function csrf() {
  return (await t.api(admin.ctx, 'GET', '/data/app/session')).json.csrfToken;
}

test('CSRF: with the session token the move reaches the camera, with a 5 s timeout', async () => {
  await t.camReset();
  const r = await t.api(admin.ctx, 'POST', `${D}/ptz/move?device=${DEV}&pan=0.5&tilt=0&zoom=0`, { headers: { 'X-CSRF-Token': await csrf() } });
  assert.strictEqual(r.status, 200, r.text.slice(0, 200));
  const move = (await t.camLog()).log.find((e) => e.op === 'ContinuousMove');
  assert.ok(move, 'no ContinuousMove at the camera');
  assert.ok(move.auth, 'ContinuousMove sent without valid credentials');
  assert.strictEqual(move.timeout, 'PT5S');
  const stop = await t.api(admin.ctx, 'POST', `${D}/ptz/stop?device=${DEV}`, { headers: { 'X-CSRF-Token': await csrf() } });
  assert.strictEqual(stop.status, 200);
  assert.ok((await t.camLog()).log.some((e) => e.op === 'Stop'));
});

test('X-Forwarded-For from an untrusted caller does not dodge the rate limit', async () => {
  // 600 requests a minute per address; a spoofed new address per request used to reset it.
  // Sent from another container (its own address, so this test's 429s stay out of the other
  // tests' way) with the admin's session cookie, each request claiming a different address.
  const cookie = (await admin.ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const out = t.fromLan(`
import urllib.request, urllib.error, concurrent.futures
def get(i):
    req = urllib.request.Request('http://${t.ENV.gatewayIp}:8088${D}/health',
        headers={'Cookie': ${JSON.stringify(cookie)}, 'X-Forwarded-For': '10.%d.%d.2' % (i >> 8, i & 255)})
    try:
        return urllib.request.urlopen(req, timeout=20).status
    except urllib.error.HTTPError as e:
        return e.code
with concurrent.futures.ThreadPoolExecutor(32) as ex:
    codes = list(ex.map(get, range(640)))
print(codes.count(200), codes.count(429))
`).trim().split(' ').map(Number);
  assert.ok(out[0] > 0, 'the session cookie did not work from the other container');
  assert.ok(out[1] > 0, `no request was rate limited (${out[0]} answered): the spoofed header was believed`);
});

test('/devices and the device status never carry credentials', async () => {
  const pass = t.ENV.cam.pass;
  for (const p of [`${D}/devices`, `${D}/device/${DEV}/status`]) {
    const r = await t.api(admin.ctx, 'GET', p);
    assert.strictEqual(r.status, 200);
    assert.ok(!r.text.includes(pass) && !r.text.includes(encodeURIComponent(pass)), `password in ${p}`);
    assert.doesNotMatch(r.text, /:\/\/[^/"]*@/, `userinfo in a URL in ${p}`);
  }
});

test('a device parameter that matches the path is accepted for a session caller', async () => {
  // (The camera-token side of this rule is in perspective.test.js, which has real tokens.)
  const s = await t.api(admin.ctx, 'GET', `${D}/device/${DEV}/status?device=${DEV}`);
  assert.strictEqual(s.status, 200);
});
