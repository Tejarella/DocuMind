@echo off
rem Run once. Installs packages, downloads the models, creates accounts and practice files.
call "%~dp0env.bat"
where ollama >nul 2>nul || (echo Please install Ollama from https://ollama.com first. & pause & exit /b 1)
if not exist .venv python -m venv .venv || (echo Please install Python 3.10 or newer first. & pause & exit /b 1)
echo [1/4] Installing Python packages...
.venv\Scripts\python -m pip install --no-cache-dir -q -r Backend\requirements.txt || (pause & exit /b 1)
echo [2/4] Downloading the language model, about 2 GB...
call "%~dp0start_model.bat" || (pause & exit /b 1)
ollama pull %LLM_MODEL% || (pause & exit /b 1)
cd Backend
echo [3/4] Downloading the search and text recognition models...
..\.venv\Scripts\python -m scripts.download_models || (pause & exit /b 1)
echo [4/4] Creating practice documents and accounts...
..\.venv\Scripts\python -m scripts.make_samples
..\.venv\Scripts\python -m app.seed
echo Setup finished. Double-click start.bat to run DocuMind.
pause
