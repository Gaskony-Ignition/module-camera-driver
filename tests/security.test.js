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

test('camera.driver.trustedProxies: forwarded addresses are believed from the trusted proxy only', async () => {
  // From the configured proxy, each forwarded client has its own 600-a-minute allowance: 640
  // requests from 640 forwarded addresses are all answered. The same 640 for one forwarded
  // address are limited. (From an untrusted caller the header is ignored: the test above.)
  const cookie = (await admin.ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const burst = (xff) => t.fromProxy(`
import urllib.request, urllib.error, concurrent.futures
def get(i):
    req = urllib.request.Request('http://${t.ENV.gatewayIp}:8088${D}/health',
        headers={'Cookie': ${JSON.stringify(cookie)}, 'X-Forwarded-For': ${xff}})
    try:
        return urllib.request.urlopen(req, timeout=20).status
    except urllib.error.HTTPError as e:
        return e.code
with concurrent.futures.ThreadPoolExecutor(32) as ex:
    codes = list(ex.map(get, range(640)))
print(codes.count(200), codes.count(429))
`).trim().split(' ').map(Number);
  const many = burst("'198.51.%d.%d' % (i >> 8, i & 255)");
  assert.deepStrictEqual(many, [640, 0], `each forwarded client was not counted on its own: ${many[0]} answered, ${many[1]} limited`);
  const one = burst("'203.0.113.9'");
  assert.ok(one[1] > 0, `one forwarded client sending 640 was never limited (${one[0]} answered)`);
});

// The gateway's own configuration API, as an administrator (session cookie and CSRF token).
const R = '/data/api/v1/resources';
async function gw(method, p, body) {
  const r = await t.api(admin.ctx, method, p, { headers: { 'X-CSRF-Token': await csrf(), 'Content-Type': 'application/json' }, data: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(r.status === 200, `${method} ${p}: ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
}
const singleton = async (type) => (await t.api(admin.ctx, 'GET', `${R}/singleton/ignition/${type}`)).json;
const putSingleton = (type, cur, config) => gw('PUT', `${R}/ignition/${type}`, [{ collection: cur.collection, signature: cur.signature, enabled: true, config }]);
// Adds levels to the gateway's Read (and Write) permissions for the length of fn, then puts
// them back.
async function withReadLevels(extra, fn, extraWrite = []) {
  const props = await singleton('security-properties');
  const before = JSON.parse(JSON.stringify(props.config));
  const config = JSON.parse(JSON.stringify(props.config));
  config.readPermissions.securityLevels.push(...extra);
  config.writePermissions.securityLevels.push(...extraWrite);
  await putSingleton('security-properties', props, config);
  try { return await fn(); } finally { await putSingleton('security-properties', await singleton('security-properties'), before); }
}
async function apiToken(name, levels) {
  const g = await gw('POST', '/data/api/v1/api-token/generate', {});
  await gw('POST', `${R}/ignition/api-token`, [{ name, enabled: true, config: { profile: { type: 'basic-token', secureChannelRequired: false, securityLevels: levels, timestamp: Date.now() }, settings: { tokenHash: g.hash } } }]);
  return `${name}:${g.key}`; // the header value Ignition expects: name:key
}

test('Ignition API tokens: Read lets a token view cameras but not read the log or move PTZ; Write gets the log', async () => {
  const levels = await singleton('security-levels');
  const lvBefore = JSON.parse(JSON.stringify(levels.config));
  const lv = JSON.parse(JSON.stringify(levels.config));
  lv.securityLevels.push({ name: 'CameraViewer', description: 'camera driver test', children: [] },
    { name: 'CameraAdmin', description: 'camera driver test', children: [] });
  await putSingleton('security-levels', levels, lv);
  const names = ['camdrv-read', 'camdrv-admin'];
  try {
    const viewer = { name: 'CameraViewer', children: [] };
    const camAdmin = { name: 'CameraAdmin', children: [] };
    // CameraViewer meets Read only; CameraAdmin meets Read and Write. (A token claiming the
    // Administrator role level is refused by the gateway itself, its own API included.)
    await withReadLevels([viewer, camAdmin], async () => {
      const read = await apiToken(names[0], [viewer]);
      const write = await apiToken(names[1], [camAdmin]);
      const as = (tok, method, p) => t.anon(method, p, { headers: { 'X-Ignition-API-Token': tok } });
      await t.until(async () => (await as(read, 'GET', `${D}/devices`)).status === 200, 15000, 'the Read token accepted');
      assert.ok((await as(read, 'GET', `${D}/devices`)).json.devices.some((d) => d.name === DEV) || (await as(read, 'GET', `${D}/devices`)).text.includes(DEV), 'the device list does not show the camera');
      const shot = await t.anon('GET', `${D}/snapshot?device=${DEV}`, { headers: { 'X-Ignition-API-Token': read } });
      assert.strictEqual(shot.status, 200, `snapshot with the Read token: ${shot.status}`);
      assert.strictEqual((await as(read, 'GET', `${D}/logs/gateway`)).status, 403, 'the Read token got the log');
      await t.camReset();
      const mv = await as(read, 'POST', `${D}/ptz/move?device=${DEV}&pan=0.5&tilt=0&zoom=0`);
      assert.ok([401, 403].includes(mv.status), `PTZ with the Read token: ${mv.status}`);
      assert.ok(!(await t.camLog()).log.some((e) => e.op === 'ContinuousMove'), 'the Read token moved the camera');
      const log = await as(write, 'GET', `${D}/logs/gateway`);
      assert.strictEqual(log.status, 200, `the Write token was refused the log: ${log.status}`);
      // A token has no web session: /health names no user for it.
      const health = await as(read, 'GET', `${D}/health`);
      assert.strictEqual(health.status, 200, `/health with the Read token: ${health.status}`);
      assert.strictEqual(health.json.caller, '', `/health named a user for an API token: ${health.json.caller}`);
      // A token nobody issued gets nothing.
      assert.ok([401, 403].includes((await as('camdrv-read:not-the-key', 'GET', `${D}/devices`)).status));
    }, [camAdmin]);
  } finally {
    await t.api(admin.ctx, 'POST', `${R}/delete/ignition/api-token`, { headers: { 'X-CSRF-Token': await csrf(), 'Content-Type': 'application/json' }, data: JSON.stringify(names.map((name) => ({ name }))) });
    await putSingleton('security-levels', await singleton('security-levels'), lvBefore);
  }
});

const SCIM = '/data/api/v1/scim/default/v2';

// The id of the gateway user with this name, or null: for a user whose making was not answered
// as expected (no id in hand) but may have happened.
async function scimUserIdByName(name) {
  const list = await t.api(admin.ctx, 'GET', `${SCIM}/Users?startIndex=1&count=1000`);
  assert.strictEqual(list.status, 200, `SCIM users: ${list.status}`);
  const user = (list.json.Resources || []).find((u) => u.userName === name);
  return user ? user.id : null;
}

// A second gateway user, in the Administrator role (so it has Read), made through the gateway's
// SCIM API for the length of fn, then removed and the role's members put back.
// - Everything after the POST is inside the try: whatever fails (the POST's answer, finding the
//   role, adding the user to it, fn itself), the user is deleted, looked up by name if the POST
//   gave no id, and the role restored if it was read.
// - Each cleanup step runs whatever the one before did (a DELETE that throws does not skip the
//   restore). Its failure is logged, and fails a test that otherwise passed; it never replaces
//   the test's own error.
// Options, for the helper's own tests: role (its name), name (the user's), call (the SCIM request,
// to inject a failure).
async function withSecondUser(fn, { role: roleName = 'Administrator', name = `camdrv-other-${Date.now()}`, call = (method, path, opts) => t.api(admin.ctx, method, path, opts) } = {}) {
  const headers = async () => ({ 'X-CSRF-Token': await csrf(), 'Content-Type': 'application/json' });
  // Hex only between fixed ends: hex has no p, s, w or r, so it cannot spell any form of the word
  // "password", which the gateway's password policy refuses (it refused 1 random base-36 password
  // in a full run).
  const pass = `Cd-${require('node:crypto').randomBytes(12).toString('hex')}-9Q`;
  let id = null;
  let role = null;
  let before = null;
  let passed = false;
  const cleanupErrors = [];
  try {
    const made = await call('POST', `${SCIM}/Users`, { headers: await headers(), data: JSON.stringify({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: name, password: pass }) });
    if (made.json && made.json.id) id = made.json.id;
    assert.strictEqual(made.status, 201, `SCIM user: ${made.status} ${(made.text || '').slice(0, 200)}`);
    const groups = await call('GET', `${SCIM}/Groups`);
    assert.strictEqual(groups.status, 200, `SCIM groups: ${groups.status}`);
    role = (groups.json.Resources || []).find((g) => g.displayName === roleName);
    assert.ok(role, `SCIM: no ${roleName} role`);
    const got = await call('GET', `${SCIM}/Groups/${role.id}`);
    assert.strictEqual(got.status, 200, `SCIM role read: ${got.status}`);
    before = got.json;
    delete before.meta;
    const withUser = { ...before, members: [...(before.members || []), { value: id }] };
    const put = await call('PUT', `${SCIM}/Groups/${role.id}`, { headers: await headers(), data: JSON.stringify(withUser) });
    assert.ok([200, 201, 204].includes(put.status), `SCIM role: ${put.status}`);
    const result = await fn({ name, pass, id });
    passed = true;
    return result;
  } finally {
    // The user first: a user left behind is an Administrator with a password nobody has.
    try {
      if (id === null) id = await scimUserIdByName(name);
      if (id !== null) {
        const del = await call('DELETE', `${SCIM}/Users/${id}`, { headers: { 'X-CSRF-Token': await csrf() } });
        if (![200, 204].includes(del.status)) cleanupErrors.push(`SCIM user ${name} not deleted: ${del.status}`);
      }
    } catch (e) {
      cleanupErrors.push(`SCIM user ${name} not deleted: ${e.message}`);
    }
    if (before) {
      try {
        const restore = await call('PUT', `${SCIM}/Groups/${role.id}`, { headers: await headers(), data: JSON.stringify(before) });
        if (![200, 201, 204].includes(restore.status)) cleanupErrors.push(`SCIM role ${roleName} not restored: ${restore.status}`);
      } catch (e) {
        cleanupErrors.push(`SCIM role ${roleName} not restored: ${e.message}`);
      }
    }
    if (cleanupErrors.length) {
      console.error(cleanupErrors.join('; '));
      if (passed) throw new Error(cleanupErrors.join('; ')); // eslint-disable-line no-unsafe-finally
    }
  }
}

// The members of the Administrator role, sorted.
async function adminRoleMembers() {
  const role = ((await t.api(admin.ctx, 'GET', `${SCIM}/Groups`)).json.Resources || []).find((g) => g.displayName === 'Administrator');
  return ((await t.api(admin.ctx, 'GET', `${SCIM}/Groups/${role.id}`)).json.members || []).map((m) => m.value).sort();
}

test('second-user helper: a setup failure after the user is made (no such role) still deletes the user', async () => {
  const name = `camdrv-other-norole-${Date.now()}`;
  await assert.rejects(withSecondUser(async () => assert.fail('fn ran without its role'), { role: 'camdrv-no-such-role', name }), /no camdrv-no-such-role role/);
  assert.strictEqual(await scimUserIdByName(name), null, 'the user is still there');
});

test('second-user helper: a POST that made the user but did not answer 201 still has the user deleted (found by name)', async () => {
  const name = `camdrv-other-post-${Date.now()}`;
  const call = async (method, path, opts) => {
    const res = await t.api(admin.ctx, method, path, opts);
    // The user is made, but the answer is lost: no 201, no id.
    if (method === 'POST' && path.endsWith('/Users')) return { status: 500, json: null, text: 'injected' };
    return res;
  };
  await assert.rejects(withSecondUser(async () => assert.fail('fn ran after a failed POST'), { name, call }), /SCIM user: 500/);
  assert.strictEqual(await scimUserIdByName(name), null, 'the user is still there');
});

test('second-user helper: a DELETE that throws neither skips the role restore nor hides the test\'s own error', async () => {
  const membersBefore = await adminRoleMembers();
  const name = `camdrv-other-del-${Date.now()}`;
  const call = async (method, path, opts) => {
    if (method === 'DELETE') throw new Error('injected network failure');
    return t.api(admin.ctx, method, path, opts);
  };
  try {
    await assert.rejects(withSecondUser(async () => { throw new Error('the work inside fails'); }, { name, call }), /the work inside fails/);
    assert.deepStrictEqual(await adminRoleMembers(), membersBefore, 'the role was not restored');
  } finally {
    // The injected failure left the user: remove it here.
    const id = await scimUserIdByName(name);
    if (id) await t.api(admin.ctx, 'DELETE', `${SCIM}/Users/${id}`, { headers: { 'X-CSRF-Token': await csrf() } });
  }
});

// The helper itself: a failure inside it still deletes the user and puts the role back.
test('second-user helper: a failure inside it leaves no user behind and the Administrator role as it was', async () => {
  const membersBefore = await adminRoleMembers();
  let made = null;
  await assert.rejects(withSecondUser(async ({ id }) => {
    made = id;
    assert.ok((await adminRoleMembers()).includes(id), 'the user was not added to the role');
    throw new Error('the work inside fails');
  }), /the work inside fails/);
  assert.ok(made, 'no user was made');
  assert.strictEqual((await t.api(admin.ctx, 'GET', `${SCIM}/Users/${made}`)).status, 404, 'the user is still there');
  assert.deepStrictEqual(await adminRoleMembers(), membersBefore);
});

// /health names its caller (the Connection Browser starts its views afresh when the user changes):
// a signed-in user's own identity provider and id, another user's differs, and an API token's is
// empty (the token test above).
test('/health names its caller: each signed-in user by their own id, two users differently', async () => {
  const mine = (await t.api(admin.ctx, 'GET', `${D}/health`)).json.caller;
  assert.match(mine, /^[^:]*:.+$/, `the administrator's caller: ${JSON.stringify(mine)}`);
  await withSecondUser(async ({ name, pass, id }) => {
    const other = await t.login(name, pass);
    try {
      const theirs = (await t.api(other.ctx, 'GET', `${D}/health`)).json.caller;
      assert.ok(theirs.endsWith(`:${id}`), `the second user's caller ${JSON.stringify(theirs)} is not their id ${id}`);
      assert.notStrictEqual(theirs, mine, 'two users got the same caller');
    } finally {
      await other.ctx.close();
    }
  });
});

// End to end: the Connection Browser open as one user; another user's session becomes the
// browser's (as signing in in another tab does), with no sign-out between. The open page starts
// its views afresh at its next health check, with nothing of the first user's: the layout is a new
// one, and Live View's event log is gone.
test('Connection Browser: another user signing in in the same browser gets fresh views, none of the first user\'s', async () => {
  const first = await t.login();
  try {
    const page = first.page;
    await page.goto(`${t.GW}${D}/connection-browser`, { waitUntil: 'domcontentloaded' });
    await page.locator('nav').getByRole('button', { name: 'Diagnostics', exact: true }).click();
    await page.getByRole('log', { name: 'Gateway log entries' }).waitFor({ timeout: 30000 });
    await page.evaluate(() => {
      document.querySelector('.app-outer-layout').__firstUsersViews = true;
      localStorage.setItem('camera-driver-grid-events', JSON.stringify([{ time: '00:00', camera: 'SecCam', message: 'Stream started' }]));
    });
    await withSecondUser(async ({ name, pass }) => {
      // The second user signs in elsewhere, and their session cookie becomes this browser's (as
      // signing in in another tab of it does), with no sign-out in between.
      const other = await t.login(name, pass);
      await first.ctx.addCookies(await other.ctx.cookies());
      await other.ctx.close();
      await page.bringToFront();
      await t.until(() => page.evaluate(() => {
        const l = document.querySelector('.app-outer-layout');
        return !!l && !l.__firstUsersViews;
      }), 20000, 'the views started afresh for the second user');
      assert.strictEqual(await page.evaluate(() => localStorage.getItem('camera-driver-grid-events')), null, 'the first user\'s Live View event log is still there');
    });
  } finally {
    await first.ctx.close();
  }
});

test('security zone: a zone given Read lets its address view cameras without signing in, not read the log', async () => {
  const zone = 'CamDrvZone';
  await gw('POST', `${R}/ignition/security-zone`, [{ name: zone, enabled: true, config: { ipAddresses: [t.ENV.proxyIp], hostNames: [], gatewayNames: [], isSecure: false, directConnection: false, scopeClient: true, scopeDesigner: true, scopeGateway: true } }]);
  try {
    await withReadLevels([{ name: 'SecurityZones', children: [{ name: zone, children: [] }] }], async () => {
      const from = (addr, p) => (addr === 'zone' ? t.fromProxy : t.fromLan)(`
import urllib.request, urllib.error
try:
    print(urllib.request.urlopen('http://${t.ENV.gatewayIp}:8088${p}', timeout=20).status)
except urllib.error.HTTPError as e:
    print(e.code)
`).trim();
      await t.until(async () => from('zone', `${D}/devices`) === '200', 20000, 'the zone given Read');
      assert.strictEqual(from('zone', `${D}/logs/gateway`), '403', 'the zone got the log (Write)');
      assert.match(from('lan', `${D}/devices`), /^40[13]$/, 'an address outside the zone was let in');
    });
  } finally {
    await t.api(admin.ctx, 'POST', `${R}/delete/ignition/security-zone`, { headers: { 'X-CSRF-Token': await csrf(), 'Content-Type': 'application/json' }, data: JSON.stringify([{ name: zone }]) });
  }
});

test('GET /ptz/status reports the camera\'s position and movement', async () => {
  await t.camReset();
  const status = async () => (await t.api(admin.ctx, 'GET', `${D}/ptz/status?device=${DEV}`)).json;
  await t.until(async () => (await status())?.pan === 0, 15000, 'pan 0 after the reset');
  const mv = await t.api(admin.ctx, 'POST', `${D}/ptz/move?device=${DEV}&pan=0.5&tilt=0.25&zoom=0`, { headers: { 'X-CSRF-Token': await csrf() } });
  assert.strictEqual(mv.status, 200);
  // The fake camera adds each move's speed to its position and reports MOVING until Stop.
  await t.until(async () => { const s = await status(); return s.pan === 0.5 && s.tilt === 0.25 && /MOVING/i.test(String(s.moveStatus)); }, 15000, 'pan 0.5, tilt 0.25, moving');
  await t.api(admin.ctx, 'POST', `${D}/ptz/stop?device=${DEV}`, { headers: { 'X-CSRF-Token': await csrf() } });
  await t.until(async () => /IDLE/i.test(String((await status()).moveStatus)), 15000, 'idle after Stop');
});

test('GET /connection-browser and /player serve their pages to a signed-in user', async () => {
  for (const [p, marker] of [[`${D}/connection-browser`, /<html|<!doctype/i], [`${D}/player?device=${DEV}`, /<html|<!doctype/i]]) {
    const r = await t.api(admin.ctx, 'GET', p);
    assert.strictEqual(r.status, 200, `${p}: ${r.status}`);
    assert.match(r.headers['content-type'] || '', /text\/html/);
    assert.match(r.text, marker);
  }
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
