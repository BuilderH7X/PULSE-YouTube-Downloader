@echo off
title PULSE — YouTube Downloader
cd /d "%~dp0"

if exist "PULSE.exe" (
    start "" "PULSE.exe"
    exit /b 0
)

if exist ".venv\Scripts\pythonw.exe" (
    start "" ".venv\Scripts\pythonw.exe" "app.py"
    exit /b 0
)

echo [PULSE] PULSE.exe not found.
pause
