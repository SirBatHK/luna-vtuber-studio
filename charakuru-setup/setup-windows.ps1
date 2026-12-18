# Charakuru v2.0.0 Quick Setup (Windows PowerShell)
$ErrorActionPreference = "Stop"

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  Charakuru v2.0.0 Quick Setup (Windows)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

$InstallDir = "C:\charakuru"
$ReleaseUrl = "https://github.com/nanocle/Charakuru/releases/download/v2.0.0/charakuru-2.0.0-2026-12-06T10-31-10-566Z.zip"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CharacterImg = Join-Path $ScriptDir "..\assets\luna_source.jpg"

# 1. Check Node.js 22+
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host "[!] Node.js 22+ is required. Install from https://nodejs.org/" -ForegroundColor Red
    exit 1
}
$nodeVer = (node -v).TrimStart('v')
$nodeMajor = [int]($nodeVer.Split('.')[0])
if ($nodeMajor -lt 22) {
    Write-Host "[!] Found Node.js v$nodeVer, but Charakuru requires Node.js 22+." -ForegroundColor Red
    exit 1
}
Write-Host "[OK] Node.js v$nodeVer" -ForegroundColor Green

# 2. Check Blender 5.2+
$blenderExe = Get-ChildItem "C:\Program Files\Blender Foundation\Blender*\blender.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($blenderExe) {
    Write-Host "[OK] Found Blender: $($blenderExe.FullName)" -ForegroundColor Green
} else {
    Write-Host "[!] Blender 5.2+ not found in C:\Program Files\Blender Foundation." -ForegroundColor Yellow
    Write-Host "    Download Blender 5.2+ from https://www.blender.org/download/"
    Write-Host "    and install VRM Add-on for Blender: https://vrm-addon-for-blender.info/"
}

# 3. Download & extract Charakuru v2.0.0 to C:\charakuru (outside OneDrive)
if (-not (Test-Path (Join-Path $InstallDir "server.mjs"))) {
    Write-Host "[*] Downloading Charakuru v2.0.0 to $InstallDir..."
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $tmpZip = Join-Path $env:TEMP "charakuru-2.0.0.zip"
    Invoke-WebRequest -Uri $ReleaseUrl -OutFile $tmpZip
    Expand-Archive -Path $tmpZip -DestinationPath $InstallDir -Force
    Remove-Item $tmpZip -Force

    $subDir = Get-ChildItem -Path $InstallDir -Directory -Filter "charakuru-*" | Select-Object -First 1
    if ($subDir) {
        Get-ChildItem -Path $subDir.FullName -Force | Move-Item -Destination $InstallDir -Force
        Remove-Item $subDir.FullName -Force
    }
    Write-Host "[OK] Charakuru v2.0.0 installed at $InstallDir" -ForegroundColor Green
} else {
    Write-Host "[OK] Charakuru already installed at $InstallDir" -ForegroundColor Green
}

# 4. Copy generated anime character sheet
if (Test-Path $CharacterImg) {
    Copy-Item $CharacterImg (Join-Path $InstallDir "luna_source.jpg") -Force
    Write-Host "[OK] Copied generated anime character image to: $InstallDir\luna_source.jpg" -ForegroundColor Green
}

Write-Host ""
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Sign in to Tripo Studio MCP in Claude Code or Codex (see $InstallDir\docs\setup-claude.md or setup-codex.md)."
Write-Host "  2. Open http://127.0.0.1:8766/app/, click 'New', and load: $InstallDir\luna_source.jpg"
Write-Host "  3. Paste features-to-keep.txt into 'Features to keep'."
Write-Host "  4. Export your finished VRM 1.0 file and drop it into Luna VTuber Studio!"
Write-Host ""
Set-Location $InstallDir
npm start
