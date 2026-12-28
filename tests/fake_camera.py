#!/usr/bin/env python3
"""Stand-in for an IP camera on the network, for the real-gateway suite (tests/).

It speaks the part of ONVIF the driver uses (device, media and PTZ services on one port) and
serves a JPEG snapshot and an MJPEG stream. It stands in for the camera only: the driver, the
gateway and its routes are always the real ones.

Credentials are really checked, so a wrong password fails the way a real camera fails:
  - SOAP: WS-UsernameToken PasswordDigest = Base64(SHA1(nonce + created + password)); a bad or
    missing token gets a SOAP NotAuthorized fault with HTTP 400, as ONVIF specifies;
  - HTTP snapshot / MJPEG: Basic auth with a 401 challenge.
The expected user and password come from CAM_USER / CAM_PASS. PTZ=0 makes a camera with no PTZ.

Test controls (not part of the camera):
  GET  /_log     JSON: PTZ state and every request (op, path, whether credentials were right,
                 the raw Authorization header's scheme, the ContinuousMove Timeout if any)
  GET  /refused.jpg    always 401 (the ONVIF user has no web access); /forbidden.jpg always 403
  POST /_reset   clears the log and puts PTZ back to 0,0,0
  POST /_config  JSON {"snapshotHost": "1.2.3.4"} makes GetSnapshotUri point at another host
                 {"ptzFault": true} answers ContinuousMove and Stop with a SOAP fault
                 {"moveDelay": 7} makes a slow camera: ContinuousMove takes effect, and is
                 answered, that many seconds after it arrives (Stop at once); a Stop that
                 overtakes it leaves the camera moving

  fake_camera.py PORT JPEG_FILE

If /tls/cert.pem and /tls/key.pem exist, the same camera also answers HTTPS on port 443 with
that (self-signed) certificate, for the TLS validation setting's tests.
"""
import base64, hashlib, json, os, re, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]); JPEG = open(sys.argv[2], "rb").read()
USER = os.environ.get("CAM_USER", ""); PASS = os.environ.get("CAM_PASS", "")
RTSP_HOST = os.environ.get("RTSP_HOST", "127.0.0.1"); PTZ = os.environ.get("PTZ", "1") == "1"
LOCK = threading.Lock()
STATE = {"pan": 0.0, "tilt": 0.0, "zoom": 0.0, "moving": False, "log": [], "snapshotHost": None}
NS = ('xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" '
      'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" '
      'xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:ter="http://www.onvif.org/ver10/error"')


def envelope(body):
    return f'<?xml version="1.0"?><s:Envelope {NS}><s:Body>{body}</s:Body></s:Envelope>'


def soap_auth_ok(req):
    def tag(name):
        m = re.search(rf"<(?:\w+:)?{name}\b[^>]*>([^<]*)</", req)
        return m.group(1).strip() if m else None
    user, digest, nonce, created = tag("Username"), tag("Password"), tag("Nonce"), tag("Created")
    if None in (user, digest, nonce, created):
        return False
    try:
        want = base64.b64encode(hashlib.sha1(base64.b64decode(nonce) + created.encode() + PASS.encode()).digest()).decode()
    except Exception:
        return False
    return user == USER and digest == want


def basic_auth_ok(header):
    if not header or not header.startswith("Basic "):
        return False
    try:
        return base64.b64decode(header[6:]).decode() == f"{USER}:{PASS}"
    except Exception:
        return False


