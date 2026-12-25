// The Designer suite: the real Ignition Designer (8.3, Swing) opened on a throwaway gateway with
// this module installed. Every step is real X input (xdotool) into the Designer, and every check
// reads the outcome where it lands: the Swing tree the Designer shows, the view.json the
// Designer saved on the gateway, and (the last check) the view streaming in a real Perspective
// session in Chromium.
//
//   node tests/designer.js              # the unsigned build in build/ (./gradlew build)
//   node tests/designer.js --release    # the signed CameraDriver-<version>.modl in build/ (the 8.3 file)
//
// Where it runs:
//   - the gateway is a slot on the `win` test rig (tools/rig up --rig win), the only rig the
//     Designer container can reach; it is removed when the run ends, pass or fail;
//   - the Designer is the ignition:designer-drive container (ignition-designer-web). If it is
//     stopped the suite starts it with the skill's up.sh and stops it again with down.sh at the
//     end; if it is already running, someone may be using it, so the suite stops rather than
//     closing their Designer. Its volume needs the Designer runtime for the rig's Ignition version
//     cached (open any such gateway's Designer from the launcher once).
//     DESIGNER_DOCKER_HOST=ssh://win-host runs that container on SERVER-PC's Docker instead of
//     this machine's (too loaded here for the UI's timings); it reaches a win rig slot at the
//     same address this machine does.
//   - tests/designer-probe/Probe.java (from the Git module's suite) is loaded into the Designer
//     as a Java agent: it reports where each window, button, list item and tree row is on screen
//     and what it says. It only reads; every click goes to the place it reports.
//
// The run makes one project, CameraDesigner, with one empty view, Designer/Test (page /), and a
// sign-in view (page /signin), plus a Camera device, TestPattern, reading a MediaMTX test
// pattern over RTSP from a container beside the gateway on the rig's Docker. A signed build
// is installed with `rig modl` (accepted as the gateway records an acceptance); an unsigned one
// with -Dignition.allowunsignedmodules=true and the commissioning screen clicked through, as
// tests/rig.js does locally.
//
// Environment: RIG_TOOL (default ~/Ignition-Work/tools/rig), DESIGNER_DRIVE (the skill's tool
// folder), DESIGNER_CONTAINER, DZ_SHOTS=<dir> (screenshots after each check; with DZ_README=1
// the deviceName check also writes the README picture docs/images/designer-perspective-palette.png),
// DZ_KEEP=1 (leave the gateway and the Designer up, for working on a check),
// DZ_RIG=<name> (run against a gateway a DZ_KEEP run left, skipping the install).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findModl, isSigned, commission, modlName } = require('./rig');

const REPO = path.resolve(__dirname, '..');
const E = process.env;
const RIG = E.RIG_TOOL || path.join(os.homedir(), 'Ignition-Work/tools/rig');
const TOOL = E.DESIGNER_DRIVE || '/Home-Claude/ignition-claude-toolkit/plugins/ignition/skills/designer-drive/tool';
const C = E.DESIGNER_CONTAINER || 'ignition-designer-web';
const PROBE_PORT = 47998;
const PROJECT = 'CameraDesigner';
const VIEW = 'Designer/Test';
const SIGNIN_VIEW = 'SignIn';
const HOME = '/usr/local/bin/ignition';
const VIEW_JSON = `${HOME}/data/projects/${PROJECT}/com.inductiveautomation.perspective/views/${VIEW}/view.json`;
const VIEWER = 'cam.display.camera-viewer';
const GRID = 'cam.display.camera-grid';
const MODULE_ID = 'com.gaskony.camera.opcua';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = { name: E.DZ_RIG || `camdz${crypto.randomBytes(3).toString('hex')}`, ownRig: !E.DZ_RIG, startedDesigner: false };

// ── processes ─────────────────────────────────────────────────────────────────────────────────
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 10 * 60 * 1000, ...opts });
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`${cmd} ${args.slice(0, 4).join(' ')} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(0, 500)}`);
  }
  return (r.stdout || '').trim();
}
const rig = (...a) => run(RIG, a);
// designer-ssh/ssh first on PATH: docker over ssh to SERVER-PC gets a connection of its own (the
// shared master for win-host carries every session on this machine and refuses past 10).
const SSH_PATH = `${path.join(__dirname, 'designer-ssh')}:${process.env.PATH}`;
// docker against the win rig's daemon (SERVER-PC's Docker Desktop), as tools/rig itself does.
const WENV = { ...process.env, DOCKER_HOST: 'ssh://win-host', PATH: SSH_PATH };
const wdocker = (args, opts = {}) => run('docker', args, { ...opts, env: WENV });
const gw = () => `rig-${state.name}`;
// docker against the daemon the Designer container runs on: this machine's, or DESIGNER_DOCKER_HOST.
const DENV = E.DESIGNER_DOCKER_HOST ? { ...process.env, DOCKER_HOST: E.DESIGNER_DOCKER_HOST, PATH: SSH_PATH } : process.env;
const dk = (args, input) => run('docker', args, { input, env: DENV });

