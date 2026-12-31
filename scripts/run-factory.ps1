param(
    [int]$MaxTasks = 1,
    [string]$Model = "gemini-4-neon-high",
    [string]$Timeout = "35m",
    [switch]$NoPush
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ProjDir     = Split-Path -Parent $PSScriptRoot
$TasksFile   = Join-Path $ProjDir 'TASKS.md'
$BuilderFile = Join-Path $PSScriptRoot 'builder.md'
$Utf8NoBom   = [System.Text.UTF8Encoding]::new($false)

function Invoke-VerificationGate {
    $failures = [System.Collections.Generic.List[string]]::new()

    $tracked = @(& git -C $ProjDir ls-files --cached --others --exclude-standard)
    foreach ($rel in $tracked) {
        if ($rel -eq '.env' -or (($rel -like '.env.*') -and ($rel -ne '.env.example'))) {
            $failures.Add("SECURITY: '$rel' mag niet door Git gevolgd worden!")
            continue
        }
        $full = Join-Path $ProjDir $rel
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
        $item = Get-Item -LiteralPath $full
        if ($item.Length -gt 2097152) { continue }
        $txt = [IO.File]::ReadAllText($full, [Text.Encoding]::UTF8)
        if ($txt -match 'AIza[0-9A-Za-z\-_]{30,}') {
            $failures.Add("SECURITY: Mogelijke Google API key gedetecteerd in $rel")
        }
    }

    Push-Location -LiteralPath $ProjDir
    try {
        $clippyOut = @(& cargo clippy --all-targets -- -D warnings 2>&1 | ForEach-Object { "$_" })
        if ($LASTEXITCODE -ne 0) {
            $tail = ($clippyOut | Select-Object -Last 35) -join "`n"
            $failures.Add("CARGO CLIPPY FAILED:`n$tail")
        } else {
            $testOut = @(& cargo test 2>&1 | ForEach-Object { "$_" })
            if ($LASTEXITCODE -ne 0) {
                $tail = ($testOut | Select-Object -Last 35) -join "`n"
                $failures.Add("CARGO TEST FAILED:`n$tail")
            }
        }
    } finally {
        Pop-Location
    }

    $webDir  = Join-Path $ProjDir 'web'
    $pkgJson = Join-Path $webDir 'package.json'
    if (Test-Path -LiteralPath $pkgJson -PathType Leaf) {
        Push-Location -LiteralPath $webDir
        try {
            $pkgObj = ([IO.File]::ReadAllText($pkgJson, [Text.Encoding]::UTF8)) | ConvertFrom-Json
            if ($null -ne $pkgObj.PSObject.Properties['scripts'] -and $null -ne $pkgObj.scripts.PSObject.Properties['test']) {
                $wtOut = @(& npm test -- --run 2>&1 | ForEach-Object { "$_" })
                if ($LASTEXITCODE -ne 0) {
                    $failures.Add("WEB TEST FAILED:`n" + (($wtOut | Select-Object -Last 30) -join "`n"))
                }
            }
            $wbOut = @(& npm run build 2>&1 | ForEach-Object { "$_" })
            if ($LASTEXITCODE -ne 0) {
                $failures.Add("WEB BUILD FAILED:`n" + (($wbOut | Select-Object -Last 30) -join "`n"))
            }
        } finally {
            Pop-Location
        }
    }

    return $failures
}

$builderSys = [IO.File]::ReadAllText($BuilderFile, [Text.Encoding]::UTF8).Trim()
$completed  = 0

while ($completed -lt $MaxTasks) {
    $lines   = @([IO.File]::ReadAllLines($TasksFile, [Text.Encoding]::UTF8))
    $taskIdx = -1
    $taskTxt = ''
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^\s*-\s*\[\s\]\s*(.+)$') {
            $taskIdx = $i
            $taskTxt = $Matches[1].Trim()
            break
        }
    }
    if ($taskIdx -eq -1) {
        Write-Host '[FACTORY] Alle taken in TASKS.md zijn voltooid!' -ForegroundColor Green
        break
    }

    Write-Host "`n[FACTORY] Start taak: $taskTxt" -ForegroundColor Cyan
    $gateErrors = ''
    $passed     = $false

    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $prompt = if ($attempt -eq 1) {
            "$builderSys`n`nCURRENT TASK TO IMPLEMENT:`n$taskTxt"
        } else {
            "$builderSys`n`nCURRENT TASK:`n$taskTxt`n`nFIX THE FOLLOWING DETERMINISTIC VERIFICATION GATE ERRORS:`n$gateErrors"
        }

        $agyArgs = @(
            '--mode', 'auto',
            '--dangerously-skip-permissions',
            '--disable-slash-commands',
            '--output-format', 'text',
            '--print-timeout', $Timeout
        )
        if (-not [string]::IsNullOrWhiteSpace($Model) -and $Model -ne 'auto') {
            $agyArgs += @('--model', $Model)
        }
        $agyArgs += @('-p', $prompt)

        Write-Host "[FACTORY] agy poging $attempt/3 (model=$Model)..." -ForegroundColor Yellow
        Push-Location -LiteralPath $ProjDir
        try {
            & agy @agyArgs
            $agyExit = if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE }
        } finally {
            Pop-Location
        }
        if ($agyExit -ne 0) {
            Write-Warning "[FACTORY] agy gaf exit-code $agyExit op poging $attempt/3."
        }

        $errs = @(Invoke-VerificationGate)
        if ($errs.Count -eq 0) {
            $passed = $true
            break
        }
        $gateErrors = ($errs -join "`n`n")
        Write-Warning "[GATE] Poging $attempt/3 faalde op verificatie:`n$gateErrors"
    }

    if (-not $passed) {
        throw "[FACTORY] Taak niet door verificatie-gate gekomen na 3 pogingen: $taskTxt"
    }

    $freshLines = @([IO.File]::ReadAllLines($TasksFile, [Text.Encoding]::UTF8))
    $freshLines[$taskIdx] = ($freshLines[$taskIdx] -replace '^\s*-\s*\[\s\]\s*', '- [x] ')
    [IO.File]::WriteAllText($TasksFile, (($freshLines -join "`n") + "`n"), $Utf8NoBom)

    $shortTitle = if ($taskTxt -match '\*\*([^*]+)\*\*') { $Matches[1].Trim() } else { 'implement task' }
    if ($shortTitle.Length -gt 72) { $shortTitle = $shortTitle.Substring(0, 69) + '...' }

    & git -C $ProjDir add -A
    & git -C $ProjDir commit -m "feat: $shortTitle"
    if ($LASTEXITCODE -ne 0) { throw 'git commit gefaald' }

    if (-not $NoPush) {
        & git -C $ProjDir push
        if ($LASTEXITCODE -ne 0) { throw 'git push gefaald' }
    }

    $completed++
    Write-Host "[OK] Voltooid & gecommit ($completed/$MaxTasks): $shortTitle" -ForegroundColor Green
}
