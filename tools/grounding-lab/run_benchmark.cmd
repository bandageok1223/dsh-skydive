@echo off
setlocal
python "%~dp0run_benchmark.py" %*
exit /b %ERRORLEVEL%

