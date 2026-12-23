// Shared pieces of the real-gateway suite: environment from tests/run.js, the gateway login,
// the device form driven in the gateway's own config UI, HTTP helpers with and without a session,
// and the fake camera's control endpoints. See docs/TESTING.md.
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');

const ENV = JSON.parse(process.env.CAMDRV_ENV || '{}');
if (!ENV.url) throw new Error('CAMDRV_ENV not set: run the suite with `node tests/run.js`');
const GW = ENV.url;
const VIEWPORT = { width: 1366, height: 640 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 30000, what = 'condition') {
  const end = Date.now() + ms; let last;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? ': ' + last.message : ''}`);
    await sleep(500);
  }
}

function docker(...a) {
  const r = spawnSync('docker', a, { encoding: 'utf8', timeout: 120000 });
  if (r.status !== 0) throw new Error(`docker ${a[0]} failed: ${r.stderr}`);
  return r.stdout;
}
// Runs a shell snippet inside the gateway container.
const inGateway = (script) => docker('exec', ENV.container, 'bash', '-c', script);
// Runs Python inside a throwaway container on the rig network: a host elsewhere on the LAN.
const fromLan = (py) => docker('run', '--rm', '--network', ENV.network, ENV.pyImage, 'python3', '-I', '-c', py);

// ---- browser and session ---------------------------------------------------------------------
let browser;
async function getBrowser() { if (!browser) browser = await chromium.launch(); return browser; }
async function closeBrowser() { if (browser) await browser.close(); browser = null; }

// Logs in to the gateway web UI as the given user and returns { ctx, page }.
async function login(user = 'admin', pass = ENV.adminPassword) {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: VIEWPORT });
  const page = await ctx.newPage();
  await page.goto(GW + '/app/home', { waitUntil: 'domcontentloaded' });
  await page.getByText('Log In').first().click();
  await page.locator('input[name=username]').fill(user);
  await page.keyboard.press('Enter');
  await page.locator('input[name=password]').fill(pass);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/app\//, { timeout: 30000 });
  return { ctx, page };
}

function wrap(status, text, headers) {
  let json; try { json = JSON.parse(text); } catch (e) { json = null; }
  return { status, text, json, headers };
}
// A request carrying the browser context's gateway session cookie.
async function api(ctx, method, p, opts = {}) {
  const r = await ctx.request.fetch(GW + p, { method, failOnStatusCode: false, maxRedirects: 0, ...opts });
  return wrap(r.status(), await r.text(), r.headers());
}
// The same request with no session at all.
async function anon(method, p, opts = {}) {
  const r = await fetch(GW + p, { method, redirect: 'manual', ...opts });
  return wrap(r.status, await r.text(), Object.fromEntries(r.headers));
}

// ---- the device form (Connections > Devices) ---------------------------------------------------
const DEFAULTS = {
  enabled: true, ip: ENV.camIp, port: 80, user: ENV.cam && ENV.cam.user, pass: ENV.cam && ENV.cam.pass, timeout: 5,
  rtsp: false, snapshot: true, mjpeg: false, onvif: true, rtspUrl: '', snapshotUrl: '', mjpegUrl: '', https: false, poll: 2,
};
async function setCheckbox(pg, id, on) {
  const box = pg.locator('#' + id).first();
  if ((await box.isChecked()) !== on) await box.click();
}
async function fillText(pg, id, v) { const f = pg.locator('#' + id); await f.fill(v === '' || v == null ? '' : String(v)); }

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
  if (o.tlsValidation) await pg.getByRole('combobox', { name: /TLS/i }).selectOption?.(o.tlsValidation).catch(() => {});
  await setCheckbox(pg, 'use-https-input', o.https);
  await fillText(pg, 'poll-interval-input', o.poll);
}

async function openDevices(pg) {
  await pg.goto(GW + '/app/connections/devices', { waitUntil: 'domcontentloaded' });
  await pg.getByText('Create Device Connection').first().waitFor({ timeout: 60000 });
}

// Creates a Camera device by filling the form and pressing Create Device Connection.
async function createDevice(pg, name, over = {}) {
  const o = { ...DEFAULTS, ...over };
  await openDevices(pg);
  await pg.getByText('Create Device Connection').first().click();
  await pg.locator('input[type=radio][value="com.gaskony.camera.Camera"]').check();
  await pg.getByRole('button', { name: /next/i }).click();
  await pg.locator('#name-input').fill(name);
  await fillForm(pg, o);
  await pg.getByRole('button', { name: 'Create Device Connection' }).last().click();
  await pg.locator('#name-input').waitFor({ state: 'detached', timeout: 30000 });
}

async function editDevice(pg, name, over) {
  await pg.goto(GW + `/app/connections/devices/${encodeURIComponent(name)}`, { waitUntil: 'domcontentloaded' });
  await pg.locator('#ip-address-input').waitFor({ timeout: 60000 });
  for (const [k, v] of Object.entries(over)) {
    const ids = { ip: 'ip-address-input', port: 'port-input', user: 'username-input', timeout: 'timeout-input',
      rtspUrl: 'rtsp-url-input', snapshotUrl: 'snapshot-url-input', mjpegUrl: 'mjpeg-url-input', poll: 'poll-interval-input' };
    const boxes = { enabled: 'enabled-input', rtsp: 'enable-rtsp-input', snapshot: 'enable-snapshot-input', mjpeg: 'enable-mjpeg-input',
      onvif: 'enable-onvif-input', https: 'use-https-input' };
    if (ids[k]) await fillText(pg, ids[k], v);
    else if (boxes[k]) await setCheckbox(pg, boxes[k], v);
    else if (k === 'pass') { await pg.getByRole('radio', { name: 'Embedded' }).check(); await pg.locator('input[type=password]').first().fill(v); }
  }
  await pg.getByRole('button', { name: /^save/i }).last().click();
  await until(async () => !(await pg.getByRole('button', { name: /^save/i }).last().isEnabled()), 30000, 'save to finish');
}

// Deletes a device through its row's "more" menu, then confirms.
async function deleteDevice(pg, name) {
  await openDevices(pg);
  const row = pg.locator(`div.ia-data-grid-row[data-row-id="${name}"]`);
  await sleep(1500); // the grid fills in after the page's own fetch
  if (!(await row.count())) return;
  await row.locator('button[aria-label=show-more-button]').click();
  await pg.locator('[role=menu] li[data-label=Delete] .menu-item-copy').click();
  await pg.locator('.MuiModal-root').getByRole('button', { name: 'Delete', exact: true }).click();
  await row.waitFor({ state: 'detached', timeout: 30000 });
}

// ---- fake camera --------------------------------------------------------------------------------
const camUrl = (ip = ENV.camIp) => `http://${ip}`;
const camLog = async (ip) => (await fetch(camUrl(ip) + '/_log')).json();
const camReset = (ip) => fetch(camUrl(ip) + '/_reset', { method: 'POST' });
const camConfig = (ip, cfg) => fetch(camUrl(ip) + '/_config', { method: 'POST', body: JSON.stringify(cfg) });

module.exports = {
  ENV, GW, VIEWPORT, sleep, until, docker, inGateway, fromLan, getBrowser, closeBrowser, login, api, anon,
  DEFAULTS, fillForm, setCheckbox, fillText, openDevices, createDevice, editDevice, deleteDevice,
  camUrl, camLog, camReset, camConfig,
};