// ── the gateway ───────────────────────────────────────────────────────────────────────────────
async function gwinfo(url) {
  try { return await (await fetch(`${url}/system/gwinfo`, { signal: AbortSignal.timeout(5000) })).text(); } catch (_) { return ''; }
}
async function statusPing(url) {
  try { return await (await fetch(`${url}/StatusPing`, { signal: AbortSignal.timeout(5000) })).json(); } catch (_) { return {}; }
}
async function waitFor(fn, ms = 20000, what = 'condition', step = 400) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last && !(Array.isArray(last) && !last.length)) return last; } catch (e) { last = null; }
    await sleep(step);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// The test project: one empty flex view the checks add the components to.
function writeProject(dir) {
  const root = path.join(dir, PROJECT);
  const w = (rel, data) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(data, null, 2) + '\n');
  };
  const res = (files) => ({ scope: 'G', version: 1, restricted: false, overridable: true, files,
    attributes: { lastModification: { actor: 'test', timestamp: '2026-12-24T00:00:00Z' } } });
  w('project.json', { title: 'Camera Designer', description: 'Camera Driver Designer suite', enabled: true, inheritable: false });
  const v = `com.inductiveautomation.perspective/views/${VIEW}`;
  w(`${v}/view.json`, { custom: {}, params: {}, props: { defaultSize: { width: 800, height: 600 } },
    root: { meta: { name: 'root' }, props: { direction: 'column' }, type: 'ia.container.flex', children: [] } });
  w(`${v}/resource.json`, res(['view.json']));
  // The session check signs in on its own page, then opens the view under test at /.
  const script = (body) => ({ config: { script: `\t${body}\n` }, scope: 'G', type: 'script' });
  const button = (name, text, body) => ({ events: { component: { onActionPerformed: script(body) } }, meta: { name },
    position: { basis: '30px', grow: 0, shrink: 0 }, props: { text }, type: 'ia.input.button' });
  w(`com.inductiveautomation.perspective/views/${SIGNIN_VIEW}/view.json`, { custom: {}, params: {}, props: {},
    root: { meta: { name: 'root' }, props: { direction: 'column' }, type: 'ia.container.flex', children: [
      button('SignIn', 'Sign in', 'system.perspective.login()'),
      button('Open', 'Open the view', "system.perspective.navigate('/')")] } });
  w(`com.inductiveautomation.perspective/views/${SIGNIN_VIEW}/resource.json`, res(['view.json']));
  w('com.inductiveautomation.perspective/page-config/config.json',
    { pages: { '/': { title: 'Test', viewPath: VIEW }, '/signin': { title: 'Sign in', viewPath: SIGNIN_VIEW } } });
  w('com.inductiveautomation.perspective/page-config/resource.json', res(['config.json']));
  // The fixture's project properties: identity provider default, as tests/fixture.js uses.
  fs.mkdirSync(path.join(root, 'ignition', 'global-props'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixture-data', 'global-props.data.bin'), path.join(root, 'ignition', 'global-props', 'data.bin'));
  w('ignition/global-props/resource.json', res(['data.bin']));
  return root;
}

// A camera for the viewer to show: MediaMTX's ffmpeg test pattern over RTSP, on the win rig's
// Docker beside the gateway, and a Camera device that reads it (RTSP only).
const MTX_IMAGE = 'bluenviron/mediamtx:1.23.0-ffmpeg';
const DEVICE = 'TestPattern';
const mtx = () => `camdz-rtsp-${state.name}`;
function startCamera() {
  const feed = 'ffmpeg -re -f lavfi -i testsrc2=size=640x360:rate=15 -c:v libx264 -preset ultrafast -tune zerolatency -g 15 -pix_fmt yuv420p -f rtsp rtsp://localhost:8554/$MTX_PATH';
  wdocker(['run', '-d', '--name', mtx(), '--label', 'camdz=1', '-e', 'MTX_RTMP=no', '-e', 'MTX_HLS=no', '-e', 'MTX_WEBRTC=no',
    '-e', 'MTX_SRT=no', '-e', 'MTX_API=no', '-e', `MTX_PATHS_CAM1_RUNONDEMAND=${feed}`, '-e', 'MTX_PATHS_CAM1_RUNONDEMANDRESTART=yes', MTX_IMAGE]);
  state.camera = true;
  return wdocker(['inspect', mtx(), '--format', '{{.NetworkSettings.Networks.bridge.IPAddress}}']);
}
function writeDevice(dir, ip) {
  const d = path.join(dir, DEVICE);
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({
    profile: { browsePath: '', type: 'com.gaskony.camera.Camera' },
    settings: { general: { enabled: true }, connection: { ipAddress: ip, port: 80, timeout: 5, username: '' },
      streams: { enableMjpeg: false, enableOnvif: false, enableRtsp: true, enableSnapshot: false },
      advanced: { mjpegUrl: '', pollInterval: 2, rtspUrl: `rtsp://${ip}:8554/cam1`, snapshotUrl: '', sslValidationMode: 'STRICT', useHttps: false } },
  }, null, 2));
  fs.writeFileSync(path.join(d, 'resource.json'), JSON.stringify({ scope: 'A', description: '', version: 1, restricted: false,
    overridable: true, files: ['config.json'], attributes: { enabled: true } }, null, 2));
  return d;
}

