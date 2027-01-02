# CI/CD 파이프라인 가이드

본 프로젝트는 GitHub Actions 를 사용하여 자동화된 CI/CD 파이프라인을 운영합니다.

> 이 문서는 주로 품질 CI 흐름을 설명하는 파생 가이드다. 워크플로우 단계와 트리거의 정본은 [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml), 릴리스 발행은 [`.github/workflows/release.yml`](../../.github/workflows/release.yml), required context는 [`.github/required-checks.json`](../../.github/required-checks.json), 로컬 훅은 [`.githooks/README.md`](../../.githooks/README.md)가 소유한다. 과거 실행 통계로 현재 상태를 추정하지 않고 대상 커밋의 required checks를 직접 확인한다.

---

## 📋 목차

1. [워크플로우 개요](#워크플로우-개요)
2. [백엔드 빌드](#백엔드-빌드)
3. [프론트엔드 빌드](#프론트엔드-빌드)
4. [E2E 테스트](#e2e-테스트)
5. [보안 스캔](#보안-스캔)
6. [캐싱 전략](#캐싱-전략)
7. [로컬 테스트](#로컬-테스트)
8. [릴리스 프런트엔드 런타임 인계](#릴리스-프런트엔드-런타임-인계)
9. [시큐어코딩 정적 분석 (SAST)](#시큐어코딩-정적-분석-sast)

---

## 워크플로우 개요

### 구조

```
push/PR / workflow_dispatch
    │
    └─ change-scope (PR·main/master push: 같은 영향 분류 / 비교 불가·수동: 전수)
        ├─ sast-scope (Java·JavaScript/TypeScript CodeQL security-extended, 언어별 독립 실행)
        │   └─ secure-coding (High/Critical 차단, 언어별 결과 집계)
        ├─ secret-scan (분류 직후 운영 계약·snapshot readiness·PR runtime 의존성 review·비밀 스캔)
        ├─ backend-scope (backend=true: 온라인 4모듈 빌드·테스트·커버리지·OpenAPI 신선도)
        ├─ backend-schema-scope (schema=true: backend와 병렬 PostgreSQL schema-validation)
        ├─ migration-test-scope (migration=true: 이관 테스트 클래스 전부를 3개 matrix로 정확히 분배)
        │   └─ migration-scope (세 결과 집계·JaCoCo 병합·bootJar·커버리지 검증)
        ├─ reusable-base (frontend-scope 완료 뒤 영향받는 시작 구성 profile 동시 생성·기술 검증 — PR 은 profile마다 한 layout(survey·approval 은 PR 에서 뺀다), 그 밖에는 두 layout)
        ├─ reusable-custom (core 영향 시 기본 두 layout과 결재·설문 런타임 검증)
        ├─ reusable-vendor (분류 직후, 인증 입력이나 ciOnly 경로가 바뀐 변경만 PostgreSQL 외 DB 로 대표 구성 검증 — PR 은 한 layout, 입력 삭제·입력이 바뀐 main·수동은 두 layout. 인증 중단 동안은 ci 벤더가 없어 돌지 않는다)
        ├─ backend-build (온라인·스키마·이관·재사용 profile·custom·벤더 결과를 집계)
        ├─ frontend-scope (codegen·typecheck·lint·audit·Next build·bundle budget)
        ├─ frontend-coverage-scope (frontend-scope와 병렬로 전체 Vitest coverage)
        ├─ frontend-build (두 frontend source를 각각 집계하는 안정 required context)
        ├─ mutation-scope (mutation=true, 상류 빌드 대기 없이 제품 PIT 배치 실행; 동시 수는 ci.yml 참조)
        ├─ mutation-scope-migration (mutation-migration-tool=true, 상류 빌드 대기 없이 이관 PIT 8개를 두 슬롯에서 실측 긴 순서로 실행)
        │   └─ mutation-test (두 소스를 각각 fail-closed로 집계하는 안정 required aggregate)
        └─ e2e-tests (e2e=true, 상류 빌드 대기 없이 내부 2 shard)
            ├─ 전체 API·브라우저 모집단 분배 + 실행 목록/결과 대조
            ├─ e2e-merge-reports (비필수 리포트 병합)
            └─ e2e-test (항상 완료되는 안정 required aggregate)
```

Gradle PR 의존성 그래프는 write token으로 PR 코드를 실행하지 않도록 다음 신뢰 경계로 분리한다.

`secret-scan`의 gitleaks는 checkout 직후 실행한다. 운영 계약이나 의존성 설치의 실패·대기가 시크릿 탐지 피드백을 지연시키지 않게 하며, 이후 운영 계약·의존성 review도 같은 required context에서 계속 차단한다. 내려받은 gitleaks tarball은 공식 릴리스 `checksums.txt`의 SHA-256을 단계에 고정해 `sha256sum -c`로 확인한 뒤에만 풀고 실행한다(판을 올리면 그 릴리스의 `checksums.txt`에서 값을 함께 바꾼다). 필수 체크 계약이 명세와 워크플로를 함께 바꾼 경우에도 이 확인 순서를 따로 판정한다.

운영 계약 실행(`npm run test:operational-contracts`, 일반 PR 은 핵심 `:core` 분할 실행, 생성기·`frontend/src`·`business-app/src`·스킬·`docs/README.md` 는 `:composer`, 요구분석 작업공간·산출물 내보내기·토큰 키트·스냅숏 입력은 `:requirements` 추가 실행, 둘 다 해당·정책·`main` 은 전체 실행)은 콘솔에 spec 출력을 내면서 파일별 JUnit 보고서 `build/operational-contracts/junit.xml`(`:composer`는 `junit-composer.xml`, `:requirements`는 `junit-requirements.xml`)을 남긴다([보고자](../../scripts/node-test-junit-reporter.mjs) — Node 22 의 내장 junit 보고자는 시험의 파일을 적지 않아 따로 둔다). `:core`의 `census-ownership-contract.test.mjs`는 교차 도메인 결합·입력 계약·개인정보 접근 원장이 Java 모집단과 제거 계획을 공유하므로 한 파일로 집계된다. CI 는 `Summarize operational contract durations` 단계가 파일별 시간 합과 가장 느린 시험을 step summary 에 싣는다. 로컬에서는 `node scripts/ci-junit-duration-summary.mjs --node-junit build/operational-contracts/junit.xml` 로 같은 표를 본다. 보고서와 요약에는 파일 경로·시험 이름·시간·상태만 있고 명령·출력·오류 원문은 없다.

`api-server/src/main/resources/application.yml`, `api-docs.json`, `config/governance/operation-consumer-census.json`을 각각 단독으로 변경해도 `:composer` 계약이 실행된다. `api-docs.json`은 요구분석 입력이기도 해서 전체 운영 계약이 실행된다.

```
dependency-submission.yml (pull_request, contents:read)
    └─ Gradle graph 생성·artifact upload
        └─ dependency-submission-publish.yml (workflow_run, actions:read + contents:write)
            └─ checkout/run 없이 공식 Gradle action으로 artifact 제출
                └─ secret-scan: base/head snapshot을 최대 600초 확인
                    └─ runtime High 이상 신규 의존성 review
```

`workflow_run` publisher는 해당 workflow 파일이 기본 브랜치에 존재한 뒤부터 활성화된다. 따라서 정적 계약 검증만으로 public fork 경로의 운영 집행을 완료로 보지 않으며, 기본 브랜치 반영 후 고위험 runtime 의존성 probe PR로 artifact 제출·readiness·차단을 확인한다. `push`와 `workflow_dispatch`에서는 producer workflow의 trusted job이 그래프를 직접 제출한다.

> **CI와 로컬 피드백의 경계**: pre-commit/pre-push는 빠른 범위별 피드백이며 일부 계약 검사를 선행할 수 있지만 우회 가능하다. required CI 6개가 병합 권위를 소유하며 현재 커밋의 실제 check 상태로 판정한다. `backend-build`·`frontend-build`·`e2e-test`·`mutation-test`·`secure-coding`은 scope가 선택되면 source 성공만, 선택되지 않으면 명시적 skip만 허용하는 안정 aggregate라 docs-only SHA에서도 완료 상태가 남는다.
> - **계약 드리프트 (HARD, CI FAIL)**: `backend-build` 의 `git diff --exit-code api-docs.json`(커밋된 스펙이 실제 DTO/컨트롤러와 어긋나면 실패) 과 `frontend-build` 의 `codegen:verify`/`codegen:verify:zod`(스펙 대비 생성 타입·Zod 미갱신 시 실패).
> - **스키마 무결성 (HARD, CI FAIL)**: classifier가 schema 영향으로 판정하면 `Real PostgreSQL Schema Validation (Testcontainers + Flyway + validate)`이 Flyway 전량 적용 + Hibernate `ddl-auto:validate`로 물리 정합성을 검증한다. `:foundation:test --no-build-cache`를 재실행하는 `Cache-bypass regression gate (foundation, main only)`는 같은 schema 조건에 더해 `refs/heads/main`에서만 실행한다.
> - **프론트엔드 정적 품질 (HARD, CI FAIL)**: ESLint error 0건과 `frontend/package.json`의 warning 상한을 함께 강제한다(`pnpm run lint`). 의존성 감사는 `pnpm audit --json` 전체 보고서와 `--prod` 운영 보고서를 정책 evaluator가 함께 판정해 Critical 전체와 운영 의존성 High를 차단하고(pnpm 9 는 finding 에 dev 표시가 없어 운영 여부는 `--prod` 보고서로 정한다), 개발 전용 High는 warning으로 남기며 형식·네트워크 오류는 실패 처리한다.
> - **변경 영향별 뮤테이션 (HARD, CI FAIL)**: PIT 스코프 각각에 `STRICT_MUTATION=true`와 그 범위의 하한(`PIT_MUTATION_THRESHOLD`, matrix 의 `threshold`)을 주입해 Mutation Score 하한을 강제한다. 하한은 범위별이다 — 변이 800개 이상 범위는 실측 점수에서 5를 뺀 값, 나머지는 헌법 하한 75이며, 정본은 [gate registry](../../config/governance/gates.json) `QUALITY-BACKEND-MUTATION-SCORE` 의 `scopeFloors` 다([ADR-0044](../02-architecture/decisions/ADR-0044-ci-tuning-values-and-pit-scope-floors.md)). 제품 범위는 `mutation-scope`, 이관 범위는 `mutation-scope-migration`이 소유하며(범위 목록의 정본은 [ci.yml](../../.github/workflows/ci.yml)의 두 잡 행렬이고 범위 수는 [거버넌스 계약 시험](../../scripts/governance-gates-contract.test.mjs)이 고정한다. 범위는 제 모듈의 잡에 있어야 한다) 독립된 영향 출력으로 선택한다. 이관 출력은 더 이상 온라인 `mutation`의 부분집합이 아니다([ADR-0022](../02-architecture/decisions/ADR-0022-ci-independent-module-impact-and-cache.md)). `mutation-test`는 소스마다 기대 실행·명시적 skip을 fail-closed로 집계한다. 로컬 PIT는 `STRICT_MUTATION` 미설정 시 threshold 0의 리포트 전용이다.
> - **OWASP Dependency-Check 분리**: 기존 의존성 전수 검사는 별도의 주간·수동 워크플로우(`.github/workflows/dependency-check.yml`)가 담당한다. 모듈 리포트 누락은 실패하지만 scan step 자체는 `continue-on-error`라 취약점 outcome은 PR 차단이 아니며, required 증분 review와 같은 강도로 해석하지 않는다.

제품·이관 PIT job의 실행 상한은 모두 30분이다. 종전 결합 `migration-validate-verify`가 60분 상한에서도
취소된 뒤 빠른 단위 테스트가 식별자·정렬 경계의 변이를 보완했고, 2026-09-29 성공 보고서의 validate·verify
모집단과 점수를 근거로 두 scope를 분리했다. 상한 확대 대신 각 scope의 하한을 독립 적용한다.

제품 PIT를 CI와 같은 조건으로 실행하려면 [CI 행렬](../../.github/workflows/ci.yml)의 `scope`·`classes`·`tests`·`threshold`를 그대로 쓴다.
게시판·발송 및 운영·업무 처리 범위는 `PIT_SCOPE`에 따라 [자식 JVM의 컴파일 설정](../02-architecture/pitest-mutation-testing.md)이 달라진다. 하한을 빼면 75%가 적용돼 게시판의 86% 기준을 재현하지 못한다.

```powershell
$env:PIT_SCOPE = 'business-app-board'
$env:PIT_TARGET_CLASSES = 'nuri.business.domain.board.*,nuri.business.service.board.*,nuri.business.service.comment.*'
$env:PIT_TARGET_TESTS = 'nuri.business.domain.board.*,nuri.business.service.board.*,nuri.business.service.comment.*'
$env:STRICT_MUTATION = 'true'
$env:PIT_MUTATION_THRESHOLD = '86'
./gradlew :business-app:pitest --warning-mode fail --console=plain
```

PowerShell에서는 다른 제품 범위를 실행할 때 환경변수 다섯 개를 모두 다시 지정한다. Git Bash에서는 한 명령에만 지정할 수 있다.
`PIT_SCOPE=business-app-board PIT_TARGET_CLASSES=... PIT_TARGET_TESTS=... STRICT_MUTATION=true PIT_MUTATION_THRESHOLD=... ./gradlew <gradle 값> --warning-mode fail --console=plain` 으로 준다. 하한을 넘지 못하면 PIT 가 `Mutation score of N is below threshold of M` 으로 실패한다 — 하한을 내리지 말고 살아남은 변이에 단언을 더한다.
[JUnit 5 PIT 플러그인](https://github.com/pitest/pitest-junit5-plugin/blob/1.2.1/src/main/java/org/pitest/junit5/JUnit5TestUnit.java)은
커버리지 측정과 개별 변이 실행에서 클래스 초기화를 다시 수행하므로,
DB 초기화 비용이 짧은 시험의 시간 예산을 넘을 수 있다. 이 설명이 각 CI 타임아웃의 원인을 확정하지는 않는다.
메타데이터 시험의 `getColumns()` 모형도 조회마다 독립된 ResultSet을 만들고,
행 밖·EOF·닫힘 상태의 getter는 SQLException을 발생시켜 실제 JDBC 계약을 지킨다.
현재 [PIT 설정](../02-architecture/pitest-mutation-testing.md)은 엔진 `1.25.9`를 고정하고
history 입출력·기본 증분 분석·CI history 전용 캐시를 사용하지 않는다.
선택한 스코프의 변이를 이전 결과 재사용 없이 재계산하므로 반복 실행 비용이 늘 수 있다.
대상 클래스·DB 시험·범위별 하한·전체 결과의 실패 집계는 유지한다.
작업별 시간 표현식은 [GitHub의 matrix 지원](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability)을 사용하며
기존 required-checks 계약이 다른 범위 확대·상한 변경·삭제·주석 대체·중복 키를 실패로 확인한다.

> **브랜치 보호 SSOT와 live 경계**: `.github/required-checks.json`이 보호·릴리스 기준 브랜치, 안정 required context 6개, 원본 job/matrix, 신뢰할 GitHub Actions integration ID와 review policy 목표를 정의한다. `scripts/verify-branch-protection.mjs`는 required check·strict/provider/bypass뿐 아니라 approval 수, code-owner, last-push, stale review, thread resolution을 live ruleset과 exact-match한다. 저장소 명세가 바뀌어도 원격 설정은 자동 변경되지 않으므로 `verify:ops`가 green이기 전에는 적용 완료로 보지 않는다. 현재 외부 drift는 [공용 gap 인덱스](../../.agent/memory/known-gaps.md)를 따른다.

E2E와 두 PIT source는 `change-scope`만 선행 조건으로 가진다. 각 job이 필요한 코드와 실행 환경을 직접 빌드하며, backend/frontend artifact를 기다리지 않는다. frontend build/bundle과 unit/coverage도 서로 산출물을 소비하지 않으므로 분류 직후 별도 source로 시작하고 `frontend-build`가 둘을 모두 집계한다. `migration-test-scope`도 분류 직후 세 leaf를 시작하고 `migration-scope`가 세 결과와 증거를 합친다. `backend-build`는 온라인 `backend-scope`, 병렬 `backend-schema-scope`, 집계된 `migration-scope`, 영향받는 재사용 profile×layout과 core 영향 시 별도 custom×layout 결과를 각각 검사한다. E2E/PIT가 먼저 성공해도 선택된 다른 required 검사의 실패를 상쇄하지 못한다. CodeQL은 소스 변경에서 Java·JavaScript/TypeScript 양언어 분석을 유지한다.

이관 테스트 분할의 입력은 [duration profile](../../config/migration-test-duration-profile.json)이다. 소스 테스트 클래스
전부(현재 수는 [이관 검증 계약](../../scripts/migration-verification-contract.test.mjs)이 고정한다)를 정확히 덮고, 시간을
LPT 방식으로 세 shard 에 나눈다 — 세 shard 합의 차는 1ms 이하여야 한다. 프로필의 `source` 는 마지막으로 시간을 잰 성공한
Linux run 이다. 그 뒤 더한 클래스의 값은 그 run 의 측정이 아니라 로컬 실측이나 균형을 맞춘 추정이며, 다음 CI 실측 때
그 run 의 JUnit XML 로 다시 잰다. 각 leaf는
실제 XML 클래스 census와 manifest를 확인한 뒤 `.exec`를 보존한다. aggregate는 세 manifest의 좌표·클래스·측정
commit, 각 leaf의 XML census, 정확히 세 개의 비어 있지 않은 `.exec`를 다시 확인한다. 그 후에만 병합 데이터에
[게이트 원장](../../config/governance/gates.json)의 LINE·BRANCH 하한을 적용한다. 프로필에 없는 새 테스트나 stale 테스트, leaf 누락, 빈 실행 데이터는
모두 실패한다. 로컬 `verify:migration`과 주간 workflow는 환경변수가 없으므로 기존 전체 테스트 경로를 유지한다.

PIT 분류는 production/test Java뿐 아니라 `src/testFixtures/**`, `src/main/resources/**`, `src/test/resources/**`를 포함한다. 온라인 4모듈의 의존 관계는 한 범위로 유지하며 개별 Java 파일별 시험 선택은 하지 않는다. 이관 전용 소스·리소스·build 변경은 이관 build/PIT를 선택하고 온라인 build/PIT·frontend·schema·E2E를 선택하지 않는다. 공용 Gradle 입력과 양쪽 ID 생성 의미 계약(`IdGenerationUtil`, `Constants`, `StandardIdGenerator`)은 두 모듈을 선택한다. 미지 입력·빈 비교는 전수이며(미지 경로가 켜지 않는 `reusable-vendor` 는 예외다) 루트 `db_columns.json`은 온라인 PIT를 켜지 않고 이관 PIT를 유지한다. 정확한 경계는 [분류기](../../scripts/ci-change-scope.mjs)와 [회귀 계약](../../scripts/ci-change-scope.test.mjs)이 소유한다.

생성기·도구 전용 경로(`config/modules/**`, `config/project-composer-menus.json`, `scripts/` 의 `project-composer*`·`reusable-*`·`generate-reusable-base-*`·`verify-reusable-*`·`verify-project-composer*`·`composer-modules*`·`domain-deletion-plan*`, `tools/project-composer/**`, operation 소비 원장 `config/governance/operation-consumer-census.json`, 로컬 이관 작업공간 `tools/migration-workspace/**`, 에이전트 하네스의 실행 전 가드 `scripts/agent-guard*`·스킬 안내 생성기 `scripts/agent-skill-adapters*`·훅 어댑터 `.claude/settings.json`·`.codex/hooks.json`·`.agents/hooks.json`)는 미분류 전수 대신 모든 시작 구성의 재사용 검증과 표에 적힌 축만 고른다(11단계 C11, 이관 작업공간 경로 가운데 엔진 `engine.mjs`·`store.mjs`·`inputs.mjs` 3파일은 backend·E2E·이관·이관 PIT도 고른다. 나머지 작업공간 파일은 로컬 브라우저 시험(`tools/migration-workspace/browser/ui.test.mjs`, E2E 0번 샤드) 때문에 E2E 축과 늘 도는 운영 계약·CodeQL에서 본다. 에이전트 하네스 다섯 경로 가운데 가드·스킬 안내 생성기는 `scripts/` 를 읽는 하네스·생성기 시험 때문에 backend·schema·E2E 가 남고 이관·PIT 를 건너뛴다. 훅 어댑터는 읽는 시험이 늘 도는 운영 계약뿐이라 축이 없다(표 계약은 저장소 루트만 가리키는 상대 경로를 읽기로 세지 않고, `.claude/`·`.codex/`·`.agents/` 문자열은 읽기로 센다). 파이프·프로세스 분류 보조(`scripts/heavy-run-pipes.mjs`)는 `heavy-run-queue.mjs` 가 import 하는 실행 경로라 전수다). 축은 그 경로를 문자열로 가리키거나 디렉터리째 읽거나 실행하는 시험·조건부 CI 진입점이 도는 축이며, [표 계약](../../scripts/ci-change-scope-tool-paths.test.mjs)이 Java·프런트 시험 소스와 `ci.yml` 에서 다시 계산해 항목마다 정확히 같은지 본다. `scripts/` 는 하네스 두 개가 디렉터리째 읽어 backend 를, 기본 관리자 시드 스키마 검증과 생성기 화면 시험이 생성기를 실행해 schema·E2E 를 끄지 못한다 — 이 경로만 바꾼 변경이 건너뛰는 것은 이관·PIT·frontend 다. 생성기 화면(`tools/project-composer/**`)만 바꾼 변경은 재사용 검증과 E2E 축만 고른다. E2E 축은 생성기 화면 시험(`tools/project-composer/ui.test.mjs`, E2E 첫 샤드에서 돈다) 때문에 켜지지만, 켜지면 Playwright 전체 샤드가 돈다 — E2E 영향 선별이 이 경로를 화면 spec 에 잇지 못해 전수로 물러난다. 화면 시험만 가벼운 잡에서 돌려 E2E 축을 끄는 일은 후속이다. 소비 원장은 backend 가 남고 E2E·schema 는 꺼진다. 메뉴 스냅숏은 왼쪽 메뉴 묶음의 화면 시험이 읽어 frontend 도 켠다. 분류기 자신이 읽는 `scripts/composition-profiles.mjs` 와 표 밖 스크립트는 종전대로 전수다.

제품 PIT는 종전 대상의 정확한 합집합을 겹치지 않는 범위로 나눠 실행하고(범위 목록은 ci.yml 의 행렬이 정본) `mutation-scope`의 `max-parallel: 6`을 사용한다. 슬롯 수와 선언 순서는 벽시계 튜닝값이라 ADR 규범이 아니다([ADR-0044](../02-architecture/decisions/ADR-0044-ci-tuning-values-and-pit-scope-floors.md)). 값의 정본은 ci.yml 과 [PIT 실측 profile](../../config/pit-duration-profile.json)(범위별 job 시간 중앙값과 그 run ID)이고, 선언 순서는 profile 의 긴 순서다. 바꾸면 PR 설명에 실측 run ID 를 남기고 ADR·DEC 는 만들지 않는다. 필수 체크 계약은 `max-parallel` 이 양의 정수로 한 번 선언됐는지, 순서와 범위 집합이 profile 과 맞는지만 본다. 이 순서와 동시 수는 모집단·테스트·하한 게이트를 바꾸지 않는다. `business-app` 세 분할과 이관 네 분할은 기존 성공 보고서에서 각 집합이 75%를 넘는 것을 확인했으며, 새 required 실행의 성공과 시간은 별도로 확인한다. 관측값을 관리 설정의 runner 상한으로 해석하지 않는다.

공유 러너가 바쁠 때는 실행 시간과 배정 대기를 구분한다. `sast-scope`는 Java와 JavaScript/TypeScript를 각각 전수 분석하며, 한 언어가 다른 언어의 완료를 기다리지 않도록 두 슬롯을 허용한다. 두 분석과 탐지 시험의 성공을 모두 요구한다. 이관 PIT는 여덟 범위와 각 하한을 유지하고 두 슬롯에서 긴 작업부터 시작한다([ADR-0032](../02-architecture/decisions/ADR-0032-migration-pit-two-slots.md)). 순서의 정본은 지금 [PIT 실측 profile](../../config/pit-duration-profile.json)이고, [필수 체크 계약](../../scripts/required-checks-contract.test.mjs)은
양의 슬롯 수와 profile 순서만 본다([ADR-0044](../02-architecture/decisions/ADR-0044-ci-tuning-values-and-pit-scope-floors.md)). 범위의 시간이 크게 바뀌면 다시 재고
profile 과 순서를 같은 PR 에서 고친다. 각 job의 30/40분 안전 상한과 fail-fast 비활성화도 유지한다. 후속 [실행 36579753346](https://github.com/lkindo/egov-enterprise/actions/runs/36579753346)에서
재사용 여덟 job은 즉시 시작했지만 migration 3번 shard가 5분 20초 기다렸다. 다음
[실행 36583969340](https://github.com/lkindo/egov-enterprise/actions/runs/36583969340)에서 `reusable-base`를
다섯 개로 제한하자 migration 대기는 줄었지만 뒤로 밀린 `demo/single-module`이 7분 52초 걸려 전체가
14분 42초가 됐다. 따라서 profile별 상한은 두지 않는다. [실행 53275848673](https://github.com/lkindo/egov-enterprise/actions/runs/53275848673)에서 가장 오래 걸린 `demo/single-module`(13분 19초)과 `demo/multi-module`(12분 59초)은 선택된 경우 GitHub에 넘기는 행렬 앞에 이 순서로 둔다. 나머지 순서는 유지하며 실제 러너 배정 순서는 달라질 수 있다. `secret-scan`은 분류 직후(`needs: [change-scope]`) 시작하고, 선택된 profile job은 `frontend-scope` 완료 뒤 시작해 초기 슬롯은 세 migration shard에 주고 frontend가 반납한 슬롯에서 profile을 함께 실행한다. reusable source는 `!cancelled()`와 분류 성공 검사를 써 취소에는 반응하면서
frontend 실패·skip에서도 선택된 검증을 실행한다. `secret-scan`은 `always()`를 유지한다. 검사 모집단·
required context·실패 판정은 바뀌지 않는다.

PR과 **main/master push는 같은 영향 분류**를 적용한다. PR은 base/head, push는 이전/현재 SHA를 비교하며 수동 실행·비교 기준 부재·미지 또는 빈 변경은 전수로 돌아간다. 다만 미지 경로는 `reusable-vendor` 를 켜지 않고, 두 PIT(`mutation-scope`·`mutation-scope-migration`)는 PIT 가 읽는 미지 경로만 켠다 — Gradle 구성·컴파일·체크아웃 입력(`lombok.config`·`gradlew`·`buildSrc`·`*.gradle.kts`·`.gitattributes`·벤더 시험 원장), PIT 를 고르고 집계하는 코드(분류기와 그 import·`aggregate-required-check.mjs`), 이관 PIT 의 `db_columns.json`, `ci.yml` 의 머리와 PIT 를 고르고·돌리고·집계하는 잡(그 부분이 YAML 별칭을 쓰면 워크플로 전체), 두 PIT 잡이 실행하는 Gradle 준비 액션이다. 비교 범위가 없거나 정책 파일(AGENTS·SOP·헌법)이 바뀌면 PIT 도 전수다. 운영 계약의 PIT 입력 census 가 그 목록을 지킨다([ADR-0061](../02-architecture/decisions/ADR-0061-pit-selection-and-test-targets.md) 결정 1). 재사용 profile의 layout 수만 이벤트로 나뉜다(PR 한 layout, 그 밖 두 layout). 문서 전용 fast path는 기본 브랜치에도 적용된다. [작업 화면 문법 카탈로그](../02-architecture/work-screen-grammar-catalog.md)는 프런트 시험의 입력이므로 이 문서만 바뀌어도 CI와 pre-push에서 프런트를 검증한다. 배포 판정에서는 문서로 유지한다. 전수 로컬 `localGate`·`jacocoRootCoverageVerification`은 유지하며, 릴리스는 대상 커밋의 required 성공과 릴리스 고유 증거를 확인한다. 주간 취약점 감사·부하·DR 검증은 각각의 별도 워크플로우와 격리 환경에서 실행한다.

[PR #699](https://github.com/lkindo/egov-enterprise/pull/699)의 [Linux run 35579358480](https://github.com/lkindo/egov-enterprise/actions/runs/35579358480)에서 E2E 본 테스트 135개와 VRT가 통과했다. 두 shard의 Playwright wall time은 135.458/155.931초, GitHub E2E step은 150/171초, job은 623/454초다. workflow 생성부터 `e2e-test` required 완료까지는 695초(11분 35초)로, [이전 전체 PR 35558688331](https://github.com/lkindo/egov-enterprise/actions/runs/35558688331)의 1,984초(33분 4초)보다 짧았다. 상류 잡 대기·runner 배정·준비를 포함한 두 실행의 관측 비교이며 본 테스트 자체나 전체 CI가 같은 비율로 단축됐다는 뜻은 아니다. 최종 커밋의 required 결과와 전체 소요시간 비교는 [PR #699 검증 기록](https://github.com/lkindo/egov-enterprise/pull/699)이 정본이다. [측정 근거와 한계](../02-architecture/testing-process-redesign.md#9-측정유지와-다음-판단)에 표적 PIT 검사와 전체 범위의 차이도 기록한다.

실행 job `e2e-tests`·`mutation-scope`·`mutation-scope-migration`의 상태 조건은 `!cancelled()`로 두어 기존 선택 범위를 보존하면서 취소에 반응하게 하고, 결과 집계와 cleanup의 `always()`는 유지한다. GitHub는 취소할 때 job 조건을 재평가하므로 실행 job의 `always()`는 취소 후에도 참이 될 수 있다([공식 취소 동작](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation)).

### 정기 검토와 기관 도입의 분리

[ADR-0018](../02-architecture/decisions/ADR-0018-governance-review-lifecycle-and-adoption.md)에 따라
URL·route·UI quality·KRDS·화면 용어의 일반 검토 일정은 기술 CI의 유효기간으로 쓰지 않는다.
`secret-scan`의 실제 시계 보고 step과 [주간·수동 워크플로](../../.github/workflows/governance-review.yml)가
예정·기한 경과·미검토를 보고하고 artifact로 남긴다. 실제 위반·승인 근거·drift 검사와 required context 6개는 유지한다.

기관 온라인 배포와 독립 이관에는 각각 환경·현재 소스 범위·근거·UTC 유효기간을 결속하는 별도 preflight를 사용한다.
기관 기본 `pending`은 참조 제품의 CI·릴리스를 일괄 차단하지 않는다. `verify:migration`은 이관 모듈의
테스트·bootJar를 검증하며 UI 검토 날짜를 요구하지 않는다. 실행 방법과 증거 한계는
[검토 수명 가이드](governance-review-lifecycle.md)를 따른다.

E2E duration profile의 120일 경과도 `performanceEvidence` 보고로 분리한다. 성공한 E2E job의 run·commit provenance,
현재 spec과의 exact 모집단, 양수 duration·미래 시각 검사는 계속 차단한다. 오래된 측정으로 계획한
shard가 현재 런타임에서도 균형이 맞는다는 뜻은 아니다.

### 재사용 프로필과 독립 이관 검증

`reusable-base`는 영향받는 시작 구성(core·collaboration·demo·survey·approval) profile과 layout matrix에서 `node scripts/verify-reusable-base.mjs --profile <profile>`을
실행한다. `reusable-base`와 `reusable-custom`은 `fetch-depth: 0`과 `filter: blob:none`을 함께 써서 커밋 이력과 태그를 유지하고 체크아웃하는 버전의 파일 내용만 받는다. 두 잡은 인증 정보를 남기지 않으므로 과거 버전의 파일을 읽는 검증을 추가할 때는 해당 파일을 받을 수 있는지 먼저 확인한다.

각 호출은 새 격리 PostgreSQL과 DB·소스 번들을 생성하고 산출물의 거버넌스 무결성·활성 원장·
Java 컴파일·하네스·실 DB 스키마·프런트 타입·lint·build를 검사한다. 기능 파일(`config/modules`)로 소유가 증명된
`business-app` 도메인·지원 파일·화면 경로만 그 기능을 담은 시작 구성으로 줄이고, 공용·미분류 입력은 선택한
profile 전부로 돌아간다(11단계 C5 — 종전 v1 manifest 의 pack). layout은 이벤트로 나뉜다([ADR-0027](../02-architecture/decisions/ADR-0027-ci-reusable-admission-layout-and-nightly.md)).
PR은 profile마다 한 layout(`config/modules/presets.json` 의 `ci.pr` — core 단일·collaboration 멀티·demo 단일)만 검증하고,
main push·수동 실행·이벤트 미상과 `ci.pr` 이 없는 profile은 두 layout 전수다. `ci.pr` 이 `null` 인 인증 시작 구성
(13b 의 survey·approval)은 PR 에서 빼고 `ci.main` 의 두 layout 으로 main·수동 실행과 T2 에서만 돈다([ADR-0030](../02-architecture/decisions/ADR-0030-reusable-ci-selection-followup.md)).
두 구성의 기능은 demo 에 모두 있어 PR 의 demo 가 같은 코드를 생성·검증하고, 두 구성의 생성기 계획(연쇄·게이트·화면·차단)은
PR 의 운영 계약이 매번 대조한다. `ci.main` 은 두 layout 전부여야 하며, PR 에서 빼면서 적지 않거나 하나로 줄이면 스키마와
분류기가 멈춘다. PR 에서 고른 시작 구성이 모두 PR 제외면 재사용 검증을 고르지 않는다(빈 matrix 를 넘기지 않는다). PR이 놓친 layout 고유 회귀는 병합 뒤 main이 붉은 동안만 보이므로,
생성기를 크게 바꾸는 PR은 병합 전에 `gh workflow run ci.yml --ref <브랜치>`로 전수를 한 번 받는다.
core가 선택되면 `reusable-custom`은 분류 직후 단일 모듈과 멀티 모듈 기본 구성, 단일 모듈 결재·설문 런타임 구성을 독립적으로 검증한다. main과 러너를 나눠 쓰므로 PR에서만 동시 실행을 두 조합으로 제한한다. 세 조합 모두 성공해야 하며 결과물은 조합별로 보관한다. profile은 frontend production 완료 뒤 함께 입장한다. 문서 전용 변경은 둘 다 명시적으로 skip하며 실패·취소·예상 밖 skip은 `backend-build`의 독립
집계에서 통과하지 않는다. 원본 제품 회귀 테스트는 기존 실행 경로에 남는다.

PostgreSQL 외 DB 는 `reusable-vendor` 가 본다. [원장](../../config/db-vendors.json)의 `ci: true` 벤더(2026-11-21 인증 중단 뒤로는 없다 — [중단과 재개](../04-operations/vendor-rerecord-batch.md#인증-중단과-재개))로 대표 구성을 생성해 전체 검증을 돌리고 `backend-build` 에 집계한다.
고르는 기준은 인증 입력과 원장의 `ciOnly` 경로다. 다른 벤더의 입력, PostgreSQL 포트, 미지 경로, 벤더 분기가 없는 공통 생성기 코드, 표지 없는 파생 쿼리·서비스 코드만 고친 변경은 고르지 않는다. 비교 범위가 없는 실행과 입력을 고친 main 은 두 layout 이고, PR 도 입력을 지우면 두 layout 전수다. 시간·슬롯의 근거와 경계는 [설계서 §10](../02-architecture/multi-database-composer-design.md#10-cid-14)이 소유하고, 러너 소요는 아직 어림이다.

로컬 진입점은 `npm run base:verify -- --profile core`이며 [생성 가이드](reusable-base-guide.md)를 따른다.
개발·CI driver의 lock에는 `localDevelopmentBuild`를 남기므로 기술 검증 성공만으로 공식 릴리스 자산이 되지 않는다.
생성물의 runtime 시나리오·기관 운영 승인은 별도다.

[migration-tool workflow](../../.github/workflows/migration-tool.yml)는 매주 월요일 03:23 KST(일요일 18:23 UTC)와 수동 실행에서 독립 이관 테스트·bootJar·커버리지를 검증한다. 일반 PR/push의 이관 검증 소유자는 `ci.yml`의 `migration-scope` 하나다. `migration:export`로 만든 별도 제품의 자체 workflow는 push/PR 전수 검증을 유지하며, 새 저장소의 required
체크 설정은 기관이 연결한다. 실제 기관 배포·이관은 `adoption:check`가 기술 검사 전후에 승인과 실행 대상을
확인하며, 명시적 `--execute`에서만 기존 deploy/load를 호출한다. 참조 CI에서 실제 기관 작업을 실행하지 않는다.

### 재사용 생성물 야간 시험(T2)

산출물 검증은 하네스·스키마·프런트 타입·lint·build까지만 본다. 생성물의 일반 테스트는
[reusable-nightly workflow](../../.github/workflows/reusable-nightly.yml)가 돈다([ADR-0027](../02-architecture/decisions/ADR-0027-ci-reusable-admission-layout-and-nightly.md)).
required가 아니고 병합을 막지 않는다. 매일 06:17 KST(`17 21 * * *`, 정각 회피)에 기본 브랜치에서 예약 실행하고,
수동 실행(`workflow_dispatch`)도 된다. 첫 수동 실행(2026-10-13, run 38275695802)은 27잡 중 25잡이 붉었는데 모두 생성물 안의
시험이 투영을 거르지 않은 원인이었고, 원인마다 담당 커밋으로 고친 뒤 예약을 켰다(Phase 2 B8).

- **계획**: [러너](../../scripts/reusable-nightly.mjs)의 `plan`이 카탈로그에서 시작 구성과 서로 다른 단독 폐포를 계산한다.
  시작 구성은 두 레이아웃, 폐포는 UTC 날짜로 번갈아 한 레이아웃이다. 기능 목록이 어떤 시작 구성과 같은 폐포는 그 시작 구성이 두 레이아웃으로 덮으므로 돌지 않는다(같은 목록은 같은 결과 — ADR-0028, [ADR-0030](../02-architecture/decisions/ADR-0030-reusable-ci-selection-followup.md)). 2026-10-13 기준 시작 구성 5개 × 2 + 단독 폐포 19개 = 29잡이다 — 서로 다른 단독 폐포 21개 가운데 설문·결재는 13b 의 설문·결재 시작 구성이 덮는다. ADR-0027 결정 당시 계획은 26잡, 커뮤니티 폐포가 생긴 뒤 27잡이었다.
  이름을 손으로 쓰지 않는다.
- **생성**: 시작 구성은 PR CI와 같은 `verify-reusable-base.mjs`, 단독 선택은 composer 엔진으로 생성·산출물 검증한다.
  생성기가 생성물의 API 계약을 원본 frontend 도구로 다시 만들므로 생성 전에 원본 frontend 의존성을 설치한다.
- **시험**: 멀티 모듈은 `test`, 단일 모듈은 `test foundationTest coreTest appTest`를 돈다. 단일 모듈의 `test`는
  `api-server` 시험만 돈다. ADR-0062 이후 모든 생성 애플리케이션 프로젝트가 `migration-tool` 을 제외하므로 야간 계획에서는 이관 시험을 돌지 않고(0개), 이관 모듈 시험은 원본 `ci.yml` 의 `migration-scope` 와 주간 `.github/workflows/migration-tool.yml` 에서 실행한다. 제외는 러너의 원장에 사유와 함께 둔다.
- **판정**: 작업별 JUnit XML과 vitest JSON으로 판정한다. 보고서가 없거나 모집단이 0이거나 명령이 실패하면 실패다.
  vitest 의 실패 파일 수는 `testResults` 에서 세고, describe 블록까지 센 suite 수(`numFailedTestSuites`)는 따로 적는다.
  `summary`는 계획의 모든 구성에 통과 보고서가 있는지 본다. 구성별 보고서는 14일, 실패한 구성의 원본 XML·vitest JSON은 7일 남긴다.
- **경계**: 비밀을 쓰지 않고 권한은 `contents: read`, Gradle 캐시는 읽기만 한다. 동시 10잡, 잡 60분이다.
  동시성 그룹은 ref 와 무관하게 하나다(`max-parallel` 은 실행 하나에만 걸린다). 같은 그룹에서 기다리던 실행은 새 실행이
  들어오면 취소되므로, 앞 실행이 끝난 뒤 dispatch 한다.

기능 브랜치의 무거운 직접 선택 검증은 이 워크플로로 GitHub runner에 넘긴다. 수동 실행은 기본 브랜치에 워크플로가
있어야 열리고, `--ref`로 고른 브랜치의 워크플로 파일과 소스로 돈다고 본다 — 첫 실행에서 확인한다.

```bash
gh workflow run reusable-nightly.yml --ref <브랜치> -f compositions="board+survey informalsanction" -f layout=both
```

`compositions`는 `preset:<id>` 또는 `<기능>+<기능>` 토큰을 공백·쉼표로 나열하며, 비우면 전체 계획이다. `contracts`는
생성물 안에서 계약 생성물(화면 목록·슬롯·권한·경계·소비 census)을 다시 만들어 대조하며 기본으로 켠다. 권한 투영(10b-2)과
계약 사슬 투영(10c-2)이 이 생성물들을 구성으로 다시 만들기 때문이다. 예약 실행은 입력이 없어 러너의 기본값(켬)을 쓰고,
`contracts=false` 만 끈다(그 밖의 값은 러너가 거부한다).

### 실행 트리거

- **Push**: `main`, `master` 브랜치, PR과 같은 영향 분류·fail-closed fallback 적용
- **Pull Request**: base 브랜치 제한 없이 모든 PR, 변경 범위 분류와 fail-closed fallback 적용
- **Workflow Dispatch**: GitHub UI / CLI 에서 수동 실행 지원 (`workflow_dispatch`)
- **Concurrency**: main 밖의 ref(PR 등)는 연속 푸시 시 이전 실행을 자동 중단한다(`ci-${{ github.ref }}`). main 은 커밋마다 따로 끝까지 검증한다(`ci-main-${{ github.sha }}`, 취소 없음) — push 범위가 직전 main SHA 와의 차이라, 앞 실행이 취소되거나 대기 중에 교체되면 그 커밋의 코드가 어떤 main 실행에서도 검사되지 않는다(GAP-CI-001). GitHub 가 push 이벤트 자체를 누락해 직전 main SHA 에 실행이 아예 없을 수도 있다(#795 병합 `ac2508c96`). 그래서 `change-scope` 는 push 일 때 Actions API(`actions: read`)로 직전 SHA 에 그 커밋을 판정한 main push 실행(성공·실패·시간 초과, 또는 진행 중)이 있는지 확인하고, 없거나 확인하지 못하면 diff 대신 전수 검증을 고른다. 취소·시작 실패·승인 대기·건너뜀처럼 어느 축도 판정하지 않은 실행은 있음으로 보지 않는다(2026-10-26). [required-check 계약](../../scripts/required-checks-contract.test.mjs)이 이 형태를 고정한다.

---

## 백엔드 빌드

### Gradle 설정

`backend-scope`와 `backend-schema-scope`는 `change-scope` 직후 병렬로 시작한다. 전자는 Gradle cache writer로
온라인 빌드·커버리지를, 후자는 읽기 전용 cache로 물리 PostgreSQL 검증을 담당한다. action 참조는 workflow의
검증된 commit SHA로 고정한다. 캐시 옵션과 wrapper 다운로드 재시도는 [ci.yml](../../.github/workflows/ci.yml)이 정본이다.

액션 핀의 정본은 workflow 자체다. [필수 체크 계약](../../scripts/required-checks-contract.mjs)은 모든 외부 액션이 40자 commit SHA이고 한 액션 저장소가 모든 workflow에서 한 commit인지 본다. 커밋을 올릴 때 검토가 필요한 저장소(`gradle/actions`)만 같은 파일의 `REVIEWED_ACTION_PINS` 한 줄이 검토 핀을 가지며, CodeQL·dependency review의 검토 핀은 [필수 단계 명세](../../.github/required-checks.json)의 `criticalSteps`가 가진다. 그 밖의 계약·재사용 생성물 CI 템플릿은 핀을 다시 적지 않고 workflow나 이 원장을 읽는다. 그래서 Dependabot의 액션 범프는 원장 밖 액션이면 workflow 밖 수정이 없고, 원장 안 액션이면 원장 한 줄을 검토해 고친다.

`schemaValidationTest`는 매번 격리된 PostgreSQL에서 실행한다. 커버리지 집계 대상에서 빠진 이 작업은 JaCoCo 계측과 일반 시험용 JaCoCo 보고서 호출을 생략하며 JUnit XML은 그대로 보관한다.

### 실행 명령어

```bash
# 1. main에서 schema 영향이 있을 때 foundation cache-bypass 재실행
./gradlew :foundation:test --no-build-cache

# 2. 선택된 온라인 4모듈 빌드·테스트 (OpenAPI 정적 추출 포함)
repo_root="$(git rev-parse --show-toplevel)"
./gradlew onlineBuild jacocoOnlineCoverageVerification \
  "-Dopenapi.export.path=$repo_root/api-docs.json" --warning-mode fail

# 3. 물리 PostgreSQL 17 스키마 실측 검증 (Testcontainers + Flyway + Hibernate validate)
./gradlew :api-server:schemaValidationTest

# 4. 계약 드리프트 검증 (백엔드 스펙 신선도 확인)
git diff --exit-code -- "$repo_root/api-docs.json"

# 5. migration=true인 별도 job: 이관 테스트·bootJar·커버리지 검증
node scripts/verify.mjs migration
```

온라인·이관과 로컬 전체 검증은 [게이트 원장](../../config/governance/gates.json)의 LINE·BRANCH 하한과 같은 제외 목록을 쓴다. 선택된 모듈의 클래스·현재 Test task의 실행 데이터가 없으면 실패한다. 전체 제품 로컬 검증은 기존 `jacocoRootCoverageVerification`을 계속 사용하므로, 모듈 분리가 전수 진입점을 축소하지 않는다.

### 생성 아티팩트

| 이름 | 경로 |
|------|------|
| `openapi-spec` | `api-docs.json` |
| 온라인 JaCoCo 보고서 | `build/reports/jacoco/online` |
| 이관 JaCoCo 보고서 | `build/reports/jacoco/migration` |
| `openapi-spec-changed` | `api-docs.json` (변경 감지 시) |

업로드 조건과 보존 기간은 현재 workflow가 정본이다.

업로드는 성질로 나눈다. 뒤 잡이 `download-artifact`로 받는 산출물과 `if-no-files-found: error`로 부재를 실패로 삼는 증거는 `continue-on-error`를 쓰지 않는다. 그 밖의 보관·진단 업로드는 `continue-on-error: true`다 — `actions/upload-artifact`는 ENOTFOUND 같은 네트워크 오류를 재시도하지 않아, 진단 보고서 전송 오류 하나가 통과한 게이트를 붉게 만들었다(run 40858521948). 전송 실패는 실행의 오류 주석으로 남는다. [required-checks 계약](../../scripts/required-checks-contract.mjs)이 이 분류를 검사한다.

---

## 프론트엔드 빌드

### Node.js 설정

Node 버전은 workflow의 `NODE_VERSION`, pnpm은 `version: 9`를 사용한다. `pnpm/action-setup`·`actions/setup-node`의 정확한 commit SHA와 캐시 옵션은 [ci.yml](../../.github/workflows/ci.yml)의 `frontend-scope`를 따른다. pnpm 캐시는 `frontend/pnpm-lock.yaml`에 결속한다.

### 실행 명령어

```bash
cd frontend
pnpm install --frozen-lockfile
pnpm run test:form-validation # 폼 census·검증 계약과 red proof
pnpm run codegen:verify        # 계약 드리프트 게이트 (spec ↔ 생성 타입)
pnpm run codegen:verify:zod    # 계약 드리프트 게이트 (spec ↔ Zod)
pnpm run type-check:e2e        # Next build가 제외하는 E2E 타입
pnpm run lint                  # ESLint error 규칙 0건 게이트
node ../scripts/frontend-audit-policy.mjs # pnpm audit 전체·--prod JSON 조회·정책 판정
pnpm run build
pnpm run bundle:check
pnpm run test:coverage
```

프론트 의존성 감사 정책은 다음과 같다.

| 결과 | CI 판정 |
|---|---|
| Critical advisory | 운영/개발 구분 없이 차단 |
| High + 운영 의존성 | 차단 |
| High + 개발 전용 의존성 | GitHub warning, 비차단 |
| JSON 형식·severity/count 불일치, 실행/네트워크 오류 | fail-closed |

### 생성 아티팩트

`frontend-scope`는 `next-build-cache` artifact를 업로드하지 않는다. 해당 업로드는 소비자가 없고 유효한 빌드 재사용 효과도 없어 2026-09-01 제거됐다. Next production build·bundle budget은 `frontend-scope`, 전체 Vitest coverage는 `frontend-coverage-scope`에서 병렬 실행하고 안정 context `frontend-build`가 둘 다 성공해야 통과한다.

[Vitest 설정](../../frontend/vitest.config.mts)은 로컬과 CI의 jsdom 시험에서 `@testing-library/jest-dom`과 `radix-ui`를 미리 묶어 반복 로딩을 줄인다. React와 React DOM은 이 묶음에서 제외하고 시험 파일별 격리는 유지한다.

---

## E2E 테스트

### Playwright Sharding

`1/2`·`2/2`은 내부 실행 job label이다. 브랜치 보호에는 shard 개수와 무관한 안정 context `e2e-test` 하나만 노출한다. 실제 spec 배정은 Playwright의 개수 기반 `--shard`가 아니라 [duration profile](../../frontend/e2e/shard-duration-profile.json)을 [planner](../../scripts/e2e-shard-plan.mjs)가 LPT 방식으로 균형 분배한다. 현재 profile은 Linux run `52708018274`·commit `37762665114b58f2efb6f30342eb9db6fa6614c8`의 성공한 E2E 두 shard에서 본 테스트 duration을 파일별로 합산한 실측값이며 총 1,442,130ms다. 60개 spec·312개 본 테스트(API 39·browser 273)가 각각 한 번 실행됐으며 setup 4회는 제외했다. 이전 실측과 그 전 선언 수 배분 추정의 출처는 `source.previousSource` 이력에 남긴다. 현재 값은 workers 2 조건의 단일 실행 표본이며 전체 CI 성공이나 향후 실제 shard 균형을 보장하지 않는다. 새·삭제 spec, 잘못된 source 증거, 누락·중복 또는 15% 초과 예상 편차는 운영 계약이 실패 처리한다.

```yaml
strategy:
  fail-fast: false
  matrix:
    shard: [1/2, 2/2]
```

첫 shard의 계획만 보려면 `node scripts/e2e-shard-plan.mjs --shard 1/2`를 실행한다. 이 명령은 서버·DB를 기동하지 않는다.

### 실행 흐름

1. Buildx가 해당 checkout의 `api-server/Dockerfile`을 빌드해 `API_IMAGE_REF` 태그로 로컬 Docker에 적재한다. GitHub Actions layer cache를 사용하고 registry에 push하지 않는다. Compose는 `up --no-build -d db api`로 그 이미지를 사용한다.
2. run ID·attempt·shard별 Compose namespace로 DB/API를 기동하고 API health와 보호된 metrics 응답을 확인한다. 프론트엔드는 같은 회차의 임시 JWT 설정으로 production build한다.
3. 격리 runner의 `--ci-compose` 경로가 DB 연결·Compose 자원 소유권·Next 연결을 검증하고 자체 Next 프로세스를 관리한다. 기존 개발 DB나 이미 실행 중인 서버를 재사용하지 않는다.
4. planner가 배정한 spec을 `api-contract`와 `full-suite` 프로젝트에서 실행한다. 실행 전 두 프로젝트 전체 목록 JSON을 수집하고 `playwright-result-contract.mjs --inventory ... --report ... --ci-shard ...`가 이벤트 기반 선택을 다시 계산해 해당 테스트 좌표와 결과를 대조한다. 실제 테스트 ID·project 누락, 예상 밖 skip, flaky를 성공으로 처리하지 않는다.
5. PR의 검토된 화면 수정은 [spec 소유 매핑](../02-architecture/testing-process-redesign.md#54-pr의-검증된-화면-변경만-spec-단위로-선별한다)에 따라 실행한다. main과 공통·미지·신규·삭제 입력은 전수 fallback이다. `/tmp/e2e-impact-plan.json`은 선택 사유와 목록의 진단 자료이며 결과 검증의 권위로 읽지 않는다. 실패 시 trace·screenshot·브라우저 로그·API/JVM 로그를 대조하고 생성 자원은 해당 실행의 소유권 범위에서 회수한다.

정확한 shell 명령과 artifact 경로는 [ci.yml](../../.github/workflows/ci.yml)의 E2E job이 정본이다. 로컬 검증은 `npm run verify:e2e`(생성 프로젝트는 `npm run test:e2e:isolated`)로 같은 격리 경계를 통과한다. 목록 확인과 타입 검사는 서비스 없이 실행할 수 있다.

### 리포트 병합

- **스펙 구성**: planner의 재귀 spec discovery와 duration profile exact census가 현재 실행 모집단의 정본이다. 계층 정의는 [testing-guide.md](./testing-guide.md) §E2E를 따른다.
- **Playwright projects는 3개다**: `setup`(`*.setup.ts`), `api-contract`(`contracts/**/*.spec.ts`), `full-suite`(`journeys/`와 `quality/`의 spec). 두 본 테스트 프로젝트는 서로 겹치지 않으며 `setup`에 의존한다. 브라우저 프로젝트 이름은 기존 snapshot 소비를 위해 유지한다.
- **Sharding (병렬 실행)**: 내부 2개 job은 비용 병렬화를 위한 구현 세부사항이고 required context는 `e2e-test` 하나다. 두 샤드에 전수를 배정할 때 [계획기](../../scripts/e2e-shard-plan.mjs)는 Composer와 이관 작업공간의 브라우저 시험을 맡는 첫 샤드에 가중치를 먼저 부여한 뒤 긴 스펙부터 나눈다. 부분 실행과 15% 편차 검사는 원래 스펙 시간 합만 쓴다. 이 합은 병렬 워커의 작업량이며 실제 경과 시간과 다르다.

#### 병합 리포트 생성 (`ci.yml`)

병렬 VM 간 파일 시스템은 격리되어 있으므로 각 shard의 blob을 업로드한 뒤 `e2e-merge-reports`에서 내려받아 병합한다. 정확한 action SHA와 shell은 [ci.yml](../../.github/workflows/ci.yml)이 소유한다.

| 단계 | 현재 계약 |
|---|---|
| Shard 업로드 | `frontend/blob-report/` → `playwright-report-shard-${{ strategy.job-index }}`, 30일 보존. slash가 있는 `matrix.shard`를 artifact 이름에 쓰지 않는다. |
| 다운로드 | `playwright-report-shard-*`를 `frontend/playwright-reports`의 shard별 디렉터리로 받는다. `merge-multiple: true`를 사용하지 않는다. |
| 평탄화·병합 | shard 접두사를 붙여 파일명 충돌을 피한 뒤 `playwright merge-reports --reporter html ./playwright-reports` 실행 |
| 최종 업로드 | `frontend/playwright-report` → `playwright-report-merged`, 30일 보존 |

E2E JSON 결과는 [playwright-result-contract.mjs](../../scripts/playwright-result-contract.mjs)가 배정 spec과 사전 목록의 테스트 ID·project별 실제 실행을 확인한다. HTML 병합은 비필수 보조 job이며, E2E 성공 권위는 `e2e-tests`와 required `e2e-test`에 남는다.

---

## 보안 스캔

### PR 증분 의존성 검사

| 통제 | 트리거·경로 | 집행 의미 |
|---|---|---|
| Gradle dependency graph | PR read-only producer → trusted `workflow_run` publisher | write token을 가진 job은 PR 코드를 checkout하거나 실행하지 않는다. |
| Snapshot readiness | `secret-scan`, backend/migration/frontend 영향 PR | GitHub compare API의 base/head snapshot warning이 사라질 때까지 최대 600초 기다리고, 미완전·비재시도 API 오류·시간 초과를 실패 처리한다. 실패 시 **어느 쪽 SHA가 비었는지 분류하고 해소 명령을 함께 출력**한다. |
| Dependency review | readiness 성공 뒤 `actions/dependency-review-action` | 새 runtime 의존성의 High 이상을 required `secret-scan`에서 차단한다. |
| Frontend audit policy | `frontend-scope` | lockfile을 전체·운영(`--prod`) 두 번 조회해 Critical 전체·운영 High를 차단하고 개발 High만 warning으로 남긴다. |

#### 스냅샷이 없을 때 무엇을 해야 하는가

`dependency-review-action`은 단독으로는 이 축을 막지 못한다 — retry timeout이 지나면 `Retry timeout exceeded. Proceeding...`을 찍고 **실패하지 않고 진행한다**. 그래서 fail-closed 판정은 앞 단계의 readiness 스크립트가 전담한다.

readiness가 실패하면 로그에 누락 경고와 해소 절차가 함께 나온다. [양쪽이 모두 비어도 head 누락만 보고된 사례](../04-operations/verification-blindspots.md#두-스냅샷이-모두-없을-때)가 있어, 이 경고가 지속되면 base와 head의 제출 상태를 함께 확인한다. 누락된 쪽에 따라 아래 표의 절차로 복구한다.

| 축 | 경고 형태 | 기다리면 해소되나 | 해소 |
|---|---|---|---|
| base(main) 부재 | `The number of snapshots compared for the base SHA (0) and the head SHA (1) do not match.` | **아니오** | `gh workflow run dependency-submission.yml --ref main` 뒤 `secret-scan` 재실행 |
| head(PR) 부재 | `No snapshots were found for the head SHA <sha>.` 또는 base(1)/head(0) count 형태 | PR 직후 2분 이내는 정상. 제한 시간까지 남으면 **아니오** | producer 실행 상태를 조회해 원인별로 승인·재실행·재push |

> ⚠ head 부재를 **PR 브랜치 dispatch**로 해소하지 않는다. `submit-trusted-snapshot`은 `contents: write`로 지정한 ref의 Gradle 빌드를 실행하므로, PR 브랜치를 지정하면 "write 토큰 잡은 PR 코드를 실행하지 않는다"는 이 설계의 신뢰 경계가 깨진다. 그 경계는 2026-08-29부터 `github.ref == 'refs/heads/main'` 가드로 집행되며 계약이 양방향 동결한다.

head 부재의 하위 원인(producer 미실행·빌드 실패·concurrency 취소·fork 승인 대기·publisher 실패·artifact 만료)은 **전부 같은 경고 문자열**을 내므로 문자열만으로 갈리지 않는다. 스크립트가 원인을 단정하지 않고 조회 명령을 안내하는 이유이며, 조회에 필요한 `actions: read`를 `secret-scan`에 부여하지 않은 것은 그 잡이 PR 코드를 실행하기 때문이다.

구성의 회귀 방지는 [`dependency-submission-contract.mjs`](../../scripts/dependency-submission-contract.mjs)와 운영 계약 catalog가 담당한다. public fork에서의 live 증거가 확보되기 전 상태는 [GAP-DEP-001](../../.agent/memory/known-gaps.md)에서 추적한다.

### OWASP Dependency-Check (주간·수동 전수 스캔)

기존 의존성 전수 CVE 검사는 주간·수동 워크플로우(`.github/workflows/dependency-check.yml`)로 분리돼 있다. Gradle 설정의 `failBuildOnCVSS = 7`과 달리 workflow의 scan step은 외부 NVD 가용성을 고려해 `continue-on-error`이며 PR required check가 아니다. 단, 애플리케이션 모듈 리포트가 생성되지 않은 실행은 후속 검증 단계가 실패한다. 이 outcome 차이와 대응 SLA는 GAP-DEP-001의 별도 정책 정렬 과제다.

#### 설정 (`build.gradle`)

```groovy
dependencyCheck {
    failBuildOnCVSS = 7  // High 이상만 실패
    skipConfigurations = [
        'compileOnly',
        'testCompileOnly',
        'annotationProcessor',
        'testAnnotationProcessor'
    ]
    formats = ['HTML', 'JUNIT', 'XML']
    outputDirectory = layout.buildDirectory.dir('reports').get().asFile
    suppressionFile = file('config/dependency-check/suppressions.xml').absolutePath
}
```

#### Suppression 규칙

테스트 전용 의존성 및 알려진 오탐 제외:

```xml
<!-- PostgreSQL (Testcontainers) -->
<suppress>
    <notes>Testcontainers is only used for integration testing</notes>
    <packageUrl regex="true">^pkg:maven/org\.testcontainers/.*$</packageUrl>
    <vulnerabilityName>.*</vulnerabilityName>
</suppress>

<!-- H2 (Unit Testing) -->
<suppress>
    <notes>H2 is only used for local unit testing</notes>
    <packageUrl regex="true">^pkg:maven/com\.h2database/h2@.*$</packageUrl>
    <vulnerabilityName>.*</vulnerabilityName>
</suppress>
```

#### 로컬 실행

```bash
./gradlew dependencyCheckAnalyze --info
```

리포트: `build/reports/dependency-check-report.html`

---

## 캐싱 전략

### Gradle 캐싱

- **위치**: GitHub Actions 캐시 + 로컬 `.gradle`
- **구성**: `setup-gradle`은 검토 핀 원장(`REVIEWED_ACTION_PINS`, [필수 체크 계약](../../scripts/required-checks-contract.mjs))의 커밋과 `cache-provider: basic`을 명시한다. 캐시 제공 방식 변경은 테스트 생략 승인이 아니며 Gradle task 입력과 필수 실패 판정은 유지한다.
- **저장 책임**: upstream CI는 backend 하나만 저장하고, backend가 명시적으로 false인 이관 전용 실행에서만 migration이 저장한다. 재사용·PIT·별도 이관 점검·의존성 감사·릴리스·재사용 생성물 야간 시험은 읽기 전용이다. 생성된 독립 제품은 자체 단일 writer를 유지한다. 캐시 miss에 따른 다운로드는 정상 동작이며 실패 경고를 숨기지 않는다. 읽기 전용 PIT 잡이 받는 외부 의존성(PIT 런처·컴파일·시험·testFixtures 컴파일 classpath)은 그 실행의 writer(backend-scope, 이관 전용 실행이면 migration-test-scope 0번 샤드)가 `resolvePitDependencies` 로 받아 둔다(2026-10-24, Maven Central 429·403 대응 — 해석만 하고 재시도하지 않는다). 새 키는 첫 writer 가 저장한 뒤 다시 저장되지 않으므로 두 writer 가 모두 받는다. 이관 전용 실행의 0번 샤드는 온라인 모듈의 의존성까지 받으므로, 원격 일시 장애(429·403)면 그 샤드를 거쳐 required `backend-build` 가 붉을 수 있다 — 실패한 잡만 다시 돌린다.
- **키·입력** — `setup-gradle`의 basic 캐시는 Gradle 빌드 파일 등 입력 해시가 같은 키를 복원한다. 같은 키는 다시 저장하지 않으므로 저장 내용을 바꾸려면 빌드 입력 변경으로 새 키가 필요하다. [CI](../../.github/workflows/ci.yml)의 [Gradle 준비 액션](../../.github/actions/prepare-gradle/action.yml)은 Linux x64에서 `caches`와 `wrapper`가 모두 없으면 같은 플랫폼의 이전 키를 조회한다. 일반 빌드는 `setup-gradle` 뒤에, main push의 Java CodeQL은 `setup-gradle` 없이 이 경로만 사용한다. 두 경로의 순서와 절대 경로가 basic의 캐시 버전과 맞아야 하므로 핀을 올릴 때 함께 대조한다.
- 이전 키에서 복원한 내용은 임시 디렉터리로 옮긴다. 복원에 성공한 경우에만 [Gradle 의존성](https://docs.gradle.org/current/userguide/dependency_caching.html#sec:cache-copy) 중 `modules-2`를 다시 사용하며 잠금 파일, `gc.properties`, 배포본과 빌드 결과는 넘기지 않는다. 사용하지 않는 의존성의 누적을 막기 위해 이전 키의 `modules-2`가 512 MiB를 넘거나 두 키가 모두 없으면 정상 다운로드한다. 새 키 저장은 기존 writer가 맡는다.
- **OpenAPI 경로**는 API 문서를 내보내는 시험(다중 모듈의 `:api-server:test`, 단일 모듈의 `:test`)에만 `-Dopenapi.export.path`로 전달한다. main의 캐시 우회 검사 뒤 다른 입력이 같으면 같은 잡의 온라인 빌드에서 `:foundation:test`는 `UP-TO-DATE`가 된다.
- **효과 확인**: 캐시 hit 여부와 실행 시간은 대상 workflow run에서 확인한다. 과거 측정치를 현재 성능 보장으로 사용하지 않는다.

### E2E API Docker layer 캐시

[API 이미지](../../api-server/Dockerfile)의 `bootJar` 빌드가 의존성 저장소의 HTTP 429로 실패하면 15초, 45초 뒤에 한 번씩 더 시도한다. 다른 오류나 마지막 시도의 실패는 Gradle 종료 코드로 보고한다. 같은 Dockerfile을 쓰는 릴리스와 생성 프로젝트에도 적용된다.

Buildx의 `type=gha,scope=e2e-api`로 두 shard가 layer 복원을 시도하고 첫 shard만 `mode=max`로 내보낸다. cache export 오류만 비치명으로 처리하며 이미지 빌드·로컬 적재·테스트 오류는 계속 실패한다. API 태그를 Compose의 `API_IMAGE_REF`와 결속하고 `--no-build`로 같은 이미지를 사용한다. upstream artifact 전달이나 완료 대기는 추가하지 않는다. PR #699 기준선 Linux run `35579358480`의 API image build step은 첫 shard 299초, 두 번째 111초이며 둘 다 Buildx `CACHED` 표시는 0건이었다. 첫 shard의 GHA cache export 단계는 184.1초로 전체 build step과 구분한다. 같은 실행의 FE build는 62/65초였다. 이 실행은 cache hit에 따른 절감의 증거가 아니다.

### Next.js 캐싱 — E2E에서는 사용하지 않는다

E2E job은 회차별 JWT 환경과 일치하는 프론트엔드를 클린 빌드한다. 빌드 시점 환경값이 번들에 포함될 수 있으므로 다른 실행에서 만든 Next build cache를 E2E에 복원하지 않는다.

- **Gradle·Playwright 브라우저 캐시는 유지**한다(아래 참조). 캐시 복원을 다시 도입하려면 시크릿이 번들에 인라인되지 않음을 먼저 증명할 것.

### Playwright 브라우저

- **위치**: `/tmp/playwright-browsers`
- **키**: `runner.os-playwright-{pnpm-lock.yaml 해시}`
- **쓰기·복원**: `e2e-tests` 가 캐시하고, 요구사항 작업공간 브라우저 계약을 돌리는 `secret-scan` 은 읽기 전용(`actions/cache/restore`)으로만 복원한다.
- **효과**: 매번 설치하지 않고 재사용

### Playwright 시스템 패키지(.deb)

- **이유**: 2026-10 설치 시간 초과 3건은 멈춤이 아니라 미러의 느린 `.deb` 다운로드(약 40kB/s, 21~26MB)였고, 2026-11 Ubuntu 26.04 미러 DNS 장애에서는 캐시 복원이 없던 `secret-scan` 만 시간 초과로 멈췄다. 색인 갱신은 정상일 때 1~11초다.
- **키**: `playwright-debs-{ImageOS}-{arch}-{Playwright 버전}-{ImageVersion}`. 러너 이미지가 바뀌면 이전 이미지 키로 복원한다(apt 는 이름·버전·크기가 맞는 파일만 쓴다).
- **쓰기·복원**: main push 의 `e2e-tests` 첫 샤드만 정확한 키가 없을 때 저장하고, PR 의 `e2e-tests` 와 모든 실행의 `secret-scan` 은 복원만 한다(저장소 캐시 한도·쓰기 경계).
- **상한**: `e2e-tests` 적중 경로(install-deps) 15분(잡 상한 30분 안), 미적중 경로(install --with-deps)는 그 이상, `secret-scan` 부트스트랩은 잡 전체 취소(20분) 전에 설치 정체를 드러내도록 단계 상한 15분을 둔다. 재시도 루프는 두지 않는다.

---

## 로컬 테스트

### 전체 파이프라인 시뮬레이션

```bash
# Docker를 포함한 넓은 로컬 검증 — 생성물 신선도·운영 계약·정적 검사·백엔드 전수·FE build
npm run verify

# 그 가운데 Gradle 전수 lane 만
./gradlew localGate

# API·브라우저 E2E가 필요한 변경은 새 격리 스택에서 별도 실행
npm run verify:e2e
# 생성 프로젝트에는 이 별칭이 없다 — E2E 타입 검사(pnpm -C frontend run type-check:e2e) 뒤 node scripts/heavy-run-queue.mjs run --kind isolated-e2e -- node scripts/run-isolated-e2e.mjs 로 같은 격리 실행기를 대기열에서 부른다(PostgreSQL 외 벤더 생성물은 끝에 --representative)
```

주간 Dependency-Check나 release workflow를 위 명령이 대신하지 않는다. 필요한 검증은 변경 범위와 대상 workflow를 기준으로 추가한다.

E2E runner는 외부 DB·공유 개발 서버를 대상으로 받지 않는다. 별도 운영·도입 환경 검증이 필요하면 해당 런북과 승인 경계를 따른다. cleanup 접두사나 loopback URL만으로 실행 환경의 격리를 증명했다고 보지 않는다.

### JaCoCo 커버리지 확인

```bash
./gradlew jacocoRootReport
open build/reports/jacoco/aggregated/index.html
```

임계값 검증은 `./gradlew jacocoRootCoverageVerification`, 해석과 문제 해결은 [테스트 가이드의 JaCoCo 절](testing-guide.md#jacoco-커버리지)을 따른다.

### Playwright 실행 결과

테스트는 `npm run test:e2e:isolated`로 실행한다. 직접 `playwright test`를 호출하면 소유한 격리 환경의 manifest가 없어 setup에서 거부된다. 상세 실행·진단 절차는 [E2E 런북](e2e-test-guide.md)을 따른다.

격리 runner는 로컬에서 `build/isolated-e2e/<run-id>/results.json`을 남기고, CI에서는 blob·line·JSON reporter를 사용한다. `--reporter`를 전달해도 runner가 정해진 reporter로 바꾸므로 HTML 생성 옵션으로 안내하지 않는다. 별도로 생성·다운로드한 HTML 보고서가 있을 때만 `pnpm -C frontend exec playwright show-report <보고서 디렉터리>`로 연다.

### 생성물 재생성 (`npm run regen`)

생성물과 해시 결속은 정해진 순서로 다시 만든다 — 생성기 사슬(생성 계약·권한·슬롯·경계 census·화면 목록·URL census·스킬 안내) → SAST 예외 해시 확인 → (재사용 생성물만) 하네스 기준선(`--check`). 원본 저장소는 하네스 기준선 매니페스트를 두지 않는다. 순서와 근거의 정본은 [스크립트](../../scripts/regenerate.mjs) 머리 주석과 [오케스트레이션 프로토콜 §6.4](orchestration-protocol.md#64-main-최신화-뒤-생성물-재생성)다.

```bash
npm run regen              # 다시 쓰고 바뀐 파일을 보인다 — diff 를 확인한 뒤 함께 커밋한다
npm run regen -- --check   # 쓰지 않고 낡은 것과 손 결속 원장의 어긋남만 본다(pre-push·verify 맨 앞, 로컬 약 20초)
# SAST 예외 해시가 낡았으면 regen 이 그 뒤 단계 앞에서 멈춘다. 방어 경계를 재검토한 뒤 그 항목만 다시 결속한다:
npm run regen -- --rebind-sast SAST-FP-001 --note "Re-reviewed 2026-10-19: <바뀐 것과 그대로인 방어>"
# PowerShell 의 npm 래퍼는 `--` 를 지운다 — 인자를 넘길 때는 node 로 직접 부른다(npm 이 플래그를 삼키면 쓰지 않고 종료 코드 2로 멈춘다):
node scripts/regenerate.mjs --check
```

`--check`는 생성기 검사 모드에 더해, `regen`이 고치지 않는 손 결속 원장 — operation census의 수·래칫(`config/governance/operation-consumer-census.json`의 `expected`), IA 처분 제안의 라우트 원장 결속 해시, 그리고 [손 결속 사전 점검](../../scripts/ledger-precheck.mjs)이 보는 넷(`TAGGED_GATE_REGISTRY` 태그 시험과 `config/governance/gates.json` 등록, `MENU_SNAPSHOT_STALE` 메뉴 snapshot의 마이그레이션 해시, `UNASSIGNED_PERMISSION_GUIDANCE` 기본 그룹 없는 권한의 기능 파일 `unassignedPermissions` 안내, `VENDOR_EVIDENCE_STALE` certified 벤더의 인증 입력 해시) — 를 같은 CLI·판정 함수로 먼저 확인한다. 운영 계약이 같은 판정을 다시 보므로 새 판정이 아니며, 실패하면 코드마다 출력의 `→` 대로 원장이나 원인을 고친다. 새 시험의 게이트 등록과 고정 수 시험 값은 사람이 정한다 — `regen`은 그 결과를 해시하고 `--check`는 빠진 것을 알릴 뿐이다. 등록 점검기(`node scripts/domain-registration-doctor.mjs <기능 id>`)는 원장에 없는 `@Tag("schema-validation")` 시험을 찾아 `gates.json`·기능 파일(`config/modules/<기능>.json` 의 `owns.gates`)에 붙여 넣을 항목을 보인다. `api-docs.json` 추출과 메뉴 snapshot 갱신(`npm run project:menus:refresh`)은 무거운 실행이라 하지 않는다 — `--check`는 snapshot이 낡았는지만 본다. 재생성으로 래칫 수치가 오르거나 새 예외가 생기면 받아들이지 않고 원인을 본다(H2).

### 로컬 사전 게이트 (git hooks)

CI가 실행되기 전, 저장소에 포함된 공유 pre-push 게이트가 잘못된 푸시를 먼저 차단합니다. 범위별 최소 검증은 [AGENTS.md](../../AGENTS.md#verification-by-change-scope)를 따르며, 최종 병합 권위는 required CI입니다.

```bash
# 클론마다 1회 설치
git config core.hooksPath .githooks
```

- **pre-push (차단)**: 맨 앞에서 생성물 신선도(`npm run regen -- --check`)를 본 뒤 변경 범위를 판정해 문서 계약 또는 소스 컴파일·타입·codegen·하네스 검증을 실행한다. 실제 명령 집합은 훅과 `.githooks/README.md`를 따른다.
- **pre-commit**: DTO/Controller/api-docs.json/생성 타입의 codegen 드리프트는 경고한다. 별도로 gitleaks가 설치되어 있으면 staged 시크릿 탐지는 커밋을 차단하고, 미설치면 스캔 생략 경고를 출력한다.
- **우회**: `git push --no-verify` 또는 `SKIP_HOOKS=1 git push`.

자세한 내용은 [.githooks/README.md](../../.githooks/README.md) 참조.

---

## 릴리스 프런트엔드 런타임 인계

루트 Docker context는 `.agent/temp`와 모든 하위 경로의 JVM 충돌 진단 로그(`hs_err_pid*.log`)를 제외한다. 격리 검증의 자격 파일·백업 증거와 프로세스 정보를 담을 수 있는 진단 로그를 후속 API 이미지 빌드에 전달하지 않도록 기존 Docker context 계약에서 제외와 재포함 금지를 검사한다. 프런트엔드 context는 `frontend/`로 한정되어 이 저장소 루트 임시 경로를 포함하지 않는다.

`release.yml`은 frontend image를 build/push할 뿐 배포하지 않는다. build step의 repository variables는 Next production build를 검증하기 위한 입력이고, 발행된 image를 어느 backend에 연결할지는 runtime deploy owner가 별도로 인계해야 한다. build arguments가 container runtime environment를 대신한다고 간주하지 않는다.

프런트엔드 Docker builder만 `NEXT_DOCKER_STANDALONE=true`로 standalone 출력을 켠다. Docker의 tracing root는 `/app`이며 runner에는 추적된 서버·의존성, `.next/static`, `public`만 복사한다. `nextjs` 사용자가 `node server.js`로 3000 포트에 기동하며 telemetry는 계속 꺼 둔다. 일반 호스트 빌드는 기존 출력과 repository root를 유지한다. API·actuator·WebSocket rewrite는 빌드 때 정해지므로 runtime URL을 바꾼다고 다시 생성되지 않는다. BFF의 runtime 환경 인계와 기존 Secure/HttpOnly 세션 정책은 그대로 필요하다. 이미지 크기·취약점 감소와 실제 기동은 해당 소스의 이미지 ID로 검증해야 하며 정적 계약 통과로 대신하지 않는다.

로컬 운영 형상 검증은 [`run-isolated-release-smoke.mjs`](../../scripts/run-isolated-release-smoke.mjs)를 사용한다. `node scripts/run-isolated-release-smoke.mjs --source-info`가 반환한 revision과 실제 작업 트리 해시를 두 Docker build의 `BASELINE_BUILD_SHA`·`BASELINE_BUILD_INPUT_TREE_SHA256`에 전달한 뒤, `node scripts/run-isolated-release-smoke.mjs --api-image sha256:<64자리> --frontend-image sha256:<64자리>`로 그 이미지 ID를 검사한다. 필요한 PostgreSQL·edge digest 이미지도 로컬에 있어야 한다. 실행기는 빌드·pull·push·원격 CI·운영 DB 접속을 하지 않는다. 기존 E2E의 `e2e` 전용 검증기를 넓히지 않고 별도의 `prod` 계획을 검증한다.

실행 순서는 소유한 tmpfs DB에서 migration-only `e2e` bootstrap으로 명시적 권한 cutover를 수행하고, `prod` 단독 API와 frontend·edge를 기동한 뒤 HTTP·첨부·관리 포트 경계를 검사하는 것이다. 이어 DB와 첨부를 백업하고 두 번째 새 DB·볼륨에 복구해 같은 이미지의 동작을 검사한다. 성공 증거는 모든 검사와 소유 자원 정리가 끝난 뒤에만 `.agent/temp/egov-release-smoke-*/result.json`에 기록한다. 작업 트리가 바뀌거나 이미지의 source label이 다르면 거부하며, dirty 실행 증거에는 `publicationApproved: false`를 기록한다. `release.yml`의 `build-and-push`도 같은 실행기를 돈다: 체크아웃의 `--source-info`(revision 이 `GITHUB_SHA` 이고 dirty 가 아니어야 한다)를 두 빌드의 `BASELINE_BUILD_SHA`·`BASELINE_BUILD_INPUT_TREE_SHA256`에 넘기고, 두 이미지 검증 뒤·scan 전에 저장소에 고정된 db·edge 이미지를 pull 해 `--api-image`·`--frontend-image`로 운영 오버레이 기동·백업·복구를 검사한다. 실패하면 발행·배포 단계에 닿지 않는다(`WorkflowManifestLinterTest`가 단계 순서·실행 경로·이미지 ID 바인딩을 고정한다). 이전 릴리스 이미지까지 띄우는 `--historical-*` 검사는 로컬 수동 경로로 남는다.

소스 입력은 물리 경로도 저장소 내부인지 검사하며, 컨테이너 시작 전 실제 이미지 명령·사용자·mount·발행 포트를 계획과 대조한다. 증거에는 실제 복사한 edge template의 SHA-256도 포함한다. 인코딩된 인증 경로 검사는 정상 로그인·refresh를 선행한 뒤 토큰 필드가 없는 400/404 응답을 요구한다. 빈 200, 인증 실패, 요청 제한, 서버 장애는 안전한 경로 거절의 증거가 아니다. 복구 행 수는 모든 테이블의 유효한 정수 값을 확인하고 테이블 이름 순서를 정규화해 비교한다.

이 검증은 빈 DB에서 별도 cutover 없이 `prod`가 자동 설치된다는 주장, 과거 v0.1.0 데이터의 forward upgrade, 구 이미지 rollback, 운영 RTO/RPO, TLS 브라우저 E2E 또는 SMTP 실발송을 증명하지 않는다. HTTP loopback의 쿠키는 테스트 컨텍스트만 재전송하며 Secure/HttpOnly 정책을 완화하지 않는다. 실제 Next→Spring 경로의 이중 인코딩·잘못된 percent 입력은 유효한 폐기용 로그인·refresh 대조군을 사용해 상태와 토큰 노출 여부만 기록한다. DB·첨부 복구의 범위는 [복구 runbook](../04-operations/backup-and-restore-runbook.md)을 따른다.

이미지는 **GHCR**(`ghcr.io/<owner>/egov-api`·`ghcr.io/<owner>/egov-frontend`)로 발행한다. 태그 대상은 계속 main 이력과 required-checks.json의 성공한 필수 체크를 모두 요구한다. 2026-10-26부터는 직전 발행 릴리스(main first-parent 위에서 GitHub Release 가 발행된 `v*` 태그, 없으면 규칙이 들어온 커밋) 이후 main 커밋마다 실패·취소·판정 없음·진행 중인 main 실행이 남지 않아야 한다. 일시 실패는 실패 잡을 다시 돌려 초록을 만들고, 같은 코드로는 다시 돌려도 실패하는 결함은 고친 뒤 main 에서 CI 를 수동 실행(전수)해 초록을 만든 다음 태그한다 — 그 수동 전수가 앞 커밋들을 덮는다([릴리스 이력 검증](../../scripts/release-main-history.mjs)). 두 API URL을 Gradle·Docker 빌드 전에 검증한다. 이력 검증은 `verify`에서 마치고, `build-and-push`는 대상 커밋만 받아 두 Dockerfile의 `builder` 단계를 같은 BuildKit에서 병렬로 준비한다. 중간 결과는 로컬 캐시에만 둔다. 이후 최종 이미지 두 개를 로컬에 적재하고 이미지 ID·revision·입력 해시를 확인해 운영 형상 기동과 복구를 시험한다. 이어 `node scripts/release-images.mjs scan`으로 두 이미지의 취약점과 SBOM을 검사한 뒤(높음 이상이 하나라도 있으면 멈춘다. 사용자가 승인한 예외만 [예외 원장](../../config/security/release-scan-exceptions.json)에 패키지의 정확한 판과 기한을 적어 지나가게 하고, 기한이 지나면 다시 막는다), 그 동일 이미지만 `GITHUB_TOKEN`으로 push한다. 두 registry digest를 확보한 경우에만 `release-manifest.json`을 생성해 GitHub Release 자산으로 게시한다. 두 번째 push 실패 시 첫 이미지가 레지스트리에 남을 수 있지만 완성 manifest와 GitHub Release는 생성되지 않는다. 이 절차는 registry의 두 push를 원자적으로 만들지 않는다.

스캐너는 [공식 Trivy 0.74.0 이미지](https://github.com/aquasecurity/trivy/pkgs/container/trivy/1132805973?tag=0.74.0)의 digest로 고정한다. `docker save`의 대상은 검증한 이미지 ID이고 scanner에는 archive를 읽기 전용으로 전달한다. Docker socket·작업 트리·자격 파일을 마운트하지 않으며 전용 cache/output만 쓸 수 있다. 런타임 이미지의 HIGH/CRITICAL은 미수정 취약점도 포함해 `--exit-code 1`로 차단한다. CycloneDX에도 [공식 문서](https://github.com/aquasecurity/trivy/blob/v0.74.0/docs/guide/supply-chain/sbom.md)에 따라 `--scanners vuln`를 명시한다. 두 이미지 검사·SBOM 생성이 모두 성공해야 `release-scan-evidence.json`이 생기며, 발행기는 이미지 ID·소스 revision·실행 회차·스캐너와 DB metadata·report/SBOM 해시를 재검증한다. 승인된 태그 발행의 기존 Release 단계에만 완료 receipt, 두 SBOM과 그 해시가 참조하는 vulnerability JSON 두 개를 함께 보존한다. 이 계약 테스트의 성공은 실제 이미지의 취약점 검사 결과가 아니다.

`workflow_dispatch`는 발행 없는 dry-run이다. 선택한 checkout의 검증·두 이미지 빌드·ID/revision 검증·취약점 검사·SBOM 생성을 실행하며 GHCR 로그인, push, GitHub Release, cache export, build-record artifact upload는 수행하지 않는다. scan 산출물도 로컬에만 남는다. 외부 의존성·스캐너·취약점 DB·캐시 다운로드는 할 수 있다. 이 수동 실행 자체도 원격 작업이므로 로컬 검증만으로 실행했다고 간주하지 않는다. 발행 단계의 권한은 `build-and-push` 잡에 한정하며, 수동 실행에서도 발행 단계의 조건과 스크립트의 이벤트 검증이 함께 차단한다.

배포 호스트는 Bash·Docker Compose v2·jq와 승인된 Release의 `release-manifest.json`을 준비해 `./scripts/deploy.sh /secure/path/release-manifest.json`을 실행한다. 스크립트는 완성된 두 digest와 revision을 검사하고, 기존 `API_IMAGE_REF`·`FRONTEND_IMAGE_REF`가 있으면 일치 여부를 확인한 뒤 해당 이미지를 pull한다. 기관이 승인한 다른 registry digest도 기존처럼 소비할 수 있으며 발행기는 GHCR만 사용한다. 이미지 label과 실행 컨테이너 identity·health를 검사하며 `--no-build`로 기동한다. manifest는 서명이나 배포 승인의 대체물이 아니므로 신뢰하는 승인된 Release에서 받아야 한다. 신규 설치·기존 DB 업그레이드의 production smoke 증거는 별도 검증 범위다.

기존 [`WorkflowManifestLinterTest`](../../api-server/src/test/java/nuri/api/harness/WorkflowManifestLinterTest.java)가 실행 순서·권한·dry-run 경계를 검사하고, [`release-images.test.mjs`](../../scripts/release-images.test.mjs)는 스캐너 실패·취약점·증거 변조의 발행 차단과 첫/두 번째 push 실패·digest 누락 시 완성 manifest가 생기지 않는지를 command runner로 확인한다.

<!-- FRONTEND_RELEASE_RUNTIME_API_HANDOFF -->

```yaml
releaseRuntimeContract:
  publisher: image-only
  requiredEnvironment: [BACKEND_API_URL, NEXT_PUBLIC_API_URL]
  buildArgsSubstituteRuntimeEnvironment: false
  evidenceValuePolicy: names-and-validation-only
```

- `BACKEND_API_URL`: absolute http(s) URL ending `/api/v1` 또는 `/api/v1/`.
- `NEXT_PUBLIC_API_URL`: absolute http(s) URL ending `/api/v1` 또는 `/api/v1/`.
- 두 값 모두 credential, query, fragment, 제어문자와 상대 URL을 허용하지 않는다.
- 배포 manifest/secret provider는 두 이름을 container runtime에 명시적으로 주입한다. endpoint는 자격증명은 아니지만 내부 topology일 수 있으므로 release handoff evidence에는 raw value를 복제하지 않고 image digest, 변수 이름 2개, validator 성공 여부와 bounded health category만 남긴다.
- 누락·형식 오류는 fallback URL로 발행을 계속하지 않고 배포 preflight를 실패시킨다. 저장소의 기본/e2e Compose는 같은 계약을 정적으로 검증하지만 별도 Kubernetes·PaaS·`docker run` 배포는 인수처 manifest와 secure channel에서 이 인계를 증명해야 한다.

---

## 문제 해결

### Gradle 캐시 미스

**증상**: 매번 전체 빌드 실행

**해결**: 먼저 `--info` 로그에서 입력 해시·Gradle/JDK 버전·cache key를 확인한다. 재현 확인이 필요하면 `./gradlew clean <task> --no-build-cache`로 한 번 비교한다. 저장소·사용자 캐시 디렉터리 삭제는 기본 해결 절차가 아니며, 정확한 대상과 복구 비용을 확인한 뒤 수행한다.

### Playwright 브라우저 설치 실패

**증상**: `Executable doesn't exist`

**해결**:
```bash
pnpm -C frontend exec playwright install --with-deps chromium
```

### E2E 시스템 의존성 설치 시간 초과

**증상**: E2E 잡의 실패 스텝 판정이 `pw-deps=failure`(또는 `pw-browsers=failure`)이고 `E2E 인프라 실패 kind=playwright-install` 주석이 있으며 `run=skipped` 다. 스텝 시간 초과는 failure 로 남는다. `cancelled` 면 새 push·수동 취소·잡 시간 상한이라 `E2E 설치 중 취소` 주석이 붙고 인프라 실패로 세지 않는다.

**해결**: 시험이 돌지 않은 인프라 실패다. 실패한 잡만 다시 돌린다(프로토콜 §6.2). `apt-debs=miss` 가 반복되면 main 의 시스템 패키지 캐시 저장(첫 샤드)이 됐는지 확인한다.

### 재실행으로 가려진 실패 보기 (`npm run ci:flaky-report`)

- **빠른 현황**은 `npm run ci:flaky-report -- --summary-only --runs 100`으로 본다. 실행 목록 한 쪽만 조회하고 잡·로그·산출물·예약 워크플로 조회를 생략한다. `--scheduled-only`와 함께 쓸 수 없다. 상세 보고서에도 같은 표가 있다.
- **실행 단위**로 PR, main push, Dependabot, 그 외 실행을 나눈다. 같은 PR의 새 push는 별도 실행이다. 첫 시도 성공과 재실행 후 성공은 최종 성공한 실행의 시도 번호로 구분하며, 실패에는 시간 초과·기동 실패도 포함한다. 취소·진행 중·기타는 따로 둔다. 첫 시도 성공률을 볼 때 분모는 두 성공 열과 실패 열의 합이다. 재실행 성공만으로 원인을 확정하지 않는다.
- 재실행이 취소됐거나 진행 중이면 첫 시도 실패가 이 분모에서 빠질 수 있다. 첫 시도에서 발생한 실패는 상세 보고서로 확인한다.
- **원인 확인**은 `--summary-only`를 빼고 `--event pull_request` 또는 `--event push --branch main`으로 범위를 좁힌다. 실패한 첫 단계와 후속 실행의 같은 단계가 회복됐는지 대조한다. 한 실행의 여러 잡이 실패할 수 있어 실패 잡 수와 실패 실행 수는 다르다.
- **옵션**: `--runs`(1~100 — 실행 목록 API 한 쪽의 상한, 기본 40)·`--branch`·`--event push|pull_request`·`--max-calls`·`--json`·`--summary-only`(실행 요약만)·`--scheduled-only`(예약 워크플로 표만).
- **분류**: 처음 멈춘 스텝이 취소면 `cancelled`(원인 아님)로 따로 센다. 샤드 결과를 모으는 스텝(`Require every migration test shard to succeed`)은 파생이라 세지 않는다. Gradle·Maven 의존성 해석이 4xx·5xx(429 포함)로 멈췄으면 그 스텝의 잡 로그 구간을 읽어 `infra:dependency-resolution` 으로 바꾼다. Dependabot 이 연 실행의 실패는 별도 표로 센다. E2E 시험 표에는 flaky·실패 시험과 전역 오류(globalSetup·워커)가 들어간다.
- **러너 대기**: 잡 시작 − max(잡 생성, `needs` 잡 완료)를 잡별 표본·중앙값·최댓값으로 낸다. `needs` 는 ci.yml 에서 읽는다. 매트릭스 `max-parallel`(PIT 슬롯 등)로 기다린 시간도 들어가므로 그 잡의 큰 값은 러너 부족이 아니라 슬롯 대기일 수 있다.
- **예약 워크플로 표**: `on.schedule` 을 선언한 워크플로마다 예약 실행만 보고 마지막 결론·시각·연속 비성공(실패·시간 초과·기동 실패·취소) 수를 낸다. 2회 이상 연속이면 green 까지 known-gaps 행으로 추적한다([오케스트레이션 프로토콜 §6.2](orchestration-protocol.md#62-검증은-한-커밋에-한-번)). 주간 [거버넌스 검토 워크플로](../../.github/workflows/governance-review.yml)가 같은 표를 요약에 싣는다(그 잡에만 `actions: read`).
- **한계**: 시험 단위 자료는 진단 산출물 보존 기한(7일) 안의 실행만 있다. 산출물이나 판정에 필요한 잡 로그를 읽지 못했거나 실패 원인이 결과에 없거나 호출 상한에 닿으면 종료 코드 1 이다(산출물 하나가 깨져도 나머지는 보고하고, 호출 상한이면 부분 결과를 내지 않는다). 붉은 예약 실행 자체는 종료 코드를 바꾸지 않는다. 게이트·병합 증거가 아니다.

### OWASP 스캔 타임아웃

**증상**: NVD 데이터베이스 다운로드 타임아웃

**해결**:
```bash
# NVD API 키 설정 (선택사항)
export NVD_API_KEY=your-key
./gradlew dependencyCheckAnalyze
```

---

## 관련 문서

- [테스트 종합 가이드](./testing-guide.md)
- [E2E 테스트 운영 런북](./e2e-test-guide.md)
- [API 문서화 가이드](./api-documentation-guide.md)

*CI 구조·실행 경로 검토: 2026-09-21. 새 구조의 런타임·성능 검증은 별도 CI 증거가 필요하다.*


## 시큐어코딩 정적 분석 (SAST)

[`sast-policy.json`](../../config/security/sast-policy.json)이 CodeQL 버전·보안 점수 임계값·언어를 정의한다. Java는 PR 캐시가 보안 분석에 쓰이지 않도록 main push에서만 첫 Gradle 호출 전에 [의존성 모듈을 복원](#gradle-캐싱)한다. 필요한 의존성이 없으면 예열 때 내려받는다. CodeQL은 5개 모듈의 production `compileJava`를 빌드 캐시 없이 다시 실행해 Lombok 생성 코드까지 분석한다. JavaScript/TypeScript는 [`codeql.yml`](../../config/security/codeql.yml)의 프론트엔드·운영 스크립트와 로컬 작업공간(`tools/migration-workspace`·`tools/requirements-workspace`·`tools/project-composer`) 경로를 분석한다. `security-extended`는 기본 보안 쿼리와 추가 보안 쿼리를 포함한다([GitHub 공식 설명](https://docs.github.com/en/code-security/reference/code-scanning/workflow-configuration-options)).

- PR과 main/master push의 코드·설정 변경에서는 두 언어의 전체 대상 소스를 분석하며, 명시적인 문서 전용 변경만 생략한다. 이관만 바뀌어도 양언어 분석을 유지한다. 분류 실패·언어 누락·분석 실패는 통과로 처리하지 않는다.
- 보안 점수 7.0 이상(High/Critical)은 기존·신규 여부와 관계없이 실패시킨다. 예외는 [승인 목록](../04-operations/sast-findings-review.md)에 정확한 위치·fingerprint·소스/방어 해시·만료일로 묶인 탐지뿐이다(2026-10-21 부터 목록은 비어 있다). 그 미만의 탐지도 리포트에 남긴다. 리포트 누락·잘못된 버전·빈 쿼리 집합·실행 오류·예외 건수 불일치는 별도 오류로 실패한다.
- 두 언어의 실제 취약/안전 fixture를 CodeQL로 분석하고, 취약 fixture가 동일 정책 CLI에서 종료 코드 1을 내는지 매 CI에서 확인한다. fixture의 취약 동작은 실행하지 않는다.
- `secure-coding`은 여섯 번째 required context다. 기존 release workflow가 같은 manifest를 읽으므로 대상 SHA에 이 체크가 성공하지 않으면 이미지·릴리스 발행을 차단한다. 원격 ruleset 적용 여부는 `npm run verify:ops`로 별도 확인한다.
- 코드 snippet·전체 파일 내용·소스에서 유래한 메시지를 제거한 SARIF를 사용한다. 14일 보존 감사 artifact에는 예외 ID·사유·만료일과 전체 탐지를 남기고, GitHub Security 게시본에서는 승인된 개별 탐지만 제외한다. 원본 CodeQL DB는 업로드하지 않는다. 분석에 앱·OCI 자격증명은 필요하지 않다.
- SAST는 SQL/명령 주입·경로 조작·XSS·위험한 암호 사용 등 코드 패턴과 데이터 흐름을 검사한다. 업무별 권한 의미, 배포 설정, 실제 공격 가능성을 전부 증명하지 않으므로 기존 인증·인가 하네스와 E2E를 함께 유지한다.

로컬에서는 정책에 고정된 CodeQL bundle을 설치하고 `CODEQL_PATH`에 실행 파일의 절대경로를 지정한다. 공식 bundle checksum을 확인한 뒤 다음을 실행한다. Java 분석에는 JDK 25가 필요하다.

```powershell
$env:CODEQL_PATH = 'C:/tools/codeql/codeql.exe'
npm run test:sast
npm run verify:sast -- java
npm run verify:sast -- javascript
npm run verify:sast:probe -- java
npm run verify:sast:probe -- javascript
```

로컬 분석 로그·원본 리포트는 Git에서 제외된 `build/sast-*`에 보관한다. 실패한 탐지는 rule ID·파일·행·데이터 흐름을 확인해 수정하고 재분석한다. 규칙 비활성화, 파일 전체 제외, `continue-on-error`, 임계값 상향으로 red를 감추지 않는다.

CodeQL 이 없는 기계에서도 사람 PR 의 secure-coding 실패를 거의 다 만든 세 규칙(`js/file-system-race`·`js/incomplete-sanitization`·`js/redos`)은 [근사 검사](../../scripts/sast-approximation.mjs)(`npm run sast:approx`, 수 초)가 먼저 알린다. pre-push 소스 경로는 push 가 바꾼 JS·TS 만, `npm run verify` 의 fast·push·full 은 CodeQL JavaScript 경로 전체를 본다. 근사는 CodeQL 의 데이터 흐름 분석이 아니다 — 근사를 통과해도 판정 권위는 CI CodeQL 이고, 근사 통과를 이유로 예외 원장을 늘리지 않는다. 근사가 CodeQL 이 통과시키는 코드를 막으면 근사 규칙을 좁힌다([계약](../../scripts/sast-approximation.test.mjs)).

CI는 DB/API 기동 전에 `node scripts/e2e-compose-preflight.mjs`로 Compose 설정을 검증하고, 격리 runner에서 실제 컨테이너·datasource 소유권을 다시 확인한다. 환경 플래그만으로 실행을 허용하지 않는다.
