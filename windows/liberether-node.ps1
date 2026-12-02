<#
.SYNOPSIS
  LiberEther node helper for Windows (WSL2 + Ubuntu).

.DESCRIPTION
  Copies this node folder into Ubuntu (WSL2) and runs install.sh there.
  Run it from a normal PowerShell window, from the repository checkout:

    powershell -ExecutionPolicy Bypass -File server\liberether-node\windows\liberether-node.ps1

  Actions:
    install  (default) check WSL2, copy the files into Ubuntu, install and start the node
    check    only report what is ready and what is missing (changes nothing)
    logs     follow the node logs (keeping this window open also keeps WSL2 awake)
    status   show the node containers
    stop     stop the node

.PARAMETER Distro
  WSL distribution name. Default: Ubuntu.

.PARAMETER Engine
  Install Docker Engine inside Ubuntu even when Docker Desktop exists on Windows.
#>
param(
  [ValidateSet('install', 'check', 'logs', 'status', 'stop')]
  [string]$Action = 'install',
  [string]$Distro = 'Ubuntu',
  [switch]$Engine
)

$ErrorActionPreference = 'Stop'
# wsl.exe prints UTF-16 by default; this makes its output readable here.
$env:WSL_UTF8 = '1'

function Say([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Note([string]$Text) { Write-Host "    $Text" }
function Stop-WithHelp([string]$Text, [string[]]$Help) {
  Write-Host ''
  Write-Host "ERROR: $Text" -ForegroundColor Red
  foreach ($line in $Help) { Write-Host "    $line" }
  exit 1
}

# Runs a bash script inside the distro and stores its exit code in
# $script:UbuntuExit. The script travels base64-encoded so quotes survive the
# PowerShell -> wsl.exe hop, and it is sourced (not piped) so the terminal
# stays attached for password and key prompts. Call it without capturing the
# output, so Ubuntu writes straight to this window.
$script:UbuntuExit = 0
function Invoke-Ubuntu([string]$Script) {
  $unix = $Script -replace "`r", ''
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($unix))
  & wsl.exe -d $Distro -- bash -lc "source <(echo $encoded | base64 -d)"
  $script:UbuntuExit = $LASTEXITCODE
}

# --- 1. WSL2 and Ubuntu -------------------------------------------------------
Say 'Checking WSL2'
$installHelp = @(
  'Open PowerShell as Administrator and run:',
  '    wsl --install -d Ubuntu',
  'Restart the PC, open "Ubuntu" from the Start menu once to create your',
  'Linux user and password, then run this script again.'
)
if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) {
  Stop-WithHelp 'WSL is not installed on this Windows.' $installHelp
}

$distros = @(& wsl.exe -l -q 2>$null | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
if ($LASTEXITCODE -ne 0 -or $distros.Count -eq 0) {
  Stop-WithHelp 'WSL has no Linux distribution yet.' $installHelp
}
if ($distros -notcontains $Distro) {
  Stop-WithHelp "The WSL distribution '$Distro' was not found." @(
    "Installed: $($distros -join ', ')",
    'Install Ubuntu with:  wsl --install -d Ubuntu',
    'or pass the name you use:  -Distro <name>'
  )
}

$versionLine = & wsl.exe -l -v |
  Where-Object { "$_" -match "^\*?\s*$([regex]::Escape($Distro))\s" } |
  Select-Object -First 1
if ($versionLine -and ("$versionLine".Trim() -split '\s+')[-1] -ne '2') {
  Stop-WithHelp "'$Distro' runs on WSL version 1. Docker needs WSL2." @(
    'Convert it (takes a few minutes):',
    "    wsl --set-version $Distro 2"
  )
}
Note "WSL2 distribution: $Distro"

# --- logs / status / stop -----------------------------------------------------
if ($Action -in @('logs', 'status', 'stop')) {
  $compose = switch ($Action) {
    'logs' { 'compose logs -f --tail 50 agent' }
    'status' { 'compose ps' }
    'stop' { 'compose down' }
  }
  if ($Action -eq 'logs') { Note 'Ctrl+C leaves the logs. The node keeps running.' }
  # Falls back to sudo while this user is not in the docker group yet.
  Invoke-Ubuntu (@'
cd ~/liberether-node 2>/dev/null || { echo "The node is not installed yet. Run this script without -Action first."; exit 1; }
if docker info >/dev/null 2>&1; then docker __COMPOSE__; else sudo docker __COMPOSE__; fi
exit $?
'@.Replace('__COMPOSE__', $compose))
  exit $script:UbuntuExit
}

# --- 2. where the node files are ----------------------------------------------
$nodeFolder = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $nodeFolder 'docker-compose.yml'))) {
  Stop-WithHelp 'This script must stay inside server\liberether-node\windows of the repository.' @()
}
if ($nodeFolder -notmatch '^[A-Za-z]:\\') {
  Stop-WithHelp 'The repository must be on a local drive (C:, D:, ...), not a network path.' @()
}
# C:\Users\me\repo\server\liberether-node -> /mnt/c/Users/me/repo/server/liberether-node
$linuxSource = '/mnt/' + $nodeFolder.Substring(0, 1).ToLower() + ($nodeFolder.Substring(2) -replace '\\', '/')

