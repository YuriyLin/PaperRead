@echo off
rem PaperRead launcher for Windows. Installs packages on the first run, and again
rem when an update changes pyproject.toml; other runs just start.
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set "PY=.venv\Scripts\python.exe"
rem pyproject.toml as of the last successful install
set "STAMP=.venv\paperread-installed.toml"
set "UPDATING="

if not exist "%PY%" goto create
if not exist "%STAMP%" goto update
fc /b pyproject.toml "%STAMP%" >nul 2>nul
if not errorlevel 1 goto run

:update
set "UPDATING=1"
echo Updating PaperRead packages...
goto install

:create
echo Setting up PaperRead (first run only, about a minute)...
where uv >nul 2>nul
if not errorlevel 1 (
  uv venv .venv --python 3.12 || goto fail
  goto install
)
where py >nul 2>nul
if not errorlevel 1 ( py -3 -m venv .venv ) else ( python -m venv .venv )
if not exist "%PY%" goto nopython

:install
where uv >nul 2>nul
if not errorlevel 1 (
  uv pip install --python "%PY%" -e . || goto installfail
) else (
  "%PY%" -m pip install -q -e . || goto installfail
)
copy /y pyproject.toml "%STAMP%" >nul

:run
start "" ".venv\Scripts\pythonw.exe" -m easyread serve --open --exit-on-close
exit /b 0

:installfail
if not defined UPDATING goto fail
"%PY%" -c "import easyread.server, pypdfium2, pdfplumber, PIL, pypdf" >nul 2>nul || goto fail
echo.
echo Could not update the packages (offline?). Starting with the installed ones; the next start tries again.
timeout /t 5 >nul 2>nul
goto run

:nopython
echo.
echo Python 3.10 or newer is required. Download it from https://www.python.org/downloads/
echo (tick "Add python.exe to PATH" during install), then double-click start.cmd again.
pause
exit /b 1

:fail
echo.
echo Setup failed. See the messages above.
pause
exit /b 1
