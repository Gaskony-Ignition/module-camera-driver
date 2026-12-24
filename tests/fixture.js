// Builds the CameraTest Perspective project: one page per case under /c/<name>, each a view with
// the camera component(s) under test, a sign-in button, and labels that show the component's
// outputs and events, so a test reads what a view designer would bind to.
const fs = require('node:fs');
const path = require('node:path');

const PERSP = 'com.inductiveautomation.perspective';
const VIEWER = 'cam.display.camera-viewer';
const GRID = 'cam.display.camera-grid';

const bind = (p, bidirectional = false) => ({ binding: { config: { ...(bidirectional ? { bidirectional: true } : {}), path: p }, type: 'property' } });
const script = (body) => ({ config: { script: `\t${body}\n` }, scope: 'G', type: 'script' });
const label = (name, p) => ({ meta: { name }, position: { basis: '22px', grow: 0, shrink: 0 },
  propConfig: { 'props.text': { binding: { config: { expression: `toStr({${p}})` }, type: 'expr' } } }, props: { text: '' }, type: 'ia.display.label' });
const button = (name, text, body) => ({ events: { component: { onActionPerformed: script(body) } }, meta: { name },
  position: { basis: '30px', grow: 0, shrink: 0 }, props: { text }, type: 'ia.input.button' });

function viewerView(props) {
  return {
    custom: { status: '', error: '', transport: '', events: 0, lastEvent: '', errors: 0 },
    params: {},
    props: { defaultSize: { height: 640, width: 1366 } },
    root: {
      children: [
        button('SignIn', 'Sign in', 'system.perspective.login()'),
        button('SignOut', 'Sign out', 'system.perspective.logout()'),
        // Leaves the camera page inside the same session (the client stays loaded).
        button('Leave', 'Leave page', "system.perspective.navigate('/c/empty')"),
        // Points the viewer at another camera the way a view would (a script, not the browser).
        button('Switch', 'Switch camera', "self.getSibling('Viewer').props.deviceName = 'BadCam2'"),
        // What a binding does when it starts after the viewer has already written its outputs:
        // puts the view's (empty) values into them.
        button('Clear', 'Clear outputs', "self.view.custom.status = ''\n\tself.view.custom.error = ''\n\tself.view.custom.lastEvent = 'cleared'"),
        label('Status', 'view.custom.status'),
        label('Error', 'view.custom.error'),
        label('Transport', 'view.custom.transport'),
        label('Events', 'view.custom.events'),
        label('LastEvent', 'view.custom.lastEvent'),
        label('Errors', 'view.custom.errors'),
        {
          meta: { name: 'Viewer' },
          // Clear of the Perspective app bar's handle at the bottom of a 1366 x 640 page, which
          // otherwise takes the clicks meant for the viewer's save button: 5 buttons x 30 px and
          // 6 labels x 22 px above it end at 282 px, so the viewer ends at 582 px. Recheck when
          // adding a control above it.
          position: { basis: '300px', grow: 0, shrink: 0 },
          props,
          // The outputs, bound back to the view so the labels above can show them.
          propConfig: {
            'props.status': bind('view.custom.status', true),
            'props.error': bind('view.custom.error', true),
            'props.transport': bind('view.custom.transport', true),
          },
          events: {
            component: {
              onStatusChange: script("self.view.custom.events = self.view.custom.events + 1\n\tself.view.custom.lastEvent = event.status"),
              onError: script('self.view.custom.errors = self.view.custom.errors + 1'),
            },
          },
          type: VIEWER,
        },
      ],
      meta: { name: 'root' },
      props: { direction: 'column', style: { height: '100%', overflow: 'hidden', width: '100%' } },
      type: 'ia.container.flex',
    },
  };
}

function gridView(props) {
  return {
    custom: {},
    params: {},
    props: { defaultSize: { height: 640, width: 1366 } },
    root: {
      children: [
        button('SignIn', 'Sign in', 'system.perspective.login()'),
        { meta: { name: 'Grid' }, position: { basis: '480px', grow: 0, shrink: 0 }, props, type: GRID },
      ],
      meta: { name: 'root' },
      props: { direction: 'column', style: { height: '100%', overflow: 'hidden', width: '100%' } },
      type: 'ia.container.flex',
    },
  };
}

