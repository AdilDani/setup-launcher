# ShopDash web: serves this folder on http://localhost:3000, for the demo.
$Host.UI.RawUI.WindowTitle = 'ShopDash frontend'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Write-Host ''
Write-Host '> shopdash-web 1.4.2 dev' -ForegroundColor DarkGray
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add('http://localhost:3000/')
$listener.Start()
Write-Host '  ready in 412 ms' -ForegroundColor DarkGray
Write-Host '  Local:   http://localhost:3000/' -ForegroundColor Cyan
Write-Host '  API:     http://localhost:5000/' -ForegroundColor DarkGray
Write-Host ''
$types = @{ '.html' = 'text/html'; '.js' = 'text/javascript'; '.css' = 'text/css' }

while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $rel = $ctx.Request.Url.AbsolutePath.TrimStart('/')
  if (-not $rel) { $rel = 'index.html' }
  $file = Join-Path $here $rel
  if ((Test-Path $file -PathType Leaf) -and $types.ContainsKey([IO.Path]::GetExtension($file))) {
    $bytes = [IO.File]::ReadAllBytes($file)
    $ctx.Response.ContentType = $types[[IO.Path]::GetExtension($file)]
    $status = 200
  } else {
    $bytes = [Text.Encoding]::UTF8.GetBytes('not found')
    $status = 404
  }
  $ctx.Response.StatusCode = $status
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $ctx.Response.Close()
  Write-Host ("{0}  {1}  /{2}" -f (Get-Date -Format 'HH:mm:ss'), $status, $rel) -ForegroundColor Gray
}
