"""PULSE YouTube Media Downloader - Core Backend Engine.

Handles URL validation, metadata extraction, FFmpeg resolution,
threaded 1080p MP4 / 320kbps MP3 downloads with progress streaming,
cancellation, settings, and download history persistence.
"""

from __future__ import annotations

import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

import imageio_ffmpeg
import yt_dlp

if getattr(sys, "frozen", False):
    BASE_DIR = Path(sys.executable).resolve().parent
else:
    BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
BIN_DIR = DATA_DIR / "bin"
SETTINGS_FILE = DATA_DIR / "settings.json"
HISTORY_FILE = DATA_DIR / "history.json"
DEFAULT_DOWNLOAD_DIR = Path.home() / "Downloads" / "PULSE"

YOUTUBE_URL_RE = re.compile(
    r"^(https?://)?(www\.|m\.|music\.)?(youtube\.com/(watch\?.*v=|shorts/|embed/|live/)|youtu\.be/)[\w\-]{6,}",
    re.IGNORECASE,
)


class DownloadCancelled(Exception):
    """Raised inside yt-dlp progress hooks to abort an active download."""


def _ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BIN_DIR.mkdir(parents=True, exist_ok=True)


def get_ffmpeg_path() -> str:
    """Return a clean ffmpeg.exe path usable by yt-dlp (and on PATH if present)."""
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg

    _ensure_dirs()
    src = Path(imageio_ffmpeg.get_ffmpeg_exe())
    target = BIN_DIR / "ffmpeg.exe"
    if not target.exists() or target.stat().st_size != src.stat().st_size:
        try:
            shutil.copy2(src, target)
        except OSError:
            return str(src)
    return str(target)


def has_ffprobe() -> bool:
    return shutil.which("ffprobe") is not None


def is_valid_youtube_url(url: str) -> bool:
    if not url or not isinstance(url, str):
        return False
    return bool(YOUTUBE_URL_RE.match(url.strip()))


def normalize_youtube_url(url: str) -> str:
    raw = url.strip()
    if raw and not raw.lower().startswith(("http://", "https://")):
        raw = "https://" + raw
    return raw


def format_bytes(num_bytes: float | int | None) -> str:
    if not num_bytes or num_bytes <= 0:
        return "—"
    value = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.1f} {unit}" if unit != "B" else f"{int(value)} B"
        value /= 1024.0
    return f"{value:.1f} GB"


def format_duration(seconds: int | float | None) -> str:
    if not seconds or seconds <= 0:
        return "LIVE"
    total = int(seconds)
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def format_views(count: int | None) -> str:
    if count is None:
        return "—"
    if count >= 1_000_000_000:
        return f"{count / 1_000_000_000:.1f}B views"
    if count >= 1_000_000:
        return f"{count / 1_000_000:.1f}M views"
    if count >= 1_000:
        return f"{count / 1_000:.1f}K views"
    return f"{count} views"


def format_upload_date(date_str: str | None) -> str:
    if not date_str or len(date_str) != 8:
        return ""
    months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    try:
        year = date_str[:4]
        month = months[int(date_str[4:6]) - 1]
        day = int(date_str[6:8])
        return f"{month} {day}, {year}"
    except (ValueError, IndexError):
        return ""


def _friendly_error(exc: Exception) -> str:
    msg = str(exc)
    # Strip ANSI color codes from yt-dlp errors
    msg = re.sub(r"\x1b\[[0-9;]*m", "", msg)
    low = msg.lower()
    if "private video" in low:
        return "This video is private and cannot be downloaded."
    if "video unavailable" in low:
        return "This video is unavailable or has been removed."
    if "sign in to confirm your age" in low or "age-restricted" in low:
        return "This video is age-restricted and requires YouTube sign-in."
    if "sign in to confirm" in low and "bot" in low:
        return "YouTube requested bot verification for this video. Try again in a moment."
    if "copyright" in low:
        return "This video is blocked due to copyright restrictions."
    if "geo" in low or "not available in your country" in low:
        return "This video is region-locked in your country."
    if "unsupported url" in low or "is not a valid url" in low:
        return "That doesn't look like a valid YouTube link."
    if "no space left" in low:
        return "Not enough disk space in your download folder."
    if "urlopen error" in low or "timed out" in low or "network" in low:
        return "Network error while contacting YouTube. Check your connection."
    if len(msg) > 220:
        msg = msg[:217] + "..."
    return msg.replace("ERROR: ", "").strip() or "An unexpected error occurred."


