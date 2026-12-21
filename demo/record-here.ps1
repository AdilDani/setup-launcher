# Records the README demo in the Windows account you run it from, for
# Windows Home, which has no Windows Sandbox. Run it in a new, empty local
# account: the recording is that account's whole screen.
#
# From a fresh account, in PowerShell:
#   irm https://raw.githubusercontent.com/AdilDani/setup-launcher/main/demo/record-here.ps1 | iex
# That fetches the repo and runs this script from it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Piped through iex there is no script folder: fetch the repo and rerun from it.
if (-not $PSScriptRoot) {
  $zip = Join-Path $env:TEMP 'setup-launcher-main.zip'
  $dir = Join-Path $env:TEMP 'setup-launcher-demo-src'
  Write-Host 'Fetching the Setup Launcher repo...'
  Invoke-WebRequest 'https://github.com/AdilDani/setup-launcher/archive/refs/heads/main.zip' -OutFile $zip -UseBasicParsing
  Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive $zip $dir -Force
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'setup-launcher-main\demo\record-here.ps1')
  return
}

Write-Host ''
Write-Host "This records the whole screen of the account '$env:USERNAME'." -ForegroundColor Yellow
Write-Host 'Use a new, empty account, not your everyday one.'
if ((Read-Host 'Type yes to continue') -ne 'yes') { return }

$kit = $PSScriptRoot
$cache = Join-Path $kit 'cache'
New-Item -ItemType Directory -Force $cache | Out-Null
if (-not (Get-ChildItem $cache -Filter 'Setup-Launcher-Setup-*.exe' -ErrorAction SilentlyContinue)) {
  Write-Host 'Downloading the latest Setup Launcher release...'
  $rel = Invoke-RestMethod 'https://api.github.com/repos/AdilDani/setup-launcher/releases/latest'
  $asset = $rel.assets | Where-Object name -like 'Setup-Launcher-Setup-*.exe' | Select-Object -First 1
  Invoke-WebRequest $asset.browser_download_url -OutFile (Join-Path $cache $asset.name) -UseBasicParsing
}

# C:\demo-out is readable from your own account afterwards.
$out = 'C:\demo-out'
& (Join-Path $kit 'inside.ps1') -Tools (Join-Path $env:LOCALAPPDATA 'setup-launcher-demo\tools') -Out $out
Write-Host ''
Write-Host "Switch back to your own account and copy $out\demo.gif to docs\demo.gif in the repo." -ForegroundColor Green
