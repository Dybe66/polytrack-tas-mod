param([int]$Port = 8777)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$prefix = "http://127.0.0.1:$Port/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
$listener.Start()

$url = "${prefix}tests/preview.html"
Write-Host "TAS Antigravity v3.0 — Live Menu Preview draait op $url (Ctrl+C om te stoppen)"
Start-Process $url

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $rel = $ctx.Request.Url.AbsolutePath.TrimStart('/').Replace('/', '\')
        if (-not $rel) { $rel = 'tests\preview.html' }
        $full = Join-Path $root $rel
        if ((Test-Path $full) -and -not (Get-Item $full).PSIsContainer) {
            $bytes = [System.IO.File]::ReadAllBytes($full)
            $ct = 'application/octet-stream'
            if ($full.EndsWith('.html')) { $ct = 'text/html; charset=utf-8' }
            elseif ($full.EndsWith('.js')) { $ct = 'application/javascript; charset=utf-8' }
            elseif ($full.EndsWith('.css')) { $ct = 'text/css; charset=utf-8' }
            elseif ($full.EndsWith('.png')) { $ct = 'image/png' }
            $ctx.Response.StatusCode = 200
            $ctx.Response.ContentType = $ct
            $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        } else {
            $ctx.Response.StatusCode = 404
        }
        $ctx.Response.Close()
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