async function setUpGateway() {
  const modl = E.CAMDRV_MODL_RELEASE || findModl();
  const signed = isSigned(modl);
  if (E.CAMDRV_MODL_RELEASE && !signed) throw new Error(`--release needs a signed module: ${modl}`);
  console.log(`# module under test: ${modl} (${signed ? 'signed' : 'unsigned'}); gateway rig-${state.name} on the win rig`);
  // The win rig's four slots are shared with other sessions: a full rig (exit 3) is waited out,
  // up to 30 min, rather than failing the run.
  let out;
  for (const end = Date.now() + 30 * 60 * 1000; ;) {
    const r = spawnSync(RIG, ['up', state.name, '--rig', 'win', '--wait', '300'], { encoding: 'utf8', timeout: 10 * 60 * 1000 });
    if (r.status === 0) { out = r.stdout; break; }
    if (r.status !== 3 || Date.now() > end) throw new Error(`rig up failed (${r.status}): ${(r.stderr || r.stdout || '').slice(0, 500)}`);
    console.log('# the win rig is full; waiting for a slot');
    await sleep(20000);
  }
  state.url = /url=(\S+)/.exec(out)[1];
  state.pass = rig('pass', state.name);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'camdz-'));
  try {
    const proj = writeProject(tmp);
    const device = writeDevice(tmp, startCamera());
    // The device is configuration, read when the gateway starts: put it in before the restart
    // that installs the module.
    const devDir = `${HOME}/data/config/resources/core/com.inductiveautomation.opcua/device`;
    wdocker(['exec', gw(), 'mkdir', '-p', devDir]);
    wdocker(['cp', device, `${gw()}:${devDir}/${DEVICE}`]);
    wdocker(['exec', '-u', '0', gw(), 'sh', '-c', `chown -R "$(stat -c %u:%g ${HOME}/data)" ${devDir}`]);
    if (signed) {
      rig('modl', state.name, modl, '--project', proj);
    } else {
      const d = `${HOME}/data`;
      wdocker(['cp', modl, `${gw()}:${HOME}/user-lib/modules/CameraDriver.modl`]);
      wdocker(['cp', `${gw()}:${d}/modules.json`, path.join(tmp, 'modules.json')]);
      const mj = JSON.parse(fs.readFileSync(path.join(tmp, 'modules.json'), 'utf8'));
      mj[MODULE_ID] = { filename: `${HOME}/user-lib/modules/CameraDriver.modl`, onStartup: 'enabled' };
      fs.writeFileSync(path.join(tmp, 'modules.json'), JSON.stringify(mj, null, 2));
      wdocker(['cp', path.join(tmp, 'modules.json'), `${gw()}:${d}/modules.json`]);
      wdocker(['cp', proj, `${gw()}:${d}/projects/${PROJECT}`]);
      wdocker(['exec', '-u', '0', gw(), 'sh', '-c',
        `sed -i '/allowunsignedmodules/d' ${d}/ignition.conf && echo 'wrapper.java.additional.90=-Dignition.allowunsignedmodules=true' >> ${d}/ignition.conf`
        + ` && chown -R "$(stat -c %u:%g ${d})" ${d}/modules.json ${d}/projects ${HOME}/user-lib/modules/CameraDriver.modl`]);
      wdocker(['restart', gw()]);
      await waitFor(async () => (await statusPing(state.url)).details === 'COMMISSIONING', 300000, 'the commissioning screen for the unsigned module', 2000);
      await commission(state.url);
    }
    await waitFor(async () => /ContextStatus=RUNNING/.test(await gwinfo(state.url)), 300000, 'the gateway running its modules', 2000);
    await waitFor(async () => (await fetch(`${state.url}/data/camera-driver/health`).catch(() => ({ status: 404 }))).status !== 404,
      120000, 'the module\'s routes (it never started)', 2000);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const viewJson = () => JSON.parse(wdocker(['exec', gw(), 'cat', VIEW_JSON]));
// Every component in a view, depth first.
function components(node, out = []) {
  if (!node) return out;
  out.push(node);
  for (const c of node.children || []) components(c, out);
  return out;
}

// ── the Designer container, X and the probe ───────────────────────────────────────────────────
let xauth;
function xenv() {
  if (!xauth) {
    xauth = dk(['exec', C, 'sh', '-c', 'for f in /config/.XDG/Xauthority /config/.Xauthority; do [ -s "$f" ] && { echo "$f"; break; }; done']);
  }
  return ['-u', 'abc', '-e', 'DISPLAY=:1', '-e', 'HOME=/config', '-e', `XAUTHORITY=${xauth}`];
}
const xdo = (...args) => dk(['exec', ...xenv(), C, 'xdotool', ...args.map(String)]);
const click = (x, y) => xdo('mousemove', x, y, 'click', '1');
const dblclick = (x, y) => xdo('mousemove', x, y, 'click', '--repeat', '2', '--delay', '120', '1');
const key = (k) => xdo('key', '--', k);
const type = (text) => xdo('type', '--delay', '40', '--', text);
const wm = (...args) => spawnSync('docker', ['exec', ...xenv(), C, 'wmctrl', ...args], { encoding: 'utf8', env: DENV });
const activate = (title) => { if (title) wm('-F', '-a', title); };
// Swing drag and drop needs motion events with the button held, and drops where it saw the
// pointer arrive: press, move in steps, pause, release.
async function drag(x1, y1, x2, y2) {
  xdo('mousemove', x1, y1);
  await sleep(300);
  xdo('mousedown', '1');
  for (let i = 1; i <= 20; i++) {
    xdo('mousemove', Math.round(x1 + ((x2 - x1) * i) / 20), Math.round(y1 + ((y2 - y1) * i) / 20));
    await sleep(60);
  }
  await sleep(600);
  xdo('mouseup', '1');
  await sleep(800);
}
function shot(name) {
  if (!E.DZ_SHOTS) return null;
  fs.mkdirSync(E.DZ_SHOTS, { recursive: true });
  const f = path.join(E.DZ_SHOTS, `${name}.png`);
  dk(['exec', ...xenv(), C, 'scrot', '-o', '/tmp/dz-shot.png']);
  dk(['cp', `${C}:/tmp/dz-shot.png`, f]);
  return f;
}

function probe(...args) {
  const line = args.map((a) => String(a ?? '')).join('\t');
  const out = dk(['exec', '-i', C, 'bash', '-c', `exec 3<>/dev/tcp/127.0.0.1/${PROBE_PORT}; cat >&3; cat <&3`], line + '\n');
  const j = JSON.parse(out);
  if (j && j.error) throw new Error('probe: ' + j.error);
  return j;
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (s) => `^${esc(s)}$`;
const windows = () => probe('windows');
const find = (win, cls, text = '', tip = '') => probe('find', win, cls, text, tip);
const hasWin = (re) => windows().find((w) => new RegExp(re).test(w.title));
const waitWin = (re, ms = 20000) => waitFor(() => hasWin(re), ms, `window ${re}`);
const centre = (c) => [Math.round(c.x + Math.min(c.w, c.visW || c.w) / 2), Math.round(c.y + Math.min(c.h, c.visH || c.h) / 2)];

function buildProbe() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'camdz-probe-'));
  const src = path.join(__dirname, 'designer-probe', 'Probe.java');
  run('javac', ['--release', '17', '-d', path.join(out, 'c'), src]);
  fs.writeFileSync(path.join(out, 'manifest'), 'Premain-Class: dprobe.Probe\nAgent-Class: dprobe.Probe\n');
  const jar = path.join(out, 'dprobe.jar');
  run('jar', ['cfm', jar, path.join(out, 'manifest'), '-C', path.join(out, 'c'), '.']);
  return { jar, out };
}