def open_file_os(path: str) -> bool:
    p = Path(path)
    if not p.exists():
        return False
    try:
        os.startfile(str(p))  # type: ignore[attr-defined]
        return True
    except Exception:
        return False


def reveal_file_os(path: str) -> bool:
    p = Path(path)
    if p.exists():
        try:
            subprocess.Popen(["explorer", f"/select,{str(p)}"])
            return True
        except Exception:
            return False
    if p.parent.exists():
        return open_folder_os(str(p.parent))
    return False


def open_folder_os(path: str) -> bool:
    p = Path(path)
    p.mkdir(parents=True, exist_ok=True)
    try:
        os.startfile(str(p))  # type: ignore[attr-defined]
        return True
    except Exception:
        return False


def pick_folder_os(initial_dir: str) -> str | None:
    """Fallback native folder picker using PowerShell WinForms dialog."""
    safe_init = str(Path(initial_dir)).replace("'", "''")
    script = (
        "Add-Type -AssemblyName System.Windows.Forms; "
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
        "$d.Description = 'Choose download folder for PULSE'; "
        f"if (Test-Path '{safe_init}') {{ $d.SelectedPath = '{safe_init}' }}; "
        "$d.ShowNewFolderButton = $true; "
        "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { "
        "Write-Output $d.SelectedPath }"
    )
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        res = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", script],
            capture_output=True,
            text=True,
            timeout=120,
            creationflags=creationflags,
        )
        chosen = res.stdout.strip()
        return chosen if chosen else None
    except Exception:
        return None


def read_clipboard_os() -> str:
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        res = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=creationflags,
        )
        return res.stdout.strip()
    except Exception:
        return ""


def _pick_best_thumbnail(info: dict[str, Any]) -> str:
    thumbs = info.get("thumbnails") or []
    best_url = info.get("thumbnail") or ""
    best_score = -1
    for t in thumbs:
        url = t.get("url") or ""
        if not url:
            continue
        w = t.get("width") or 0
        h = t.get("height") or 0
        # Prefer standard jpg/webp high-res 16:9 thumbnails
        score = w * h
        if ".webp" in url.lower() and score < 500_000:
            score -= 10_000
        if "maxresdefault" in url:
            score += 5_000_000
        elif "hq720" in url:
            score += 2_000_000
        if score > best_score:
            best_score = score
            best_url = url
    return best_url


def _estimate_sizes(info: dict[str, Any]) -> tuple[int | None, int | None, int]:
    """Estimate (video_1080p_bytes, mp3_320_bytes, max_height_upto_1080)."""
    formats = info.get("formats") or []
    duration = info.get("duration") or 0

    best_audio_size = 0
    best_audio_abr = 0.0
    for f in formats:
        if f.get("vcodec") in (None, "none") and f.get("acodec") not in (None, "none"):
            sz = f.get("filesize") or f.get("filesize_approx") or 0
            abr = f.get("abr") or f.get("tbr") or 0
            if abr >= best_audio_abr:
                best_audio_abr = float(abr)
                if sz:
                    best_audio_size = int(sz)
                elif duration and abr:
                    best_audio_size = int(duration * (abr * 1000 / 8))

    best_video_height = 0
    best_video_size = 0
    for f in formats:
        h = f.get("height") or 0
        if f.get("vcodec") not in (None, "none") and 0 < h <= 1080:
            sz = f.get("filesize") or f.get("filesize_approx") or 0
            if not sz and duration and (f.get("vbr") or f.get("tbr")):
                br = f.get("vbr") or f.get("tbr") or 0
                sz = int(duration * (br * 1000 / 8))
            is_mp4 = f.get("ext") == "mp4"
            if h > best_video_height or (h == best_video_height and is_mp4 and sz > 0):
                best_video_height = int(h)
                if sz:
                    best_video_size = int(sz)

    max_source_height = max(
        (int(f.get("height") or 0) for f in formats if f.get("vcodec") not in (None, "none")),
        default=0,
    )
    effective_height = min(max_source_height, 1080) if max_source_height > 0 else best_video_height

    video_est = (best_video_size + best_audio_size) if (best_video_size or best_audio_size) else None
    mp3_est = int(duration * (320 * 1000 / 8)) if duration else None
    return video_est, mp3_est, effective_height


