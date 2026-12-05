# SENTINEL TWIN - Windows 10/11 Startup Script
# Starts Express + Vite UI + FastAPI backend on http://localhost:3000
# Optionally launches the Windows psutil monitoring agent in a separate PowerShell window (-WithAgent)
# Examples:
#   .\scripts\start-windows.ps1 -WithAgent
#   .\scripts\start-windows.ps1 -WithAgent -WinEventLog -WatchService "Spooler,W32Time"
param(
    [switch]$WithAgent,
    [switch]$WinEventLog,
    [string]$WatchService = "",
    [string]$WatchUrl = "",
    [string]$WatchProcess = "sample_test_app,uvicorn,node,nginx,postgres,redis",
    [string]$WatchDir = "backend\data\test_env",
    [double]$Interval = 2.0
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $RepoRoot

$VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    Write-Error "Python virtual environment not found at $VenvPython. Run .\scripts\setup-windows.ps1 first."
}

if (-not (Test-Path "node_modules")) {
    Write-Error "node_modules not found. Run .\scripts\setup-windows.ps1 first."
}

# Load .env variables into current PowerShell process so child processes inherit them cleanly
if (Test-Path ".env") {
    Get-Content ".env" | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $parts = $line -split "=", 2
            $k = $parts[0].Trim()
            $v = $parts[1].Trim().Trim('"').Trim("'")
            if ($k -and $v -and $v -ne "MY_GEMINI_API_KEY" -and $v -ne "MY_APP_URL") {
                [Environment]::SetEnvironmentVariable($k, $v, "Process")
            }
        }
    }
}

$env:PYTHON_BIN = $VenvPython

if ($WithAgent) {
    $ExtraFlags = ""
    if ($WinEventLog) { $ExtraFlags += " --win-eventlog" }
    if ($WatchService) { $ExtraFlags += " --watch-service '$WatchService'" }
    if ($WatchUrl) { $ExtraFlags += " --watch-url '$WatchUrl'" }
    if ($WatchProcess) { $ExtraFlags += " --watch-process '$WatchProcess'" }

    $AgentCmd = "Set-Location '$RepoRoot'; & '$VenvPython' agent\sentinel_agent.py --server-url http://127.0.0.1:3000 --watch-dir '$WatchDir' --interval $Interval$ExtraFlags"
    $AgentArgs = @("-NoExit", "-Command", $AgentCmd)
    Write-Host "[SENTINEL TWIN] Opening Windows Monitoring Agent terminal (WinEventLog=$($WinEventLog.IsPresent), WatchService='$WatchService')..." -ForegroundColor Cyan
    Start-Process powershell -ArgumentList $AgentArgs
}

Write-Host "[SENTINEL TWIN] Starting Control Plane (Express + Vite + FastAPI) on http://localhost:3000 ..." -ForegroundColor Green
Write-Host "[SENTINEL TWIN] Hint: Run '.\.venv\Scripts\python.exe agent\sample_test_app.py --duration 4' in another terminal to verify live process detection." -ForegroundColor DarkGray
npm run dev