function designerUp() {
  const running = run('docker', ['inspect', '-f', '{{.State.Running}}', C], { allowFail: true, env: DENV });
  if (running === 'true') {
    if (!E.DZ_RIG) throw new Error(`${C} is already running: someone may be using it. Stop it (designer-drive down.sh) and run again.`);
    return;
  }
  run('bash', [path.join(TOOL, 'up.sh')], { timeout: 10 * 60 * 1000, env: DENV });
  state.startedDesigner = true;
}

// Starts the Designer the way the launcher does (same JVM, classpath and flags, as the Git
// module's suite reads them off a launcher-started Designer), plus the probe agent.
async function launch() {
  dk(['exec', '-u', 'abc', C, 'sh', '-c', 'pkill -f [B]ootstrapSwing; true']);
  await sleep(2000);
  const { jar, out } = buildProbe();
  dk(['exec', '-u', 'abc', C, 'mkdir', '-p', '/config/dprobe']);
  dk(['cp', '-q', jar, `${C}:/config/dprobe/camdz-probe.jar`]);
  dk(['exec', '-u', '0', C, 'chown', 'abc:abc', '/config/dprobe/camdz-probe.jar']);
  fs.rmSync(out, { recursive: true, force: true });
  const rt = (/RuntimeVersion=([^;]+)/.exec(await gwinfo(state.url)) || [])[1];
  const java = `/config/.ignition/cache/resources/runtimes/${rt}/bin/java`;
  const lc = dk(['exec', C, 'sh', '-c', 'ls -t /config/.ignition/cache/resources/platform/launchclient.jar/*/launchclient.jar 2>/dev/null | head -1']);
  if (!lc || !dk(['exec', C, 'sh', '-c', `test -x ${java} && echo y || true`])) {
    throw new Error(`no cached Designer runtime ${rt} or launch client in ${C}: open any 8.3 Designer once from the launcher`);
  }
  const opens = ['java.desktop/java.awt', 'java.desktop/java.awt.event', 'java.desktop/javax.swing',
    'java.desktop/javax.swing.tree', 'java.desktop/javax.swing.plaf', 'java.desktop/javax.swing.plaf.basic',
    'java.desktop/javax.swing.plaf.synth', 'java.base/java.lang', 'java.base/java.util'].map((m) => `--add-opens=${m}=ALL-UNNAMED`);
  const exportsList = ['java.desktop/com.apple.eawt', 'java.desktop/com.sun.java.swing.plaf.windows', 'java.desktop/sun.awt',
    'java.desktop/sun.awt.image', 'java.desktop/sun.awt.shell', 'java.desktop/sun.awt.windows', 'java.desktop/sun.swing',
    'java.desktop/sun.swing.plaf.synth', 'java.desktop/sun.swing.table', 'java.desktop/sun.print',
    'java.base/sun.security.action'].map((m) => `--add-exports=${m}=ALL-UNNAMED`);
  const argv = [java, `-javaagent:/config/dprobe/camdz-probe.jar=${PROBE_PORT}`, '-classpath', lc,
    `-Dignition.gateway.addr.0=${state.url}`, `-Dignition.launchts=${Date.now()}`,
    '-Dignition.main=com.inductiveautomation.ignition.designer.DesignerStartupHook', '-Dignition.edition=',
    '-Dignition.plugins=', '-Xms128M', '-Xmx1024M', '-Dignition.memory.init=128M', '-Dignition.memory.max=1024M',
    ...opens, ...exportsList, '-Dsun.java2d.d3d=false', '-Dsun.java2d.noddraw=false', '-Dignition.screen=0',
    '-Dignition.scope=D', 'com.inductiveautomation.ignition.client.launch.BootstrapSwing'];
  dk(['exec', '-d', ...xenv(), '-w', '/config', C, 'sh', '-c', 'exec "$@" > /tmp/camdz-designer.log 2>&1', 'sh', ...argv]);
  await waitFor(() => { try { return probe('ping').ok; } catch (e) { return false; } }, 60000, 'the probe');
}