$installFlags = @()
if ($Engine) { $installFlags += '--engine' }

# --- check: reads the files in place, copies nothing --------------------------
if ($Action -eq 'check') {
  Say 'Checking Ubuntu (nothing is installed or changed)'
  Invoke-Ubuntu (@'
tmp="$(mktemp -d)"
tr -d '\r' < '__SRC__/install.sh' > "$tmp/install.sh"
tr -d '\r' < '__SRC__/.env.example' > "$tmp/.env.example"
if [ -f ~/liberether-node/.env ]; then cp ~/liberether-node/.env "$tmp/.env"; fi
code=0
bash "$tmp/install.sh" --check __FLAGS__ || code=$?
rm -rf "$tmp"
exit $code
'@.Replace('__SRC__', $linuxSource).Replace('__FLAGS__', ($installFlags -join ' ')))
  exit $script:UbuntuExit
}

# --- install: copy into Ubuntu, then run the Linux installer -------------------
# Docker is much faster on the Linux disk than on /mnt/c, so the node lives in
# ~/liberether-node inside Ubuntu. An existing .env (your keys) is kept, and
# text files go from Windows (CRLF) to Linux (LF) line endings.
Say 'Copying the node files into Ubuntu (~/liberether-node)'
Invoke-Ubuntu (@'
set -e
mkdir -p ~/liberether-node
tar -C '__SRC__' --exclude=node_modules --exclude=.env --exclude=windows -cf - . | tar -C ~/liberether-node -xf -
cd ~/liberether-node
sed -i 's/\r$//' install.sh Dockerfile docker-compose.yml .env.example package.json
chmod +x install.sh
echo "    copied to $(pwd)"
exit 0
'@.Replace('__SRC__', $linuxSource))
if ($script:UbuntuExit -ne 0) {
  Stop-WithHelp 'Could not copy the files into Ubuntu.' @(
    'Open "Ubuntu" from the Start menu once (the first run creates your Linux user), then try again.'
  )
}

Say 'Running the installer inside Ubuntu (it may ask for your Ubuntu password)'
Invoke-Ubuntu (@'
cd ~/liberether-node && ./install.sh __FLAGS__
exit $?
'@.Replace('__FLAGS__', ($installFlags -join ' ')))

if ($script:UbuntuExit -eq 0) {
  Say 'Done'
  Note 'Follow the logs (this also keeps WSL2 awake) with:'
  Note '    powershell -ExecutionPolicy Bypass -File server\liberether-node\windows\liberether-node.ps1 -Action logs'
  Note 'The node stops when the PC sleeps or WSL2 shuts down. For a node that'
  Note 'stays online all day, use a VPS (docs/liberether-node-vps.md).'
}
exit $script:UbuntuExit
