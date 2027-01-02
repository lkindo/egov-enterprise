# 검증 사각지대 운영 런북

빌드·워크플로·게이트가 **존재한다는 사실**과 대상 동작을 **검증했다는 사실**을 구분하기 위한 런북이다.
과거 장애의 연대기는 Git과 PR에 맡기고, 여기에는 현재 확인 방법과 판정 조건만 둔다.

## 검증 증거의 단계

| 단계 | 증명하는 것 | 증명하지 못하는 것 |
|---|---|---|
| 선언 존재 | workflow, script, test, healthcheck가 파일에 있다 | 트리거가 유효하거나 최근 실행됐다는 것 |
| 빌드 성공 | 소스 또는 이미지가 생성된다 | 프로세스가 기동하고 실제 요청을 처리한다는 것 |
| 프로세스 기동 | 포트에 프로세스가 떠 있다 | readiness, 인증, 의존 서비스, 주요 사용자 흐름 |
| 실행 성공 | 특정 조건에서 명령이 exit 0이다 | 필요한 대상 전체를 검사했고 결과물이 생겼다는 것 |
| 산출물 검증 | report·trace·XML이 존재하고 예상 범위를 포함한다 | 그 결과가 병합을 차단한다는 것 |
| required CI | 실패 시 병합이 차단된다 | 운영 환경·외부 서비스에서 정상이라는 것 |
| 게이트 green | 그 검사가 실패하지 않았다 | **그 검사가 대상을 실제로 보고 있다는 것** |

완료 보고에는 최소한 `대상 + 실행 경로 + 결과 + 제외한 범위`를 적는다. `not-run`, `skipped`,
`blocked-external`, `advisory`를 `passed`로 표현하지 않는다.

## 게이트가 대상을 보지 못하는 방식

가장 비싼 실패는 게이트가 red 인 것이 아니라 **green 인데 아무것도 보고 있지 않은 것**이다.
아래는 2026-08-29 어포던스 정직성 감사에서 실측으로 드러난 아홉 가지이며, 전부 그 시점까지
green 이었다. 새 게이트를 만들거나 기존 게이트를 고칠 때 이 목록을 점검한다.

| 방식 | 무슨 일이 일어났나 | 어떻게 드러났나 |
|---|---|---|
| 주석 제거가 코드를 먹는다 | 블록 주석을 먼저 지우면, 줄 주석 안의 여는 기호가 저 아래 닫는 기호까지 이어져 **그 사이 실행 코드가 사라진다**(실측: 한 파일에서 1,781자) | 코드에 분명히 있는 문자열을 계약이 "없다" 고 보고 |
| URL 을 주석으로 오인한다 | `//` 를 무조건 주석으로 지우면 URL 의 `//` 까지 먹는다 — 외부 호스트를 넣어도 부재 단언이 통과 | 의도적 위반을 넣었는데 red 가 안 남 |
| 잘못된 타입 선언이 타입 검사를 무력화한다 | 서비스 반환 타입이 실제 응답과 달라, 소비자가 **존재하지 않는 필드를 읽어도** tsc 가 잡지 못한다 | 타입을 실제 응답으로 바로잡자 소비자 3곳이 즉시 드러남 |
| 픽스처가 결함을 정상으로 고정한다 | 서버가 주지 않는 필드에 값을 넣거나, 옛 축을 "의도된 동작" 으로 단언한다 | 결함을 고치면 그 스펙이 red 가 됨 |
| 계약이 아무 효과 없는 것을 지킨다 | 서버가 읽지 않는 요청 파라미터를 "정렬을 요청한다" 는 이름으로 고정 | 파라미터를 고치자 red — 무엇을 지키고 있었는지 드러남 |
| mock 이 검사 대상을 실행하지 않는다 | `useQuery` 를 통째로 대체해 `queryFn` 이 한 번도 실행되지 않으면 "요청에 무엇을 싣는가" 를 볼 수 없다 | 요청 인자 계약을 새로 넣을 때 발견 |
| 계약이 파일 하나에 묶여 있다 | 같은 DTO 를 읽는 화면이 여럿인데 계약이 한 파일만 검사 — 같은 결함이 다른 화면에 남는다 | 같은 필드를 읽는 두 번째 소비자를 뒤늦게 발견 |
| 단언이 null 을 부재로 센다 | Spring 의 `jsonPath(...).doesNotExist()` 는 **JSON null 에도 통과**한다. "키가 없다" 를 검사한 줄 알았는데 서버는 `"average":null` 을 싣고 있었고, 소비자가 `=== undefined` 로 받다가 `null.toFixed()` 로 터졌다 | CI e2e 의 브라우저 콘솔 오류(`Cannot read properties of null`) — 단위 테스트는 전부 green 이었다 |
| 로딩 상태와 빈 상태의 출력이 같다 | 비동기 화면에서 "데이터 없음" 렌더가 로딩 렌더와 동일하면, 단언이 **응답이 오기 전에** 통과한다. 구현을 되돌려도 green 이다 | 의도적 위반 red 실측에서 green 이 나와 발각 — 목록 항목을 로드 완료 신호로 삼아 해소 |