// login.sh reads a 0600 credentials file: this run's admin password goes only into that file,
// in a 0700 folder removed at the end.
function loginConfig() {
  state.loginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'camdz-login-'));
  fs.chmodSync(state.loginDir, 0o700);
  const creds = path.join(state.loginDir, 'creds');
  fs.writeFileSync(creds, `gw.user=admin\ngw.password=${state.pass}\n`, { mode: 0o600 });
  const cfg = path.join(state.loginDir, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ scan_credentials_file: creds, designer_web: { container: C,
    gateways: [{ name: 'gateway-under-test', url: state.url, credentials_stanza: 'gw' }] } }), { mode: 0o600 });
  return cfg;
}

async function openDesigner() {
  if (run('docker', ['exec', C, 'curl', '-s', '-m6', `${state.url}/StatusPing`], { allowFail: true, env: DENV }).indexOf('RUNNING') < 0) {
    throw new Error(`the Designer container cannot reach ${state.url}`);
  }
  await launch();
  const r = spawnSync('bash', [path.join(TOOL, 'login.sh'), 'gateway-under-test'],
    { env: { ...DENV, DESIGNER_CONFIG: loginConfig(), DESIGNER_CONTAINER: C }, encoding: 'utf8', timeout: 300000 });
  if (r.status !== 0) throw new Error('login.sh: ' + (r.stderr || r.stdout).slice(0, 400));
  await waitWin('Open/Create Project', 90000);
  const row = await waitFor(() => {
    const t = probe('tables', 'Open/Create Project')[0];
    const col = t && t.columns.findIndex((c) => c.name === 'Name');
    const x = t && t.rows.find((rw) => rw.cells[col] === PROJECT);
    return x && { x: t.columns[col].x + 40, y: x.y };
  }, 60000, `${PROJECT} in Open/Create Project`);
  dblclick(row.x, row.y);
  const w = await waitWin(`^${esc(PROJECT)} - .*Ignition Designer$`, 300000);
  state.main = w.title;
  await sleep(8000);
  activate(state.main);
}

