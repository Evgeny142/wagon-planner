"""Loopback-only local web application. No files are persisted."""
from __future__ import annotations

import argparse
import json
import mimetypes
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from importers import MAX_BYTES, read_orders, read_wagons
from planner import make_plan

STATIC = Path(__file__).resolve().parent / "static"
HOST = "127.0.0.1"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # Don't log report names or request details.
        pass

    def _send(self, code, body, typ):
        self.send_response(code)
        self.send_header("Content-Type", typ)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)

    def json(self, data, code=200):
        self._send(code,json.dumps(data,ensure_ascii=False).encode("utf-8"),"application/json; charset=utf-8")

    def valid_host(self):
        return self.headers.get("Host")==f"{HOST}:{self.server.server_port}"

    def do_GET(self):
        if not self.valid_host():
            self.send_error(403)
            return
        path = urlsplit(self.path).path
        files = {"/":"index.html","/style.css":"style.css","/app.js":"app.js"}
        if path not in files:
            self.send_error(404)
            return
        target = STATIC / files[path]
        typ = mimetypes.guess_type(target)[0] or "application/octet-stream"
        self._send(200,target.read_bytes(),typ+"; charset=utf-8")

    def do_POST(self):
        if not self.valid_host() or self.headers.get("Origin") != f"http://{HOST}:{self.server.server_port}":
            self.json({"error":"Запрос разрешён только с локальной страницы."},403)
            return
        try:
            length = int(self.headers.get("Content-Length","0"))
            if not 0 < length <= MAX_BYTES:
                raise ValueError("Файл отсутствует или превышает 30 МБ.")
            body = self.rfile.read(length)
            url = urlsplit(self.path)
            if url.path=="/api/import-orders":
                name = parse_qs(url.query).get("name",[""])[0]
                self.json(read_orders(body,name))
            elif url.path=="/api/import-wagons":
                self.json(read_wagons(body))
            elif url.path=="/api/plan":
                args = json.loads(body)
                self.json(make_plan(args["dispatch"],args["report"],args.get("selected",[]),
                                    args.get("mappings",{}),args.get("reviewed",{}),args.get("holds",[])))
            else:
                self.json({"error":"Неизвестный запрос."},404)
        except ValueError as exc:
            self.json({"error":str(exc)},400)
        except Exception as exc:
            # Unknown malformed inputs must not expose local files or tracebacks.
            self.json({"error":f"Не удалось обработать документ ({type(exc).__name__}). Проверьте формат файла."},400)


def main():
    parser = argparse.ArgumentParser(description="Локальный подбор вагонов.")
    parser.add_argument("--port",type=int,default=8765)
    parser.add_argument("--no-browser",action="store_true")
    args = parser.parse_args()
    with ThreadingHTTPServer((HOST,args.port),Handler) as server:
        url = f"http://{HOST}:{server.server_port}"
        print(f"Приложение: {url}\nДля завершения нажмите Ctrl+C.")
        if not args.no_browser:
            threading.Timer(.3,lambda:webbrowser.open(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__=="__main__":
    main()
