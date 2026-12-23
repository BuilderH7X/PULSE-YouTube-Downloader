"""PULSE YouTube Media Downloader - Desktop App Launcher & HTTP/SSE Server.

Opens a frameless GPU-accelerated Edge WebView2 desktop window via pywebview,
powered by a local loopback HTTP + Server-Sent Events server.
Pass `--browser` to open in Edge app-window mode instead.
"""

from __future__ import annotations

import json
import mimetypes
import queue
import shutil
import socket
import subprocess
import sys
import threading
import urllib.parse
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from backend import (
    BASE_DIR,
    PulseEngine,
    open_file_os,
    open_folder_os,
    pick_folder_os,
    read_clipboard_os,
    reveal_file_os,
)

UI_DIR = BASE_DIR / "ui"


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _make_handler(engine: PulseEngine):
    class PulseRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            # Keep stdout quiet in desktop mode
            return

        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8"))

        def _serve_static(self, rel_path: str) -> None:
            if rel_path in ("", "/"):
                rel_path = "index.html"
            target = (UI_DIR / rel_path.lstrip("/")).resolve()
            if not str(target).startswith(str(UI_DIR.resolve())) or not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND, "Not found")
                return
            mime, _ = mimetypes.guess_type(str(target))
            if target.suffix == ".js":
                mime = "application/javascript"
            elif target.suffix == ".css":
                mime = "text/css"
            data = target.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)

        def _handle_thumbnail(self, query: str) -> None:
            params = urllib.parse.parse_qs(query)
            thumb_url = (params.get("url") or [""])[0]
            allowed_prefixes = (
                "https://i.ytimg.com/",
                "https://i9.ytimg.com/",
                "https://img.youtube.com/",
                "https://yt3.ggpht.com/",
                "https://lh3.googleusercontent.com/",
            )
            if not thumb_url.startswith(allowed_prefixes):
                self.send_error(HTTPStatus.FORBIDDEN, "Disallowed thumbnail host")
                return

            candidates = [thumb_url]
            # Build automatic fallback chain for older/low-res YouTube videos lacking maxresdefault
            vid_match = None
            import re as _re
            vid_match = _re.search(r"/vi(?:_webp)?/([\w\-]{6,})/", thumb_url)
            if vid_match:
                vid_id = vid_match.group(1)
                for name in ("maxresdefault.jpg", "sddefault.jpg", "hqdefault.jpg", "mqdefault.jpg", "0.jpg"):
                    fb = f"https://i.ytimg.com/vi/{vid_id}/{name}"
                    if fb not in candidates:
                        candidates.append(fb)

            for cand in candidates:
                try:
                    req = urllib.request.Request(
                        cand,
                        headers={"User-Agent": "Mozilla/5.0"},
                    )
                    with urllib.request.urlopen(req, timeout=8) as resp:
                        img_bytes = resp.read()
                        content_type = resp.headers.get("Content-Type") or "image/jpeg"
                    if len(img_bytes) < 1200:
                        continue
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", content_type)
                    self.send_header("Content-Length", str(len(img_bytes)))
                    self.send_header("Cache-Control", "public, max-age=3600")
                    self.end_headers()
                    self.wfile.write(img_bytes)
                    return
                except Exception:
                    continue

            self.send_error(HTTPStatus.BAD_GATEWAY, "Failed to load thumbnail")

        def _handle_events(self) -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()

            q = engine.subscribe()
            try:
                self.wfile.write(b": connected\n\n")
                self.wfile.flush()
                while True:
                    try:
                        event = q.get(timeout=15)
                        payload = f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")
                        self.wfile.write(payload)
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                engine.unsubscribe(q)

        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path

            if path == "/api/health":
                self._send_json({"ok": True, "busy": engine.is_busy()})
            elif path == "/api/settings":
                self._send_json(engine.get_settings())
            elif path == "/api/history":
                self._send_json({"items": engine.get_history()})
            elif path == "/api/events":
                self._handle_events()
            elif path == "/api/thumbnail":
                self._handle_thumbnail(parsed.query)
            elif path == "/api/clipboard":
                self._send_json({"text": read_clipboard_os()})
            else:
                self._serve_static(path)

        def do_POST(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            try:
                body = self._read_json()
            except Exception:
                self._send_json({"error": "Invalid JSON body."}, 400)
                return

            try:
                if path == "/api/info":
                    url = str(body.get("url") or "")
                    info = engine.fetch_info(url)
                    self._send_json(info)
                elif path == "/api/download":
                    url = str(body.get("url") or "")
                    fmt = str(body.get("format") or "mp4_1080p")
                    meta = body.get("meta") if isinstance(body.get("meta"), dict) else {}
                    job_id = engine.start_download(url, fmt, meta)
                    self._send_json({"ok": True, "job_id": job_id})
                elif path == "/api/cancel":
                    ok = engine.cancel_download()
                    self._send_json({"ok": ok})
                elif path == "/api/settings":
                    settings = engine.update_settings(body)
                    self._send_json(settings)
                elif path == "/api/pick-folder":
                    cur = engine.get_settings()["download_dir"]
                    chosen = pick_folder_os(cur)
                    if chosen:
                        settings = engine.update_settings({"download_dir": chosen})
                        self._send_json({"chosen": chosen, "settings": settings})
                    else:
                        self._send_json({"chosen": None})
                elif path == "/api/open-file":
                    ok = open_file_os(str(body.get("path") or ""))
                    self._send_json({"ok": ok})
                elif path == "/api/reveal-file":
                    ok = reveal_file_os(str(body.get("path") or ""))
                    self._send_json({"ok": ok})
                elif path == "/api/open-folder":
                    folder = str(body.get("path") or engine.get_settings()["download_dir"])
                    ok = open_folder_os(folder)
                    self._send_json({"ok": ok})
                elif path == "/api/history/remove":
                    items = engine.remove_history_item(str(body.get("id") or ""))
                    self._send_json({"items": items})
                elif path == "/api/history/clear":
                    items = engine.clear_history()
                    self._send_json({"items": items})
                else:
                    self._send_json({"error": "Endpoint not found."}, 404)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, 400)
            except RuntimeError as exc:
                self._send_json({"error": str(exc)}, 422)
            except Exception as exc:
                self._send_json({"error": f"Server error: {exc}"}, 500)

    return PulseRequestHandler


