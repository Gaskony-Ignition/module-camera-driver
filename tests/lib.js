// Shared pieces of the real-gateway suite: the fake camera, the gateway login, the device form
// driven in the gateway's own config UI, and a small check runner. See docs/TESTING.md.
const { spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const TOOL = '/Home-Claude/ignition-claude-toolkit/plugins/ignition/skills/';
const { chromium } = require(process.env.PLAYWRIGHT_DIR || TOOL + 'verify-view/tool/node_modules/playwright');
const { gatewayLogin } = require(TOOL + 'scan/tool/open-login.js');

const GW = process.env.GW_URL;
const GW_PASS = process.env.GW_PASS;
const FAKE_PORT = parseInt(process.env.FAKE_PORT || '8001', 10);
const RTSP_PORT = parseInt(process.env.RTSP_PORT || '8556', 10);
const CAM_USER = 'camuser';
// The fake camera accepts any credentials; the suite checks they were sent, not what they are.
const CAM_PASS = process.env.CAM_PASS || 'fake-' + Math.random().toString(36).slice(2, 10);

const results = [];
async function check(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`FAIL  ${name}\n      ${String(e.message).split('\n').join('\n      ')}`);
  }
}
function ok(cond, msg) { if (!cond) throw new Error(msg); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000, what = 'condition') {
  const end = Date.now() + ms; let last;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? ': ' + last.message : ''}`);
    await sleep(500);
  }
}
function summary() {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
  return bad.length ? 1 : 0;
}

// ---- fake camera ----------------------------------------------------------------------------
// The fake camera runs as a stock python container beside the gateway on the rig host (the rig
// containers cannot reach this machine). The gateway uses the container's bridge address
// (the container's address); the suite reads the camera's log through the published port (FAKE_CTRL).
const RIG_DOCKER = process.env.RIG_DOCKER_HOST || 'ssh://win-host';
const FAKE_CTRL = process.env.FAKE_CTRL;            // e.g. http://10.60.9.250:18401
const FAKE_NAME = process.env.FAKE_NAME || 'camdrv-suite-fake';
const dk = (...a) => {
  const r = spawnSync('docker', a, { env: { ...process.env, DOCKER_HOST: RIG_DOCKER }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`docker ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let FAKE_IP;
async function startFake() {
  const jpeg = path.join(os.tmpdir(), 'camdrv-suite.jpg');
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360', '-frames:v', '1', jpeg]);
  ok(r.status === 0, 'ffmpeg could not make the test JPEG');
  spawnSync('docker', ['rm', '-f', FAKE_NAME], { env: { ...process.env, DOCKER_HOST: RIG_DOCKER } });
  const port = new URL(FAKE_CTRL).port;
  dk('create', '--name', FAKE_NAME, '-p', `${port}:${FAKE_PORT}`, 'python:3.15.3-alpine', 'python3', '-I', '/fake_camera.py', String(FAKE_PORT), '/cam.jpg');
  dk('cp', path.join(__dirname, 'fake_camera.py'), `${FAKE_NAME}:/fake_camera.py`);
  dk('cp', jpeg, `${FAKE_NAME}:/cam.jpg`);
  dk('start', FAKE_NAME);
  FAKE_IP = dk('inspect', FAKE_NAME, '--format', '{{.NetworkSettings.Networks.bridge.IPAddress}}');
  await until(async () => (await fetch(`${FAKE_CTRL}/_log`)).ok, 20000, 'fake camera');
}
function stopFake() { try { dk('rm', '-f', FAKE_NAME); } catch (e) { /* already gone */ } }
const fakeLog = async () => (await fetch(`${FAKE_CTRL}/_log`)).json();
const fakeReset = () => fetch(`${FAKE_CTRL}/_reset`, { method: 'POST' });

// ---- gateway session --------------------------------------------------------------------------
let browser, ctx, page;
async function login() {
  browser = await chromium.launch();
  ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  page = await ctx.newPage();
  await gatewayLogin(page, GW, 'admin', GW_PASS);
  return { browser, ctx, page };
}
// GET/POST with the browser's gateway session cookie, as a signed-in user would.
async function api(method, p, opts = {}) {
  const r = await ctx.request.fetch(GW + p, { method, failOnStatusCode: false, ...opts });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: r.status(), text, json, headers: r.headers() };
}
// The same request with no session at all.
async function anon(method, p, opts = {}) {
  const r = await fetch(GW + p, { method, ...opts });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status: r.status, text, json, headers: Object.fromEntries(r.headers) };
}

