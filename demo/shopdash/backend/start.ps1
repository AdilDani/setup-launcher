# ShopDash API: a tiny JSON backend on http://localhost:5000, for the demo.
$Host.UI.RawUI.WindowTitle = 'ShopDash backend'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Write-Host ''
Write-Host '> shopdash-api 1.4.2 starting' -ForegroundColor DarkGray
Write-Host '  loading orders.json' -ForegroundColor DarkGray

$orders = Get-Content (Join-Path $here 'orders.json') -Raw | ConvertFrom-Json
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add('http://localhost:5000/')
$listener.Start()
Write-Host ("  {0} orders in memory" -f $orders.Count) -ForegroundColor DarkGray
Write-Host '  API listening on http://localhost:5000' -ForegroundColor Green
Write-Host ''

while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $path = $ctx.Request.Url.AbsolutePath
  $status = 200
  switch ($path) {
    '/api/orders' { $body = $orders | ConvertTo-Json -Depth 4 }
    '/api/health' { $body = '{"ok":true}' }
    default { $status = 404; $body = '{"error":"not found"}' }
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes($body)
  $ctx.Response.StatusCode = $status
  $ctx.Response.ContentType = 'application/json'
  $ctx.Response.Headers.Add('Access-Control-Allow-Origin', '*')
  $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
  $ctx.Response.Close()
  $color = if ($status -eq 200) { 'Gray' } else { 'Yellow' }
  Write-Host ("{0}  GET {1,-14} {2}  {3} B" -f (Get-Date -Format 'HH:mm:ss'), $path, $status, $bytes.Length) -ForegroundColor $color
}
