@echo off
REM AI interviewer - one-click start (Windows)
cd /d "%~dp0"

if not exist node_modules (
  echo Installing dependencies...
  call npm install
)

echo AI interviewer starting at http://localhost:3000
node server\index.js
