@echo off
rem Starts ROM Tools without a console window (pythonw). Errors go to vimm_queue\app.log
cd /d "%~dp0"
where pythonw >nul 2>nul
if %errorlevel%==0 (
    start "" pythonw "%~dp0rom_tools_app.py"
) else (
    start "" python "%~dp0rom_tools_app.py"
)
