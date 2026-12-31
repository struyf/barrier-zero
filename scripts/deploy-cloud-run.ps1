param(
    [string]$ProjectId = "barrier-zero-2027",
    [string]$Region = "europe-west1",
    [string]$ServiceName = "barrier-zero",
    [string]$RepoName = "barrier-zero"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ProjDir = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $ProjDir '.env'
if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
    throw "Lokaal .env bestand niet gevonden op $EnvFile"
}

$apiKey = ''
foreach ($ln in @([IO.File]::ReadAllLines($EnvFile, [Text.Encoding]::UTF8))) {
    if ($ln -match '^\s*GEMINI_API_KEY\s*=\s*(.+)$') {
        $apiKey = $Matches[1].Trim().Trim('"', "'")
        break
    }
}
if ([string]::IsNullOrWhiteSpace($apiKey)) {
    throw "GEMINI_API_KEY is leeg in $EnvFile"
}

$imageUri = "${Region}-docker.pkg.dev/${ProjectId}/${RepoName}/${ServiceName}:latest"

Write-Host "[DEPLOY] Docker credential helper configureren voor ${Region}-docker.pkg.dev..." -ForegroundColor Cyan
& gcloud auth configure-docker "${Region}-docker.pkg.dev" --quiet | Out-Host

Write-Host "[DEPLOY] Multi-stage FROM scratch container lokaal bouwen ($imageUri)..." -ForegroundColor Cyan
Push-Location -LiteralPath $ProjDir
try {
    & docker build -t $imageUri . | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "docker build gefaald ($LASTEXITCODE)" }

    & docker push $imageUri | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "docker push gefaald ($LASTEXITCODE)" }
} finally {
    Pop-Location
}

Write-Host "[DEPLOY] Uitrollen naar Google Cloud Run ($ServiceName in $Region)..." -ForegroundColor Cyan
$envVars = "GEMINI_API_KEY=${apiKey},GEMINI_REASONING_MODEL=gemini-helium,GEMINI_ESCALATION_MODEL=gemini-4-neon,GEMINI_DECISION_MODEL=gemini-decision-2,GEMINI_TTS_MODEL=gemini-3.8-flash-tts,RATE_LIMIT_PER_MIN=90"
$deployArgs = @(
    'run', 'deploy', $ServiceName,
    "--project=$ProjectId",
    "--region=$Region",
    "--image=$imageUri",
    '--platform=managed',
    '--allow-unauthenticated',
    '--port=8080',
    '--memory=512Mi',
    '--cpu=1',
    '--min-instances=0',
    '--max-instances=3',
    '--concurrency=40',
    '--timeout=180',
    '--quiet',
    "--set-env-vars=$envVars"
)
& gcloud @deployArgs | Out-Host
if ($LASTEXITCODE -ne 0) { throw "gcloud run deploy gefaald ($LASTEXITCODE)" }

$liveUrl = ((& gcloud run services describe $ServiceName --project=$ProjectId --region=$Region --format="value(status.url)") -join '').Trim()
Write-Host "[OK] Live Cloud Run URL: $liveUrl" -ForegroundColor Green
$health = Invoke-RestMethod -Method Get -Uri ($liveUrl + '/api/health') -TimeoutSec 20
Write-Host ('[HEALTH] ' + ($health | ConvertTo-Json -Compress)) -ForegroundColor Green
return $liveUrl
