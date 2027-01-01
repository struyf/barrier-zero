param(
    [int]$MaxTasks = 1,
    [string]$Model = "gemini-4-neon-high",
    [string]$Timeout = "35m",
    [switch]$NoPush
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ProjDir     = Split-Path -Parent $PSScriptRoot
$TasksFile   = Join-Path $ProjDir 'docs\TASKS.md'
$BuilderFile = Join-Path $PSScriptRoot 'builder.md'
$Utf8NoBom   = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $Utf8NoBom

function Get-ObjProp {
    param([object]$Obj, [string]$Name, [object]$Default = $null)
    if ($null -eq $Obj) { return $Default }
    $p = $Obj.PSObject.Properties[$Name]
    if ($null -ne $p -and $null -ne $p.Value) { return $p.Value }
    return $Default
}

function Invoke-NativeCapture {
    param([string]$WorkingDir, [string]$Exe, [string[]]$CliArgs)
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    Push-Location -LiteralPath $WorkingDir
    try {
        $global:LASTEXITCODE = 0
        $lines = @(& $Exe @CliArgs 2>&1 | ForEach-Object { "$_" })
        $code  = if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE }
        return [pscustomobject]@{
            ExitCode = $code
            Lines    = $lines
        }
    } finally {
        Pop-Location
        $ErrorActionPreference = $prevEap
    }
}

function Invoke-AgyStream {
    param([string[]]$Arguments)
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $global:LASTEXITCODE = 0
        & agy @Arguments 2>&1 | ForEach-Object {
            $line = "$_"
            if ([string]::IsNullOrWhiteSpace($line)) { return }
            $ts = (Get-Date).ToString('HH:mm:ss')
            $trim = $line.Trim()
            if (-not $trim.StartsWith('{')) {
                Write-Host "  [$ts] $trim" -ForegroundColor DarkGray
                return
            }
            try {
                $evt = $trim | ConvertFrom-Json -ErrorAction Stop
                $evtType = [string](Get-ObjProp $evt 'event' '')
                switch ($evtType) {
                    'init' {
                        $initObj = Get-ObjProp $evt 'init'
                        $m = Get-ObjProp $initObj 'model' $Model
                        Write-Host "  [$ts] [INIT] model=$m | timeout=$Timeout" -ForegroundColor Cyan
                    }
                    'step_update' {
                        $su    = Get-ObjProp $evt 'step_update'
                        $state = [string](Get-ObjProp $su 'state' '')
                        if ($state -notin @('DONE', 'FAILED', 'ERROR')) { return }
                        $idx   = Get-ObjProp $su 'step_index' '?'
                        $sType = [string](Get-ObjProp $su 'step_type' '')
                        if ($sType -eq 'tool') {
                            $tName = [string](Get-ObjProp $su 'tool_name' 'tool')
                            $tInfo = Get-ObjProp $su 'tool_info'
                            $parms = Get-ObjProp $tInfo 'parameters'
                            $hint  = ''
                            if ($null -ne $parms) {
                                foreach ($pk in @('CommandLine', 'command', 'TargetFile', 'AbsolutePath', 'FilePath', 'DirectoryPath', 'Query')) {
                                    $pv = Get-ObjProp $parms $pk ''
                                    if (-not [string]::IsNullOrWhiteSpace("$pv")) {
                                        $s = ("$pv" -replace '\s+', ' ').Trim()
                                        if ($s.Length -gt 95) { $s = $s.Substring(0, 92) + '...' }
                                        $hint = " -> $s"
                                        break
                                    }
                                }
                            }
                            $clr = if ($state -eq 'DONE') { 'DarkCyan' } else { 'Red' }
                            Write-Host "  [$ts] [STEP $idx] $tName$hint ($state)" -ForegroundColor $clr
                        } elseif ($sType -eq 'agent_response') {
                            $sum  = [string](Get-ObjProp $su 'summary' '')
                            $uObj = Get-ObjProp $su 'usage'
                            $uTxt = ''
                            if ($null -ne $uObj) {
                                $inK  = [Math]::Round(([long](Get-ObjProp $uObj 'input_tokens' 0)) / 1000.0, 1)
                                $caK  = [Math]::Round(([long](Get-ObjProp $uObj 'cache_read_tokens' 0)) / 1000.0, 1)
                                $outT = [long](Get-ObjProp $uObj 'output_tokens' 0)
                                $uTxt = " [in=${inK}k, cache=${caK}k, out=$outT]"
                            }
                            $sClean = ($sum -replace '\s+', ' ').Trim()
                            if ($sClean.Length -gt 120) { $sClean = $sClean.Substring(0, 117) + '...' }
                            Write-Host "  [$ts] [TURN $idx]$uTxt $sClean" -ForegroundColor Gray
                        }
                    }
                    'result' {
                        $res  = Get-ObjProp $evt 'result'
                        $st   = [string](Get-ObjProp $res 'status' 'DONE')
                        $dur  = [Math]::Round([double](Get-ObjProp $res 'duration_seconds' 0), 1)
                        $trns = Get-ObjProp $res 'num_turns' '?'
                        Write-Host "  [$ts] [RESULT] $st (${dur}s, turns=$trns)" -ForegroundColor Green
                    }
                }
            } catch {
                Write-Host "  [$ts] $trim" -ForegroundColor DarkGray
            }
        }
        return $(if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE })
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

