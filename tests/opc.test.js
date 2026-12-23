// The camera's OPC UA nodes, read and written through the gateway's own OPC UA server (as an
// OPC client or the Designer's OPC browser would), against the simulated cameras.
// The server listens on 127.0.0.1 inside the gateway container, so the client (opc-client.js,
// node-opcua) runs in a node container sharing the gateway's network. It signs in with the
// OPC UA server's factory user of a fresh gateway; its certificate is trusted the way an
// administrator would: the first attempt is rejected, the certificate is moved to trusted.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const t = require('./lib');
const { AS_CALLER } = require('./rig');

const D = '/data/camera-driver';
const NODE_IMAGE = 'node:22.24.0-alpine'; // pinned 23/12/2026 from Docker Hub
const PKI = '/usr/local/bin/ignition/data/config/local/com.inductiveautomation.opcua/server/security/pki';
const OPC_USER = { user: 'opcuauser', pass: 'password' }; // Ignition's factory OPC UA user, throwaway gateway only
const CAM = 'OpcCam';
const URLCAM = 'OpcUrlCam';
let admin;

// The client's certificate store: a temporary directory kept for the whole suite (the server
// trusts one certificate), written by the container as the calling user and removed at the end.
const pkiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'camdrv-opc-pki-'));

function opc(query) {
  const out = t.docker('run', '--rm', ...AS_CALLER, '--network', `container:${t.ENV.container}`, '-e', `E=${JSON.stringify(OPC_USER)}`,
    '-e', `Q=${JSON.stringify(query)}`, '-e', 'PKI_DIR=/pki', '-v', `${pkiDir}:/pki`, '-v', `${__dirname}:/t:ro`,
    NODE_IMAGE, 'node', '/t/opc-client.js');
  const line = out.trim().split('\n').filter((l) => l.startsWith('{')).pop();
  const r = JSON.parse(line);
  if (r.error) throw new Error(r.error);
  return r;
}
const dev = (name, ...rest) => ['Devices', `[${name}]`, ...rest];
const read = (...paths) => Object.fromEntries(opc({ read: paths }).read.map((r) => [r.path.split('/').slice(2).join('/'), r]));

