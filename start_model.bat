@echo off
rem Starts the project's own Ollama if it is not already running.
curl -s -o nul http://%OLLAMA_HOST%/api/tags && exit /b 0
start "DocuMind language model" /min ollama serve
for /l %%i in (1,1,30) do (
  curl -s -o nul http://%OLLAMA_HOST%/api/tags && exit /b 0
  ping -n 2 127.0.0.1 >nul
)
echo Ollama did not start. Install it from https://ollama.com and try again.
exit /b 1