async function cleanup() {
  if (state.cleaned) return;
  state.cleaned = true;
  if (state.loginDir) fs.rmSync(state.loginDir, { recursive: true, force: true });
  if (E.DZ_KEEP) { console.log(`# kept rig-${state.name} (${state.url}) and ${C} (DZ_KEEP)`); return; }
  try { dk(['exec', '-u', 'abc', C, 'sh', '-c', 'pkill -f [B]ootstrapSwing; true']); } catch (_) { /* container already gone */ }
  if (state.startedDesigner) run('bash', [path.join(TOOL, 'down.sh')], { allowFail: true, env: DENV });
  if (state.ownRig) run(RIG, ['down', state.name], { allowFail: true });
  if (state.camera) run('docker', ['rm', '-f', mtx()], { allowFail: true, env: WENV });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup().finally(() => process.exit(130)); });

// ── the Designer's own panels ─────────────────────────────────────────────────────────────────
const MAIN = () => {
  if (!state.main) state.main = hasWin(`^${esc(PROJECT)} - .*Ignition Designer$`).title;
  return exact(state.main);
};
const navRows = () => (probe('trees', MAIN()).find((t) => /NavTree/.test(t.renderer)) || { rows: [] }).rows;
// A Project Browser row, expanded: a click selects it, Right opens it.
async function expand(match, what) {
  const r = await waitFor(() => navRows().find(match), 20000, `Project Browser row ${what}`);
  if (r.expanded) return r;
  activate(state.main);
  click(r.x + 20, r.y);
  await sleep(500);
  key('Right');
  return waitFor(() => navRows().find((x) => match(x) && x.expanded), 10000, `${what} expanded`);
}
const VIEW_PATH = `com.inductiveautomation.perspective/views/${VIEW}`;
async function openView() {
  await expand((r) => r.text === 'Perspective' && r.depth === 2, 'Perspective');
  await expand((r) => r.path === 'com.inductiveautomation.perspective/views', 'Views');
  await expand((r) => r.path === 'com.inductiveautomation.perspective/views/Designer', 'Designer');
  const r = await waitFor(() => navRows().find((x) => x.path === VIEW_PATH), 10000, 'the Test view row');
  dblclick(r.x + 20, r.y);
  // A Designer session an earlier run killed (DZ_RIG) still holds the view on the gateway; the
  // Designer asks before opening it again. A fresh gateway never asks.
  await waitFor(() => {
    if (probe('tabs', MAIN()).find((t) => t.title === 'Test' && t.selected)) return true;
    const open = hasWin('^Confirm Concurrent Edit\\?$') && find('^Confirm Concurrent Edit\\?$', 'AbstractButton', '^Open$')[0];
    if (open) click(...centre(open));
    return false;
  }, 60000, 'the Test view tab');
  await sleep(4000);
}
// The components palette slides out from its tab on the right edge and hides again when another
// panel takes focus, so it is opened before each use.
async function openPalette() {
  if (paletteHeader()) return;
  const tab = sideTab();
  activate(state.main);
  click(tab.x, tab.y);
  await waitFor(() => paletteHeader(), 10000, 'the palette to open');
  await sleep(500);
}
// The palette's side tab is drawn vertically at the right edge; it has no Swing text of its own
// that the probe can read, so it is found by where the Designer docks it (measured on 8.3.10 at
// 1920x1080: the strip right of the docked panels, the tab's middle 90 px down it).
function sideTab() { return { x: 1907, y: 180 }; }
const paletteHeader = () => find(MAIN(), 'JLabel', '^Camera Driver$').find((c) => c.showing && c.w > 0);
// The palette entries with their label and type, and the group header each sits under.
function paletteEntries() {
  const headers = find(MAIN(), 'JLabel').filter((c) => c.showing && c.x >= 1700 && c.h >= 20 && c.text && c.w > 0)
    .sort((a, b) => a.y - b.y);
  return probe('palette', MAIN()).map((e) => {
    const above = headers.filter((h) => h.y < e.y).pop();
    return { ...e, group: above ? above.text : null };
  });
}

module.exports = { state, probe, find, windows, hasWin, waitWin, waitFor, click, dblclick, key, type, drag, activate, centre, exact,
  esc, shot, viewJson, components, sleep, xdo, wdocker, gw, MAIN, navRows, openView, openPalette, paletteEntries, paletteHeader };

if (require.main !== module) return;

test.before(async () => {
  if (process.argv.includes('--release')) {
    // The signed 8.3 file by its exact name: build/ also holds the -ignition2027 file.
    const f = path.join(REPO, 'build', modlName(false, true));
    if (!fs.existsSync(f)) throw new Error(`--release needs the signed ${path.basename(f)} in build/`);
    E.CAMDRV_MODL_RELEASE = f;
  } else if (E.CAMDRV_MODL !== undefined) {
    // CAMDRV_MODL is the release run, as in tests/rig.js: setUpGateway refuses an unsigned file.
    E.CAMDRV_MODL_RELEASE = findModl();
  }
  if (E.CAMDRV_MODL_RELEASE && E.DZ_RIG) throw new Error('a release run is on a fresh gateway: unset DZ_RIG');
  designerUp();
  if (E.DZ_RIG) {
    state.url = `http://10.60.9.250:813${run(RIG, ['sh', '--rig', 'win', `docker inspect -f '{{index .Config.Labels "rig.slot"}}' rig-${state.name}`])}`;
    state.pass = rig('pass', state.name);
  } else {
    await setUpGateway();
  }
  await openDesigner();
}, { timeout: 70 * 60 * 1000 });

