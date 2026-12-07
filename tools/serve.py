#!/usr/bin/env python3
"""The site, served from this checkout for phones and the MDR kiosk iMac on the LAN.

    python3 tools/serve.py            # port 6280, every interface

Always port 6280, so a phone's bookmark keeps working: well clear of 8000 and 5000, which
every other local dev server reaches for first (mdr.lambda.group's is on 6281). Every response says Cache-Control:
no-store, because iOS Safari's soft reload otherwise keeps stale JS modules. GET /fps-log?...
(the redaction project globe's ?fpslog) is printed to the log rather than 404'd.

Kept running by the launch agent tools/io.banj.site.plist (see tools/README.md); the kiosk falls
back to https://banj.io/new-modality/ whenever this isn't answering.
"""
import os
import re
import sys
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(os.environ.get("PORT", "6280"))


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
        if self.headers.get("Range") and self.send_range():
            return
        super().do_GET()

    def send_range(self):
        """Answer Range: bytes=a-b with a 206, as GitHub Pages does. iOS Safari asks for video in
        ranges, and without them it pulls each whole file before it plays. False falls back to a 200."""
        path = self.translate_path(self.path)
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers["Range"].strip())
        if not m or not os.path.isfile(path) or m.group(1) == m.group(2) == "":
            return False
        size = os.path.getsize(path)
        if m.group(1):
            start, end = int(m.group(1)), int(m.group(2)) if m.group(2) else size - 1
        else:
            start, end = max(0, size - int(m.group(2))), size - 1
        end = min(end, size - 1)
        if start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return True
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left:
                chunk = f.read(min(left, 1 << 16))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    break
                left -= len(chunk)
        return True

    def log_message(self, fmt, *args):
        sys.stderr.write(f"{datetime.now().isoformat(timespec='seconds')} {self.client_address[0]} {fmt % args}\n")


if __name__ == "__main__":
    ThreadingHTTPServer.allow_reuse_address = True
    server = ThreadingHTTPServer(("0.0.0.0", PORT), partial(Handler, directory=ROOT))
    print(f"serving {ROOT} on :{PORT}", flush=True)
    server.serve_forever()