주석을 지우고 문자열을 찾는 프런트 시험의 다수는 공용 판정([주석 제거 판정](../../scripts/code-without-comments.mjs) — TS 파서·Java lexer)으로 옮겼지만, 프런트에서는 [shell-accessibility-contract.test.ts](../../frontend/src/app/components/layout/__tests__/shell-accessibility-contract.test.ts) 의 TSX 블록 주석 보조 함수 하나(CSS `/* ... */` 주석 제거 정규식은 별도 잔여)가 남아 있고, `scripts/` 의 계약·시험·생성기 여러 곳에도 정규식 주석 제거가 남아 있다(예: `edge-trust-boundary-contract.mjs`, `ui-quality-baseline-runner-contract.test.mjs`, `census-ownership-contract.test.mjs`). 전수로 세지 않았다. `--` 없이 `git show <rev>:<path>` 를 리터럴로 부르는 꼴의 재도입을 막는 가드는 Java 하네스 소스만 본다 — node 스크립트의 같은 호출과 변수로 조립한 revision 은 보지 않으며, node 쪽은 경로가 긴 Windows 작업 트리에서만 실패한다.

### 판정 절차

새 게이트·계약을 만들거나 고칠 때 아래를 실행한 근거를 남긴다.

1. **의도적 위반이 red 인가** — green 만으로는 게이트의 존재만 증명된다. 위반을 주입해 red 를
   확인하고, 그 red 메시지가 원인을 지목하는지 본다.
2. **red 가 진짜 그 이유로 났는가** — 통과했는데 통과할 이유가 없거나, 실패했는데 다른 이유로
   실패하는 경우가 있다. 실측 중 거짓 green 이 나오면 게이트를 먼저 고친다.
3. **추출·전처리가 대상을 삼키지 않는가** — 소스를 문자열로 다루는 계약은 전처리(주석 제거,
   본문 추출, 정규식 범위)가 검사 대상을 지우지 않는지 확인한다. 하한 단언(`toContain` 으로
   앵커 확인)을 함께 둬 추출이 깨지면 vacuous 통과가 아니라 red 가 되게 한다.
4. **범위가 소비자 전체인가** — 파일 하나가 아니라 같은 계약을 읽는 대상 전체를 센다.
5. **픽스처가 서버 계약과 같은가** — 목·픽스처가 실제 응답 모양과 다르면 그 스펙은 결함을
   재현할 수 없다.

이 절차의 결과는 커밋 메시지에 남긴다. `red 실측` 이라고만 적지 말고 **무엇을 주입해 어떤
메시지로 red 가 났는지** 적는다.

## 커버리지 100%와 전체 조회 입력의 누락

업무함 관리창은 `/api/v1/admin/system/departments/tree`로 부서 선택지를 읽는다. 이 API가 전달한 `Pageable.unpaged()`를 Repository가 일반 페이지처럼 취급해 `getOffset()`을 호출하면 `UnsupportedOperationException`으로 HTTP 500이 발생한다. SQL 실행 전의 입력 계약 오류이므로 스키마 검증으로는 검출되지 않는다.