test.after(cleanup);

// ── the checks ────────────────────────────────────────────────────────────────────────────────
const field = (name) => find(MAIN(), 'JTextField').find((c) => c.name === name && c.showing);
const saved = (type) => components(viewJson().root).find((c) => c.type === type);
async function save() {
  activate(state.main);
  key('ctrl+s');
  await sleep(3000);
  const err = hasWin('^Error$');
  if (err) throw new Error('the Designer reported an error on save: ' + JSON.stringify(probe('texts', '^Error$')).slice(0, 400));
}
// Selects a component by its row in the Project Browser's component tree.
async function select(name) {
  const r = await waitFor(() => navRows().find((x) => x.text === name && x.depth === 7), 20000, `${name} in the component tree`);
  activate(state.main);
  click(r.x + 20, r.y);
  await waitFor(() => field('props.style.classes:value'), 10000, `${name}'s properties in the Property Editor`);
  await sleep(800);
}
// Types a value into a property's value field and commits it with Return.
async function edit(prop, value) {
  const f = await waitFor(() => field(`props.${prop}:value`), 10000, `props.${prop} in the Property Editor`);
  activate(state.main);
  click(f.x + 4, f.y + Math.round(f.h / 2));
  await sleep(600);
  key('ctrl+a');
  type(value);
  key('Return');
  await waitFor(() => (field(`props.${prop}:value`) || {}).text === value, 10000, `props.${prop} to show ${value}`);
}
// Where a component is dropped: inside the view's root flex container (the view is 800 x 600
// at 100 %, its top-left at the design area's rulers), below whatever is already in it.
const DROP = { viewer: [900, 250], grid: [900, 620] };
// The selected component's top-level props as the Property Editor shows them: names top to
// bottom, and each value's text (an object prop, style, has a name and no value).
function shownProps() {
  const top = find(MAIN(), 'PerspectiveKeyEditor|BorderlessField').filter((c) => c.showing && /^props\.[^.:]+:(key|value)$/.test(c.name || ''));
  const keys = top.filter((c) => c.name.endsWith(':key')).sort((a, b) => a.y - b.y).map((c) => c.text);
  const values = Object.fromEntries(top.filter((c) => c.name.endsWith(':value')).map((c) => [c.name.slice(6, -6), c.text]));
  return { keys, values };
}
const entryFor = (label) =>paletteEntries().find((e) => e.group === 'Camera Driver' && Object.values(e.props).includes(label));

test('Palette: the Camera Driver group lists Camera Viewer and Camera Grid', async () => {
  await openView();
  await openPalette();
  const entries = await waitFor(() => paletteEntries().filter((e) => e.group === 'Camera Driver'), 10000, 'Camera Driver entries');
  shot('palette');
  const labels = entries.map((e) => Object.values(e.props)).flat();
  assert.ok(labels.includes('Camera Viewer'), `Camera Viewer not in the group: ${JSON.stringify(entries)}`);
  assert.ok(labels.includes('Camera Grid'), `Camera Grid not in the group: ${JSON.stringify(entries)}`);
  assert.equal(entries.length, 2, `the group holds other entries: ${JSON.stringify(entries)}`);
});

test('Palette: Camera Viewer dragged onto the view and saved lands in view.json', async () => {
  await openPalette();
  const e = await waitFor(() => entryFor('Camera Viewer'), 10000, 'the Camera Viewer entry');
  await drag(e.x, e.y, ...DROP.viewer);
  await waitFor(() => navRows().find((x) => x.text === 'CameraViewer' && x.depth === 7), 20000, 'CameraViewer in the component tree');
  await save();
  const c = await waitFor(() => saved(VIEWER), 20000, `${VIEWER} in the saved view.json`);
  assert.equal(c.meta.name, 'CameraViewer');
  shot('viewer-dropped');
});

test('Property Editor: a dropped Camera Viewer shows every prop of its schema, with its default', async () => {
  await select('CameraViewer');
  const { keys, values } = shownProps();
  const schema = JSON.parse(fs.readFileSync(path.join(REPO, 'common/src/main/resources/camera-viewer.props.json'), 'utf8')).properties;  assert.deepEqual(keys, Object.keys(schema), 'the Property Editor lists other props than the viewer\'s schema');
  // A number shows with a thousands separator (5,000).
  const wrong = Object.entries(schema).filter(([k, s]) => s.type && s.type !== 'object')
    .filter(([k, s]) => (typeof s.default === 'number' ? Number(values[k].replace(/,/g, '')) : values[k]) !== (typeof s.default === 'number' ? s.default : String(s.default)))
    .map(([k, s]) => `${k}: shows ${JSON.stringify(values[k])}, schema default ${JSON.stringify(s.default)}`);
  shot('viewer-props');
  assert.deepEqual(wrong, [], 'props whose shown value is not the schema default');
});

