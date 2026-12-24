// go2rtc exposure on a running gateway with a camera streaming: which ports the bundled go2rtc
// listens on, on which interfaces, and whether anything can be read from them without the
// credentials only the module holds. Runs inside the rig (tests/run.js).
const test = require('node:test');
const assert = require('node:assert');
const t = require('./lib');

const DEV = 'ListenerCam';
let session;

// Every socket the go2rtc process owns, from /proc in the gateway container:
// [{ proto: 'tcp'|'udp', addr: '127.0.0.1'|'0.0.0.0'|'::'..., port }]. TCP only in LISTEN state.
function go2rtcSockets() {
  const out = t.inGateway(String.raw`
    pid=$(for p in /proc/[0-9]*; do [ "$(readlink $p/exe 2>/dev/null | xargs -r basename)" = go2rtc ] && basename $p; done | head -1)
    [ -n "$pid" ] || { echo NOPID; exit 0; }
    inodes=$(ls -l /proc/$pid/fd 2>/dev/null | sed -n 's/.*socket:\[\([0-9]*\)\]/\1/p' | tr '\n' '|')
    for f in tcp tcp6 udp udp6; do [ -r /proc/net/$f ] && awk -v f=$f -v ino="|$inodes" 'NR>1 && index(ino, "|"$10"|") {print f, $2, $4}' /proc/net/$f; done; true`);
  if (out.includes('NOPID')) throw new Error('go2rtc is not running in the gateway');
  return out.trim().split('\n').filter(Boolean).map((line) => {
    const [f, local, st] = line.split(' ');
    const [hex, portHex] = local.split(':');
    let addr;
    if (hex.length === 8) addr = hex.match(/../g).reverse().map((h) => parseInt(h, 16)).join('.');
    else addr = /^0+$/.test(hex) ? '::' : (hex === '00000000000000000000000001000000' ? '::1' : hex);
    return { proto: f.startsWith('tcp') ? 'tcp' : 'udp', addr, port: parseInt(portHex, 16), state: st };
  }).filter((s) => s.proto === 'udp' || s.state === '0A');
}

test.before(async () => {
  session = await t.login();
  await t.createDevice(session.page, DEV, { rtsp: true, rtspUrl: `rtsp://${t.ENV.rtspIp}:8554/cam1`, onvif: false, snapshot: false });
  // Ask for a snapshot so the device's stream is registered and running in go2rtc.
  await t.until(async () => (await t.api(session.ctx, 'GET', `/data/camera-driver/snapshot?device=${DEV}`)).status === 200, 90000, 'a snapshot from go2rtc');
});
test.after(async () => {
  // (No session when a TEST_PATTERN matched none of these tests and before() never ran.)
  if (session) await t.deleteDevice(session.page, DEV).catch(() => {});
  await t.closeBrowser();
});

test('go2rtc listens only on loopback for its API and on 8555 for WebRTC media', () => {
  const socks = go2rtcSockets();
  const listed = socks.map((s) => `${s.proto} ${s.addr}:${s.port}`).sort();
  console.log('go2rtc sockets:', listed.join(', '));
  const tcp = socks.filter((s) => s.proto === 'tcp');
  assert.deepStrictEqual(tcp.filter((s) => s.port === 1984).map((s) => s.addr), ['127.0.0.1'], 'API must listen on 127.0.0.1 only');
  for (const s of tcp) {
    assert.ok(s.port === 1984 || s.port === 8555, `unexpected TCP listener ${s.addr}:${s.port}`);
  }
  for (const s of socks.filter((x) => x.proto === 'udp')) {
    assert.ok(s.port === 8555 || s.addr === '127.0.0.1', `unexpected UDP socket ${s.addr}:${s.port}`);
  }
  assert.ok(!socks.some((s) => s.port === 8554), 'RTSP (8554) must not listen');
  assert.ok(!socks.some((s) => s.port === 8443), 'SRTP (8443) must not listen');
});