class WindowApi:
    """Native window & OS bridge exposed to JS via pywebview."""

    def __init__(self, engine: PulseEngine) -> None:
        self._engine = engine
        self._window = None
        self._maximized = False

    def attach(self, window: Any) -> None:
        self._window = window

    def minimize(self) -> None:
        if self._window:
            self._window.minimize()

    def toggle_maximize(self) -> bool:
        if not self._window:
            return False
        if self._maximized:
            self._window.restore()
            self._maximized = False
        else:
            self._window.maximize()
            self._maximized = True
        return self._maximized

    def close(self) -> None:
        if self._window:
            self._engine.cancel_download()
            self._window.destroy()

    def pick_folder(self) -> dict[str, Any]:
        import webview

        cur = self._engine.get_settings()["download_dir"]
        if self._window:
            result = self._window.create_file_dialog(
                webview.FOLDER_DIALOG,
                directory=cur,
            )
            if result and len(result) > 0:
                chosen = str(result[0])
                settings = self._engine.update_settings({"download_dir": chosen})
                return {"chosen": chosen, "settings": settings}
        return {"chosen": None}

    def read_clipboard(self) -> str:
        return read_clipboard_os()


def _launch_edge_app(url: str) -> None:
    edge = shutil.which("msedge") or r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    if Path(edge).exists():
        proc = subprocess.Popen([edge, f"--app={url}", "--window-size=1080,760"])
        proc.wait()
    else:
        import webbrowser

        webbrowser.open(url)
        input("PULSE is running in your browser. Press Enter to exit...\n")


def main() -> None:
    engine = PulseEngine()
    port = _find_free_port()
    server = ThreadingHTTPServer(("127.0.0.1", port), _make_handler(engine))
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    url = f"http://127.0.0.1:{port}/"
    use_browser = "--browser" in sys.argv

    if not use_browser:
        try:
            import webview

            api = WindowApi(engine)
            window = webview.create_window(
                title="PULSE — YouTube Downloader",
                url=url,
                width=1060,
                height=760,
                min_size=(760, 620),
                frameless=True,
                easy_drag=False,
                background_color="#06070d",
                js_api=api,
            )
            api.attach(window)
            webview.start(debug="--debug" in sys.argv, gui="edgechromium")
            server.shutdown()
            return
        except Exception as exc:
            print(f"[PULSE] Desktop window unavailable ({exc}); falling back to browser app mode.")

    try:
        _launch_edge_app(url)
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
