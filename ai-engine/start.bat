@echo off
setlocal
cd /d "%~dp0"
if not defined AI_PORT set "AI_PORT=8001"
set "PYTHONUTF8=1"
python -m uvicorn main:app --host 127.0.0.1 --port "%AI_PORT%"
exit /b %errorlevel%
