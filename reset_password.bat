@echo off
rem Lost a password? This sets a new one.
call "%~dp0env.bat"
cd Backend
..\.venv\Scripts\python -m app.reset_password
pause
