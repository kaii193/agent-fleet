@echo off
rem Started by the "Agent Fleet" shortcut in the Windows Startup folder; delete that shortcut to stop starting at login.
cd /d "%~dp0.."
if "%AGENT_FLEET_MAX_CONCURRENT%"=="" set AGENT_FLEET_MAX_CONCURRENT=3
call pnpm dev