test('from the LAN, go2rtc API, RTSP and SRTP ports are closed', () => {
  const out = t.fromLan(`
import socket
for port in (1984, 8554, 8443):
    s = socket.socket(); s.settimeout(3)
    print(port, 'open' if s.connect_ex(('${t.ENV.gatewayIp}', port)) == 0 else 'closed')
    s.close()
`);
  console.log(out.trim().replace(/\n/g, '; '));
  for (const port of [1984, 8554, 8443]) assert.match(out, new RegExp(`${port} closed`), `${port} reachable from the LAN`);
});

test('from the LAN, an RTSP DESCRIBE for the camera gets no stream', () => {
  const out = t.fromLan(`
import socket
s = socket.socket(); s.settimeout(5)
try:
    s.connect(('${t.ENV.gatewayIp}', 8554))
    s.sendall(b'DESCRIBE rtsp://${t.ENV.gatewayIp}:8554/${DEV} RTSP/1.0\\r\\nCSeq: 1\\r\\n\\r\\n')
    print(s.recv(4096).decode('latin-1').split('\\r\\n')[0])
except OSError as e:
    print('refused', e)
`);
  console.log(out.trim());
  assert.doesNotMatch(out, /RTSP\/1.0 200/, 'the camera stream was readable over RTSP without credentials');
});

test('on the gateway host, the go2rtc API refuses callers without its credentials', () => {
  // Another process on the same host: loopback, no Authorization, then a wrong one.
  const req = (extra) => t.inGateway(String.raw`exec 3<>/dev/tcp/127.0.0.1/1984 && printf 'GET /api/streams HTTP/1.0\r\nHost: 127.0.0.1\r\n${extra}\r\n' >&3 && head -c 4096 <&3`);
  const none = req('');
  // An endpoint the module does not use must not exist at all, password or not.
  const config = t.inGateway(String.raw`exec 3<>/dev/tcp/127.0.0.1/1984 && printf 'GET /api/config HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n' >&3 && head -c 2048 <&3`);
  assert.match(config.split('\r\n')[0], / (401|404) /, 'go2rtc /api/config answered');
  assert.doesNotMatch(config, /rtsp:\/\/|api:/, 'go2rtc configuration leaked');
  const wrong = req('Authorization: Basic YWRtaW46YWRtaW4=\\r\\n');
  console.log('no credentials:', none.split('\r\n')[0], '| wrong credentials:', wrong.split('\r\n')[0]);
  for (const r of [none, wrong]) {
    assert.match(r.split('\r\n')[0], / 401 /, 'go2rtc API answered without valid credentials');
    assert.doesNotMatch(r, /rtsp:\/\//, 'stream source URLs leaked');
  }
});

test('go2rtc.yaml, which holds the API password, is readable by its owner only', () => {
  const mode = t.inGateway('stat -c %a /usr/local/bin/ignition/data/camera-driver/go2rtc/go2rtc.yaml').trim();
  assert.strictEqual(mode, '600');
});

// The PIDs of every go2rtc process in the gateway container.
function go2rtcPids() {
  const out = t.inGateway(String.raw`for p in /proc/[0-9]*; do [ "$(readlink $p/exe 2>/dev/null | xargs -r basename)" = go2rtc ] && basename $p; done; true`);
  return out.split('\n').filter(Boolean).map(Number);
}

// Reads the first bytes of the device's fMP4 stream through the module's /stream route (which
// is go2rtc's MP4 output), then hangs up.
async function streamBytes() {
  const cookie = (await session.ctx.cookies(t.GW)).map((c) => `${c.name}=${c.value}`).join('; ');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    const r = await fetch(`${t.GW}/data/camera-driver/stream?device=${DEV}`, { headers: { cookie }, signal: ac.signal });
    if (r.status !== 200 || !/^video\/mp4/.test(r.headers.get('content-type') || '')) return 0;
    const reader = r.body.getReader();
    let n = 0;
    while (n < 1024) { const { value, done } = await reader.read(); if (done) break; n += value.length; }
    return n;
  } finally { clearTimeout(timer); ac.abort(); }
}

