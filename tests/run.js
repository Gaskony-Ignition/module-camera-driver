// The real-gateway suite: brings up the rig (tests/rig.js: a Docker gateway with the module and
// the simulated cameras), runs every tests/*.test.js against it with node:test, and removes the
// rig, pass or fail. Needs Docker, Node 22 and Playwright's Chromium; build the module first:
//
//   ./gradlew build && node tests/run.js            # everything
//   node tests/run.js listeners security            # only tests/listeners.test.js, tests/security.test.js
//   node tests/run.js --release perspective         # the release run: the signed build in build/
//
// --release runs against the signed file in build/ for the gateway's Ignition version, by its exact
// name: CameraDriver-<version>.modl on 8.3, CameraDriver-<version>-ignition2027.modl when
// IGNITION_IMAGE names a 2027 image. It fails if that file is missing, and refuses REUSE_RIG and
// TEST_PATTERN so that exit 0 means the whole suite passed on a fresh gateway.
//
// While working on a test: KEEP_RIG=1 leaves the rig up after the run, and REUSE_RIG=1 runs the
// tests against that rig again instead of building a new one (it still has the old .modl).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { withRig, IMAGE, is2027, modlName } = require('./rig');

// A failed run keeps the gateway's own log before the rig goes (the gateway writes it to the
// container's stdout), so a failure can be explained afterwards: it is saved to a file, and every
// go2rtc exit the module logged (with go2rtc's last output, credentials already removed) is
// printed here. The 2027 run of 279f253 lost two go2rtc cases this way with nothing to show why.
function keepGatewayLog(env) {
  try {
    const r = spawnSync('docker', ['logs', env.container || 'camdrv-gateway'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const log = `${r.stdout || ''}${r.stderr || ''}`;
    const file = path.join(os.tmpdir(), `camdrv-gateway-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
    fs.writeFileSync(file, log, { mode: 0o600 });
    console.log(`# the gateway's log, kept for this failed run: ${file}`);
    const lines = log.split('\n');
    lines.forEach((l, i) => {
      if (/go2rtc process exited unexpectedly|Restarting go2rtc|go2rtc has failed/.test(l)) {
        for (const x of lines.slice(i, i + (/exited unexpectedly/.test(l) ? 22 : 1))) console.log(`# ${x}`);
      }
    });
  } catch (e) {
    console.log(`# the gateway's log could not be kept: ${e.message}`);
  }
}

const SAVED = path.join(os.tmpdir(), 'camdrv-rig.json');
const RESTARTS = 'log-restart.test.js';

(async () => {
  const args = process.argv.slice(2);
  const release = args.includes('--release');
  const want = args.filter((a) => a !== '--release');
  if (release) {
    if (process.env.REUSE_RIG || process.env.TEST_PATTERN) throw new Error('--release runs every test on a fresh rig: unset REUSE_RIG and TEST_PATTERN');
    const dir = path.join(__dirname, '..', 'build');
    const name = modlName(is2027(IMAGE), true);
    if (!fs.existsSync(path.join(dir, name))) throw new Error(`--release on ${IMAGE} needs the signed ${name} in build/ (build and sign it${is2027(IMAGE) ? ' with -Ptarget2027' : ''})`);
    process.env.CAMDRV_MODL = path.resolve(dir, name);
  }
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'))
    .filter((f) => !want.length || want.includes(f.replace(/\.test\.js$/, '')))
    // log-restart restarts the gateway: it runs after the others, which share the rig.
    .sort((a, b) => (a === RESTARTS) - (b === RESTARTS) || a.localeCompare(b));
  if (!files.length) throw new Error(`no test files match ${want.join(' ')}`);
  let failed = false;
  const run = async (env) => {
    if (process.env.KEEP_RIG) fs.writeFileSync(SAVED, JSON.stringify(env), { mode: 0o600 });
    // TEST_PATTERN=<regex> runs only the matching tests (for working on one check).
    const only = process.env.TEST_PATTERN ? ['--test-name-pattern', process.env.TEST_PATTERN] : [];
    const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...only, ...files.map((f) => path.join(__dirname, f))], {
      stdio: 'inherit',
      env: { ...process.env, CAMDRV_ENV: JSON.stringify(env) },
    });
    if (r.status !== 0) {
      failed = true;
      keepGatewayLog(env);
    }
  };
  if (process.env.REUSE_RIG && fs.existsSync(SAVED)) await run(JSON.parse(fs.readFileSync(SAVED, 'utf8')));
  else await withRig(run);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
