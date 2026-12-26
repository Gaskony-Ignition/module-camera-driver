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
// The same from the one address the gateway trusts as a reverse proxy (and the test zone covers).
const fromProxy = (py) => docker('run', '--rm', '--network', ENV.network, '--ip', ENV.proxyIp, ENV.pyImage, 'python3', '-I', '-c', py);

// ---- browser and session ---------------------------------------------------------------------
let browser;
async function getBrowser() { if (!browser) browser = await chromium.launch(); return browser; }
async function closeBrowser() { if (browser) await browser.close(); browser = null; }

// Logs in to the gateway web UI as the given user and returns { ctx, page }: in a new browser
// context, or in the one given (a new page of it, so its other pages share the new session).
async function login(user = 'admin', pass = ENV.adminPassword, inCtx = null) {
  const b = await getBrowser();
  const ctx = inCtx || await b.newContext({ viewport: VIEWPORT });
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
    await pg.locator('#password-plain-text-input').fill(o.pass);
  }
  await fillText(pg, 'timeout-input', o.timeout);
  await setCheckbox(pg, 'enable-rtsp-input', o.rtsp);
  await setCheckbox(pg, 'enable-snapshot-input', o.snapshot);
  await setCheckbox(pg, 'enable-mjpeg-input', o.mjpeg);
  await setCheckbox(pg, 'enable-onvif-input', o.onvif);
  await fillText(pg, 'rtsp-url-input', o.rtspUrl);
  await fillText(pg, 'snapshot-url-input', o.snapshotUrl);
  await fillText(pg, 'mjpeg-url-input', o.mjpegUrl);
  if (o.tls) await chooseTls(pg, o.tls);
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

// Opens a device's editor from its row's "more" menu, changes the given fields, saves.
async function editDevice(pg, name, over) {
  const row = await deviceRow(pg, name);
  await row.waitFor({ timeout: 30000 });
  await clickRowMenuItem(pg, row, 'Edit');
  await pg.locator('#ip-address-input').waitFor({ timeout: 30000 });
  const ids = { ip: 'ip-address-input', port: 'port-input', user: 'username-input', timeout: 'timeout-input',
    rtspUrl: 'rtsp-url-input', snapshotUrl: 'snapshot-url-input', mjpegUrl: 'mjpeg-url-input', poll: 'poll-interval-input' };
  const boxes = { enabled: 'enabled-input', rtsp: 'enable-rtsp-input', snapshot: 'enable-snapshot-input', mjpeg: 'enable-mjpeg-input',
    onvif: 'enable-onvif-input', https: 'use-https-input' };
  for (const [k, v] of Object.entries(over)) {
    if (ids[k]) await fillText(pg, ids[k], v);
    else if (boxes[k]) await setCheckbox(pg, boxes[k], v);
    else if (k === 'pass') {
      await pg.getByRole('radio', { name: 'Embedded' }).check();
      // A saved password is locked until "Update Password?" is ticked.
      const update = pg.locator('label[data-label="Update Password?"] input[type=checkbox]');
      if (await update.count() && !(await update.isChecked())) await update.click();
      await pg.locator('#password-plain-text-input').fill(v);
    }
    else if (k === 'tls') await chooseTls(pg, v);
  }
  await pg.getByRole('button', { name: 'Save Changes' }).click();
  await pg.locator('#ip-address-input').waitFor({ state: 'detached', timeout: 30000 });
}

// The SSL/TLS Validation Mode select: 'Strict' or 'Insecure'.
// A device's row in the gateway's device list. The list shows 20 rows a page, so it is filtered
// to the name first (its own search box): a row on another page is not "missing".
//
// The search is done by the gateway (a list request with ?search=) about half a second after
// typing, and the grid then re-renders its rows. The row was already there in the unfiltered
// list, so returning at once let a caller click a row node that was about to be replaced (its
// menu then never opened, or closed). Return only once the filtered answer is what the grid
// shows: its rows are exactly the names the gateway sent back for this search.
async function deviceRow(pg, name) {
  await openDevices(pg);
  const filtered = pg.waitForResponse((r) => r.url().includes('/data/api/v1/resources/list/com.inductiveautomation.opcua/device')
    && new URL(r.url()).searchParams.get('search') === name && r.request().method() === 'GET', { timeout: 30000 });
  await pg.locator('#device-connection-data-grid-global-search').fill(name);
  const res = await filtered;
  if (res.status() !== 200) throw new Error(`device search for ${name}: HTTP ${res.status()}`);
  const body = await res.json();
  const names = (body.items || []).map((i) => i.name).sort();
  await pg.waitForFunction((want) => {
    const shown = [...document.querySelectorAll('div.ia-data-grid-row[data-row-id]')].map((r) => r.dataset.rowId).filter(Boolean).sort();
    return JSON.stringify(shown) === JSON.stringify(want);
  }, names, { timeout: 30000 });
  return pg.locator(`div.ia-data-grid-row[data-row-id="${name}"]`);
}
// Whether the gateway has a device of that name, from its own configuration API.
async function deviceExists(pg, name) {
  const r = await pg.context().request.get(GW + '/data/api/v1/resources/names/com.inductiveautomation.opcua/device', { failOnStatusCode: false });
  if (r.status() !== 200) throw new Error(`device names: HTTP ${r.status()}`);
  return (await r.json()).items.some((i) => i.name === name);
}

