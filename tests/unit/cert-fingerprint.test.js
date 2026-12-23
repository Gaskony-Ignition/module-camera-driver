// The release run (CAMDRV_MODL) pre-accepts a signed module by the SHA-1 fingerprint of the
// signer's certificate, read from the .modl's certificates.p7b by tests/rig.js certFingerprint.
// That file comes in several forms; real signed .modl files carry concatenated PEM certificates
// despite the name. Each form, built from the same two throwaway TLS certificates, must give the
// first certificate's fingerprint (as openssl computes it), never the second's.
// Needs Docker only:  node --test tests/unit/cert-fingerprint.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { docker, AS_CALLER, certFingerprint } = require('../rig');

const OPENSSL_IMAGE = 'alpine/openssl:3.5.10';

// A minimal stored (uncompressed) zip, enough for a .modl's directory to be read by unzip.
function zip(file, entries) {
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, data] of Object.entries(entries)) {
    const n = Buffer.from(name); const crc = zlib.crc32(data) >>> 0;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(h, n, data); centrals.push(c, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals); const end = Buffer.alloc(22); const count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, cd, end]));
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'camdrv-certfp-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

let first; let second;
test.before(() => {
  // Two certificates (keys discarded) and every form of certificates.p7b made from them.
  const out = docker('run', '--rm', ...AS_CALLER, '-v', `${dir}:/o`, '-w', '/o', '--entrypoint', 'sh', OPENSSL_IMAGE, '-c', [
    'set -e',
    'openssl req -x509 -newkey rsa:2048 -nodes -keyout /dev/null -out c1.pem -days 1 -subj /CN=first 2>/dev/null',
    'openssl req -x509 -newkey rsa:2048 -nodes -keyout /dev/null -out c2.pem -days 1 -subj /CN=second 2>/dev/null',
    'cat c1.pem c2.pem > bundle.pem',
    'openssl x509 -in c1.pem -outform DER -out c1.der',
    'openssl crl2pkcs7 -nocrl -certfile bundle.pem -out p7.pem',
    'openssl crl2pkcs7 -nocrl -certfile bundle.pem -outform DER -out p7.der',
    'openssl x509 -in c1.pem -noout -fingerprint -sha1', 'openssl x509 -in c2.pem -noout -fingerprint -sha1',
  ].join('\n'));
  [first, second] = [...out.matchAll(/Fingerprint=([0-9A-F:]+)/g)].map((m) => m[1].replace(/:/g, '').toLowerCase());
  assert.ok(first && second && first !== second, `no fingerprints from openssl: ${out}`);
});

for (const [form, file] of [['concatenated PEM certificates (what signed .modl files carry)', 'bundle.pem'],
  ['one PEM certificate', 'c1.pem'], ['PEM PKCS#7', 'p7.pem'], ['DER PKCS#7', 'p7.der'], ['bare DER X.509', 'c1.der']]) {
  test(`fingerprint from ${form}`, () => {
    const modl = path.join(dir, `${file}.modl`);
    zip(modl, { 'module.xml': Buffer.from('<modules><module><id>x</id></module></modules>'), 'certificates.p7b': fs.readFileSync(path.join(dir, file)) });
    const fp = certFingerprint(modl);
    assert.notStrictEqual(fp, second, 'read the second certificate, not the signer\'s');
    assert.strictEqual(fp, first);
  });
}

test('a module that names a licence is refused (its acceptance is not recorded)', () => {
  const modl = path.join(dir, 'licence.modl');
  zip(modl, { 'module.xml': Buffer.from('<modules><module><license>l.html</license></module></modules>'), 'certificates.p7b': fs.readFileSync(path.join(dir, 'bundle.pem')) });
  assert.throws(() => certFingerprint(modl), /names a licence/);
});