def respond(op, req, host):
    base = f"http://{host}"
    if op == "GetDeviceInformation":
        return ("<tds:GetDeviceInformationResponse><tds:Manufacturer>FakeCam</tds:Manufacturer><tds:Model>FC-1</tds:Model>"
                "<tds:FirmwareVersion>9.8.7</tds:FirmwareVersion><tds:SerialNumber>SN-0001</tds:SerialNumber>"
                "<tds:HardwareId>HW-42</tds:HardwareId></tds:GetDeviceInformationResponse>")
    if op == "GetServices":
        svc = lambda ns, path: (f"<tds:Service><tds:Namespace>{ns}</tds:Namespace><tds:XAddr>{base}{path}</tds:XAddr>"
                                "<tds:Version><tt:Major>2</tt:Major><tt:Minor>6</tt:Minor></tds:Version></tds:Service>")
        ptz = svc("http://www.onvif.org/ver20/ptz/wsdl", "/onvif/ptz_service") if PTZ else ""
        return ("<tds:GetServicesResponse>" + svc("http://www.onvif.org/ver10/device/wsdl", "/onvif/device_service")
                + svc("http://www.onvif.org/ver10/media/wsdl", "/onvif/media_service") + ptz + "</tds:GetServicesResponse>")
    if op == "GetProfiles":
        ptz = '<tt:PTZConfiguration token="ptz1"><tt:Name>ptz</tt:Name></tt:PTZConfiguration>' if PTZ else ""
        return ('<trt:GetProfilesResponse><trt:Profiles token="profile_1" fixed="true"><tt:Name>main</tt:Name>'
                '<tt:VideoEncoderConfiguration token="enc1"><tt:Name>enc</tt:Name><tt:Encoding>H264</tt:Encoding>'
                '<tt:Resolution><tt:Width>640</tt:Width><tt:Height>360</tt:Height></tt:Resolution>'
                '<tt:RateControl><tt:FrameRateLimit>15</tt:FrameRateLimit><tt:BitrateLimit>2048</tt:BitrateLimit></tt:RateControl>'
                f'</tt:VideoEncoderConfiguration>{ptz}</trt:Profiles></trt:GetProfilesResponse>')
    if op == "GetStreamUri":
        return (f"<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://{RTSP_HOST}:8554/cam1</tt:Uri>"
                "</trt:MediaUri></trt:GetStreamUriResponse>")
    if op == "GetSnapshotUri":
        with LOCK:
            other = STATE["snapshotHost"]
        snap = f"http://{other}/snapshot.jpg" if other else f"{base}/snapshot.jpg"
        return f"<trt:GetSnapshotUriResponse><trt:MediaUri><tt:Uri>{snap}</tt:Uri></trt:MediaUri></trt:GetSnapshotUriResponse>"
    if not PTZ:
        return None
    if op in ("ContinuousMove", "Stop") and STATE.get("ptzFault"):
        return None  # answered as a SOAP fault (HTTP 500), as a camera whose PTZ has failed
    if op == "ContinuousMove":
        with LOCK:
            delay = float(STATE.get("moveDelay") or 0)
        if delay > 0:
            threading.Event().wait(delay)
        m = re.search(r'PanTilt x="([-\d.eE]+)" y="([-\d.eE]+)"', req); z = re.search(r'Zoom x="([-\d.eE]+)"', req)
        with LOCK:
            STATE["moving"] = True
            STATE["pan"] += float(m.group(1)) if m else 0; STATE["tilt"] += float(m.group(2)) if m else 0
            STATE["zoom"] += float(z.group(1)) if z else 0
        return "<tptz:ContinuousMoveResponse/>"
    if op == "AbsoluteMove":
        m = re.search(r'PanTilt x="([-\d.eE]+)" y="([-\d.eE]+)"', req); z = re.search(r'Zoom x="([-\d.eE]+)"', req)
        with LOCK:
            if m: STATE["pan"], STATE["tilt"] = float(m.group(1)), float(m.group(2))
            if z: STATE["zoom"] = float(z.group(1))
        return "<tptz:AbsoluteMoveResponse/>"
    if op == "Stop":
        with LOCK:
            STATE["moving"] = False
        return "<tptz:StopResponse/>"
    if op == "GetStatus":
        with LOCK:
            s = dict(STATE)
        return (f'<tptz:GetStatusResponse><tptz:PTZStatus><tt:Position><tt:PanTilt x="{s["pan"]}" y="{s["tilt"]}"/>'
                f'<tt:Zoom x="{s["zoom"]}"/></tt:Position><tt:MoveStatus><tt:PanTilt>{"MOVING" if s["moving"] else "IDLE"}</tt:PanTilt>'
                '</tt:MoveStatus></tptz:PTZStatus></tptz:GetStatusResponse>')
    return None