// ---- the device form (Connections > Devices) ---------------------------------------------------
const DEFAULTS = { enabled: true, ip: '', port: FAKE_PORT, user: CAM_USER, pass: CAM_PASS, timeout: 5,
  rtsp: false, snapshot: true, mjpeg: false, onvif: true, rtspUrl: '', snapshotUrl: '', mjpegUrl: '', https: false, poll: 2 };

async function setCheckbox(pg, id, on) {
  const box = pg.locator('#' + id).first();
  if ((await box.isChecked()) !== on) await box.click();
}
async function fillText(pg, id, v) { const f = pg.locator('#' + id); await f.fill(''); if (v !== '' && v != null) await f.fill(String(v)); }

async function fillForm(pg, o) {
  await setCheckbox(pg, 'enabled-input', o.enabled);
  await fillText(pg, 'ip-address-input', o.ip);
  await fillText(pg, 'port-input', o.port);
  await fillText(pg, 'username-input', o.user);
  if (o.pass) {
    await pg.getByRole('radio', { name: 'Embedded' }).check();
    await pg.locator('input[type=password]').first().fill(o.pass);
  }
  await fillText(pg, 'timeout-input', o.timeout);
  await setCheckbox(pg, 'enable-rtsp-input', o.rtsp);
  await setCheckbox(pg, 'enable-snapshot-input', o.snapshot);
  await setCheckbox(pg, 'enable-mjpeg-input', o.mjpeg);
  await setCheckbox(pg, 'enable-onvif-input', o.onvif);
  await fillText(pg, 'rtsp-url-input', o.rtspUrl);
  await fillText(pg, 'snapshot-url-input', o.snapshotUrl);
  await fillText(pg, 'mjpeg-url-input', o.mjpegUrl);
  await setCheckbox(pg, 'use-https-input', o.https);
  await fillText(pg, 'poll-interval-input', o.poll);
}

async function openDevices(pg) {
  await pg.goto(GW + '/app/connections/devices', { waitUntil: 'domcontentloaded' });
  await pg.getByText('Create Device Connection').first().waitFor({ timeout: 60000 });
}

// Creates a Camera device by filling the form and pressing Create Device Connection.
async function createDevice(pg, name, over = {}) {
  const o = { ...DEFAULTS, ip: FAKE_IP, ...over };
  await openDevices(pg);
  await pg.getByText('Create Device Connection').first().click();
  await pg.locator('input[type=radio][value="com.gaskony.camera.Camera"]').check();
  await pg.getByRole('button', { name: /next/i }).click();
  await pg.locator('#name-input').fill(name);
  await fillForm(pg, o);
  await pg.getByRole('button', { name: 'Create Device Connection' }).last().click();
  await pg.locator('#name-input').waitFor({ state: 'detached', timeout: 30000 });
}

async function deleteDevice(pg, name) {
  await openDevices(pg);
  const row = pg.locator(`[data-row-id="${name}"]`).first();
  if (!(await row.count())) return;
  await row.locator('input[type=checkbox]').check();
  await pg.getByRole('button', { name: /delete/i }).first().click();
  await pg.getByRole('dialog').getByRole('button', { name: /delete|confirm|yes/i }).click();
  await pg.locator(`[data-row-id="${name}"]`).first().waitFor({ state: 'detached', timeout: 30000 });
}

async function devices() { return (await api('GET', '/data/camera-driver/devices')).json; }
async function deviceStatus(name) { return (await api('GET', `/data/camera-driver/device/${encodeURIComponent(name)}/status`)); }

module.exports = { GW, GW_PASS, FAKE_PORT, RTSP_PORT, CAM_USER, CAM_PASS, check, ok, sleep, until, summary, results,
  startFake, stopFake, fakeLog, fakeReset, login, api, anon, createDevice, deleteDevice, openDevices, fillForm, DEFAULTS,
  devices, deviceStatus, setCheckbox, fillText, get page() { return page; }, get ctx() { return ctx; },
  close: async () => { stopFake(); if (browser) await browser.close(); } };
