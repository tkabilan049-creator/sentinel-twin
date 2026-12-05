# SENTINEL TWIN - Windows 10/11 Environment Setup Script
# Run in PowerShell from the repository root: .\scripts\setup-windows.ps1
$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

Write-Host "[SENTINEL TWIN] Setting up Windows 10/11 environment in $RepoRoot" -ForegroundColor Cyan

# 1. Verify Python 3.10+
$PythonCmd = Get-Command python -ErrorAction SilentlyContinue
if (-not $PythonCmd) {
    $PyLauncher = Get-Command py -ErrorAction SilentlyContinue
    if ($PyLauncher) {
        $BasePython = "py"
        $BaseArgs = @("-3")
    } else {
        Write-Error "Python 3.10+ was not found in PATH. Install Python from python.org and check 'Add Python to PATH'."
    }
} else {
    $BasePython = "python"
    $BaseArgs = @()
}

# 2. Verify Node.js 18+
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
    Write-Error "Node.js 18+ was not found in PATH. Install Node.js LTS before continuing."
}

# 3. Create Windows .venv if missing
$VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    Write-Host "[SENTINEL TWIN] Creating Python virtual environment (.venv)..." -ForegroundColor Yellow
    & $BasePython @BaseArgs -m venv .venv
}

if (-not (Test-Path $VenvPython)) {
    Write-Error "Failed to create $VenvPython"
}

Write-Host "[SENTINEL TWIN] Upgrading pip and installing Python backend + agent dependencies..." -ForegroundColor Yellow
& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install -r backend\requirements.txt
& $VenvPython -m pip install -r agent\requirements.txt

Write-Host "[SENTINEL TWIN] Checking Node.js dependencies..." -ForegroundColor Yellow
npm install

if (-not (Test-Path "backend\data\test_env")) {
    New-Item -ItemType Directory -Force -Path "backend\data\test_env" | Out-Null
}

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "[SENTINEL TWIN] Created .env from .env.example. Add your GEMINI_API_KEY in .env before running live Gemini AI analysis." -ForegroundColor Green
}

Write-Host ""
Write-Host "[SENTINEL TWIN] Setup complete!" -ForegroundColor Green
Write-Host "  1. Verify backend tests : .\.venv\Scripts\python.exe -m unittest discover -s tests -v" -ForegroundColor Cyan
Write-Host "  2. Start UI + Backend   : .\scripts\start-windows.ps1" -ForegroundColor Cyan
Write-Host "  3. Start + Win10/11 Agent (with optional EventLog & Services):" -ForegroundColor Cyan
Write-Host "     .\scripts\start-windows.ps1 -WithAgent -WinEventLog -WatchService 'Spooler,W32Time'" -ForegroundColor Cyan

