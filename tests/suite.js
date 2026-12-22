// Real-gateway suite for the Camera Driver: drives the gateway's own config UI, the module's HTTP
// routes and a fake camera on this machine. Env: GW_URL GW_PASS FAKE_HOST (see tests/run.sh).
const t = require('./lib.js');
const { check, ok, until, api, anon } = t;
const DEV = 'SuiteCam';

(async () => {
  await t.startFake();
  const { page } = await t.login();
  try {
    await check('Device form: create a Camera device', async () => {
      await t.createDevice(page, DEV);
      const d = await until(async () => {
        const j = await t.devices();
        return j && j.devices.find((x) => x.name === DEV);
      }, 30000, 'device in /devices');
      ok(d, 'device not listed');
    });
    const s = await until(async () => { const r = await t.deviceStatus(DEV); return r.json && r.json.onvifAvailable ? r : null; }, 60000, 'onvif available').catch((e) => e.message);
    console.log(JSON.stringify(s).slice(0, 800));
    console.log(JSON.stringify(await t.fakeLog()).slice(0, 600));
    console.log(JSON.stringify(await t.devices()).slice(0, 800));
  } finally {
    await t.deleteDevice(page, DEV).catch((e) => console.log('cleanup', e.message));
    await t.close();
  }
  process.exit(t.summary());
})();