test('Palette: Camera Grid dragged onto the view and saved lands in view.json', async () => {
  await openPalette();
  const e = await waitFor(() => entryFor('Camera Grid'), 10000, 'the Camera Grid entry');
  await drag(e.x, e.y, ...DROP.grid);
  await waitFor(() => navRows().find((x) => x.text === 'CameraGrid' && x.depth === 7), 20000, 'CameraGrid in the component tree');
  await save();
  const c = await waitFor(() => saved(GRID), 20000, `${GRID} in the saved view.json`);
  assert.equal(c.meta.name, 'CameraGrid');
  assert.ok(saved(VIEWER), 'the viewer saved earlier is gone');
});

test('Property Editor: the viewer\'s objectFit and the grid\'s columns, saved', async () => {
  await select('CameraViewer');
  await edit('objectFit', 'cover');
  await select('CameraGrid');
  await edit('columns', '3');
  await save();
  await waitFor(() => saved(VIEWER).props?.objectFit === 'cover' && saved(GRID).props?.columns === 3, 20000, 'the edits in view.json')
    .catch(() => assert.fail(`view.json: ${JSON.stringify(components(viewJson().root).slice(1))}`));
});

test('Property Editor: a deviceName set in the Designer is saved as the view\'s own, with no error written into the view', async () => {
  await select('CameraViewer');
  await edit('deviceName', DEVICE);
  // Long enough for the Designer's preview to ask for a token and write any refusal it got.
  await sleep(8000);
  shot('device-name');
  await save();
  const v = await waitFor(() => saved(VIEWER).props?.deviceName === DEVICE && saved(VIEWER), 20000, 'deviceName in view.json');
  // status and error are outputs the component writes at run time. A refused camera writes
  // status "error" and "This camera was changed from the browser ..." into the preview, and the
  // Designer saves them into the view.
  assert.ok(!v.props.error, `the saved view carries an error: ${JSON.stringify(v.props)}`);
  assert.notEqual(v.props.status, 'error', `the saved view carries status error: ${JSON.stringify(v.props)}`);
  // The README picture: the palette open beside the view with both components on it.
  if (E.DZ_SHOTS && E.DZ_README) {
    await openPalette();
    await sleep(3000);
    fs.copyFileSync(shot('readme'), path.join(REPO, 'docs', 'images', 'designer-perspective-palette.png'));
  }
});

test('Session: the view saved from the Designer shows its camera in a signed-in session', async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 640 } });
    const tokens = [];
    page.on('request', (r) => { if (r.headers()['x-camera-token']) tokens.push(r.url()); });
    const t0 = Date.now();
    const step = (what) => console.log(`# session: ${what} at ${Math.round((Date.now() - t0) / 1000)} s`);
    await page.goto(`${state.url}/data/perspective/client/${PROJECT}/signin`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Sign in' }).click({ timeout: 60000 })
      .catch(async (e) => assert.fail(`no Sign in button at ${page.url()}: ${(await page.locator('body').innerText().catch(() => '')).slice(0, 300)} (${e.message.split('\n')[0]})`));
    step('sign-in form');
    await page.locator('input[name=username]').fill('admin');
    await page.keyboard.press('Enter');
    await page.locator('input[name=password]').fill(state.pass);
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Open the view' }).click({ timeout: 60000 });
    step('signed in, view opened');
    const viewer = page.locator(`[data-component="${VIEWER}"]`);
    // The overlay names the camera only while it is streaming; a refusal shows an alert instead.
    await viewer.getByText(DEVICE, { exact: true }).waitFor({ timeout: 120000 })
      .catch(async () => assert.fail(`the viewer never streamed ${DEVICE}: ${await viewer.innerText().catch(() => '')}`));
    step('streaming');
    const playing = await viewer.evaluate((el) => {
      const v = el.querySelector('video');
      const i = el.querySelector('img');
      return (v && v.style.display !== 'none' && v.videoWidth > 0) || (i && i.style.display !== 'none' && i.naturalWidth > 0);
    });
    assert.ok(playing, 'the viewer says streaming but shows no picture');
    assert.equal(await viewer.getByRole('alert').count(), 0, 'the viewer shows an alert');
    assert.ok(tokens.some((u) => u.includes(DEVICE)), `no request for ${DEVICE} carried a camera token: ${JSON.stringify(tokens)}`);
    if (E.DZ_SHOTS) await page.screenshot({ path: path.join(E.DZ_SHOTS, 'session.png') });
  } finally { await browser.close(); }
});
