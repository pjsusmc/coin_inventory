@echo off
REM Coin Inventory - double-click to start on Windows.
REM First run creates a Python virtual environment and installs packages.
cd /d "%~dp0"

where py >nul 2>nul
if %errorlevel%==0 (set PY=py -3) else (set PY=python)

if not exist ".venv\Scripts\python.exe" (
    echo Setting up for the first time...
    %PY% -m venv .venv
    if errorlevel 1 (
        echo.
        echo Python was not found. Install it from https://www.python.org/downloads/
        echo and tick "Add python.exe to PATH" during setup, then run this again.
        pause
        exit /b 1
    )
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
)
".venv\Scripts\python.exe" -m pip install -q -r requirements.txt

if not exist ".env" copy ".env.example" ".env" >nul

".venv\Scripts\python.exe" run.py
pause
