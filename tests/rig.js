// A throwaway Ignition 8.3 gateway in Docker with the unsigned Camera Driver module installed,
// plus simulated cameras on the same Docker network. Everything the rig starts is removed when
// the run ends, pass or fail (KEEP_RIG=1 leaves it up for debugging).
//
// How 8.3 takes a third-party module (verified against inductiveautomation/ignition:8.3.10):
//   1. the .modl sits in user-lib/modules, owned by the ignition user;
//   2. data/modules.json has an entry { filename, onStartup: "enabled" };
//   3. an unsigned module also needs -Dignition.allowunsignedmodules=true (passed after `--`
//      in the container arguments) and, on the next start, the commissioning screen asks to
//      trust the unsigned certificate and accept the licence; commission() clicks through it.
//   A signed module (CAMDRV_MODL, the release run) is run without that flag and pre-accepted
//   instead: the file in data/var/ignition/modl and its modules.json entry carrying the
//   signer's certificate fingerprint (see withRig).
//
// The cameras:
//   camdrv-rtsp  MediaMTX with ffmpeg test patterns at rtsp://<ip>:8554/cam1 and /cam2
//   camdrv-cam   tests/fake_camera.py: ONVIF device/media/PTZ, JPEG snapshot, MJPEG, with real
//                credential checks (WS-UsernameToken digest for SOAP, Basic for HTTP)
//   camdrv-other a second fake on another address, used to prove credentials are not sent to a
//                host the device is not configured for (it records every Authorization it sees)
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
// Pinned 23/12/2026 from Docker Hub; bump deliberately.
const IMAGE = process.env.IGNITION_IMAGE || 'inductiveautomation/ignition:8.3.10';
const PY_IMAGE = 'python:3.15.3-alpine';
const MTX_IMAGE = 'bluenviron/mediamtx:1.23.0-ffmpeg';
const OPENSSL_IMAGE = 'alpine/openssl:3.5.10';
const HOME = '/usr/local/bin/ignition';
const NET = 'camdrv-e2e';
// A fixed subnet, so one helper container can have a known address: the gateway is told to
// trust it as a reverse proxy (camera.driver.trustedProxies), and a test security zone covers it.
const SUBNET = '10.213.77.0/24';
const PROXY_IP = '10.213.77.250';
const GW_NAME = 'camdrv-gateway';

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10 * 60 * 1000, ...opts });
  if (r.status !== 0 && !opts.allowFail) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status}):\n${r.stdout}${r.stderr}`);
  return (r.stdout || '') + (r.stderr || '');
}
const docker = (...a) => sh('docker', a).trim();
// Containers that write into a host directory run as the calling user, so everything they leave
// behind belongs to whoever ran the suite (as root they would leave root-owned files that a
// normal user cannot read or delete). HOME points somewhere writable for that unnamed user.
const AS_CALLER = process.getuid ? ['--user', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/tmp'] : [];
const ipOf = (name) => docker('inspect', name, '--format', `{{(index .NetworkSettings.Networks "${NET}").IPAddress}}`);

// The module under test: CAMDRV_MODL=/absolute/path/to/a.modl (the release run; it must be
// signed), otherwise the one unsigned build in build/.
function findModl() {
  // Set but empty is refused too: falling back to the unsigned build would pass a release run.
  if (process.env.CAMDRV_MODL !== undefined) {
    const f = process.env.CAMDRV_MODL;
    if (!path.isAbsolute(f) || !fs.existsSync(f)) throw new Error(`CAMDRV_MODL must be an absolute path to an existing .modl: ${f}`);
    return f;
  }
  const dir = path.join(REPO, 'build');
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^CameraDriver-.*\.unsigned\.modl$/.test(f)) : [];
  if (found.length !== 1) throw new Error(`expected one CameraDriver-*.unsigned.modl in build/ (run ./gradlew build), found ${found.length}`);
  return path.join(dir, found[0]);
}

// A signed .modl carries its signature entries (signatures.properties, certificates.p7b) in the
// zip; their names appear verbatim in the zip directory. Unsigned builds have neither.
function isSigned(modl) {
  const buf = fs.readFileSync(modl);
  return buf.includes('signatures.properties') && buf.includes('certificates.p7b');
}

// The SHA-1 fingerprint (lowercase hex) of the signer's certificate: the first certificate in
// the .modl's certificates.p7b, which may be concatenated PEM certificates, PEM PKCS#7, a DER
// PKCS#7 chain or a bare DER X.509. Read
// with openssl in a container (the harness needs only Docker and Node). Also refuses a module
// that names a licence, whose acceptance hash this harness does not write.
function certFingerprint(modl) {
  const script = [
    'set -e', 'cd /tmp', 'unzip -o -q /m/x.modl certificates.p7b module.xml',
    'if grep -qi "<license" module.xml; then echo LICENSE; exit 0; fi',
    // In this order: PEM certificates (what real signed .modl files carry, despite the name;
    // openssl x509 reads the first block), PEM PKCS#7, DER PKCS#7, bare DER X.509.
    'if grep -q -- "-----BEGIN CERTIFICATE-----" certificates.p7b; then cat certificates.p7b;'
      + ' elif grep -q -- "-----BEGIN PKCS7-----" certificates.p7b; then openssl pkcs7 -print_certs -in certificates.p7b;'
      + ' else openssl pkcs7 -inform DER -print_certs -in certificates.p7b 2>/dev/null || openssl x509 -inform DER -in certificates.p7b; fi'
      + ' | openssl x509 -noout -fingerprint -sha1',
  ].join('\n');
  const out = docker('run', '--rm', ...AS_CALLER, '-v', `${modl}:/m/x.modl:ro`, '--entrypoint', 'sh', OPENSSL_IMAGE, '-c', script);
  if (out.includes('LICENSE')) throw new Error('module.xml names a licence: the signed route does not record licence acceptance (licenseAgreementHash)');
  const m = /Fingerprint=([0-9A-F:]+)/i.exec(out);
  if (!m) throw new Error(`no certificate fingerprint read from certificates.p7b: ${out}`);
  return m[1].replace(/:/g, '').toLowerCase();
}

// StatusPing says RUNNING while a module waiting for acceptance still parks the gateway;
// /system/gwinfo's ContextStatus does not.
async function contextStatus(url) {
  try { return /ContextStatus=(\w+)/.exec(await (await fetch(`${url}/system/gwinfo`)).text())?.[1]; } catch (_) { return undefined; }
}

async function status(url) {
  try { return await (await fetch(`${url}/StatusPing`)).json(); } catch (_) { return {}; }
}
async function until(url, pred, what, seconds = 300) {
  for (let i = 0; i < seconds / 2; i++) {
    const s = await status(url);
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`gateway never reached: ${what}`);
}

async function commission(url) {
  const { chromium } = require('playwright');
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    await p.goto(`${url}/welcome`, { waitUntil: 'networkidle' });
    await p.getByText('Trust', { exact: true }).click();
    await p.getByRole('button', { name: 'Trust Unsigned Module' }).click();
    // This module ships no licence file, so there is normally no licence to accept; handle one
    // if a future build adds it rather than hanging on a step that is not there.
    const review = p.getByText('Review', { exact: true });
    if (await review.count()) {
      await review.click();
      await p.getByText('I accept the terms in the License Agreement.').click();
      await p.getByRole('button', { name: 'Accept License' }).click();
    }
    await p.getByRole('button', { name: 'Finish Setup' }).click();
    await p.getByRole('button', { name: 'Start Gateway' }).click();
    await p.waitForTimeout(1500);
  } finally { await b.close(); }
}

function removeAll() {
  for (const c of [GW_NAME, 'camdrv-rtsp', 'camdrv-cam', 'camdrv-other']) sh('docker', ['rm', '-f', c], { allowFail: true });
  sh('docker', ['network', 'rm', NET], { allowFail: true });
}

// The camera's own password is random per run and never printed. It deliberately contains the
// characters that break a hand-built rtsp://user:pass@host URL (@ : / #).
// MediaMTX accepts such a password only in its hashed form (sha256:<base64>), and its own
// character check still applies to that base64, which must therefore contain no '/'.
const mtxHash = (p) => crypto.createHash('sha256').update(p).digest('base64');
function cameraPassword() {
  for (;;) {
    const p = 'p@ss:w/rd#' + crypto.randomBytes(6).toString('hex');
    if (!mtxHash(p).includes('/')) return p;
  }
}

function startCameras(cam) {
  const jpegDir = fs.mkdtempSync(path.join(os.tmpdir(), 'camdrv-jpeg-'));
  // The snapshot the fake camera serves: one frame of the same ffmpeg test pattern.
  docker('run', '--rm', ...AS_CALLER, '-v', `${jpegDir}:/out`, '--entrypoint', 'ffmpeg', MTX_IMAGE, '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360', '-frames:v', '1', '/out/cam.jpg');
  const feed = (src) => `ffmpeg -re -f lavfi -i ${src}=size=640x360:rate=15 -c:v libx264 -preset ultrafast -tune zerolatency -g 15 -pix_fmt yuv420p -f rtsp rtsp://localhost:8554/$MTX_PATH`;
  docker('run', '-d', '--name', 'camdrv-rtsp', '--network', NET,
    '-e', 'MTX_RTMP=no', '-e', 'MTX_HLS=no', '-e', 'MTX_WEBRTC=no', '-e', 'MTX_SRT=no', '-e', 'MTX_API=no',
    // The RTSP source asks for the same credentials as the camera, so a URL with a badly
    // encoded password fails to open rather than passing by accident.
    '-e', `MTX_AUTHINTERNALUSERS_0_USER=${cam.user}`, '-e', `MTX_AUTHINTERNALUSERS_0_PASS=sha256:${mtxHash(cam.pass)}`,
    '-e', 'MTX_AUTHINTERNALUSERS_0_PERMISSIONS_0_ACTION=read',
    '-e', 'MTX_AUTHINTERNALUSERS_1_USER=any', '-e', 'MTX_AUTHINTERNALUSERS_1_IPS_0=127.0.0.1/32',
    '-e', 'MTX_AUTHINTERNALUSERS_1_PERMISSIONS_0_ACTION=publish',
    '-e', `MTX_PATHS_CAM1_RUNONDEMAND=${feed('testsrc2')}`, '-e', 'MTX_PATHS_CAM1_RUNONDEMANDRESTART=yes',
    '-e', `MTX_PATHS_CAM2_RUNONDEMAND=${feed('smptebars')}`, '-e', 'MTX_PATHS_CAM2_RUNONDEMANDRESTART=yes',
    MTX_IMAGE);
  const rtspIp = ipOf('camdrv-rtsp');
  // A self-signed certificate for the fake camera's HTTPS port (no CA will vouch for it).
  docker('run', '--rm', ...AS_CALLER, '-v', `${jpegDir}:/out`, OPENSSL_IMAGE, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', '/out/key.pem', '-out', '/out/cert.pem', '-days', '2', '-subj', '/CN=fakecam');
  for (const [name, ptz] of [['camdrv-cam', '1'], ['camdrv-other', '0']]) {
    docker('create', '--name', name, '--network', NET, '-e', `CAM_USER=${cam.user}`, '-e', `CAM_PASS=${cam.pass}`,
      '-e', `RTSP_HOST=${rtspIp}`, '-e', `PTZ=${ptz}`, PY_IMAGE, 'python3', '-I', '/fake_camera.py', '80', '/cam.jpg');
    docker('cp', path.join(__dirname, 'fake_camera.py'), `${name}:/fake_camera.py`);
    docker('cp', path.join(jpegDir, 'cam.jpg'), `${name}:/cam.jpg`);
    fs.mkdirSync(path.join(jpegDir, 'tls'), { recursive: true });
    for (const f of ['cert.pem', 'key.pem']) fs.copyFileSync(path.join(jpegDir, f), path.join(jpegDir, 'tls', f));
    docker('cp', path.join(jpegDir, 'tls'), `${name}:/tls`);
    docker('start', name);
  }
  fs.rmSync(jpegDir, { recursive: true, force: true });
  return { rtspIp, camIp: ipOf('camdrv-cam'), otherIp: ipOf('camdrv-other') };
}

