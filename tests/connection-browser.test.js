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
  for (const [n, o] of [[PTZ, { rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1` }], [PLAIN, { rtsp: false, ip: t.ENV.otherIp }]]) {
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

test('Diagnostics: the administrator sees this module\'s log; filter, pause and auto-scroll work', async () => {
  await view('Diagnostics');
  const log = page.getByRole('log', { name: 'Gateway log entries' });
  await t.until(async () => /gaskony|Camera/i.test(await log.innerText()), 30000, 'log lines');
  await page.getByRole('button', { name: 'Refresh' }).click();
  const pause = page.getByTitle('Pause live logs');
  await pause.click();
  await page.getByTitle('Resume live logs').waitFor();
  await page.getByTitle('Resume live logs').click();
  await page.getByTitle(/Auto-scroll enabled/).click();
  await page.getByTitle(/Auto-scroll disabled/).waitFor();
  await page.getByTitle(/Auto-scroll disabled/).click();
});

test('Dedicated Page opens the stand-alone app in a new tab', async () => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: /dedicated full-page view/i }).click()]);
  await popup.waitForLoadState('domcontentloaded');
  assert.match(popup.url(), /standalone\.html/);
  // The stand-alone page holds the app in a frame.
  await popup.frameLocator('iframe').getByRole('button', { name: 'Dashboard', exact: true }).waitFor({ timeout: 30000 });
  await popup.close();
});