def record(entry):
    with LOCK:
        STATE["log"].append(entry)
        del STATE["log"][:-500]


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *a): pass

    def send(self, code, body, ctype, extra=()):
        self.send_response(code); self.send_header("Content-Type", ctype)
        for k, v in extra: self.send_header(k, v)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def challenge(self):
        self.send(401, b"auth", "text/plain", [("WWW-Authenticate", 'Basic realm="fakecam"')])

    def do_GET(self):
        auth = self.headers.get("Authorization")
        if self.path == "/_log":
            with LOCK: return self.send(200, json.dumps(STATE).encode(), "application/json")
        ok = basic_auth_ok(auth)
        record({"op": "GET", "path": self.path.split("?")[0], "auth": ok, "scheme": (auth or "").split(" ")[0]})
        if self.path.startswith("/refused.jpg"):
            return self.challenge()  # a URL the camera user may not open (a separate web account)
        if self.path.startswith("/forbidden.jpg"):
            return self.send(403, b"forbidden", "text/plain")  # a URL the camera does not serve this user
        if self.path.startswith("/snapshot.jpg"):
            return self.send(200, JPEG, "image/jpeg") if ok else self.challenge()
        if self.path.startswith("/mjpeg"):
            if not ok:
                return self.challenge()
            self.send_response(200); self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame"); self.end_headers()
            try:
                while True:
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(JPEG) + JPEG + b"\r\n")
                    threading.Event().wait(0.2)
            except OSError:
                pass
            return
        self.send(404, b"no", "text/plain")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0); req = self.rfile.read(n).decode("utf-8", "replace")
        if self.path == "/_reset":
            with LOCK: STATE.update(pan=0.0, tilt=0.0, zoom=0.0, moving=False, log=[], snapshotHost=None, ptzFault=False, moveDelay=0)
            return self.send(200, b"{}", "application/json")
        if self.path == "/_config":
            with LOCK: STATE.update(json.loads(req or "{}"))
            return self.send(200, b"{}", "application/json")
        m = re.search(r"<(?:\w+:)?Body>\s*<(?:\w+:)?(\w+)", req)
        op = m.group(1) if m else ""
        t = re.search(r"<(?:\w+:)?Timeout>([^<]*)</", req)
        ok = soap_auth_ok(req)
        record({"op": op, "path": self.path, "auth": ok, "timeout": t.group(1) if t else None})
        if not ok:
            fault = ("<s:Fault><s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>ter:NotAuthorized</s:Value>"
                     "</s:Subcode></s:Code><s:Reason><s:Text xml:lang=\"en\">Sender not Authorized</s:Text></s:Reason></s:Fault>")
            return self.send(400, envelope(fault).encode(), "application/soap+xml")
        out = respond(op, req, self.headers.get("Host", f"localhost:{PORT}"))
        if out is None:
            return self.send(500, envelope("<s:Fault><s:Reason><s:Text>unsupported</s:Text></s:Reason></s:Fault>").encode(), "application/soap+xml")
        self.send(200, envelope(out).encode(), "application/soap+xml")


if __name__ == "__main__":
    import os.path, ssl
    if os.path.exists("/tls/cert.pem"):
        tls = ThreadingHTTPServer(("0.0.0.0", 443), H)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain("/tls/cert.pem", "/tls/key.pem")
        tls.socket = ctx.wrap_socket(tls.socket, server_side=True)
        threading.Thread(target=tls.serve_forever, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