async function chooseTls(pg, mode) {
  await pg.locator('#ssl-validation-mode-input').click();
  await pg.getByRole('option', { name: new RegExp('^' + mode) }).click();
}

// Opens a device row's "more" menu and clicks one of its items. MUI opens the menu with a Grow
// transition (about 0.3 s, longer on a loaded machine): the paper fades in from opacity 0 and
// scales up from 75%, so every item slides down as it opens (Delete moves ~130 px). Playwright
// calls an opacity-0 element visible, and a click forced at the box measured during the
// transition lands on whatever is there by the time it is dispatched: another item or the
// backdrop, so the confirm dialog never opened. Wait until the transition is over (no running
// animations, fully opaque, no transform), then click the item normally.
async function clickRowMenuItem(pg, row, label) {
  await row.locator('button[aria-label=show-more-button]').click();
  await pg.locator('[role=menu]').waitFor({ state: 'attached' });
  await pg.waitForFunction(() => {
    const paper = document.querySelector('[role=menu]')?.closest('.MuiPaper-root');
    if (!paper) return false;
    const cs = getComputedStyle(paper);
    return paper.getAnimations().length === 0 && cs.opacity === '1' && (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)');
  }, null, { timeout: 30000 });
  await pg.locator(`[role=menu] li[data-label="${label}"]`).click();
}

// What the SSL/TLS Validation Mode select shows when a saved device's editor opens.
async function shownTls(pg, name) {
  const row = await deviceRow(pg, name);
  await row.waitFor({ timeout: 30000 });
  await clickRowMenuItem(pg, row, 'Edit');
  const shown = (await pg.locator('#ssl-validation-mode-input').innerText()).trim();
  await pg.getByRole('button', { name: 'Cancel' }).last().click();
  return shown;
}

// The Status column of the gateway's own device list, as a person sees it.
async function listedStatus(pg, name) {
  const cell = (await deviceRow(pg, name)).locator('.dg-column-status');
  await cell.waitFor({ timeout: 30000 });
  return (await cell.innerText()).trim();
}

// Deletes a device through its row's "more" menu, then confirms.
async function deleteDevice(pg, name) {
  // Not there (a clean rig): nothing to delete. There: its row must be found and deleted; a
  // row on another page of the list used to be taken for "not there" and silently kept.
  if (!(await deviceExists(pg, name))) return;
  const row = await deviceRow(pg, name);
  await row.waitFor({ timeout: 30000 });
  await clickRowMenuItem(pg, row, 'Delete');
  await pg.locator('.MuiModal-root').getByRole('button', { name: 'Delete', exact: true }).click();
  await row.waitFor({ state: 'detached', timeout: 30000 });
  if (await deviceExists(pg, name)) throw new Error(`${name} is still configured after Delete`);
}

// ---- fake camera --------------------------------------------------------------------------------
const camUrl = (ip = ENV.camIp) => `http://${ip}`;
const camLog = async (ip) => (await fetch(camUrl(ip) + '/_log')).json();
const camReset = (ip) => fetch(camUrl(ip) + '/_reset', { method: 'POST' });
const camConfig = (ip, cfg) => fetch(camUrl(ip) + '/_config', { method: 'POST', body: JSON.stringify(cfg) });

module.exports = {
  ENV, GW, VIEWPORT, sleep, until, docker, inGateway, fromLan, fromProxy, getBrowser, closeBrowser, login, api, anon,
  DEFAULTS, fillForm, setCheckbox, fillText, openDevices, deviceRow, deviceExists, createDevice, editDevice, deleteDevice, chooseTls, listedStatus, shownTls,
  camUrl, camLog, camReset, camConfig,
};