// Brings up the gateway with the module and the cameras, runs fn(env), removes everything.
async function withRig(fn) {
  const port = process.env.GATEWAY_PORT || '8088';
  const url = `http://localhost:${port}`;
  const password = crypto.randomBytes(15).toString('base64url');
  const cam = { user: 'camuser', pass: cameraPassword() };
  const modl = findModl();
  const signed = isSigned(modl);
  // CAMDRV_MODL is the release run: an unsigned file there means signing failed, and running it
  // with unsigned modules allowed would pass a release that no gateway will load as shipped.
  if (process.env.CAMDRV_MODL !== undefined && !signed) throw new Error(`CAMDRV_MODL is not signed (no signatures.properties / certificates.p7b): ${modl}`);
  console.log(`module under test: ${modl} (${signed ? 'signed' : 'unsigned'})`);
  removeAll();
  docker('network', 'create', '--subnet', SUBNET, NET);
  try {
    const ips = startCameras(cam);
    docker('run', '-d', '--name', GW_NAME, '--network', NET, '-p', `${port}:8088`, '-m', '3g',
      '-e', 'ACCEPT_IGNITION_EULA=Y', '-e', 'GATEWAY_ADMIN_USERNAME=admin', '-e', `GATEWAY_ADMIN_PASSWORD=${password}`,
      '-e', 'IGNITION_EDITION=standard', '-e', 'TZ=UTC',
      IMAGE, '-n', 'camdrv', '-m', '2048', '--', ...(signed ? [] : ['-Dignition.allowunsignedmodules=true']),
      `-Dcamera.driver.trustedProxies=${PROXY_IP}`);
    await until(url, (s) => s.state === 'RUNNING', 'RUNNING after first start');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'camdrv-e2e-'));
    docker('cp', `${GW_NAME}:${HOME}/data/modules.json`, path.join(tmp, 'modules.json'));
    const mj = JSON.parse(fs.readFileSync(path.join(tmp, 'modules.json'), 'utf8'));
    let modDir;
    if (signed) {
      // A signed module is accepted the way the gateway records an acceptance (measured on
      // 8.3.10 by the module lead): the file in data/var/ignition/modl, its entry carrying the
      // signer's certificate fingerprint. The welcome page shows no trust step for it.
      modDir = `${HOME}/data/var/ignition/modl`;
      const dest = `${modDir}/${path.basename(modl)}`;
      // As the gateway's own user: the parents exist and are its own, so nothing is left root-owned.
      docker('exec', GW_NAME, 'mkdir', '-p', modDir);
      docker('cp', modl, `${GW_NAME}:${dest}`);
      mj['com.gaskony.camera.opcua'] = { filename: dest, onStartup: 'enabled', certFingerprint: certFingerprint(modl) };
    } else {
      modDir = `${HOME}/user-lib/modules`;
      docker('cp', modl, `${GW_NAME}:${modDir}/CameraDriver.modl`);
      mj['com.gaskony.camera.opcua'] = { filename: `${modDir}/CameraDriver.modl`, onStartup: 'enabled' };
    }
    fs.writeFileSync(path.join(tmp, 'modules.json'), JSON.stringify(mj, null, 2));
    docker('cp', path.join(tmp, 'modules.json'), `${GW_NAME}:${HOME}/data/modules.json`);
    // A device saved by a 3.x module under the device type 4.0.0 removed (com.onvif.driver.Camera),
    // as an upgraded gateway has it on disk; devices.test.js checks what the gateway makes of it.
    // (The gateway's own API refuses to create one: the type no longer exists.)
    const legacy = path.join(tmp, 'LegacyCam');
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, 'config.json'), JSON.stringify({
      profile: { browsePath: '', type: 'com.onvif.driver.Camera' },
      settings: { general: { enabled: true }, connection: { ipAddress: ips.camIp, port: 80, timeout: 5, username: '' },
        streams: { enableMjpeg: false, enableOnvif: true, enableRtsp: false, enableSnapshot: true },
        advanced: { mjpegUrl: '', pollInterval: 2, rtspUrl: '', snapshotUrl: '', sslValidationMode: 'STRICT', useHttps: false } },
    }, null, 2));
    fs.writeFileSync(path.join(legacy, 'resource.json'), JSON.stringify({ scope: 'A', description: '', version: 1, restricted: false, overridable: true, files: ['config.json'], attributes: { enabled: true } }, null, 2));
    const devDir = `${HOME}/data/config/resources/core/com.inductiveautomation.opcua/device`;
    docker('exec', GW_NAME, 'mkdir', '-p', devDir);
    docker('cp', legacy, `${GW_NAME}:${devDir}/LegacyCam`);
    // The Perspective test project (tests/fixture.js), built fresh for every rig.
    const fixture = require('./fixture').build(tmp);
    docker('cp', fixture, `${GW_NAME}:${HOME}/data/projects/CameraTest`);
    docker('exec', '-u', '0', GW_NAME, 'chown', '-R', 'ignition:ignition', modDir, `${HOME}/data/modules.json`, `${HOME}/data/projects`, `${devDir}/LegacyCam`);
    fs.rmSync(tmp, { recursive: true, force: true });
    docker('restart', GW_NAME);
    if (signed) {
      for (let i = 0; i < 150 && (await contextStatus(url)) !== 'RUNNING'; i++) await new Promise((r) => setTimeout(r, 2000));
      const cs = await contextStatus(url);
      if (cs !== 'RUNNING') throw new Error(`gateway never reached ContextStatus=RUNNING with the signed module (last: ${cs})`);
      if (docker('inspect', GW_NAME, '--format', '{{json .Args}}').includes('allowunsignedmodules')) throw new Error('the signed run passed the unsigned-modules flag');
    } else {
      await until(url, (s) => s.details === 'COMMISSIONING', 'the commissioning screen for the unsigned module');
      await commission(url);
      await until(url, (s) => s.state === 'RUNNING' && !s.details, 'RUNNING with the module');
    }
    for (let i = 0; i < 60; i++) { // the module's routes answer once it has started
      const r = await fetch(`${url}/data/camera-driver/health`).catch(() => null);
      if (r && r.status !== 404) break;
      if (i === 59) throw new Error('the module never started: its routes still answer 404 (quarantined, faulted or not loaded)');
      await new Promise((r2) => setTimeout(r2, 2000));
    }
    return await fn({ url, adminPassword: password, cam, ...ips, gatewayIp: ipOf(GW_NAME), proxyIp: PROXY_IP, container: GW_NAME, network: NET, pyImage: PY_IMAGE });
  } finally {
    if (!process.env.KEEP_RIG) removeAll();
  }
}

module.exports = { withRig, sh, docker, REPO, GW_NAME, NET, PY_IMAGE, HOME, AS_CALLER, certFingerprint, findModl, isSigned, commission };
