// The real-gateway suite: brings up the rig (tests/rig.js: a Docker gateway with the module and
// the simulated cameras), runs every tests/*.test.js against it with node:test, and removes the
// rig, pass or fail. Needs Docker, Node 22 and Playwright's Chromium; build the module first:
//
//   ./gradlew build && node tests/run.js            # everything
//   node tests/run.js listeners security            # only tests/listeners.test.js, tests/security.test.js
//   node tests/run.js --release perspective         # the release run: the signed build in build/
//
// --release runs against the one signed CameraDriver-*.modl in build/ (any name but
// *.unsigned.modl), failing if there is none or more than one, and refuses REUSE_RIG and
// TEST_PATTERN so that exit 0 means the whole suite passed on a fresh gateway.
//
// While working on a test: KEEP_RIG=1 leaves the rig up after the run, and REUSE_RIG=1 runs the
// tests against that rig again instead of building a new one (it still has the old .modl).
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { withRig } = require('./rig');

const SAVED = path.join(os.tmpdir(), 'camdrv-rig.json');

(async () => {
  const args = process.argv.slice(2);
  const release = args.includes('--release');
  const want = args.filter((a) => a !== '--release');
  if (release) {
    if (process.env.REUSE_RIG || process.env.TEST_PATTERN) throw new Error('--release runs every test on a fresh rig: unset REUSE_RIG and TEST_PATTERN');
    const dir = path.join(__dirname, '..', 'build');
    const signed = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^CameraDriver-.*\.modl$/.test(f) && !f.endsWith('.unsigned.modl')) : [];
    if (signed.length !== 1) throw new Error(`--release needs exactly one signed CameraDriver-*.modl in build/, found ${signed.length}: ${signed.join(', ')}`);
    process.env.CAMDRV_MODL = path.resolve(dir, signed[0]);
  }
  const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'))
    .filter((f) => !want.length || want.includes(f.replace(/\.test\.js$/, ''))).sort();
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
    if (r.status !== 0) failed = true;
  };
  if (process.env.REUSE_RIG && fs.existsSync(SAVED)) await run(JSON.parse(fs.readFileSync(SAVED, 'utf8')));
  else await withRig(run);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
