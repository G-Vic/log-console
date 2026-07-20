@echo off
cd /d "%~dp0"
echo Starting LogHarbor real-time service...
echo Open http://127.0.0.1:4173 after the server starts.
npm start
pause