test.before(async () => {
  admin = await t.login();
  for (const [n, o] of [[CAM, { rtsp: false }],
    [URLCAM, { onvif: false, snapshot: false, rtsp: true,
      // An override that carries credentials itself: the tag must not show them.
      rtspUrl: `rtsp://${t.ENV.cam.user}:${encodeURIComponent(t.ENV.cam.pass)}@${t.ENV.rtspIp}:8554/cam1` }]]) {
    await t.deleteDevice(admin.page, n);
    await t.createDevice(admin.page, n, o);
  }
  await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/device/${CAM}/status`)).json?.status === 'Running', 90000, `${CAM} Running`);
  // Trust the client certificate as an administrator would.
  try { opc({ browse: [['Devices']] }); } catch (e) { /* rejected the first time: expected */ }
  t.docker('exec', '-u', '0', t.ENV.container, 'sh', '-c',
    `mv ${PKI}/rejected/certs/*.der ${PKI}/trusted/certs/ 2>/dev/null; chown ignition:ignition ${PKI}/trusted/certs/*`);
  await t.until(async () => { opc({ browse: [['Devices']] }); return true; }, 30000, 'the OPC UA server to accept the client');
});
test.after(async () => {
  for (const n of [CAM, URLCAM]) await t.deleteDevice(admin.page, n).catch(() => {});
  await t.closeBrowser();
  fs.rmSync(pkiDir, { recursive: true, force: true });
});

test('OPC UA read: DeviceInfo holds what the camera reported', () => {
  const r = read(...['Manufacturer', 'Model', 'FirmwareVersion', 'SerialNumber', 'HardwareId'].map((k) => dev(CAM, 'DeviceInfo', k)));
  assert.deepStrictEqual(Object.values(r).map((x) => x.value), ['FakeCam', 'FC-1', '9.8.7', 'SN-0001', 'HW-42']);
});

test('OPC UA read: Status and Services', () => {
  const st = read(dev(CAM, 'Status', 'ConnectionStatus'), dev(CAM, 'Status', 'IPAddress'));
  assert.strictEqual(st['Status/ConnectionStatus'].value, 'Connected');
  assert.strictEqual(st['Status/IPAddress'].value, t.ENV.camIp);
  const services = opc({ browse: [dev(CAM, 'Services')] }).browse[0].names;
  assert.ok(services.length >= 3, `services: ${services.join(', ')}`);
});

test('OPC UA read: MediaProfiles carry the stream details, and URIs carry no credentials', () => {
  const profiles = opc({ browse: [dev(CAM, 'MediaProfiles')] }).browse[0].names;
  assert.ok(profiles.length >= 1, 'no media profile');
  const p = profiles[0];
  const r = read(dev(CAM, 'MediaProfiles', p, 'Encoding'), dev(CAM, 'MediaProfiles', p, 'Width'), dev(CAM, 'MediaProfiles', p, 'StreamUri'));
  assert.strictEqual(r[`MediaProfiles/${p}/Encoding`].value, 'H264');
  assert.strictEqual(Number(r[`MediaProfiles/${p}/Width`].value), 640);
  assert.match(r[`MediaProfiles/${p}/StreamUri`].value, /^rtsp:\/\/[^@]*$/);
});

test('OPC UA write: PTZ SetPan, SetTilt and SetZoom move the camera', async () => {
  await t.camReset();
  const w = opc({ write: [{ path: dev(CAM, 'PTZ', 'SetPan'), value: 0.25 }, { path: dev(CAM, 'PTZ', 'SetTilt'), value: -0.5 },
    { path: dev(CAM, 'PTZ', 'SetZoom'), value: 0.75 }] }).write;
  assert.ok(w.every((x) => x.status === 'Good'), JSON.stringify(w));
  const s = await t.until(async () => { const l = await t.camLog(); return Math.abs(l.zoom - 0.75) < 1e-6 ? l : null; }, 15000, 'the camera to move');
  assert.ok(Math.abs(s.pan - 0.25) < 1e-6 && Math.abs(s.tilt + 0.5) < 1e-6, JSON.stringify({ pan: s.pan, tilt: s.tilt }));
  // ...and the poller brings the new position back into the PTZ nodes.
  await t.until(async () => Math.abs(Number(read(dev(CAM, 'PTZ', 'Pan'))['PTZ/Pan'].value) - 0.25) < 1e-6, 30000, 'PTZ/Pan to follow');
});

test('OPC UA read: StreamInfo of a URL-only camera, with credentials removed from the URL', () => {
  const r = read(dev(URLCAM, 'StreamInfo', 'RtspUrl'));
  assert.match(r['StreamInfo/RtspUrl'].value, new RegExp(`^rtsp://${t.ENV.rtspIp.replace(/\./g, '\\.')}:8554/cam1$`));
});

test('Poll Interval: the device polls the camera at the interval set (Status/LastUpdate)', async () => {
  // Status/LastUpdate is stamped by each poll; its successive values are the poll interval.
  const interval = async (secs) => {
    await t.editDevice(admin.page, CAM, { poll: secs });
    await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/device/${CAM}/status`)).json?.status === 'Running', 90000, `${CAM} Running`);
    const sample = await t.until(async () => {
      try { return opc({ sample: { path: dev(CAM, 'Status', 'LastUpdate'), ms: secs * 4000, every: 200 } }).sample; } catch (e) { return null; }
    }, 60000, 'Status/LastUpdate sampled');
    const stamps = [...new Set(sample)].filter((v) => v > 0);
    const gaps = stamps.slice(1).map((v, i) => v - stamps[i]).slice(1); // the first gap may straddle the restart
    assert.ok(gaps.length >= 2, `too few polls seen at ${secs} s: ${stamps.length} stamps`);
    return gaps;
  };
  try {
    for (const secs of [1, 3]) {
      const gaps = await interval(secs);
      assert.ok(gaps.every((g) => Math.abs(g - secs * 1000) < 300), `polls at ${secs} s came ${gaps.join(', ')} ms apart`);
    }
  } finally {
    await t.editDevice(admin.page, CAM, { poll: 2 });
  }
});


test('OPC UA read: Status/ConnectionStatus turns Error when the camera stops answering, Connected when back', async () => {
  const conn = () => { try { return read(dev(CAM, 'Status', 'ConnectionStatus'))['Status/ConnectionStatus'].value; } catch (e) { return null; } };
  await t.until(async () => conn() === 'Connected', 60000, 'Connected to start with');
  t.docker('pause', 'camdrv-cam');
  try {
    // The device rechecks the camera every 30 s.
    await t.until(async () => conn() === 'Error', 90000, 'Status/ConnectionStatus Error');
    assert.match((await t.api(admin.ctx, 'GET', `${D}/device/${CAM}/status`)).json.status, /^Error/);
  } finally {
    t.docker('unpause', 'camdrv-cam');
  }
  await t.until(async () => conn() === 'Connected', 90000, 'Status/ConnectionStatus Connected again');
});