class PulseEngine:
    """Thread-safe backend manager for metadata, downloads, events, and persistence."""

    def __init__(self) -> None:
        _ensure_dirs()
        self._lock = threading.Lock()
        self._settings = self._load_json(SETTINGS_FILE, {
            "download_dir": str(DEFAULT_DOWNLOAD_DIR),
            "sound_enabled": True,
            "embed_metadata": True,
            "music_enabled": True,
            "music_volume": 0.38,
        })
        self._history: list[dict[str, Any]] = self._load_json(HISTORY_FILE, [])
        self._subscribers: list[queue.Queue[dict[str, Any]]] = []
        self._active_job: dict[str, Any] | None = None
        self._cancel_event = threading.Event()
        self._ffmpeg_path = get_ffmpeg_path()
        Path(self._settings["download_dir"]).mkdir(parents=True, exist_ok=True)

    # ---- Persistence ----

    def _load_json(self, path: Path, default: Any) -> Any:
        try:
            if path.exists():
                return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
        return default

    def _save_json(self, path: Path, data: Any) -> None:
        try:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(path)
        except Exception:
            pass

    def get_settings(self) -> dict[str, Any]:
        with self._lock:
            return {
                **self._settings,
                "ffmpeg_ready": Path(self._ffmpeg_path).exists(),
                "ffprobe_ready": has_ffprobe(),
                "yt_dlp_version": yt_dlp.version.__version__,
            }

    def update_settings(self, updates: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            if "download_dir" in updates and updates["download_dir"]:
                target = Path(str(updates["download_dir"])).expanduser()
                target.mkdir(parents=True, exist_ok=True)
                self._settings["download_dir"] = str(target)
            if "sound_enabled" in updates:
                self._settings["sound_enabled"] = bool(updates["sound_enabled"])
            if "embed_metadata" in updates:
                self._settings["embed_metadata"] = bool(updates["embed_metadata"])
            if "music_enabled" in updates:
                self._settings["music_enabled"] = bool(updates["music_enabled"])
            if "music_volume" in updates:
                try:
                    self._settings["music_volume"] = max(0.0, min(1.0, float(updates["music_volume"])))
                except (ValueError, TypeError):
                    pass
            self._save_json(SETTINGS_FILE, self._settings)
            return {
                **self._settings,
                "ffmpeg_ready": Path(self._ffmpeg_path).exists(),
                "ffprobe_ready": has_ffprobe(),
                "yt_dlp_version": yt_dlp.version.__version__,
            }

    def get_history(self) -> list[dict[str, Any]]:
        with self._lock:
            items = []
            for item in self._history:
                path_str = item.get("file_path") or ""
                exists = bool(path_str and Path(path_str).exists())
                items.append({**item, "exists": exists})
            return items

    def remove_history_item(self, item_id: str) -> list[dict[str, Any]]:
        with self._lock:
            self._history = [h for h in self._history if h.get("id") != item_id]
            self._save_json(HISTORY_FILE, self._history)
        return self.get_history()

    def clear_history(self) -> list[dict[str, Any]]:
        with self._lock:
            self._history = []
            self._save_json(HISTORY_FILE, self._history)
        return []

    def _add_history_item(self, entry: dict[str, Any]) -> None:
        with self._lock:
            self._history.insert(0, entry)
            self._history = self._history[:60]
            self._save_json(HISTORY_FILE, self._history)

    # ---- SSE Event Streaming ----

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=200)
        with self._lock:
            self._subscribers.append(q)
            if self._active_job:
                try:
                    q.put_nowait(dict(self._active_job))
                except queue.Full:
                    pass
        return q

    def unsubscribe(self, q: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            if q in self._subscribers:
                self._subscribers.remove(q)

    def _emit(self, payload: dict[str, Any]) -> None:
        with self._lock:
            if payload.get("type") in ("preparing", "downloading", "converting"):
                self._active_job = dict(payload)
            elif payload.get("type") in ("complete", "error", "cancelled"):
                self._active_job = None
            subs = list(self._subscribers)
        for q in subs:
            try:
                q.put_nowait(payload)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(payload)
                except Exception:
                    pass

    # ---- Metadata Fetch ----

    def fetch_info(self, raw_url: str) -> dict[str, Any]:
        url = normalize_youtube_url(raw_url)
        if not is_valid_youtube_url(url):
            raise ValueError("Please enter a valid YouTube video URL.")

        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "skip_download": True,
            "ffmpeg_location": self._ffmpeg_path,
            "socket_timeout": 15,
        }
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=False)
        except Exception as exc:
            raise RuntimeError(_friendly_error(exc)) from exc

        if not info:
            raise RuntimeError("Could not read video information.")

        if info.get("_type") == "playlist" and info.get("entries"):
            info = next((e for e in info["entries"] if e), info)

        video_est, mp3_est, eff_height = _estimate_sizes(info)
        thumb = _pick_best_thumbnail(info)
        proxied_thumb = (
            f"/api/thumbnail?url={urllib.parse.quote(thumb, safe='')}" if thumb else ""
        )

        is_live = bool(info.get("is_live"))
        max_avail_label = f"{eff_height}p" if eff_height else "HD"

        return {
            "id": info.get("id") or "",
            "url": info.get("webpage_url") or url,
            "title": info.get("title") or "Untitled Video",
            "channel": info.get("uploader") or info.get("channel") or "YouTube Creator",
            "duration": info.get("duration") or 0,
            "duration_text": format_duration(info.get("duration")),
            "views": info.get("view_count"),
            "views_text": format_views(info.get("view_count")),
            "upload_date_text": format_upload_date(info.get("upload_date")),
            "thumbnail": thumb,
            "thumbnail_proxy": proxied_thumb,
            "is_live": is_live,
            "max_resolution": eff_height,
            "resolution_label": max_avail_label,
            "video_size_est": format_bytes(video_est),
            "mp3_size_est": format_bytes(mp3_est),
            "has_1080p": eff_height >= 1080,
        }

    # ---- Downloads ----

    def is_busy(self) -> bool:
        with self._lock:
            return self._active_job is not None

    def cancel_download(self) -> bool:
        with self._lock:
            if not self._active_job:
                return False
            self._cancel_event.set()
            return True

    def start_download(self, raw_url: str, fmt: str, meta: dict[str, Any] | None = None) -> str:
        url = normalize_youtube_url(raw_url)
        if not is_valid_youtube_url(url):
            raise ValueError("Please enter a valid YouTube video URL.")
        if fmt not in ("mp4_1080p", "mp3"):
            raise ValueError("Format must be 'mp4_1080p' or 'mp3'.")

        with self._lock:
            if self._active_job is not None:
                raise RuntimeError("A download is already in progress.")
            self._cancel_event.clear()
            download_dir = Path(self._settings["download_dir"])
            embed_meta = bool(self._settings.get("embed_metadata", True))
            job_id = uuid.uuid4().hex[:10]
            self._active_job = {
                "type": "preparing",
                "job_id": job_id,
                "format": fmt,
                "percent": 0.0,
                "speed_bytes": 0,
                "speed_text": "—",
                "eta_text": "Calculating...",
                "downloaded_text": "0 B",
                "total_text": "—",
                "stage": "Initializing stream...",
                "title": (meta or {}).get("title") or "Preparing download...",
            }

        download_dir.mkdir(parents=True, exist_ok=True)
        thread = threading.Thread(
            target=self._run_download,
            args=(job_id, url, fmt, download_dir, embed_meta, meta or {}),
            daemon=True,
        )
        thread.start()
        return job_id

    def _run_download(
        self,
        job_id: str,
        url: str,
        fmt: str,
        download_dir: Path,
        embed_meta: bool,
        meta: dict[str, Any],
    ) -> None:
        self._emit({
            "type": "preparing",
            "job_id": job_id,
            "format": fmt,
            "percent": 0.0,
            "speed_bytes": 0,
            "speed_text": "—",
            "eta_text": "Starting...",
            "downloaded_text": "0 B",
            "total_text": "—",
            "stage": "Connecting to YouTube...",
            "title": meta.get("title") or "YouTube Media",
        })

        last_emit = 0.0
        stream_index = {"count": 0, "seen_files": set()}
        final_paths: list[str] = []
        captured_title = meta.get("title") or ""
        captured_thumb = meta.get("thumbnail") or ""
        captured_channel = meta.get("channel") or ""
        captured_duration = meta.get("duration_text") or ""

        def progress_hook(d: dict[str, Any]) -> None:
            nonlocal last_emit
            if self._cancel_event.is_set():
                raise DownloadCancelled("Download cancelled by user.")

            status = d.get("status")
            filename = d.get("filename") or ""
            if filename and filename not in stream_index["seen_files"]:
                stream_index["seen_files"].add(filename)
                stream_index["count"] += 1

            if status == "downloading":
                now = time.monotonic()
                if now - last_emit < 0.075:
                    return
                last_emit = now

                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                downloaded = d.get("downloaded_bytes") or 0
                raw_pct = (downloaded / total * 100.0) if total else 0.0

                # Map multi-stream progress smoothly so the bar never jumps backward awkwardly
                if fmt == "mp4_1080p":
                    if stream_index["count"] <= 1:
                        display_pct = min(raw_pct * 0.78, 78.0)
                        stage = "Downloading 1080p video..."
                    else:
                        display_pct = min(78.0 + raw_pct * 0.17, 95.0)
                        stage = "Downloading HD audio..."
                else:
                    display_pct = min(raw_pct * 0.85, 85.0)
                    stage = "Downloading master audio..."

                speed = d.get("speed") or 0
                eta = d.get("eta")
                eta_text = f"{int(eta)}s" if eta is not None and eta < 60 else (
                    f"{int(eta // 60)}m {int(eta % 60):02d}s" if eta is not None else "—"
                )

                self._emit({
                    "type": "downloading",
                    "job_id": job_id,
                    "format": fmt,
                    "percent": round(display_pct, 1),
                    "speed_bytes": float(speed),
                    "speed_text": f"{format_bytes(speed)}/s" if speed else "—",
                    "eta_text": eta_text,
                    "downloaded_text": format_bytes(downloaded),
                    "total_text": format_bytes(total),
                    "stage": stage,
                    "title": captured_title,
                })

            elif status == "finished":
                if filename:
                    final_paths.append(filename)
                pct = 95.0 if fmt == "mp4_1080p" else 87.0
                stage = (
                    "Finalizing stream..."
                    if fmt == "mp4_1080p"
                    else "Preparing MP3 encoder..."
                )
                self._emit({
                    "type": "converting",
                    "job_id": job_id,
                    "format": fmt,
                    "percent": pct,
                    "speed_bytes": 0,
                    "speed_text": "FFmpeg",
                    "eta_text": "Almost done",
                    "downloaded_text": "Complete",
                    "total_text": "—",
                    "stage": stage,
                    "title": captured_title,
                })

        def postprocessor_hook(d: dict[str, Any]) -> None:
            if self._cancel_event.is_set():
                raise DownloadCancelled("Download cancelled by user.")
            status = d.get("status")
            pp_name = d.get("postprocessor") or ""
            info_dict = d.get("info_dict") or {}
            fp = info_dict.get("filepath")
            if fp:
                final_paths.append(fp)
            if status in ("started", "processing"):
                if "ExtractAudio" in pp_name:
                    stage = "Encoding 320 kbps MP3..."
                    pct = 91.0
                elif "Merger" in pp_name:
                    stage = "Muxing 1080p MP4 with FFmpeg..."
                    pct = 96.5
                elif "Metadata" in pp_name or "EmbedThumbnail" in pp_name:
                    stage = "Embedding media metadata..."
                    pct = 98.2
                elif "MoveFiles" in pp_name:
                    stage = "Finalizing output file..."
                    pct = 99.4
                else:
                    stage = "Polishing output file..."
                    pct = 99.0
                self._emit({
                    "type": "converting",
                    "job_id": job_id,
                    "format": fmt,
                    "percent": pct,
                    "speed_bytes": 0,
                    "speed_text": "FFmpeg",
                    "eta_text": "Finishing",
                    "downloaded_text": "Processing",
                    "total_text": "—",
                    "stage": stage,
                    "title": captured_title,
                })

        res_val = meta.get("max_resolution")
        if fmt == "mp4_1080p":
            if isinstance(res_val, int) and 0 < res_val < 1080:
                suffix = f"{res_val}p"
            else:
                suffix = "1080p"
        else:
            suffix = "MP3"
        outtmpl = str(download_dir / f"%(title).150B [{suffix}].%(ext)s")

        ydl_opts: dict[str, Any] = {
            "outtmpl": outtmpl,
            "noplaylist": True,
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
            "ffmpeg_location": self._ffmpeg_path,
            "progress_hooks": [progress_hook],
            "postprocessor_hooks": [postprocessor_hook],
            "windowsfilenames": True,
            "overwrites": True,
            "retries": 5,
            "fragment_retries": 5,
            "concurrent_fragment_downloads": 4,
            "socket_timeout": 20,
        }

        postprocessors: list[dict[str, Any]] = []
        if fmt == "mp4_1080p":
            # Prefer widely compatible H.264/avc + m4a at <=1080p, gracefully fallback to best <=1080p
            ydl_opts["format"] = (
                "bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/"
                "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/"
                "bestvideo[height<=1080]+bestaudio/"
                "best[height<=1080]/best"
            )
            ydl_opts["merge_output_format"] = "mp4"
            if embed_meta:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
        else:
            ydl_opts["format"] = "bestaudio/best"
            postprocessors.append({
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "320",
            })
            if embed_meta:
                postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})

        ydl_opts["postprocessors"] = postprocessors
        # Help keep filenames predictable and ensure faststart MP4
        if fmt == "mp4_1080p":
            ydl_opts["postprocessor_args"] = {"merger": ["-movflags", "+faststart"]}

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)
                if info:
                    captured_title = info.get("title") or captured_title
                    captured_thumb = _pick_best_thumbnail(info) or captured_thumb
                    captured_channel = info.get("uploader") or info.get("channel") or captured_channel
                    captured_duration = format_duration(info.get("duration")) or captured_duration
                    # Resolve exact output filename
                    requested = info.get("requested_downloads") or []
                    for r in requested:
                        if r.get("filepath"):
                            final_paths.append(r["filepath"])
                    prepared = ydl.prepare_filename(info)
                    if fmt == "mp3":
                        final_paths.append(str(Path(prepared).with_suffix(".mp3")))
                    else:
                        final_paths.append(str(Path(prepared).with_suffix(".mp4")))
        except DownloadCancelled:
            self._cleanup_partials(download_dir)
            self._emit({
                "type": "cancelled",
                "job_id": job_id,
                "format": fmt,
                "message": "Download cancelled.",
            })
            return
        except Exception as exc:
            if self._cancel_event.is_set():
                self._cleanup_partials(download_dir)
                self._emit({
                    "type": "cancelled",
                    "job_id": job_id,
                    "format": fmt,
                    "message": "Download cancelled.",
                })
                return
            self._emit({
                "type": "error",
                "job_id": job_id,
                "format": fmt,
                "message": _friendly_error(exc),
            })
            return

        # Locate the actual finished output file
        expected_ext = ".mp3" if fmt == "mp3" else ".mp4"
        resolved_path = ""
        for candidate in reversed(final_paths):
            p = Path(candidate)
            if p.exists() and p.suffix.lower() == expected_ext:
                resolved_path = str(p)
                break
        if not resolved_path:
            for candidate in reversed(final_paths):
                p = Path(candidate)
                if p.exists():
                    resolved_path = str(p)
                    break

        file_size = Path(resolved_path).stat().st_size if resolved_path and Path(resolved_path).exists() else 0
        file_name = Path(resolved_path).name if resolved_path else f"{captured_title}{expected_ext}"

        entry = {
            "id": job_id,
            "url": url,
            "title": captured_title or file_name,
            "channel": captured_channel,
            "duration_text": captured_duration,
            "thumbnail_proxy": (
                f"/api/thumbnail?url={urllib.parse.quote(captured_thumb, safe='')}"
                if captured_thumb else ""
            ),
            "format": fmt,
            "format_label": (
                f"{meta['max_resolution']}p MP4"
                if fmt == "mp4_1080p" and isinstance(meta.get("max_resolution"), int) and 0 < meta["max_resolution"] < 1080
                else ("1080p MP4" if fmt == "mp4_1080p" else "MP3 320k")
            ),
            "file_name": file_name,
            "file_path": resolved_path,
            "file_size": file_size,
            "file_size_text": format_bytes(file_size),
            "timestamp": time.time(),
        }
        self._add_history_item(entry)

        self._emit({
            "type": "complete",
            "job_id": job_id,
            "format": fmt,
            "percent": 100.0,
            "title": entry["title"],
            "file_name": file_name,
            "file_path": resolved_path,
            "file_size_text": entry["file_size_text"],
            "format_label": entry["format_label"],
            "entry": {**entry, "exists": bool(resolved_path and Path(resolved_path).exists())},
        })

    def _cleanup_partials(self, download_dir: Path) -> None:
        cutoff = time.time() - 600
        try:
            for p in download_dir.iterdir():
                if p.is_file() and p.name.endswith((".part", ".ytdl", ".temp")):
                    if p.stat().st_mtime >= cutoff:
                        p.unlink(missing_ok=True)
        except Exception:
            pass
