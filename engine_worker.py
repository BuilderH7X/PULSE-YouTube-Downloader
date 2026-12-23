"""PULSE Native C++ Backend Worker (JSON-Lines IPC over stdin/stdout).

Kept warm in the background by PULSE.exe after the native window is already
visible on screen, providing instant metadata analysis and real-time download
progress streaming without running an HTTP server.
"""

from __future__ import annotations

import json
import sys
import threading
from typing import Any

# Ensure UTF-8 stdio on Windows regardless of system code page
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from backend import PulseEngine

_write_lock = threading.Lock()


def _send(obj: dict[str, Any]) -> None:
    line = json.dumps(obj, ensure_ascii=False)
    with _write_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def _event_pump(engine: PulseEngine, stop_event: threading.Event) -> None:
    q = engine.subscribe()
    try:
        while not stop_event.is_set():
            try:
                ev = q.get(timeout=0.5)
                _send({"type": "event", "payload": ev})
            except Exception:
                continue
    finally:
        engine.unsubscribe(q)


def _handle_request(engine: PulseEngine, req: dict[str, Any]) -> None:
    req_id = req.get("id")
    cmd = str(req.get("cmd") or "")

    try:
        if cmd == "ping":
            _send({"type": "response", "id": req_id, "ok": True, "data": {"ready": True}})
        elif cmd == "info":
            url = str(req.get("url") or "")
            info = engine.fetch_info(url)
            # In native WebView2 mode, load direct HTTPS thumbnail (faster, no local proxy needed)
            if info.get("thumbnail"):
                info["thumbnail_proxy"] = info["thumbnail"]
            _send({"type": "response", "id": req_id, "ok": True, "data": info})
        elif cmd == "download":
            url = str(req.get("url") or "")
            fmt = str(req.get("format") or "mp4_1080p")
            meta = req.get("meta") if isinstance(req.get("meta"), dict) else {}
            job_id = engine.start_download(url, fmt, meta)
            _send({"type": "response", "id": req_id, "ok": True, "data": {"ok": True, "job_id": job_id}})
        elif cmd == "cancel":
            ok = engine.cancel_download()
            _send({"type": "response", "id": req_id, "ok": True, "data": {"ok": ok}})
        elif cmd == "settings_get":
            _send({"type": "response", "id": req_id, "ok": True, "data": engine.get_settings()})
        elif cmd == "settings_set":
            updates = req.get("updates") if isinstance(req.get("updates"), dict) else {}
            _send({"type": "response", "id": req_id, "ok": True, "data": engine.update_settings(updates)})
        elif cmd == "history_get":
            items = engine.get_history()
            for item in items:
                tp = item.get("thumbnail_proxy") or ""
                if tp.startswith("/api/thumbnail?url="):
                    import urllib.parse
                    raw_u = urllib.parse.unquote(tp.split("url=", 1)[1])
                    item["thumbnail_proxy"] = raw_u
            _send({"type": "response", "id": req_id, "ok": True, "data": {"items": items}})
        elif cmd == "history_remove":
            item_id = str(req.get("item_id") or "")
            items = engine.remove_history_item(item_id)
            _send({"type": "response", "id": req_id, "ok": True, "data": {"items": items}})
        elif cmd == "history_clear":
            items = engine.clear_history()
            _send({"type": "response", "id": req_id, "ok": True, "data": {"items": items}})
        else:
            _send({"type": "response", "id": req_id, "ok": False, "error": f"Unknown command: {cmd}"})
    except Exception as exc:
        _send({"type": "response", "id": req_id, "ok": False, "error": str(exc)})


def main() -> None:
    engine = PulseEngine()
    stop_event = threading.Event()
    pump = threading.Thread(target=_event_pump, args=(engine, stop_event), daemon=True)
    pump.start()

    _send({"type": "ready"})

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        if req.get("cmd") == "quit":
            engine.cancel_download()
            break
        # Run info/download requests on worker threads so cancel/ping stay instant
        t = threading.Thread(target=_handle_request, args=(engine, req), daemon=True)
        t.start()

    stop_event.set()


if __name__ == "__main__":
    main()
