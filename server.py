#!/usr/bin/env python3
"""Lightweight zero-dependency HTTP + HTTPS static server with COOP/COEP headers for Lapis DoIt."""
import http.server
import socketserver
import ssl
import threading
import sys
import os

HTTP_PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
HTTPS_PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8443
ROOT = os.path.dirname(os.path.abspath(__file__))
CERT_FILE = os.path.join(ROOT, "certs", "cert.pem")
KEY_FILE = os.path.join(ROOT, "certs", "key.pem")


class COIHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".js": "application/javascript",
        ".mjs": "application/javascript",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "credentialless")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def serve_http():
    with ReusableTCPServer(("0.0.0.0", HTTP_PORT), COIHandler) as httpd:
        print(f"Lapis DoIt HTTP  serving {ROOT} on http://0.0.0.0:{HTTP_PORT}", flush=True)
        httpd.serve_forever()


def serve_https():
    if not (os.path.exists(CERT_FILE) and os.path.exists(KEY_FILE)):
        print("No certs/cert.pem found; HTTPS disabled.", flush=True)
        return
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certfile=CERT_FILE, keyfile=KEY_FILE)
    with ReusableTCPServer(("0.0.0.0", HTTPS_PORT), COIHandler) as httpd:
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        print(f"Lapis DoIt HTTPS serving {ROOT} on https://0.0.0.0:{HTTPS_PORT}", flush=True)
        httpd.serve_forever()


if __name__ == "__main__":
    t_https = threading.Thread(target=serve_https, daemon=True)
    t_https.start()
    serve_http()
