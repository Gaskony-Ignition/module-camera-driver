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
