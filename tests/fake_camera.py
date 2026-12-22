#!/usr/bin/env python3
"""Stand-in for a camera on the network, for the real-gateway suite (tests/suite.js).

It speaks the part of ONVIF the driver uses (device, media and PTZ services on one port) and
serves a JPEG snapshot and an MJPEG stream. It stands in for the camera only: the driver, the
gateway and its routes are always the real ones. Every SOAP call and its credentials-present
flag is recorded at GET /_log (JSON) so a test can check what the driver really sent;
POST /_reset clears it and puts the PTZ position back to 0,0,0.

  fake_camera.py PORT JPEG_FILE
"""
import json, re, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]); JPEG = open(sys.argv[2], "rb").read()
LOCK = threading.Lock()
STATE = {"pan": 0.0, "tilt": 0.0, "zoom": 0.0, "moving": False, "log": []}
NS = ('xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" '
      'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" '
      'xmlns:tt="http://www.onvif.org/ver10/schema"')


def envelope(body):
    return f'<?xml version="1.0"?><s:Envelope {NS}><s:Body>{body}</s:Body></s:Envelope>'


def respond(op, req, host):
    base = f"http://{host}"
    if op == "GetDeviceInformation":
        return ("<tds:GetDeviceInformationResponse><tds:Manufacturer>FakeCam</tds:Manufacturer><tds:Model>FC-1</tds:Model>"
                "<tds:FirmwareVersion>9.8.7</tds:FirmwareVersion><tds:SerialNumber>SN-0001</tds:SerialNumber>"
                "<tds:HardwareId>HW-42</tds:HardwareId></tds:GetDeviceInformationResponse>")
    if op == "GetServices":
        svc = lambda ns, path, major: (f"<tds:Service><tds:Namespace>{ns}</tds:Namespace><tds:XAddr>{base}{path}</tds:XAddr>"
                                       f"<tds:Version><tt:Major>{major}</tt:Major><tt:Minor>6</tt:Minor></tds:Version></tds:Service>")
        return ("<tds:GetServicesResponse>" + svc("http://www.onvif.org/ver10/device/wsdl", "/onvif/device_service", 2)
                + svc("http://www.onvif.org/ver10/media/wsdl", "/onvif/media_service", 2)
                + svc("http://www.onvif.org/ver20/ptz/wsdl", "/onvif/ptz_service", 2) + "</tds:GetServicesResponse>")
    if op == "GetProfiles":
        return ('<trt:GetProfilesResponse><trt:Profiles token="profile_1" fixed="true"><tt:Name>main</tt:Name>'
                '<tt:VideoEncoderConfiguration token="enc1"><tt:Name>enc</tt:Name><tt:Encoding>H264</tt:Encoding>'
                '<tt:Resolution><tt:Width>1280</tt:Width><tt:Height>720</tt:Height></tt:Resolution>'
                '<tt:RateControl><tt:FrameRateLimit>25</tt:FrameRateLimit><tt:BitrateLimit>2048</tt:BitrateLimit></tt:RateControl>'
                '</tt:VideoEncoderConfiguration><tt:PTZConfiguration token="ptz1"><tt:Name>ptz</tt:Name></tt:PTZConfiguration>'
                '</trt:Profiles></trt:GetProfilesResponse>')
    if op == "GetStreamUri":
        return (f"<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://{host.split(':')[0]}:{RTSP_PORT}/cam1</tt:Uri>"
                "</trt:MediaUri></trt:GetStreamUriResponse>")
    if op == "GetSnapshotUri":
        return f"<trt:GetSnapshotUriResponse><trt:MediaUri><tt:Uri>{base}/snapshot.jpg</tt:Uri></trt:MediaUri></trt:GetSnapshotUriResponse>"
    if op == "ContinuousMove":
        m = re.search(r'PanTilt x="([-\d.eE]+)" y="([-\d.eE]+)"', req); z = re.search(r'Zoom x="([-\d.eE]+)"', req)
        with LOCK:
            STATE["moving"] = True
            STATE["pan"] += float(m.group(1)); STATE["tilt"] += float(m.group(2)); STATE["zoom"] += float(z.group(1))
        return "<tptz:ContinuousMoveResponse/>"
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


RTSP_PORT = 8556


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *a): pass

    def send(self, code, body, ctype):
        self.send_response(code); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        if self.path == "/_log":
            with LOCK: self.send(200, json.dumps(STATE).encode(), "application/json")
        elif self.path.startswith("/snapshot.jpg"):
            self.send(200, JPEG, "image/jpeg")
        elif self.path.startswith("/mjpeg"):
            self.send_response(200); self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame"); self.end_headers()
            try:
                while True:
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(JPEG) + JPEG + b"\r\n")
                    threading.Event().wait(0.2)
            except OSError:
                pass
        else:
            self.send(404, b"no", "text/plain")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0); req = self.rfile.read(n).decode("utf-8", "replace")
        if self.path == "/_reset":
            with LOCK: STATE.update(pan=0.0, tilt=0.0, zoom=0.0, moving=False, log=[])
            return self.send(200, b"{}", "application/json")
        m = re.search(r"<(?:\w+:)?Body>\s*<(?:\w+:)?(\w+)", req)
        op = m.group(1) if m else ""
        out = respond(op, req, self.headers.get("Host", f"localhost:{PORT}"))
        with LOCK:
            STATE["log"].append({"op": op, "path": self.path, "token": "UsernameToken" in req})
        if out is None:
            return self.send(500, envelope("<s:Fault><s:Reason><s:Text>unsupported</s:Text></s:Reason></s:Fault>").encode(), "application/soap+xml")
        self.send(200, envelope(out).encode(), "application/soap+xml")


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
