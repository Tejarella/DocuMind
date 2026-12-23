@echo off
rem Shared settings. Everything big stays on this drive, next to the project.
cd /d "%~dp0"
set "OLLAMA_MODELS=%~dp0ollama-models"
set "OLLAMA_HOST=127.0.0.1:11435"
if not defined LLM_MODEL set "LLM_MODEL=llama3.2:3b"
set "PYTHONUTF8=1"
rem Use the copy of Ollama in this folder, if there is one.
if exist "%~dp0ollama\ollama.exe" set "PATH=%~dp0ollama;%PATH%"
rem Let Ollama use the graphics card through Vulkan, which works with older NVIDIA drivers.
set "OLLAMA_VULKAN=1"
