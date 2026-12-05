# SENTINEL TWIN – AI Operations Command Center (Team Sentinel · TRIVORA 2026)

- **Tagline**: Test First. Fix Second.
- **Team Members**: Arjun Mehta
- **Deployment URL**: https://ais-dev-57u5twi5ctxyygzhrcgwmc-472820999704.asia-southeast1.run.app

## Overview
SENTINEL TWIN – Real-Time Server Event Intelligence System

## Windows 10 / 11 Setup & Startup (PowerShell)
1. Run initial setup (creates `.venv`, installs Python + Node deps, prepares `.env`):
```powershell
.\scripts\setup-windows.ps1
```
2. Edit `.env` and set `GEMINI_API_KEY` if you want live Gemini AI root-cause analysis.
3. Start the UI + FastAPI backend + Windows psutil agent (with optional Application Event Log & Windows Service watching):
```powershell
.\scripts\start-windows.ps1 -WithAgent -WinEventLog -WatchService "Spooler,W32Time"
```
4. Launch a harmless test application in a second terminal to verify real process lifecycle streaming:
```powershell
.\.venv\Scripts\python.exe agent\sample_test_app.py --duration 4
```

## Linux / macOS Setup & Tests
```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt -r agent/requirements.txt
npm install
.venv/bin/python -m unittest discover -s tests -v
npm run dev
```

## Telemetry Boundary
- **LIVE**: Real host metrics, running processes, file/config events, Windows Services, and Windows Event Log from `agent/sentinel_agent.py` (uses `psutil`, `watchdog`, `wevtutil`).
- **DEMO / SIMULATED**: API Gateway L7 route sandbox and Chaos Digital Twin topology exist for rehearsal and are explicitly badged DEMO/SIMULATED.