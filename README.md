# PULSE — Animated YouTube Downloader

A sleek, ultra-fast native **C++ Win32 + WebView2** Windows desktop app with 60fps animations and reactive VFX for downloading YouTube links as **1080p MP4** or **320 kbps MP3**.

## Features
- **Instant Native C++ Shell (`PULSE.exe`)** — frameless dark rounded Win32 window with an animated obsidian splash screen (~0.1 s launch), single-instance focus lock, persistent WebView2 cache, zero HTTP server, and zero .NET CLR overhead.
- **Full 60fps Animations & VFX**:
  - Drifting aurora plasma orbs that morph palettes smoothly between **1080p Video** (cyan/sapphire/violet), **MP3 Audio** (magenta/amber/purple), and **Complete** (emerald/aqua/gold).
  - Interactive luminous particle field with mouse repulsion, constellation filaments, click sparks, and warp-suction streams scaled by live download speed.
  - Rotating conic-gradient omnibar border, shimmer loading skeleton, 3D perspective tilt preview card with cursor-tracking glare sheen, and animated equalizer bars.
  - Dual-ring orbital energy progress gauge with tip spark comet, live reactive spectrum visualizer, and triple shockwave + 140-particle celebration burst with SVG checkmark draw on completion.
  - Optional synthesized Web Audio UI sound effects (toggleable from the top bar).
- **Reliable YouTube Engine**:
  - Built-in `yt-dlp` + bundled `ffmpeg` (`imageio-ffmpeg`) — no manual FFmpeg installation required.
  - **1080p MP4**: prefers H.264 (`avc1`) + AAC merged with `faststart` and metadata (falls back to best available quality if source is below 1080p).
  - **320 kbps MP3**: high-bitrate stereo extraction with embedded media metadata.
  - Live progress streaming (%, MB/s speed, transferred size, ETA, FFmpeg stage) with cancel support.
  - Slide-over **Download History** drawer with one-click Open File, Show in Folder, and Remove.
  - Persistent output folder selector (defaults to `Downloads\PULSE`).

## Download (Portable Windows Release)
1. Go to the **[Releases](../../releases)** page and download **`PULSE-v1.0.0-win64.zip`**.
2. Extract the folder anywhere on Windows 10/11 (Microsoft Edge WebView2 Runtime is built in).
3. Double-click **`PULSE.exe`** — no Python or FFmpeg installation needed.

### Optional Custom Soundtrack
To add your own looping background soundtrack, place any MP3 file at:
```text
ui/audio/soundtrack.mp3
```
PULSE automatically plays and loops it with a toggle button and hover volume slider in the title bar. If omitted, the music control hides itself automatically.

## Android (APK)
1. Go to the **[Releases](../../releases)** page and download **`PULSE-v1.1.0-android.apk`** on your phone.
2. Tap the APK to install — enable **Install unknown apps** for your browser or file manager if prompted. Because it is self-signed, Play Protect may warn you; tap **Install anyway**.
3. **Share from YouTube:** open a video → **Share** → **More** → **PULSE** to open and analyze the link automatically.
4. Downloaded files are saved to **`Download/PULSE`** on your phone.

**Requirements & notes:**
- Android 7.0+ (`minSdk 24`), ARM devices (`arm64-v8a` / `armeabi-v7a`).
- Keep the app open while downloading (the screen stays awake automatically during downloads).
- First launch takes a few extra seconds while the bundled engine unpacks.
- The Android build uses [youtubedl-android](https://github.com/yausername/youtubedl-android) (GPL-3.0), which bundles Python, `yt-dlp`, and `ffmpeg`.

## Architecture
```text
PULSE.exe          Native C++17 Win32 + Microsoft Edge WebView2 shell
engine_worker.py   Warm JSON-lines IPC backend (yt-dlp + ffmpeg)
backend.py         Metadata extraction, downloader engine, settings & history
android/           Android Kotlin + WebView app (youtubedl-android)
ui/                60fps HTML5 / Canvas2D / CSS VFX frontend
assets/            Multi-resolution app icon (pulse.ico / pulse.png)
native/            C++ source, resource script & CMake build files
```

## Build from Source (Windows)

### 1. Python dev environment
```powershell
python -m venv .venv
.\.venv\Scripts\pip install yt-dlp imageio-ffmpeg pywebview
```

### 2. Native C++ Shell (`PULSE.exe`)
Download the `Microsoft.Web.WebView2` NuGet package and extract it to `native/deps/webview2`, then with **Visual Studio 2022 Build Tools**, **CMake**, and **Ninja**:
```powershell
cmd /c '"C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" && cmake -S native -B native/build -G Ninja -DCMAKE_BUILD_TYPE=Release && cmake --build native/build --config Release'
```

### 3. Standalone Portable Worker (`engine_worker.exe`)
```powershell
.\.venv\Scripts\pip install pyinstaller
.\.venv\Scripts\pyinstaller --noconfirm --clean --onefile --console --name engine_worker --hidden-import backend --collect-binaries imageio_ffmpeg --collect-all yt_dlp engine_worker.py
```

## Disclaimer
Intended for downloading content you own or have permission to download in accordance with YouTube's Terms of Service and applicable copyright law.

## License
[MIT](LICENSE)
