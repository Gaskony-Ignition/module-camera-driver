// Recaptures the three web screenshots in docs/images on a kept test rig: four synthetic
// camera devices on the rig's MediaMTX test patterns, a 1366x640 window (the workspace laptop size) at 2x.
//
//   KEEP_RIG=1 node tests/run.js listeners        # any suite: leaves the rig up
//   node scripts/capture-readme-screenshots.js     # writes docs/images/*.png
//
// The devices it creates are removed again; the Designer picture needs a real Designer.
const fs = require('fs'); const path = require('path'); const os = require('os');
process.env.CAMDRV_ENV = fs.readFileSync(path.join(os.tmpdir(), 'camdrv-rig.json'), 'utf8');
const t = require(path.join(__dirname, '..', 'tests', 'lib'));
const OUT = process.argv[2] || path.join(__dirname, '..', 'docs', 'images');
const D = '/data/camera-driver';
const CAMS = [['DemoLoadingDock', 'cam1'], ['DemoYardCam', 'cam2'], ['DemoGateCam', 'cam1'], ['DemoProcessLine', 'cam2']];
const HOME = '/usr/local/bin/ignition';

// Records when and how a picture was captured in a PNG text chunk (just before IEND). It also
// makes each capture a change git can see: a page that looks the same would otherwise be the
// same bytes, and the README gate dates pictures by their last change.
function stamp(file) {
  const zlib = require('zlib');
  const png = fs.readFileSync(file);
  const at = png.length - 12; // the IEND chunk
  const now = new Date();
  const date = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  const data = Buffer.from(`Comment\0Captured ${date} by scripts/capture-readme-screenshots.js on the test rig`, 'latin1');
  const type = Buffer.from('tEXt', 'latin1');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([type, data])) >>> 0);
  fs.writeFileSync(file, Buffer.concat([png.subarray(0, at), len, type, data, crc, png.subarray(at)]));
}
(async () => {
  const admin = await t.login();
  // Only the four demo devices: remove any a test run left behind.
  const left = ((await t.api(admin.ctx, 'GET', `${D}/devices`)).json.devices || []).map((d) => d.name).filter((n) => !CAMS.some((c) => c[0] === n));
  for (const n of left) await t.deleteDevice(admin.page, n);
  for (const [n, feed] of CAMS) {
    await t.deleteDevice(admin.page, n);
    await t.createDevice(admin.page, n, { rtsp: true, onvif: false, snapshot: false, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/${feed}` });
  }
  for (const [n] of CAMS) await t.until(async () => (await t.api(admin.ctx, 'GET', `${D}/device/${n}/status`)).json?.status === 'Running', 90000, `${n} Running`);
  const b = await t.getBrowser();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 640 }, deviceScaleFactor: 2 });
  await ctx.addCookies(await admin.ctx.cookies());
  const page = await ctx.newPage();
  // The unlicensed gateway's trial banner is gateway chrome, not the module: hide it.
  const hideTrial = () => page.evaluate(() => {
    // The smallest element holding both the banner text and its Activate button.
    const all = [...document.querySelectorAll('body *')].filter((el) => /test driving our software/.test(el.textContent || '') && /Activate Ignition/.test(el.textContent || ''));
    const smallest = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    smallest.forEach((el) => { el.style.display = 'none'; });
    // The gateway's banner list keeps its margin when its only banner is hidden, leaving a
    // strip under the module: hide the list too when nothing in it is still shown.
    for (const el of smallest) {
      const list = el.closest('ul');
      if (list && ![...list.children].some((c) => c.offsetHeight > 0)) list.style.display = 'none';
    }
    return smallest.length;
  });
  // 1. Connection Browser: Cameras view
  await page.goto(t.GW + '/app/camera-connection-browser', { waitUntil: 'domcontentloaded' });
  await page.locator('nav').getByRole('button', { name: 'Cameras', exact: true }).click();
  await t.until(async () => (await page.locator('.device-card').count()) >= 4, 30000, 'four cards');
  await page.waitForTimeout(2000);
  await hideTrial();
  await page.screenshot({ path: path.join(OUT, 'camera-devices-list.png') });
  stamp(path.join(OUT, 'camera-devices-list.png'));
  // 2. Live View 2x2, all four streaming
  await page.locator('nav').getByRole('button', { name: 'Live View', exact: true }).click();
  await page.getByTitle('Grid size').selectOption('2x2');
  for (let i = 0; i < 4; i++) await page.getByLabel('Select camera').nth(i).selectOption(CAMS[i][0]);
  await page.getByRole('button', { name: 'Stream All' }).click();
  await t.until(async () => (await page.locator('video').evaluateAll((vs) => vs.filter((v) => v.readyState >= 2 && v.currentTime > 0.5).length)) >= 4, 60000, 'four playing');
  await page.waitForTimeout(1500);
  await hideTrial();
  await page.screenshot({ path: path.join(OUT, 'gateway-live-view-grid.png') });
  stamp(path.join(OUT, 'gateway-live-view-grid.png'));
  await page.getByRole('button', { name: 'Stop All' }).click();
  // 3. Perspective: a CameraViewer beside a 2x2 CameraGrid, in the rig's CameraTest project.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'camdrv-shot-'));
  const view = {
    custom: {}, params: {}, props: { defaultSize: { height: 560, width: 1366 } },
    root: { type: 'ia.container.flex', meta: { name: 'root' }, props: { direction: 'row', style: { gap: '8px', padding: '8px', height: '100%', backgroundColor: '#1e1e1e' } },
      children: [
        { type: 'cam.display.camera-viewer', meta: { name: 'Viewer' }, position: { basis: '560px', grow: 0, shrink: 0 }, props: { deviceName: CAMS[0][0], mode: 'auto', showPtzControls: false } },
        { type: 'cam.display.camera-grid', meta: { name: 'Grid' }, position: { basis: '0px', grow: 1 }, props: { columns: 2, rows: 2, cameras: CAMS.map((c) => c[0]), mode: 'auto' } },
      ] },
  };
  const vdir = path.join(tmp, 'Showcase'); fs.mkdirSync(vdir);
  fs.writeFileSync(path.join(vdir, 'view.json'), JSON.stringify(view));
  fs.writeFileSync(path.join(vdir, 'resource.json'), JSON.stringify({ scope: 'G', version: 1, restricted: false, overridable: true, files: ['view.json'], attributes: {} }));
  const proj = `${HOME}/data/projects/CameraTest/com.inductiveautomation.perspective`;
  t.docker('cp', vdir, `${t.ENV.container}:${proj}/views/Showcase`);
  const pcFile = path.join(tmp, 'config.json');
  t.docker('cp', `${t.ENV.container}:${proj}/page-config/config.json`, pcFile);
  const pc = JSON.parse(fs.readFileSync(pcFile, 'utf8')); pc.pages['/showcase'] = { title: 'Cameras', viewPath: 'Showcase' };
  fs.writeFileSync(pcFile, JSON.stringify(pc));
  t.docker('cp', pcFile, `${t.ENV.container}:${proj}/page-config/config.json`);
  t.docker('exec', '-u', '0', t.ENV.container, 'chown', '-R', 'ignition:ignition', `${HOME}/data/projects/CameraTest`);
  const csrf = (await t.api(admin.ctx, 'GET', '/data/app/session')).json.csrfToken;
  const scan = await t.api(admin.ctx, 'POST', '/data/api/v1/scan/projects', { headers: { 'X-CSRF-Token': csrf } });
  if (scan.status !== 200) throw new Error(`project scan: ${scan.status}`);
  await page.waitForTimeout(5000);
  // A fresh browser context (its own Perspective session), signed in with the login form.
  await ctx.close();
  const pctx = await b.newContext({ viewport: { width: 1366, height: 640 }, deviceScaleFactor: 2 });
  const ppage = await pctx.newPage();
  await ppage.goto(`${t.GW}/data/perspective/client/CameraTest/c/viewer`, { waitUntil: 'domcontentloaded' });
  await ppage.getByRole('button', { name: 'Sign in' }).click();
  await ppage.locator('input[name=username]').fill('admin'); await ppage.keyboard.press('Enter');
  await ppage.locator('input[name=password]').fill(t.ENV.adminPassword); await ppage.keyboard.press('Enter');
  await ppage.getByRole('button', { name: 'Sign in' }).waitFor({ timeout: 60000 });
  await ppage.goto(`${t.GW}/data/perspective/client/CameraTest/showcase`, { waitUntil: 'domcontentloaded' });
  await t.until(async () => (await ppage.locator('video').evaluateAll((vs) => vs.filter((v) => v.readyState >= 2 && v.currentTime > 0.5).length)) >= 5, 90000, 'five playing');
  await ppage.waitForTimeout(1500);
  // Perspective's docked app-bar handle (its trial-mode notice on an unlicensed gateway) floats
  // over the grid's bottom-right tile: client chrome, not the module. Hide it.
  await ppage.addStyleTag({ content: '.app-bar { display: none !important; }' });
  const root = ppage.locator('[data-component="ia.container.flex"]').first();
  await root.screenshot({ path: path.join(OUT, 'perspective-camera-viewer-grid.png') });
  stamp(path.join(OUT, 'perspective-camera-viewer-grid.png'));
  fs.rmSync(tmp, { recursive: true, force: true });
  await pctx.close();
  for (const [n] of CAMS) await t.deleteDevice(admin.page, n).catch(() => {});
  await t.closeBrowser();
})().catch((e) => { console.error(e); process.exit(1); });