// The device names tests/perspective.test.js creates.
// spaced: a name the URL path has to encode (spaces, parentheses), for the check that the
// gateway's decoding of /device/<name>/ and the access check agree.
const CAM = { ptz: 'PCam', noPtz: 'NoPtzCam', bad: 'BadCam', bad2: 'BadCam2', spaced: 'Gate Cam (2)' };
const cases = {
  viewer: viewerView({ deviceName: CAM.ptz, mode: 'auto', showPtzControls: true }),
  // A stream (not snapshot) viewer: it does not poll, so only a restart can recover it.
  // WebRTC, as this headless Chromium has no H.264 for MSE.
  viewerStream: viewerView({ deviceName: CAM.ptz, mode: 'webrtc', showPtzControls: false }),
  viewerNoPtzProp: viewerView({ deviceName: CAM.ptz, mode: 'snapshot', snapshotInterval: 1000, showPtzControls: false }),
  noPtzCamera: viewerView({ deviceName: CAM.noPtz, mode: 'snapshot', snapshotInterval: 1000, showPtzControls: true }),
  noOverlay: viewerView({ deviceName: CAM.noPtz, mode: 'snapshot', snapshotInterval: 1000, showOverlay: false, showSaveButton: true }),
  noSave: viewerView({ deviceName: CAM.noPtz, mode: 'snapshot', snapshotInterval: 1000, showSaveButton: false }),
  bad: viewerView({ deviceName: CAM.bad, mode: 'snapshot', snapshotInterval: 1000 }),
  objectFit: viewerView({ deviceName: CAM.noPtz, mode: 'snapshot', snapshotInterval: 1000, objectFit: 'cover' }),
  spaced: viewerView({ deviceName: CAM.spaced, mode: 'snapshot', snapshotInterval: 1000, showPtzControls: false }),
  empty: { custom: {}, params: {}, props: { defaultSize: { height: 640, width: 1366 } },
    root: { children: [{ meta: { name: 'Nothing' }, position: { basis: '22px', grow: 0, shrink: 0 }, props: { text: 'No camera here' }, type: 'ia.display.label' }],
      meta: { name: 'root' }, props: { direction: 'column' }, type: 'ia.container.flex' } },
  grid: gridView({ columns: 2, rows: 1, cameras: [CAM.ptz, CAM.noPtz], mode: 'snapshot', snapshotInterval: 1000 }),
  // The same cameras stacked: one column, two rows, a 12 px gap, no overlays.
  gridStacked: gridView({ columns: 1, rows: 2, gap: 12, showOverlays: false, cameras: [CAM.ptz, CAM.noPtz], mode: 'snapshot', snapshotInterval: 1000 }),
};

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
}
const resource = (files) => ({
  scope: 'G', version: 1, restricted: false, overridable: true, files,
  attributes: { lastModification: { actor: 'test', timestamp: '2026-12-23T00:00:00Z' } },
});

// Writes <outDir>/CameraTest and returns its path (the folder name is the project name).
function build(outDir) {
  const root = path.join(outDir, 'CameraTest');
  write(path.join(root, 'project.json'), { title: 'Camera Test', description: 'Camera Driver test fixture', enabled: true, inheritable: false });
  const pages = {};
  for (const [name, view] of Object.entries(cases)) {
    const dir = path.join(root, PERSP, 'views', 'Cases', name);
    write(path.join(dir, 'view.json'), view);
    write(path.join(dir, 'resource.json'), resource(['view.json']));
    pages[`/c/${name}`] = { title: name, viewPath: `Cases/${name}` };
  }
  // The project signs users in with the gateway's default identity provider, so a test can
  // press the view's Sign in button and use the gateway's own login page. The identity provider
  // is a project property (ignition/global-props), stored in Ignition's binary serialisation;
  // fixture-data/global-props.data.bin was made by fixture-data/GlobalPropsGen.java.
  const gp = path.join(root, 'ignition', 'global-props');
  fs.mkdirSync(gp, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixture-data', 'global-props.data.bin'), path.join(gp, 'data.bin'));
  write(path.join(gp, 'resource.json'), resource(['data.bin']));
  const pc = path.join(root, PERSP, 'page-config');
  write(path.join(pc, 'config.json'), { pages });
  write(path.join(pc, 'resource.json'), resource(['config.json']));
  return root;
}

module.exports = { build, cases, CAM };
