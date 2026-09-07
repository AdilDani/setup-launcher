@echo off
REM Rebuild Setup Launcher from source and overwrite the installed copy.
REM Safe to double-click. Your setups live outside the install and are untouched.
cd /d "%~dp0.."
call npm run rebuild-app
echo.
pause
