param(
    [string]$Mode = 'all',
    [int]$Gen = -1,
    [int]$Budget = 480
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
if (-not (Test-Path $chrome)) {
    $chrome = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
}
if (-not (Test-Path $chrome)) {
    throw 'Geen Chrome of Edge gevonden voor de autonome V8 self-test runner.'
}

$port = Get-Random -Minimum 18100 -Maximum 18990
$prefix = "http://127.0.0.1:$port/"
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
$listener.Start()

$profDir = Join-Path $root ("tests\_prof_" + $port)
New-Item -ItemType Directory -Force -Path $profDir | Out-Null

$url = "${prefix}tests/selftest.html?mode=$([uri]::EscapeDataString($Mode))&gen=$Gen&budget=$Budget"
$nullOut = Join-Path $profDir 'dom.txt'
$nullErr = Join-Path $profDir 'err.txt'
$proc = Start-Process -FilePath $chrome -ArgumentList @(
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--remote-debugging-port=0',
    "`"--user-data-dir=$profDir`"",
    $url
) -PassThru -WindowStyle Hidden -RedirectStandardOutput $nullOut -RedirectStandardError $nullErr

$reportJson = $null
$deadline = (Get-Date).AddSeconds(90)
$async = $null

try {
    while ((Get-Date) -lt $deadline) {
        if ($null -eq $async) {
            $async = $listener.BeginGetContext($null, $null)
        }
        if (-not $async.AsyncWaitHandle.WaitOne(200)) {
            if ($proc.HasExited -and $null -eq $reportJson) {
                $eTxt = if (Test-Path $nullErr) { Get-Content -Raw $nullErr } else { '' }
                $dTxt = if (Test-Path $nullOut) { Get-Content -Raw $nullOut } else { '' }
                throw ("Headless browser stopte (exit=$($proc.ExitCode)). ERR=" + $eTxt.Substring(0, [Math]::Min(600, $eTxt.Length)) + " DOM=" + $dTxt.Substring(0, [Math]::Min(600, $dTxt.Length)))
            }
            continue
        }
        $ctx = $listener.EndGetContext($async)
        $async = $null
        $reqPath = $ctx.Request.Url.AbsolutePath

        if ($reqPath -eq '/api/report' -and $ctx.Request.HttpMethod -eq 'POST') {
            $sr = New-Object System.IO.StreamReader($ctx.Request.InputStream, [System.Text.Encoding]::UTF8)
            $reportJson = $sr.ReadToEnd()
            $sr.Close()
            $okBytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
            $ctx.Response.StatusCode = 200
            $ctx.Response.ContentType = 'application/json'
            $ctx.Response.OutputStream.Write($okBytes, 0, $okBytes.Length)
            $ctx.Response.Close()
            break
        }

        $rel = $reqPath.TrimStart('/').Replace('/', '\')
        $full = Join-Path $root $rel
        if ((Test-Path $full) -and -not (Get-Item $full).PSIsContainer) {
            $bytes = [System.IO.File]::ReadAllBytes($full)
            $ct = 'application/octet-stream'
            if ($full.EndsWith('.html')) { $ct = 'text/html; charset=utf-8' }
            elseif ($full.EndsWith('.js')) { $ct = 'application/javascript; charset=utf-8' }
            elseif ($full.EndsWith('.css')) { $ct = 'text/css; charset=utf-8' }
            elseif ($full.EndsWith('.json')) { $ct = 'application/json; charset=utf-8' }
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
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 250
    }
    Remove-Item -Path $profDir -Recurse -Force -ErrorAction SilentlyContinue
}

if (-not $reportJson) {
    throw 'Timeout: geen self-test rapport ontvangen vanuit Chromium V8.'
}

$report = $reportJson | ConvertFrom-Json
$cpDir = Join-Path $root 'checkpoints'
New-Item -ItemType Directory -Force -Path $cpDir | Out-Null
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

Write-Host '======================================================================'
Write-Host " TAS ANTIGRAVITY — AUTONOME CHROMIUM V8 SELF-TEST & BENCHMARK"
Write-Host '======================================================================'
foreach ($t in $report.tests) {
    $tag = if ($t.pass) { '[PASS]' } else { '[FAIL]' }
    $det = if ($t.detail) { " -> $($t.detail)" } else { '' }
    Write-Host "  $tag $($t.name)$det"
}
Write-Host "----------------------------------------------------------------------"
Write-Host " TESTS: $($report.passed) geslaagd, $($report.failed) gefaald."

if ($report.benchmarks -and $report.benchmarks.Count -gt 0) {
    foreach ($b in $report.benchmarks) {
        Write-Host '======================================================================'
        Write-Host " BENCHMARK Gen $($b.generation): $($b.name) | Budget=$($b.budget) | Seeds=[$($b.seeds -join ', ')]"
        Write-Host '----------------------------------------------------------------------'
        foreach ($tr in $b.tracks) {
            $finTxt = if ($tr.finishedCount -gt 0) {
                "best=$([math]::Round($tr.bestFinishMs/1000,3))s mean=$([math]::Round($tr.meanFinishMs/1000,3))s"
            } else {
                "DNF (prog=$($tr.meanProgressPct)%)"
            }
            Write-Host ("  {0,-16} | Fin {1}/{2} | {3,-26} | Walls={4,5} | Noise={5,4}->{6,4}" -f $tr.trackId, $tr.finishedCount, $tr.seedsTotal, $finTxt, $tr.meanWalls, $tr.meanRawNoise, $tr.meanFinalNoise)
        }
        Write-Host '----------------------------------------------------------------------'
        $mf = if ($b.meanFinishMs -gt 0) { "$([math]::Round($b.meanFinishMs/1000,3))s" } else { 'N/A' }
        Write-Host " TOTAAL Gen $($b.generation): Finish $($b.totalFinished)/$($b.totalRuns) ($($b.finishRatePct)%) | Score=$($b.compositeScore) | MeanFin=$mf | Noise=$($b.meanRawNoise)->$($b.meanFinalNoise) | $($b.elapsedMs)ms"

        $cpPath = Join-Path $cpDir ("gen" + $b.generation + ".json")
        [System.IO.File]::WriteAllText($cpPath, ($b | ConvertTo-Json -Depth 10), $utf8NoBom)
    }

    # Update comparison.json
    $allFiles = Get-ChildItem -Path $cpDir -Filter 'gen*.json' | Sort-Object Name
    $allGens = @()
    foreach ($f in $allFiles) {
        $allGens += (Get-Content -Raw $f.FullName | ConvertFrom-Json)
    }
    $compObj = [ordered]@{
        updatedUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        generations = $allGens
    }
    [System.IO.File]::WriteAllText((Join-Path $cpDir 'comparison.json'), ($compObj | ConvertTo-Json -Depth 10), $utf8NoBom)
}

if ($report.failed -gt 0) { exit 1 }
exit 0