// Runs last in this file: it kills go2rtc. Each restart used to add one more monitor thread, so
// the second exit started two go2rtc processes (review 8, item A). After two kills there must
// be exactly one go2rtc, holding the API port, and the camera must still stream.
test('go2rtc killed twice: the module restarts exactly one go2rtc, and the camera still streams', async () => {
  const since = new Date(Date.now() - 5000).toISOString();
  for (let kill = 1; kill <= 2; kill++) {
    const before = go2rtcPids();
    assert.strictEqual(before.length, 1, `before kill ${kill}: ${before.length} go2rtc processes`);
    // First a SIGKILL (no output at all), then a SIGQUIT: the Go runtime prints a goroutine dump
    // and exits with code 2, as a panic does, so the second exit shows the output is logged.
    t.inGateway(`kill -${kill === 1 ? 'KILL' : 'QUIT'} ${before[0]}`);
    await t.until(() => { const p = go2rtcPids(); return p.length && !p.includes(before[0]); }, 30000, `go2rtc restarted after kill ${kill}`);
    // Every monitor that saw the exit relaunches after its own back-off (2 s, 4 s, 8 s, ...),
    // so watch for 20 s: more than one go2rtc at any point is the fault.
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      const p = go2rtcPids();
      assert.ok(p.length <= 1, `after kill ${kill}: ${p.length} go2rtc processes`);
      await t.sleep(1000);
    }
    assert.strictEqual(go2rtcPids().length, 1, `after kill ${kill}: go2rtc is not running`);
  }
  // The one go2rtc holds the API port (a second one could not bind it), and the stream plays.
  const socks = go2rtcSockets();
  assert.ok(socks.some((s) => s.proto === 'tcp' && s.port === 1984), 'the running go2rtc does not hold the API port');
  const n = await t.until(streamBytes, 60000, `the ${DEV} stream after the restarts`);
  console.log(`stream after two restarts: ${n} bytes`);
  await t.sleep(5000); // past the snapshot route's 4 s cache
  await t.until(async () => (await t.api(session.ctx, 'GET', `/data/camera-driver/snapshot?device=${DEV}`)).status === 200, 60000, 'a snapshot after the restarts');
  // Each exit is logged at WARN, the SIGQUIT one with the head of the dump go2rtc printed, so a
  // panic's message is kept; and the log holds neither the camera's password nor the go2rtc API
  // password. Nothing from the log is printed. (wrapper.log is the container's stdout.)
  const log = t.docker('logs', '--since', since, t.ENV.container);
  const lines = log.split('\n');
  const warn = (code) => lines.findIndex((l) => l.includes(`go2rtc process exited unexpectedly with code: ${code}`));
  assert.ok(warn(137) >= 0, 'no warning for the SIGKILL exit (137)');
  const q = warn(2);
  assert.ok(q >= 0, 'no warning for the SIGQUIT exit (2)');
  assert.match(lines[q], /its last output:/, 'the SIGQUIT exit was logged without go2rtc\'s output');
  assert.match(lines[q + 1] || '', /SIGQUIT: quit/, 'the head of go2rtc\'s dump is not the first output line logged');
  assert.ok(lines.slice(q + 1, q + 40).some((l) => /goroutine /.test(l)), 'no goroutine lines after the SIGQUIT warning');
  const apiPass = t.inGateway(`sed -n 's/^ *password: *//p' /usr/local/bin/ignition/data/camera-driver/go2rtc/go2rtc.yaml | head -1 | tr -d '"'`).trim();
  assert.ok(apiPass.length >= 16, 'no go2rtc API password read');
  assert.ok(!log.includes(t.ENV.cam.pass), 'the gateway log holds the camera password');
  assert.ok(!log.includes(encodeURIComponent(t.ENV.cam.pass)), 'the gateway log holds the camera password, URL-encoded');
  assert.ok(!log.includes(apiPass), 'the gateway log holds the go2rtc API password');
});
