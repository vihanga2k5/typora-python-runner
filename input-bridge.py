#!/usr/bin/env python3
"""Loopback-only bridge for synchronous stdin in the Typora Python worker."""
import http.server
import json
import queue
import re
import threading
import urllib.parse

HOST = '127.0.0.1'
PORT = 49738
pending = {}
lock = threading.Lock()

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def headers_for(self, status=200):
        self.send_response(status)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.end_headers()

    def do_OPTIONS(self):
        self.headers_for(204)

    def token(self):
        match = re.fullmatch(r'/input/([0-9a-f]{32})', urllib.parse.urlsplit(self.path).path)
        return match.group(1) if match else None

    def slot(self, token):
        with lock:
            return pending.setdefault(token, queue.Queue(maxsize=1))

    def do_GET(self):
        token = self.token()
        if not token:
            self.headers_for(404); return
        slot = self.slot(token)
        try:
            value = slot.get(timeout=300)
            self.headers_for()
            self.wfile.write(value.encode('utf-8'))
        except queue.Empty:
            self.headers_for(408)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with lock:
                if pending.get(token) is slot:
                    pending.pop(token, None)

    def do_POST(self):
        token = self.token()
        try:
            length = int(self.headers.get('Content-Length', '0'))
        except ValueError:
            length = -1
        if not token or length < 0 or length > 32768:
            self.headers_for(400); return
        try:
            value = self.rfile.read(length).decode('utf-8')
            self.slot(token).put_nowait(value)
        except (UnicodeDecodeError, queue.Full):
            self.headers_for(400); return
        self.headers_for()
        self.wfile.write(b'ok')

class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

if __name__ == '__main__':
    Server((HOST, PORT), Handler).serve_forever()
