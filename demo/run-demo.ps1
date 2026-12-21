# Records the README demo of Setup Launcher in Windows Sandbox, so nothing
# from your own desktop is in it. Double-click run-demo.cmd, or run this.
#
# Needs Windows 10/11 Pro or Enterprise with Windows Sandbox turned on.
# The sandbox downloads VS Code, IntelliJ IDEA Community, Spotify and ffmpeg
# (about 1.5 GB the first time, cached in demo\cache for later runs).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$kit = $PSScriptRoot
$cache = Join-Path $kit 'cache'
$out = Join-Path $kit 'out'
New-Item -ItemType Directory -Force $cache, $out | Out-Null

if (-not (Test-Path "$env:SystemRoot\System32\WindowsSandbox.exe")) {
  Write-Host 'Windows Sandbox is not turned on.' -ForegroundColor Yellow
  Write-Host 'Turn it on in "Turn Windows features on or off" > Windows Sandbox, restart, and run this again.'
  exit 1
}

# The newest Setup Launcher installer from GitHub releases.
if (-not (Get-ChildItem $cache -Filter 'Setup-Launcher-Setup-*.exe' -ErrorAction SilentlyContinue)) {
  Write-Host 'Downloading the latest Setup Launcher release...'
  if (Get-Command gh -ErrorAction SilentlyContinue) {
    gh release download --repo AdilDani/setup-launcher --pattern 'Setup-Launcher-Setup-*.exe' --dir $cache
  } else {
    $rel = Invoke-RestMethod 'https://api.github.com/repos/AdilDani/setup-launcher/releases/latest'
    $asset = $rel.assets | Where-Object name -like 'Setup-Launcher-Setup-*.exe' | Select-Object -First 1
    Invoke-WebRequest $asset.browser_download_url -OutFile (Join-Path $cache $asset.name) -UseBasicParsing
  }
}
if (-not (Get-ChildItem $cache -Filter 'Setup-Launcher-Setup-*.exe')) {
  Write-Host "Could not download the installer. Put Setup-Launcher-Setup-<version>.exe in $cache and run this again." -ForegroundColor Yellow
  exit 1
}

Remove-Item (Join-Path $out 'done.txt') -ErrorAction SilentlyContinue
$wsb = Join-Path $env:TEMP 'setup-launcher-demo.wsb'
@"
<Configuration>
  <MemoryInMB>8192</MemoryInMB>
  <Networking>Enable</Networking>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>$kit</HostFolder>
      <SandboxFolder>C:\kit</SandboxFolder>
      <ReadOnly>false</ReadOnly>
    </MappedFolder>
  </MappedFolders>
  <LogonCommand>
    <Command>powershell.exe -ExecutionPolicy Bypass -NoExit -File C:\kit\inside.ps1</Command>
  </LogonCommand>
</Configuration>
"@ | Set-Content $wsb -Encoding UTF8

Write-Host 'Starting Windows Sandbox. It installs the demo apps, then asks you to maximize it before recording.'
Start-Process $wsb

$deadline = (Get-Date).AddMinutes(45)
while (-not (Test-Path (Join-Path $out 'done.txt'))) {
  if ((Get-Date) -gt $deadline) { Write-Host 'Timed out waiting for the sandbox.' -ForegroundColor Yellow; exit 1 }
  Start-Sleep 5
}
$result = Get-Content (Join-Path $out 'done.txt')
if ($result -ne 'ok') { Write-Host "The sandbox reported: $result" -ForegroundColor Yellow; Write-Host "Log: $out\sandbox-log.txt"; exit 1 }

$docs = Join-Path (Split-Path $kit -Parent) 'docs'
Copy-Item (Join-Path $out 'demo.gif') (Join-Path $docs 'demo.gif') -Force
Write-Host ''
Write-Host "Done. docs\demo.gif is updated; the full video is $out\demo.mp4." -ForegroundColor Green
Write-Host 'Close the sandbox window when you like.'
