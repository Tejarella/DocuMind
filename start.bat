@echo off
rem Starts DocuMind. Keep this window open; press Ctrl+C to stop.
call "%~dp0env.bat"
call "%~dp0start_model.bat" || (pause & exit /b 1)
start "" /min cmd /c "ping -n 6 127.0.0.1 >nul & start http://127.0.0.1:8000"
cd Backend
..\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
pause
