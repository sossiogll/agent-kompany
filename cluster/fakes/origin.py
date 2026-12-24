"""The service the extension of the trial asks. It never repeats a credential: it says the hash of what it received.

`GET /credential` answers the SHA-256 of the `Authorization` header. `GET /connect?address=<host>:<port>` says whether
this pod, which nobody lets in anywhere, opens a connection there.
"""
import hashlib
import json
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit


def connects(address: str) -> bool:
    host, _, port = address.rpartition(":")
    try:
        socket.create_connection((host, int(port)), timeout=5).close()
    except OSError:
        return False
    return True


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        url = urlsplit(self.path)
        if url.path == "/credential":
            found = {"sha256": hashlib.sha256(self.headers.get("Authorization", "").encode()).hexdigest()}
        elif url.path == "/connect":
            found = {"connected": connects(parse_qs(url.query)["address"][0])}
        else:
            self.send_error(404)
            return
        payload = json.dumps(found).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
