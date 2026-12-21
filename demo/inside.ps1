# Installs the demo apps, then records Setup Launcher applying the ShopDash
# setup. Runs in one of two places:
#  - Windows Sandbox, started by run-demo.ps1, with this folder mapped to C:\kit
#  - a fresh, empty Windows user account, started by record-here.ps1 (for
#    Windows Home, which has no Sandbox). Then -Tools and -Out are given.
# Downloads are cached in cache\ beside this script, so a rerun is faster.
param(
  [string]$Tools = 'C:\Tools',
  [string]$Out = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$kit = $PSScriptRoot
$cache = "$kit\cache"
$out = if ($Out) { $Out } else { "$kit\out" }
$tools = $Tools
$inSandbox = $env:USERNAME -eq 'WDAGUtilityAccount'
New-Item -ItemType Directory -Force $cache, $out, $tools | Out-Null
Start-Transcript "$out\sandbox-log.txt" | Out-Null

function Step($text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }

function Get-Cached($name, $url) {
  $file = Join-Path $cache $name
  if (-not (Test-Path $file)) {
    Write-Host "   downloading $name"
    Invoke-WebRequest $url -OutFile "$file.part" -UseBasicParsing
    Move-Item "$file.part" $file
  }
  return $file
}

function Expand-To($zip, $dest) {
  New-Item -ItemType Directory -Force $dest | Out-Null
  tar.exe -xf $zip -C $dest   # Windows' bsdtar unpacks zip files, much faster than Expand-Archive
  if ($LASTEXITCODE) { throw "could not unpack $zip" }
}

try {
  Step 'Setup Launcher'
  $installer = Get-ChildItem $cache -Filter 'Setup-Launcher-Setup-*.exe' | Sort-Object LastWriteTime | Select-Object -Last 1
  if (-not $installer) { throw 'No Setup Launcher installer in cache\. run-demo.ps1 puts it there.' }
  Start-Process $installer.FullName -ArgumentList '/S' -Wait
  Start-Sleep 3
  Get-Process 'Setup Launcher' -ErrorAction SilentlyContinue | Stop-Process -Force
  $launcher = "$env:LOCALAPPDATA\Programs\setup-launcher\Setup Launcher.exe"
  if (-not (Test-Path $launcher)) { throw "Setup Launcher did not install to $launcher" }

  Step 'Demo project'
  Remove-Item 'C:\demo\shopdash' -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force 'C:\demo' | Out-Null
  Copy-Item "$kit\shopdash" 'C:\demo\shopdash' -Recurse -Force
  $setups = "$env:APPDATA\setup-launcher\setups"
  New-Item -ItemType Directory -Force $setups | Out-Null
  # The setup names C:\Tools; point it at wherever the tools really go.
  $json = (Get-Content "$kit\shopdash-demo.json" -Raw).Replace('C:\\Tools', $tools.Replace('\', '\\'))
  Set-Content "$setups\shopdash-demo.json" $json -Encoding UTF8

  Step 'Edge: skip the first-run pages'
  # Machine-wide in the sandbox (admin there); this account only otherwise.
  $edge = if ($inSandbox) { 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' } else { 'HKCU:\SOFTWARE\Policies\Microsoft\Edge' }
  New-Item $edge -Force | Out-Null
  Set-ItemProperty $edge HideFirstRunExperience 1 -Type DWord
  Set-ItemProperty $edge DefaultBrowserSettingEnabled 0 -Type DWord

  Step 'VS Code'
  Remove-Item "$tools\VSCode" -Recurse -Force -ErrorAction SilentlyContinue
  Expand-To (Get-Cached 'vscode.zip' 'https://update.code.visualstudio.com/latest/win32-x64-archive/stable') "$tools\VSCode"
  # Portable mode: settings live in data\. No welcome page, no trust prompt.
  New-Item -ItemType Directory -Force "$tools\VSCode\data\user-data\User" | Out-Null
  @{
    'security.workspace.trust.enabled' = $false
    'workbench.startupEditor' = 'none'
    'workbench.tips.enabled' = $false
    'update.mode' = 'none'
    'telemetry.telemetryLevel' = 'off'
  } | ConvertTo-Json | Set-Content "$tools\VSCode\data\user-data\User\settings.json"

  Step 'IntelliJ IDEA Community'
  $ideaZip = Get-Cached 'idea.zip' 'https://data.services.jetbrains.com/products/download?code=IIC&platform=windowsZip'
  Remove-Item "$tools\IDEA-unpacked" -Recurse -Force -ErrorAction SilentlyContinue
  Expand-To $ideaZip "$tools\IDEA-unpacked"
  $ideaExe = Get-ChildItem "$tools\IDEA-unpacked" -Recurse -Filter 'idea64.exe' | Select-Object -First 1
  if (-not $ideaExe) { throw 'idea64.exe not found in the download' }
  Remove-Item "$tools\IDEA" -Recurse -Force -ErrorAction SilentlyContinue
  Move-Item $ideaExe.Directory.Parent.FullName "$tools\IDEA"
  # Skip the agreement, data-sharing, import and trust dialogs on first start.
  Add-Content "$tools\IDEA\bin\idea64.exe.vmoptions" @(
    '-Djb.privacy.policy.text=<!--999.999-->',
    '-Djb.consents.confirmation.enabled=false',
    '-Didea.initially.ask.config=never',
    '-Didea.trust.all.projects=true',
    '-Dide.show.tips.on.startup.default.value=false'
  )

  Step 'Spotify'
  Start-Process (Get-Cached 'SpotifySetup.exe' 'https://download.scdn.co/SpotifySetup.exe') -ArgumentList '/silent' -Wait
  Start-Sleep 5
  Get-Process Spotify -ErrorAction SilentlyContinue | Stop-Process -Force

  Step 'ffmpeg (screen recorder)'
  if (-not (Test-Path "$tools\ffmpeg")) {
    Expand-To (Get-Cached 'ffmpeg.zip' 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip') "$tools\ffmpeg-unpacked"
    $ff = Get-ChildItem "$tools\ffmpeg-unpacked" -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
    New-Item -ItemType Directory -Force "$tools\ffmpeg" | Out-Null
    Copy-Item $ff.FullName "$tools\ffmpeg\ffmpeg.exe"
  }
  $ffmpeg = "$tools\ffmpeg\ffmpeg.exe"

  Step 'Ready to record'
  Add-Type -AssemblyName System.Windows.Forms
  $prompt = if ($inSandbox) { 'Maximize the Windows Sandbox window now, then click OK.' } else { 'Close any other windows on this account, then click OK.' }
  [System.Windows.Forms.MessageBox]::Show(
    "$prompt`n`nRecording starts a few seconds later and takes about 90 seconds. Don't touch the computer while it records.",
    'Setup Launcher demo') | Out-Null

  # Get this console out of the shot.
  Add-Type -Name Win -Namespace Demo -MemberDefinition '[DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n);'
  [Demo.Win]::ShowWindow([Demo.Win]::GetConsoleWindow(), 6) | Out-Null   # minimize
  Start-Sleep 3

  $mp4 = "$out\demo.mp4"
  $rec = Start-Process $ffmpeg -PassThru -WindowStyle Hidden -ArgumentList @(
    '-y', '-f', 'gdigrab', '-framerate', '30', '-t', '95', '-i', 'desktop',
    '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', $mp4)
  Start-Sleep 3
  Start-Process $launcher -ArgumentList '--run', 'shopdash-demo'
  $rec.WaitForExit()

  [Demo.Win]::ShowWindow([Demo.Win]::GetConsoleWindow(), 9) | Out-Null   # restore
  Step 'Making the GIF'
  & $ffmpeg -y -loglevel error -ss 2 -i $mp4 -vf 'fps=10,scale=1280:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4' "$out\demo.gif"
  Copy-Item "$env:APPDATA\setup-launcher\setups\_startup.log" $out -ErrorAction SilentlyContinue
  Set-Content "$out\done.txt" 'ok'
  Step "Done. The recording is in $out"
} catch {
  Write-Host ''
  Write-Host "Demo failed: $($_.Exception.Message)" -ForegroundColor Red
  Set-Content "$out\done.txt" "failed: $($_.Exception.Message)"
} finally {
  Stop-Transcript | Out-Null
}
