// Each gateway must refuse the other Ignition version's file, so nobody runs the wrong one without noticing.
//   node tests/refusal.js                                                             8.3.10 gets the 2027 file
//   IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 node tests/refusal.js  2027 gets the 8.3 file
// CAMDRV_MODL names a signed file instead of the unsigned build (it must be the file for the OTHER version).
// Same install as the suite (tests/rig.js), then it asks the gateway what became of the module and quotes the
// gateway's own words. Exit 0 when the module is not running and the gateway's log says why; 1 otherwise.
const path = require('node:path');
const R = require('./rig');

R.withRig(async ({ url, adminPassword, container, modl, image }) => {
  const row = await R.moduleRow(url, adminPassword);
  const health = await fetch(`${url}/data/camera-driver/health`).catch(() => null);
  const code = health ? health.status : 'no answer';
  const logs = R.sh('docker', ['logs', container], { allowFail: true }).split('\n')
    .filter((l) => R.REFUSED.test(l)).map((l) => l.trim().slice(0, 400));
  console.log(`installed ${path.basename(modl)} on ${image}`);
  console.log(`Modules page (/app/platform/system/modules): "${row}"`);
  console.log(`module route /data/camera-driver/health -> ${code}`);
  console.log('gateway log lines refusing the module:\n' + (logs.length ? logs.slice(-2).map((l) => '  ' + l).join('\n') : '  (none)'));
  const running = code !== 404 || /\bACTIVE\b|\bRunning\b/.test(row);
  const ok = !running && logs.length > 0;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${image} ${running ? 'RUNS the wrong file' : 'does not run the wrong file'}; ${logs.length ? 'its log refuses it for its version' : 'its log has no version refusal'}`);
  return ok ? 0 : 1;
}, { wrong: true }).then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
