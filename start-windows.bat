@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js first: https://nodejs.org & pause & exit /b)
node setup.js || (pause & exit /b)
start "" http://localhost:4321
node server.js
pause
