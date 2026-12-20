@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-erp.ps1" %*
pause
