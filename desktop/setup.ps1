# Setup Agent Stack (Windows PowerShell 5.1 or newer). Safe to run again, e.g. after every update.
# It never touches .env, the database or git. Keep this file ASCII only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$web = Join-Path $root 'web'
$desktop = Join-Path $root 'desktop'

function Stop-Setup($message) {
    Write-Host ''
    Write-Host $message -ForegroundColor Red
    exit 1
}

function Invoke-Step($title, $folder, $command, $arguments) {
    Write-Host ''
    Write-Host "== $title" -ForegroundColor Green
    Push-Location -LiteralPath $folder
    try {
        & $command @arguments
        if ($LASTEXITCODE -ne 0) { Stop-Setup "This step failed: $title. Read the lines above, then run Setup again." }
    } finally {
        Pop-Location
    }
}

try {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Stop-Setup 'Node.js is missing. Install Node.js 22.12 or newer from nodejs.org, then run Setup again.'
    }
    $version = [version]((& node -v).TrimStart('v').Split('-')[0])
    if ($version -lt [version]'22.12.0') {
        Stop-Setup "Node.js $version is too old. Install Node.js 22.12 or newer from nodejs.org, then run Setup again."
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root 'server\.venv\Scripts\python.exe'))) {
        Stop-Setup 'The Python environment server\.venv is missing. Set up the server first (see server\README.md).'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root '.env'))) {
        Stop-Setup 'The .env file is missing. Copy .env.example to .env in the project folder and fill it in.'
    }
    $electron = Join-Path $desktop 'node_modules\electron\dist\electron.exe'
    $running = Get-Process -Name electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $electron }
    if ($running) {
        Stop-Setup 'Agent Stack is running. Right-click its icon at the bottom right, choose Exit, then run Setup again.'
    }

    Invoke-Step 'Installing the screen packages' $web 'npm.cmd' @('ci')
    Invoke-Step 'Building the screen' $web 'npm.cmd' @('run', 'build')
    Invoke-Step 'Installing the desktop app' $desktop 'npm.cmd' @('ci')
    Invoke-Step 'Downloading the window program' $desktop 'node' @('node_modules\electron\install.js')

    Write-Host ''
    Write-Host '== Creating the Agent Stack shortcut' -ForegroundColor Green
    $script = Join-Path $desktop 'tools\create-shortcuts.js'
    $result = Start-Process -FilePath $electron -ArgumentList ('"{0}"' -f $script) -Wait -PassThru
    if ($result.ExitCode -ne 0) { Stop-Setup 'The shortcut could not be created.' }

    Write-Host ''
    Write-Host 'Done. Double-click "Agent Stack" on your desktop to start.' -ForegroundColor Green
    exit 0
} catch {
    Stop-Setup "Setup stopped: $($_.Exception.Message)"
}
