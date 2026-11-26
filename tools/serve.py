#!/usr/bin/env python3
"""The site, served from this checkout for phones and the MDR kiosk iMac on the LAN.

    python3 tools/serve.py            # port 8000, every interface

Always port 8000, so a phone's bookmark keeps working. Every response says Cache-Control:
no-store, because iOS Safari's soft reload otherwise keeps stale JS modules. GET /fps-log?...
(the redaction project globe's ?fpslog) is printed to the log rather than 404'd.

Kept running by the launch agent tools/io.banj.site.plist (see tools/README.md); the kiosk falls
back to https://banj.io/new-modality/ whenever this isn't answering.
"""
import os
import sys
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(os.environ.get("PORT", "8000"))


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path.startswith("/fps-log"):
            print(f"{datetime.now().isoformat(timespec='seconds')} {self.client_address[0]} {self.path}", flush=True)
            self.send_response(204)
            self.end_headers()
            return
        super().do_GET()

    def log_message(self, fmt, *args):
        sys.stderr.write(f"{datetime.now().isoformat(timespec='seconds')} {self.client_address[0]} {fmt % args}\n")


if __name__ == "__main__":
    ThreadingHTTPServer.allow_reuse_address = True
    server = ThreadingHTTPServer(("0.0.0.0", PORT), partial(Handler, directory=ROOT))
    print(f"serving {ROOT} on :{PORT}", flush=True)
    server.serve_forever()
