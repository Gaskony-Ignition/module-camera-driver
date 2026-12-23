// OPC UA client for tests/opc.test.js. The gateway's OPC UA server listens on 127.0.0.1 only
// and requires Basic256Sha256 with a user name, so the test runs this inside the gateway
// container's network namespace (node:22 image, tests/ mounted read-only at /t, its certificate
// store at PKI_DIR) with node-opcua.
//
//   E='{"user":..,"pass":..}' Q='{"read":[["Devices","[Cam]","DeviceInfo","Model"]],"write":[...]}' node opc-client.js
// Paths are browse names from the Objects folder. Prints one JSON object:
//   { browse: [{ path, names }], read: [{ path, value, status }], write: [{ path, status }], sample: [values] }
// or { error }.
const path = require('node:path');
const opcua = require(path.join(__dirname, 'node_modules', 'node-opcua'));
const { OPCUAClient, MessageSecurityMode, SecurityPolicy, UserTokenType, AttributeIds, DataType, OPCUACertificateManager } = opcua;

const env = JSON.parse(process.env.E);
const q = JSON.parse(process.env.Q || '{}');

async function nodeAt(session, names) {
  let node = 'ns=0;i=85'; // Objects
  for (const name of names) {
    const br = await session.browse(node);
    const hit = br.references.find((r) => r.browseName.name === name || r.displayName.text === name);
    if (!hit) throw new Error(`no ${name} under ${node}: ${br.references.map((r) => r.browseName.name).join(', ')}`);
    node = hit.nodeId.toString();
  }
  return node;
}

(async () => {
  const certificateManager = new OPCUACertificateManager({ rootFolder: process.env.PKI_DIR || path.join(__dirname, '.opc-pki'), automaticallyAcceptUnknownCertificate: true });
  const client = OPCUAClient.create({
    applicationName: 'camera-driver-tests', securityMode: MessageSecurityMode.SignAndEncrypt,
    securityPolicy: SecurityPolicy.Basic256Sha256, endpointMustExist: false, clientCertificateManager: certificateManager,
    connectionStrategy: { maxRetry: 0 },
  });
  await client.connect('opc.tcp://127.0.0.1:62541');
  const session = await client.createSession({ type: UserTokenType.UserName, userName: env.user, password: env.pass });
  const out = { read: [], write: [], browse: [] };
  for (const p of q.browse || []) {
    const br = await session.browse(await nodeAt(session, p));
    out.browse.push({ path: p.join('/'), names: br.references.map((r) => r.browseName.name) });
  }
  for (const p of q.read || []) {
    const nodeId = await nodeAt(session, p);
    const dv = await session.read({ nodeId, attributeId: AttributeIds.Value });
    out.read.push({ path: p.join('/'), value: dv.value && dv.value.value, status: dv.statusCode.name });
  }
  for (const w of q.write || []) {
    const nodeId = await nodeAt(session, w.path);
    const status = await session.write({ nodeId, attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType[w.type || 'Double'], value: w.value } } });
    out.write.push({ path: w.path.join('/'), status: status.name });
  }
  // sample: { path, ms, every } reads one node every `every` ms for `ms` ms (how often it changes).
  if (q.sample) {
    const nodeId = await nodeAt(session, q.sample.path);
    out.sample = [];
    for (const end = Date.now() + q.sample.ms; Date.now() < end;) {
      const dv = await session.read({ nodeId, attributeId: AttributeIds.Value });
      const v = dv.value && dv.value.value;
      // An Int64 arrives as [high, low] 32-bit words; a DateTime as a Date.
      out.sample.push(Array.isArray(v) ? v[0] * 2 ** 32 + v[1] : v instanceof Date ? v.getTime() : Number(v));
      await new Promise((r) => setTimeout(r, q.sample.every));
    }
  }
  await session.close();
  await client.disconnect();
  console.log(JSON.stringify(out));
})().catch((e) => { console.log(JSON.stringify({ error: e.message })); process.exit(0); });