function Invoke-VerificationGate {
    $failures = [System.Collections.Generic.List[string]]::new()

    $lsRes = Invoke-NativeCapture -WorkingDir $ProjDir -Exe 'git' -CliArgs @('ls-files', '--cached', '--others', '--exclude-standard')
    foreach ($rel in @($lsRes.Lines)) {
        if ([string]::IsNullOrWhiteSpace($rel)) { continue }
        if ($rel -eq '.env' -or (($rel -like '.env.*') -and ($rel -ne '.env.example'))) {
            $failures.Add("SECURITY: '$rel' must not be tracked by Git!")
            continue
        }
        $full = Join-Path $ProjDir $rel
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
        $item = Get-Item -LiteralPath $full
        if ($item.Length -gt 2097152) { continue }
        $txt = [IO.File]::ReadAllText($full, [Text.Encoding]::UTF8)
        if ($txt -match 'AIza[0-9A-Za-z\-_]{30,}') {
            $failures.Add("SECURITY: Potential Google API key detected in $rel")
        }
    }

    $clippyRes = Invoke-NativeCapture -WorkingDir $ProjDir -Exe 'cargo' -CliArgs @('clippy', '--all-targets', '--', '-D', 'warnings')
    if ($clippyRes.ExitCode -ne 0) {
        $tail = ($clippyRes.Lines | Select-Object -Last 40) -join "`n"
        $failures.Add("CARGO CLIPPY FAILED:`n$tail")
    } else {
        $testRes = Invoke-NativeCapture -WorkingDir $ProjDir -Exe 'cargo' -CliArgs @('test')
        if ($testRes.ExitCode -ne 0) {
            $tail = ($testRes.Lines | Select-Object -Last 40) -join "`n"
            $failures.Add("CARGO TEST FAILED:`n$tail")
        }
    }

    $webDir  = Join-Path $ProjDir 'web'
    $pkgJson = Join-Path $webDir 'package.json'
    if (Test-Path -LiteralPath $pkgJson -PathType Leaf) {
        $prevCi = $env:CI
        $env:CI = 'true'
        try {
            $pkgObj = ([IO.File]::ReadAllText($pkgJson, [Text.Encoding]::UTF8)) | ConvertFrom-Json
            $scriptsProp = Get-ObjProp $pkgObj 'scripts'
            $testScript  = [string](Get-ObjProp $scriptsProp 'test' '')
            if ((-not [string]::IsNullOrWhiteSpace($testScript)) -and ($testScript -notmatch 'no test specified')) {
                $wtRes = Invoke-NativeCapture -WorkingDir $webDir -Exe 'npm' -CliArgs @('test')
                if ($wtRes.ExitCode -ne 0) {
                    $failures.Add("WEB TEST FAILED:`n" + (($wtRes.Lines | Select-Object -Last 35) -join "`n"))
                }
            }
            $wbRes = Invoke-NativeCapture -WorkingDir $webDir -Exe 'npm' -CliArgs @('run', 'build')
            if ($wbRes.ExitCode -ne 0) {
                $failures.Add("WEB BUILD FAILED:`n" + (($wbRes.Lines | Select-Object -Last 35) -join "`n"))
            }
        } finally {
            $env:CI = $prevCi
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
        Write-Host '[FACTORY] All tasks in TASKS.md are completed!' -ForegroundColor Green
        break
    }

    Write-Host "`n[FACTORY] Starting task: $taskTxt" -ForegroundColor Cyan
    $gateErrors = ''
    $passed     = $false

    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $trimmedErr = if ($gateErrors.Length -gt 6000) { $gateErrors.Substring(0, 6000) + "`n...[truncated]" } else { $gateErrors }
        $prompt = if ($attempt -eq 1) {
            "$builderSys`n`nCURRENT TASK TO IMPLEMENT:`n$taskTxt"
        } else {
            "$builderSys`n`nCURRENT TASK:`n$taskTxt`n`nFIX THE FOLLOWING DETERMINISTIC VERIFICATION GATE ERRORS:`n$trimmedErr"
        }

        $agyArgs = @(
            '--mode', 'auto',
            '--dangerously-skip-permissions',
            '--disable-slash-commands',
            '--output-format', 'stream-json',
            '--print-timeout', $Timeout
        )
        if (-not [string]::IsNullOrWhiteSpace($Model) -and $Model -ne 'auto') {
            $agyArgs += @('--model', $Model)
        }
        $agyArgs += @('-p', $prompt)

        Write-Host "[FACTORY] agy attempt $attempt/3 (model=$Model, stream-json)..." -ForegroundColor Yellow
        Push-Location -LiteralPath $ProjDir
        try {
            $agyExit = Invoke-AgyStream -Arguments $agyArgs
        } finally {
            Pop-Location
        }
        if ($agyExit -ne 0) {
            Write-Warning "[FACTORY] agy returned exit code $agyExit on attempt $attempt/3."
        }

        Write-Host '[GATE] Running verification checks (secret-scan + cargo clippy + cargo test + web build)...' -ForegroundColor Cyan
        $errs = @(Invoke-VerificationGate)
        if ($errs.Count -eq 0) {
            $passed = $true
            break
        }
        $gateErrors = ($errs -join "`n`n")
        Write-Warning "[GATE] Attempt $attempt/3 failed verification:`n$gateErrors"
    }

    if (-not $passed) {
        throw "[FACTORY] Task failed to pass the verification gate after 3 attempts: $taskTxt"
    }

    $freshLines = @([IO.File]::ReadAllLines($TasksFile, [Text.Encoding]::UTF8))
    $freshLines[$taskIdx] = ($freshLines[$taskIdx] -replace '^\s*-\s*\[\s\]\s*', '- [x] ')
    [IO.File]::WriteAllText($TasksFile, (($freshLines -join "`n") + "`n"), $Utf8NoBom)

    $shortTitle = if ($taskTxt -match '\*\*([^*]+)\*\*') { $Matches[1].Trim() } else { 'implement task' }
    if ($shortTitle.Length -gt 72) { $shortTitle = $shortTitle.Substring(0, 69) + '...' }

    & git -C $ProjDir add -A
    & git -C $ProjDir commit -m "feat: $shortTitle"
    if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }

    if (-not $NoPush) {
        & git -C $ProjDir push
        if ($LASTEXITCODE -ne 0) { throw 'git push failed' }
    }

    $completed++
    Write-Host "[OK] Completed & pushed ($completed/$MaxTasks): $shortTitle" -ForegroundColor Green
}