2026-09-11 [PR #614의 CI 실행](https://github.com/lkindo/egov-enterprise/actions/runs/34588047616)에서 `DeptManageRepositoryImpl`의 PIT 보고서는 라인 15/15, mutation 2/2였다. 기존 테스트는 일반 `PageRequest`만 전달했고, 생성된 mutation은 검색 조건 뒤집기와 null 반환뿐이었다. 따라서 **라인·분기·mutation 점수는 실행한 입력 조합의 완전성을 증명하지 않는다.** CI와 하네스가 실제 실행돼도 검증 대상 동작이 빠지면 오류가 남는다.

재발 확인은 [Repository 회귀 테스트](../../business-core/src/test/java/nuri/business/domain/user/repository/DeptManageRepositoryPagingTest.java)의 전체 조회·검색·빈 결과·두 번째 페이지 조회를 기준으로 한다. 결함 구현에서 전체 조회 세 사례가 `UnsupportedOperationException`으로 실패하고, 전체 조회와 페이지 조회를 구분한 구현에서 네 사례가 통과하는 red/green을 확인했다. 서비스가 mock인 [Controller 테스트](../../api-server/src/test/java/nuri/api/controller/system/DeptApiControllerTest.java)는 `unpaged` 전달과 envelope까지만 확인하므로, [부서 업무 여정](../../frontend/e2e/journeys/department-work.spec.ts)에서 실제 관리창의 부서 조회와 선택·저장 동선을 함께 검사한다. E2E의 통과 여부는 해당 실행 결과로 별도 판정한다.

```bash
# 서버 없이 실제 Repository 쿼리와 입력 계약 확인(H2)
./gradlew :business-core:test --tests '*DeptManageRepositoryPagingTest'

# 격리 E2E 서버·DB·테스트 계정 준비 후 실제 API와 UI 동선 확인
node scripts/run-isolated-e2e.mjs -- e2e/journeys/department-work.spec.ts --project=full-suite
```

두 검증은 기존 `business-core:test`와 도메인 E2E 실행 경로에 포함한다. [CI](../../.github/workflows/ci.yml)의 `build ... check`와 E2E shard가 이를 소비하므로 같은 목적의 workflow를 추가할 필요가 없다. [PageableConstructionLinterTest](../../api-server/src/test/java/nuri/api/harness/PageableConstructionLinterTest.java)는 DTO 페이징 변환과 `@Valid`를 검사하는 정적 하네스이며, `unpaged`의 런타임 동작까지 보장한다고 해석하지 않는다. 기능 완료 판정은 [검증 범위 체크리스트](../03-guides/testing-guide.md#기능-완료를-판정하는-검증-범위)를 따른다.

## 내보내기 행 상한은 조회 비용을 막지 않는다

설문 통계 엑셀 내보내기는 [컨트롤러](../../api-server/src/main/java/nuri/api/controller/foundation/controller/system/service/survey/SurveySubmissionApiController.java)가 `getStats()` 로 통계 목록을 다 만든 뒤 [XlsxExport](../../api-server/src/main/java/nuri/api/support/XlsxExport.java)의 행 상한(`MAX_EXPORT_ROWS`)을 검사한다. 상한은 엑셀 생성을 막을 뿐 앞선 조회와 목록 생성의 메모리는 제한하지 않는다. 통계 행은 응답 한 건이 아니라 문항·선택지별 집계라 행 수는 설문 구성이 정한다. 대표 규모의 조회량·최대 메모리는 측정하지 않았고 실제 OOM 도 재현하지 않았다(2026-10-21 평가 재검토의 코드 대조, 2026-11-23 재대조). 상한을 통과했다는 사실을 메모리 안전의 증거로 쓰지 않는다.

## 현재 비결정적·외부 의존 검증

| 경로 | 저장소 실행 계약 | 성공 판정 | 남는 사각지대 |
|---|---|---|---|
| OWASP Dependency-Check | [dependency-check.yml](../../.github/workflows/dependency-check.yml), 주간·수동 advisory | 애플리케이션 모듈 XML 리포트가 모두 생성되고 판정 대상이 실제 runtime dependency를 포함 | NVD API·네트워크에 의존하며 취약점 결과 자체는 required merge gate가 아니다 |
| k6 | [load-test.yml](../../.github/workflows/load-test.yml), 주간·수동 | 선택한 단일 시나리오가 threshold를 통과하고 JSON·HTML·백엔드 로그가 생성 | 대상 환경·계정이 필요하고 데이터 쓰기 시나리오가 있다. PR required check가 아니다 |
| ZAP | [zap-scan.yml](../../.github/workflows/zap-scan.yml), 주간·수동 | 화면 baseline(로그인 전)과, OpenAPI 로 문서화된 API 를 개발 시드 관리자로 로그인해 스캔한 결과. 스캔 앞 토큰 확인·스캔 뒤 세션 확인이 실패하면 잡이 실패한다 | 화면 스캔은 로그인 뒤 화면을 보지 않는다. 능동 스캔은 40분에서 끊기고, 버리는 격리 DB 라 운영 데이터 분포의 경로는 보지 않는다. 스캔 스택은 요청 제한 한도를 올리고 로그인·현재 비밀번호 실패 잠금을 끈다(`LOGIN_MAX_FAILURES` 0, 2026-11-25) — 요청 제한·실패 잠금 자체는 스캔이 보지 않고 각자의 시험이 본다 |
| Lighthouse | [lighthouse.yml](../../.github/workflows/lighthouse.yml), 주간·수동 | `/login`을 production build로 측정하고 JSON report가 생성 | performance는 CI 러너 편차 때문에 warn이고, 실제 사용자·지역 RUM을 대신하지 않는다 |
| 외부 자격 회전 | 저장소 밖 provider·서버에서 수행 | 새 자격의 동작, 구 자격의 폐기, dangling credential 부재를 secure channel에서 확인 | 저장소 diff나 secret scan만으로 외부 폐기를 증명할 수 없다 |
| 레거시 암호 데이터 census | 권한 있는 운영 DB read-only 조회 | 레거시 password hash와 이전 ARIA key 암호문의 잔존 건수·전환 결과를 값 노출 없이 집계 | 코드의 호환 adapter와 단위 테스트만으로 실제 데이터 0건을 증명할 수 없다 |
| 운영 백업·복구·DR | 운영 환경의 승인된 복구 훈련 | 백업 산출물로 격리 환경 복구 후 무결성·RTO/RPO 증거를 남김 | repository CI와 로컬 compose는 운영 백업의 존재·복원 가능성을 증명하지 않는다 |

외부 입력이 없어 실행하지 못하면 [.agent/memory/known-gaps.md](../../.agent/memory/known-gaps.md)에
`blocked-external`로 유지한다. 설정 파일이 존재한다는 이유로 상태를 닫지 않는다.

### P1 항목의 검증 범위

2026-12-19에 [활성 Gap](../../.agent/memory/known-gaps.md)의 세 항목을 대조했다. 아래 검사를 통과해도 오른쪽 증거가 확보되기 전까지는 해당 항목을 유지한다.

| 항목 | 확인한 범위 | 남은 증거 |
|---|---|---|
| GAP-DEP-001 | [제출 계약](../../scripts/dependency-submission-contract.test.mjs)과 [같은 저장소 PR의 정상 경로](https://github.com/lkindo/egov-enterprise/actions/runs/50440551673/job/155635766935)를 확인했다. [비교 응답 재현과 격리 시험](#두-스냅샷이-모두-없을-때)에서 누락 경고와 신규 런타임 High 차단을 확인했다. | 같은 저장소와 승인된 공개 포크의 실제 PR에서 신규 High 차단, 포크에서 스냅샷 누락 시 게시와 검사 동작을 확인한다. 경고가 없는 응답도 양쪽 제출 기록과 대조한다. |
| GAP-MIG-001 | [이관 실행기 시험](../../migration-tool/src/test/java/nuri/migration/MigrationWorkflowRunnerTest.java)과 [원천별 계약](../../migration-tool/src/test/java/nuri/migration/adapter/SourceAdapterCapabilityContractTest.java)에서 미검증 원천의 공개 COMMIT 차단과 수동 확인 조건을 확인했다. [격리 통합 시험](migration-recovery-runbook.md#배포용-jar과-원천-조회-범위)에서는 배포용 JAR과 원천 조회 범위, 복구·대사를 확인했다. | [이관 복구 절차](migration-recovery-runbook.md)에 따라 도입 원천과 드라이버 조합별로 실제 대사·복구와 전환 가능성을 확인한다. 합성 데이터 시험만으로 지원 등급을 올리지 않는다. |
| GAP-SEC-004 | [edge 설정 계약](../../scripts/edge-trust-boundary-contract.test.mjs), [클라이언트 주소 해석](../../foundation/src/test/java/nuri/foundation/security/net/ClientIpResolverTest.java), [요청 제한](../../business-core/src/test/java/nuri/business/security/filter/RateLimitFilterTest.java)의 정상·거부 동작과 [격리 TLS 프록시를 거친 IPv4·IPv6별 로그인 제한](readiness-followups.md#tls-종료와-ipv4ipv6-로그인-제한)을 확인했다. | [신뢰 경계](../02-architecture/decisions/ADR-0019-client-ip-trust-boundary.md)를 실제 LB·TLS·방화벽·IPv6 구성과 대조하고, 내부 경로를 포함해 클라이언트 주소와 로그인 제한이 일치하는지 운영 담당자가 확인한다. |

#### 두 스냅샷이 모두 없을 때

`head`가 없다는 경고 하나로 `base`의 스냅샷 유무를 판단할 수 없다. 제출 대기 시간이 지나면 두 SHA의 [생성 잡](../../.github/workflows/dependency-submission.yml)과 PR의 [게시 잡](../../.github/workflows/dependency-submission-publish.yml)을 함께 확인한다. PR의 제출을 복구한 뒤 같은 커밋 쌍을 다시 비교한다. 기준 브랜치도 누락됐다면 [PR 증분 검사 절차](../03-guides/cicd-pipeline.md#스냅샷이-없을-때-무엇을-해야-하는가)를 따른다.

2026-12-19 원본 저장소에서 [PR #1440](https://github.com/lkindo/egov-enterprise/pull/1440)의 세 커밋(`ec987c9ef`, `0a89fb688`, `0cedfa091`)을 각각 기준으로 삼아 `0637d2dd3`과 비교하니 매번 스냅샷 수가 0 대 1이었다. 이 세 커밋끼리 이력 순으로 비교한 세 조합에서는 모두 `head` 누락 경고만 받았다. [준비 검사](../../scripts/dependency-snapshot-readiness.mjs)에 이 응답 헤더를 넣어 대기 시간을 0초로 설정하니 세 조합 모두 거부됐다. 대조군 `ca4b0e60d`와 `0637d2dd3` 사이에는 경고가 없어 통과했다. 제출 상태는 바뀔 수 있고, 경고가 없으면 이 검사는 개수를 별도로 확인하지 않는다.

[CI에 고정된 액션](../../.github/workflows/ci.yml)의 [v5.0.1 실행 파일](https://github.com/actions/dependency-review-action/tree/bbc44d14a204704ccc493733616cd1e93a0321ec/dist)을 Node 24 격리 환경에서 같은 검사 설정으로 실행했다. 로컬 비교 API의 합성 응답에서 런타임 High·Critical 추가는 각각 위험 의존성 오류로 종료됐다. 런타임 Moderate 추가, 개발용 High 추가, 런타임 High 제거, 알려진 위험이 없는 런타임 추가는 통과했다. 실제 PR의 패키지 인식과 공개 포크의 권한·제출 경로는 별도 확인 대상이다.

## 워크플로 점검 절차

### 1. 정의와 트리거 확인

```powershell
Get-ChildItem .github/workflows/*.yml
rg -n "^(on:|  schedule:|  workflow_dispatch:|  pull_request:|  push:)" .github/workflows
```

YAML 구문, event filter, job-level `if`, 필요한 secret·permission을 함께 본다. 외부 상태는 현재 GitHub에서
다시 조회한다.

```bash
gh run list --workflow load-test.yml --limit 20 \
  --json databaseId,event,status,conclusion,createdAt,headSha
```

실행 0회, 최근 연속 실패, 장기 미실행은 `verified`가 아니라 `not-run` 또는 `needs-revalidation`이다.

### 2. 실패 진단과 산출물 확인

- compose 기반 잡은 `docker compose ps -a`, 서비스 로그, container `.State`를 남긴다.
- 스캐너는 exit code만 보지 않고 report 파일 수와 검사한 모듈·대상을 확인한다.
- `continue-on-error`는 결과 신호를 삼킬 수 있으므로 step·job·workflow 세 수준의 결론을 각각 확인한다.
- `if: always()`인 업로드나 정리 단계가 본 실행 실패를 가리지 않는지 확인한다.

### 3. 빌드와 런타임 분리

컨테이너 변경은 다음을 별개의 증거로 취급한다.

```bash
docker compose build api frontend
docker compose up -d --wait db api frontend
docker compose ps -a
```

이미지 빌드만 성공했으면 `build-verified`, health와 대표 요청까지 성공했으면 `runtime-verified`라고 기록한다.
기동 실패 시 자동 정리 전에 로그와 상태를 수집한다.

### 4. 강제력 확인

저장소 required check 명세는 [.github/required-checks.json](../../.github/required-checks.json)이 정본이다.

```bash
npm run verify:ops
```

로컬 pre-push와 수동·주간 advisory 잡은 빠른 피드백 또는 관측 계층이지 병합 권위가 아니다.
required CI가 실제 GitHub ruleset과 일치하는지 확인한 뒤에만 “병합을 차단한다”고 표현한다.

## 신규·수정 게이트 체크리스트

1. 무엇을 검출하고 무엇을 의도적으로 제외하는지 적는다.
2. 로컬 또는 CI 실행 경로에 실제로 연결한다.
3. 정상 입력이 green인지 확인한다.
4. 대표 위반을 주입해 red가 되는지 확인하고 즉시 원복한다.
5. 스캔 대상 0건이나 report 0건인 vacuous green을 실패로 만든다.
6. required인지 advisory인지 문서와 workflow 이름에 같은 의미로 표시한다.
7. 외부 상태·일회성 실행 횟수는 본문 상수로 고정하지 않고 조회 명령과 확인일을 결과 기록에 남긴다.

관련 절차: [부하 테스트 가이드](load-test-guide.md), [의존성 취약점 판정](dependabot-alert-census.md),
[암호화 키 로테이션](crypto-key-rotation.md), [AGENTS Evidence guardrails](../../AGENTS.md#evidence-guardrails).
