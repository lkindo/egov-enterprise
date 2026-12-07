# rename-project.ps1
# Usage: ./scripts/rename-project.ps1 -NewPackage "com.mycompany" -NewProjectName "my-platform" [-DryRun]
# Example: ./scripts/rename-project.ps1 -NewPackage "com.sk.enterprise" -NewProjectName "sk-framework" -DryRun
#
# 치환 대상 확장자는 git ls-files 기반 실측 census(구명칭 'nuri'/'egov-enterprise' 를 실제로
# 포함하는 tracked 파일의 확장자 전수)에서 도출했다. 2026-08-23 실측:
#   java, md, yml, json, mjs, ps1, ts, tsx, js, gradle, imports, toml, sh, py, html
#   + 확장자 없는 CODEOWNERS. (properties/xml/yaml/sql 은 관례상 유지 — sql 은 파생
#   프로젝트 시드가 프로젝트명을 넣는 경로라 예방적으로 포함한다.)
# 제외 디렉터리는 -Exclude 가 아니라 경로 세그먼트 필터로 적용한다.
# (Get-ChildItem -Exclude 는 -Recurse 와 조합해도 하위 디렉터리를 걸러 주지 않는다.)

param (
    [Parameter(Mandatory=$true)]
    [string]$NewPackage,

    [Parameter(Mandatory=$true)]
    [string]$NewProjectName,

    [string]$OldPackage = "nuri",

    [string]$OldProjectName = "egov-enterprise",

    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot

# 생성 프로젝트에서는 원본 승계 주장을 포기한 뒤에만 실제로 바꾼다(ADR-0066). 리브랜딩은 생성 당시 소스 결속을 깨므로, 결속을
# 유지한 채 바꾸면 생성 CI 가 붉고 벗어날 길이 없다. 영향 범위만 보는 -DryRun 은 막지 않는다. 원본 저장소에는 잠금 파일이 없다.
if (-not $DryRun -and (Test-Path -LiteralPath (Join-Path $RepoRoot 'reusable-base-lock.json'))) {
    $reviewPath = Join-Path $RepoRoot 'config/governance/adoption-review.json'
    $relinquished = (Test-Path -LiteralPath $reviewPath) -and
        ((Get-Content -Raw -Encoding UTF8 -LiteralPath $reviewPath | ConvertFrom-Json).upstreamInheritance.status -eq 'relinquished')
    if (-not $relinquished) {
        Write-Host "생성 프로젝트는 원본 결속을 유지하는 동안 리브랜딩하지 않는다. 먼저 원본 승계 주장을 포기한다:" -ForegroundColor Red
        Write-Host "  node scripts/adopter-project.mjs detach --owner <책임자> --reason <사유>" -ForegroundColor Red
        Write-Host "  (docs/03-guides/generated-project-additions.md 의 '원본 결속 해제')" -ForegroundColor Red
        exit 1
    }
}

Write-Host "=============================================" -ForegroundColor Cyan
Write-Host "Starting project renaming process..." -ForegroundColor Cyan
Write-Host "  Repo Root:   $RepoRoot"
Write-Host "  Old Package: $OldPackage"
Write-Host "  New Package: $NewPackage"
Write-Host "  Old Name:    $OldProjectName"
Write-Host "  New Name:    $NewProjectName"
if ($DryRun) {
    Write-Host "[DRY RUN MODE] No files will be modified." -ForegroundColor Yellow
}
Write-Host "=============================================" -ForegroundColor Cyan

# 1. 파일 내용 치환 대상 목록 정의 (git ls-files census 기반, 헤더 주석 참고)
$includePatterns = @(
    "*.java", "*.yml", "*.yaml", "*.properties", "*.gradle", "*.json", "*.xml",
    "*.md", "*.ts", "*.tsx", "*.js", "*.mjs", "*.sql", "*.html",
    "*.ps1", "*.sh", "*.py", "*.toml", "*.imports", "CODEOWNERS"
)

# 재귀에서 실제로 걸러야 하는 디렉터리 이름 (경로 세그먼트 단위 비교)
$excludedDirNames = @(
    "node_modules", ".git", ".gradle", "build", ".next",
    "dist", "out", "coverage", "test-results", "playwright-report"
)

function Test-ExcludedPath([string]$fullName) {
    $rel = $fullName.Substring($RepoRoot.Length).TrimStart('\', '/')
    foreach ($segment in ($rel -split '[\\/]')) {
        if ($excludedDirNames -contains $segment) { return $true }
    }
    return $false
}

# 2. 패키지 문자열 변환 규칙 — 대소문자를 구분하고([regex]::Replace), 앞뒤 문자로 형태를 가른다.
#    [2026-10-07] 종전에는 대소문자를 무시하는 -replace 로 구명칭을 어디서든 바꿨다. 그래서
#      · NURI_SMS_PROVIDER 같은 환경변수 이름이 'com.mycompany_SMS_PROVIDER' 가 되어 compose 가 깨졌고
#      · 'nuri/api' 경로가 'com.mycompany/api' 가 되어 경로 문자열이 실제 패키지 디렉터리와 어긋났으며
#      · Java 미터 이름(nuri.durable.work)은 바뀌는데 경보 규칙의 Prometheus 이름(nuri_durable_work)은
#        'com.mycompany_durable_work' 가 되어 둘이 갈라졌다.
#    지금은 앞이 식별자 문자가 아닌 소문자 구명칭만 바꾸고, 뒤에 오는 문자로 형태를 고른다.
#      'nuri/'  → 'com/mycompany/'   (경로)
#      'nuri_'  → 'com_mycompany_'   (Prometheus 지표 이름)
#      그 밖    → 'com.mycompany'    (패키지·설정 키·로거·YAML 최상위 키 'nuri:')
#    대문자 NURI_* 환경변수 이름과 nuriFrames 같은 더 긴 식별자는 건드리지 않는다.
$newPkgDot = $NewPackage
$oldPkgSlash = $OldPackage.Replace(".", "/")
$newPkgSlash = $NewPackage.Replace(".", "/")
$oldPkgSnake = $OldPackage.Replace(".", "_")
$newPkgSnake = $NewPackage.Replace(".", "_")
$pkgSlashToken = '(?<![A-Za-z0-9_$])' + [regex]::Escape($oldPkgSlash) + '(?=/)'
# 다단계 구명칭(두 번째 실행의 com.mycompany 등)은 지표 이름에서 com_mycompany_ 형태다.
$pkgSnakeToken = '(?<![A-Za-z0-9_$])' + [regex]::Escape($oldPkgSnake) + '(?=_)'
$pkgDotToken = '(?<![A-Za-z0-9_$])' + [regex]::Escape($OldPackage) + '(?![A-Za-z0-9_$/])'
$oldProjectNamePattern = [regex]::Escape($OldProjectName)

function Convert-RenamedContent([string]$text) {
    $text = [regex]::Replace($text, $pkgSlashToken, $newPkgSlash)
    $text = [regex]::Replace($text, $pkgSnakeToken, $newPkgSnake)
    $text = [regex]::Replace($text, $pkgDotToken, $newPkgDot)
    return [regex]::Replace($text, $oldProjectNamePattern, $NewProjectName)
}

Write-Host "Analyzing files for text replacement..." -ForegroundColor Yellow

$files = Get-ChildItem -Path $RepoRoot -Include $includePatterns -Recurse -File |
    Where-Object { -not (Test-ExcludedPath $_.FullName) }

$replacedCount = 0
# 식별자 문자 바로 뒤에 붙은 구명칭('new'·정규식 '\b'·문자열 '\n'·'-D' 바로 뒤 등)은 위 규칙이 바꾸지 않는다.
# 소스가 구명칭을 따로 된 토큰으로 써야 한다 — 남은 것을 숨기지 않고 끝에 보고한다.
$gluedToken = '(?<=[A-Za-z0-9_$])(?:' + [regex]::Escape($OldPackage) + '|' + [regex]::Escape($oldPkgSnake) + ')(?=[./_])'
$gluedResiduals = @()

foreach ($file in $files) {
    $original = [System.IO.File]::ReadAllText($file.FullName)
    $content = Convert-RenamedContent $original
    $glued = [regex]::Matches($content, $gluedToken).Count
    if ($glued -gt 0) { $gluedResiduals += "$($file.FullName) ($glued)" }

    if ($content -cne $original) {
        $replacedCount++
        if ($DryRun) {
            Write-Host "  [DRYRUN] Would update content in: $($file.FullName)" -ForegroundColor DarkGray
        } else {
            Write-Host "  [UPDATE] Writing updated content to: $($file.FullName)" -ForegroundColor Green
            [System.IO.File]::WriteAllText($file.FullName, $content, [System.Text.UTF8Encoding]::new($false))
        }
    }
}

# 3. 실제 자바 패키지 물리 폴더 구조 이동 처리
# 예: src/main/java/nuri/... -> src/main/java/com/mycompany/...
Write-Host "`nRearranging java package directories..." -ForegroundColor Yellow

$javaSrcDirs = Get-ChildItem -Path $RepoRoot -Recurse -Directory -Filter "java" |
    Where-Object { -not (Test-ExcludedPath $_.FullName) }

$movedDirCount = 0

foreach ($javaDir in $javaSrcDirs) {
    $targetPkgDir = Join-Path $javaDir.FullName $oldPkgSlash
    if ($oldPkgSlash -and $targetPkgDir -and (Test-Path $targetPkgDir)) {
        $newTargetPkgDir = Join-Path $javaDir.FullName $newPkgSlash
        Write-Host "  [FOUND PACKAGE DIR] $targetPkgDir -> $newTargetPkgDir" -ForegroundColor Green
        $movedDirCount++

        if ($DryRun) {
            Write-Host "    [DRYRUN] Would move and recreate folder structure." -ForegroundColor DarkGray
        } else {
            # 새 패키지 디렉터리 생성
            New-Item -ItemType Directory -Force -Path $newTargetPkgDir | Out-Null
            # 기존 패키지 하위 파일들을 새 위치로 이동
            Move-Item -Path "$targetPkgDir\*" -Destination $newTargetPkgDir -Force
            # 사용 안 하는 옛 패키지 폴더 삭제
            Remove-Item -Path $targetPkgDir -Recurse -Force
        }
    }
}

Write-Host "=============================================" -ForegroundColor Cyan
Write-Host "Project renaming process finished." -ForegroundColor Cyan
if ($DryRun) {
    Write-Host "Files to modify (dry run): $replacedCount / Package dirs to move: $movedDirCount" -ForegroundColor Green
} else {
    Write-Host "Modified files: $replacedCount / Moved package dirs: $movedDirCount" -ForegroundColor Green
}
if ($gluedResiduals.Count -gt 0) {
    Write-Host "[WARN] 식별자 문자 바로 뒤에 붙어 바뀌지 않은 구명칭 '$OldPackage' 이 남았습니다. 소스를 고쳐 다시 실행하세요:" -ForegroundColor Yellow
    $gluedResiduals | ForEach-Object { Write-Host "  $_" -ForegroundColor Yellow }
}
Write-Host "=============================================" -ForegroundColor Cyan
