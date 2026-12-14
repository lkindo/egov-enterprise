# k6 부하 테스트 실행 스크립트
# 사용법: 현재 셸에 TEST_PASSWORD 를 넣은 뒤 .\run-load-test.ps1 -LoadLevel 100

param(
    [Parameter(Mandatory=$false)]
    [ValidateSet(100, 500, 1000)]
    [int]$LoadLevel = 100,
    
    [Parameter(Mandatory=$false)]
    [string]$BaseUrl = "http://localhost:8080",
    
    [Parameter(Mandatory=$false)]
    [string]$TestUsername = "webmaster",
    
    [Parameter(Mandatory=$false)]
    [string]$TestPassword = $env:TEST_PASSWORD
)

# 비밀번호에는 기본값을 두지 않는다 — 대상 계정의 값을 인자나 현재 셸의 TEST_PASSWORD 로 받는다.
if ([string]::IsNullOrEmpty($TestPassword)) {
    Write-Host "Error: no test password. Set TEST_PASSWORD in this shell or pass -TestPassword." -ForegroundColor Red
    exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $scriptDir
# k6 는 PATH 에서 찾는다. install-k6.ps1 은 C:\k6 를 사용자 PATH 에 더하므로 새 셸을 열기 전에는 그 자리를 본다.
$k6Command = Get-Command k6 -ErrorAction SilentlyContinue
$k6Path = if ($k6Command) { $k6Command.Source } elseif (Test-Path "C:\k6\k6.exe") { "C:\k6\k6.exe" } else { $null }
$scenario = "users-$LoadLevel"
$timestamp = Get-Date -Format "yyyy-MM-dd-HH-mm-ss"

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  k6 Load Test - $LoadLevel Users" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# k6 경로 확인
if (-not $k6Path) {
    Write-Host "Error: k6 not found on PATH or at C:\k6\k6.exe" -ForegroundColor Red
    Write-Host "Install it with scripts/install-k6.ps1 first." -ForegroundColor Yellow
    exit 1
}

# 서버 상태 확인
Write-Host "[1/4] Checking backend server status..." -ForegroundColor Yellow
try {
    $response = Invoke-WebRequest -Uri "$BaseUrl/actuator/health" -TimeoutSec 5 -UseBasicParsing
    if ($response.StatusCode -eq 200) {
        Write-Host "✓ Backend server is running" -ForegroundColor Green
    } else {
        Write-Host "✗ Backend server returned status: $($response.StatusCode)" -ForegroundColor Red
        exit 1
    }
} catch {
    Write-Host "✗ Backend server is not responding at $BaseUrl" -ForegroundColor Red
    Write-Host ""
    Write-Host "Prepare a disposable target first (docs/04-operations/load-test-guide.md, section 1)." -ForegroundColor Yellow
    exit 1
}

# 결과 디렉토리 생성
Write-Host ""
Write-Host "[2/4] Creating results directory..." -ForegroundColor Yellow
$resultsDir = Join-Path $projectRoot "test-results\k6"
$reportDir = Join-Path $projectRoot "test\load-tests\results"
if (!(Test-Path $resultsDir)) {
    New-Item -ItemType Directory -Path $resultsDir -Force | Out-Null
}
if (!(Test-Path $reportDir)) {
    New-Item -ItemType Directory -Path $reportDir -Force | Out-Null
}
Write-Host "✓ Results directories ready" -ForegroundColor Green

# k6 테스트 실행
Write-Host ""
Write-Host "[3/4] Running k6 load test..." -ForegroundColor Yellow
Write-Host "  Scenario: $scenario" -ForegroundColor Cyan
Write-Host "  Base URL: $BaseUrl" -ForegroundColor Cyan
Write-Host "  Load Level: $LoadLevel users" -ForegroundColor Cyan
Write-Host ""

$k6Script = Join-Path $projectRoot "test\load-tests\scenarios\load-levels.js"
$jsonOutput = Join-Path $resultsDir "results-$LoadLevel-$timestamp.json"

# k6 는 이 셸의 환경 변수로 대상·계정을 받는다. 끝나면 실행 전 값으로 되돌린다 — 남겨 두면 같은 셸의 다음 실행이
# -TestPassword 없이도 직전 대상의 비밀번호를 기본값으로 받아 다른 대상에 보낸다. 저장·복원은 $env:·Env: 드라이브로 한다 —
# .NET 메서드 호출은 제한 언어 모드(ConstrainedLanguage)에서 막혀 저장이 비고 복원도 빠진다.
$savedEnvironment = @{
    BASE_URL = $env:BASE_URL
    TEST_USERNAME = $env:TEST_USERNAME
    TEST_PASSWORD = $env:TEST_PASSWORD
}
try {
    $env:BASE_URL = $BaseUrl
    $env:TEST_USERNAME = $TestUsername
    $env:TEST_PASSWORD = $TestPassword

    & $k6Path run `
        -e "K6_SCENARIO=$scenario" `
        --out json=$jsonOutput `
        --tag load_level=$LoadLevel `
        --tag git_sha=local `
        --tag git_ref=local `
        $k6Script

    $exitCode = $LASTEXITCODE
} finally {
    foreach ($name in @($savedEnvironment.Keys)) {
        if ([string]::IsNullOrEmpty($savedEnvironment[$name])) {
            Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -Path "Env:$name" -Value $savedEnvironment[$name]
        }
    }
}

# 결과 확인
Write-Host ""
Write-Host "[4/4] Test completed" -ForegroundColor Yellow
if ($exitCode -eq 0) {
    Write-Host "✓ Load test completed successfully!" -ForegroundColor Green
    
    # HTML 리포트 확인
    $htmlReports = Get-ChildItem -Path $reportDir -Filter "report-*.html" | Sort-Object LastWriteTime -Descending
    if ($htmlReports.Count -gt 0) {
        $latestReport = $htmlReports[0]
        Write-Host ""
        Write-Host "HTML Report generated:" -ForegroundColor Cyan
        Write-Host "  $($latestReport.FullName)" -ForegroundColor White
        Write-Host ""
        Write-Host "Opening report in browser..." -ForegroundColor Yellow
        Invoke-Item $latestReport.FullName
    }
} else {
    Write-Host "✗ Load test failed with exit code: $exitCode" -ForegroundColor Red
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Test Summary" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Load Level: $LoadLevel users"
Write-Host "  Timestamp:  $timestamp"
Write-Host "  Exit Code:  $exitCode"
Write-Host "  JSON Results: $jsonOutput"
Write-Host "========================================" -ForegroundColor Cyan

exit $exitCode
