# ==============================================================================
# start-dev.ps1 - 로컬 개발 통합 기동 및 DB 자동 점검 스크립트 (Windows)
# ==============================================================================

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " Starting eGov Enterprise Dev Environment..." -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# .env 파싱은 `npm run dev`(node --env-file-if-exists=.env scripts/dev.mjs)가 맡는다. 여기서는 환경 변수를 바꾸지 않고
# 로컬 Docker DB 를 먼저 띄울지만 판단하려고 값을 읽기만 한다(따옴표·export 접두를 벗겨 Node 파서와 같은 값을 본다).
function Get-DevSetting([string]$Name) {
    $fromProcess = [System.Environment]::GetEnvironmentVariable($Name)
    if ($fromProcess) { return $fromProcess }
    if (-not (Test-Path ".env")) { return $null }
    foreach ($raw in Get-Content .env) {
        $line = $raw.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        if ($line.StartsWith("export ")) { $line = $line.Substring(7).TrimStart() }
        $pair = $line.Split("=", 2)
        if ($pair.Count -ne 2 -or $pair[0].Trim() -ne $Name) { continue }
        $value = $pair[1].Trim()
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        return $value
    }
    return $null
}

# scripts/dev.mjs 의 isLocalDatabaseUrl 과 같은 판정: 호스트가 localhost/127.0.0.1/::1 일 때만 이 기계의 DB 다.
function Test-LocalDbUrl([string]$Url) {
    if (-not $Url) { return $true }
    $match = [regex]::Match($Url.Trim(), '^jdbc:(?:oracle:thin:@|[a-z0-9]+:)//([^/?;]+)', 'IgnoreCase')
    if (-not $match.Success) { return $false }
    foreach ($address in $match.Groups[1].Value.Split(",")) {
        $hostMatch = [regex]::Match($address.Trim(), '^(\[[^\]]+\]|[^:]+)')
        if (-not $hostMatch.Success) { return $false }
        $hostName = $hostMatch.Groups[1].Value.Trim("[", "]").ToLowerInvariant()
        if ($hostName -notin @("localhost", "127.0.0.1", "::1")) { return $false }
    }
    return $true
}

# 1. 데이터베이스 구동 상태 점검 (접속 주소가 모두 이 기계일 때만 Docker 실행)
$dbUrlKeys = @("DB_URL", "SPRING_DATASOURCE_URL", "SPRING_DATASOURCE_JDBC_URL", "SPRING_DATASOURCE_HIKARI_JDBC_URL", "SPRING_FLYWAY_URL")
$isLocalDb = $true
$externalUrl = $null
foreach ($key in $dbUrlKeys) {
    $candidate = Get-DevSetting $key
    if (-not (Test-LocalDbUrl $candidate)) { $isLocalDb = $false; $externalUrl = $candidate; break }
}

if ($isLocalDb) {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Host "[!] docker 명령을 찾을 수 없어 로컬 DB 점검을 건너뜁니다. DB 를 직접 준비했는지 확인하세요." -ForegroundColor Yellow
    } else {
        Write-Host "[*] Checking Local Database Container (egov-postgres)..." -ForegroundColor Gray
        $containerRunning = docker inspect -f '{{.State.Running}}' egov-postgres 2>$null

        if ($containerRunning -ne "true") {
            Write-Host "[!] Database container is not running. Starting Docker DB..." -ForegroundColor Yellow
            docker compose up -d db
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[x] docker compose up -d db 가 실패했습니다(종료 코드 $LASTEXITCODE)." -ForegroundColor Red
                exit $LASTEXITCODE
            }
        } else {
            Write-Host "[*] Database container (egov-postgres) is already active." -ForegroundColor Green
        }

        # 컨테이너가 떠 있어도 접속을 받는다는 뜻은 아니므로 pg_isready 로 준비 완료를 확인한다.
        $pgUser = Get-DevSetting "DB_USERNAME"
        if (-not $pgUser) { $pgUser = "egov" }
        $pgDb = Get-DevSetting "POSTGRES_DB"
        if (-not $pgDb) { $pgDb = "egovdb" }
        $deadline = (Get-Date).AddSeconds(30)
        $ready = $false
        Write-Host "[*] Waiting for DB readiness (pg_isready, up to 30s)..." -ForegroundColor Gray
        while ((Get-Date) -lt $deadline) {
            docker exec egov-postgres pg_isready -U $pgUser -d $pgDb *> $null
            if ($LASTEXITCODE -eq 0) { $ready = $true; break }
            Start-Sleep -Seconds 1
        }
        if (-not $ready) {
            Write-Host "[x] 30초 안에 DB 가 준비되지 않았습니다. 'docker logs egov-postgres' 로 원인을 확인하세요." -ForegroundColor Red
            exit 1
        }
        Write-Host "[*] Database is ready." -ForegroundColor Green
    }
} else {
    Write-Host "[*] External DB detected ($externalUrl). Skipping local Docker DB check." -ForegroundColor Green
}

# 2. 통합 개발 서버 구동 (Concurrently를 통한 API + Web 동시 구동)
Write-Host "`n[*] Starting API server and Web client..." -ForegroundColor Gray
npm run dev
