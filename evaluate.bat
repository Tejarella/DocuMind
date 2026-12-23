@echo off
rem Scores the system on practice documents. Takes several minutes.
call "%~dp0env.bat"
call "%~dp0start_model.bat" || (pause & exit /b 1)
cd Backend
..\.venv\Scripts\python -m eval.run
pause
