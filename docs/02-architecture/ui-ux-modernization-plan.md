# UI/UX 현대화 단계와 검증 기준

프레임워크 도입자와 실제 사용자가 핵심 과업을 안전하고 빠르게 마치는지 검증한다. 이 계획은 단계별 진입·중단 조건과 릴리스에 필요한 증거를 정한다. [제품 브리프](../01-product/ui-ux-modernization-brief.md)는 연구 설계와 성공 기준 초안을, [기준선 프로토콜](../04-operations/ui-ux-baseline-protocol.md)은 측정 절차를 관리한다.

**현재 결정** — 공통 기반의 참조 정보구조(IA)는 승인됐다. 제품·연구 범위(G0)와 기관 채택 시 검증(G1)은 미통과다. 업무 화면 W1~W5 이행과 자동 검사만으로는 사용자 검증이나 전면 개선 완료를 선언할 수 없다.

2026-08 검토 당시 진단, 구현 수치, 단계별 파일 목록과 명령은 [정리 전 원문](https://github.com/lkindo/egov-enterprise/blob/0bea549bf74523b196d8be39e01c81d5d7345aef/docs/02-architecture/ui-ux-modernization-plan.md)에 남아 있다. 기존 참조를 위해 검증과 ERP 업무 화면 절 번호는 유지한다.

## 1. 결정과 적용 범위

- **정보구조** — [ADR-0007](decisions/ADR-0007-reference-default-ia-approval.md)은 실사용자 연구 없이 참조 IA를 채택한 위험을 기록한다. [메뉴 구조](decisions/ADR-0017-task-oriented-menu-navigation.md)와 [경로별 처분 원장](../../config/ui-navigation-disposition-proposal.json)을 대조한다. 경로의 명칭·그룹·순서·노출과 처분은 소유자가 PR 단위로 검토한다. 승인되지 않은 처분은 메뉴나 생성기에 반영하지 않는다.
- **주소창 검색** — [ADR-0009](decisions/ADR-0009-controlled-url-search-state.md)와 [승인 원장](../../config/ui-url-state-approval.json)의 화면·키 조합만 허용한다. 미등록 쿼리 전파를 막고 같은 화면에서는 `replace`를 사용하며 검색어를 로그·분석에 복제하지 않는다. 자격증명·인증 토큰·고유식별정보·고위험 개인정보·업무 본문의 전용 URL 상태와 일반 검색창 입력 유도를 금지한다. 키 검사로 자유 입력값까지 차단할 수 없어 예상 밖 붙여넣기는 잔여 위험으로 남는다. 새 화면·키는 승인과 회귀 검증이 필요하며 [PD-UX-002](../04-operations/pending-decisions.md)의 다른 세 부류는 미결이다.
- **기능 범위** — [라우트 원장](../../config/ui-route-capabilities.json)에서 경로·역할·지원 동작·데이터 원천을 확인한다. 실동작, 부분 지원, 데모, 미지원, 미검증을 구분한다. [ADR-0049](decisions/ADR-0049-retire-workflow-demo-screens.md)로 퇴역한 워크플로우·결재 양식 목업은 이행 대상에서 제외한다. 실제 결재와 템플릿 원장은 유지한다.
- **화면 기준** — [프런트엔드 헌법](../../.agent/knowledge/frontend-ux-constitution/artifacts/constitution.md)과 [ADR-0003](decisions/ADR-0003-frontend-ux-modernization-principles.md)을 따른다. [브랜드](../../frontend/src/lib/theme/brand-theme.ts)는 기본 `premium`과 `krds-aligned`를 지원한다. 색상 모드와 [밀도](../../frontend/src/lib/theme/density.ts)는 독립적으로 선택한다. `krds-standard`는 미구현이며 정부 식별 요소는 기관 자격과 승인이 필요하다. 표준 적용 범위와 예외는 [KRDS 매핑](krds-profile-mapping.md)에서 확인한다.

## 2. 측정 상태와 재개 조건

[ADR-0005](decisions/ADR-0005-ui-quality-durable-evidence.md)에 따라 과거 자동 검사와 현재 사용성 증거를 구분한다. 상세 실행 이력과 미결 입력은 [기준선 프로토콜 §13](../04-operations/ui-ux-baseline-protocol.md#13-현재-상태와-bounded-blockers)과 [사용자 마감 런북](../04-operations/ui-ux-modernization-user-action-runbook.md)에서 확인한다.

- **r12 자동 검사** — PR #434의 병합 전 required CI `32502622801`, 병합 후 Java CI `32504902346`과 의존성 그래프 `32504902338`이 통과했다. 보존 대상은 자동 검사 요약이다. 원시 JSON은 저장소에 복제하지 않는다. 이후 8개 화면 모두 바뀌었고 실행 당시 프로토콜 해시와 수동 접근성 평가 48건이 없어 [시나리오 원장](../../config/ui-quality-scenarios.json)은 `unmeasured`를 유지한다.
- **r13 evidence readiness** — 2026-08-22 사용자 결정으로 런타임 실행을 보류했다. UA-05는 `DEFERRED`, UA-06~10은 `LOCKED`다. r12는 영구히 `measured` 자격이 없다. 지정 평가자와 승인된 Windows 접근성 기록 환경을 확보한 뒤 실행 커밋의 소스·프로토콜·도구가 일치하는 깨끗한 환경에서 새 실행 ID로 측정한다. 실행별 임시 저장, 자동 결과 282건과 최종 봉인, 종료 시 입력 대조, 복구 가능한 교체와 통합 요약 v2 검증을 유지한다. 해시를 소급하거나 수동 평가를 자동으로 채우지 않는다. 현재 통합 요약이 8개 시나리오와 정확히 일치하는지 깨끗한 체크아웃에서 확인한 뒤에만 `measured`를 판정한다.

## 3. 단계별 결정

| 단계 | 통과에 필요한 증거 | 미충족 시 처리 |
|---|---|---|
| G0 제품·조사 범위 | [제품 브리프 §6](../01-product/ui-ux-modernization-brief.md)의 소유자, 사용자·과업, 시작 구성, 브랜드·표준, 연구 승인 | 신규 테마·시각 개편·목표 IA 구현 보류. 조사와 현황 점검, IA·브랜드·권한 의미를 보존하는 명백한 보안·접근성·기능 표시 결함의 최소 수정만 진행하며 G2 진척에서 제외 |
| D0 조사 → G1 | 공통 기반은 참조 IA와 경로별 승인. 기관은 실사용자·실메뉴·실권한으로 목표 IA, 민감 상태, 기능·성과 기준선 재검증 | 미승인 처분 소비와 기관별 대규모 경로 이행 보류 |
| D1 IA·콘텐츠 → D2 디자인 기반 → G2 | 명칭·상태·오류 문구의 소유자 검토, 두 브랜드 × 밝은·어두운 모드의 컴포넌트·접근성·CSS 예산과 복구 증거 | 운영 파일럿 보류 |
| D3 파일럿 → G3 | 성격이 다른 파일럿 최소 3개에서 사용자 성과·기능·접근성·모바일·성능 유지 | 공통 템플릿 확정과 대규모 이행 보류 |
| D4 여정별 이행 | 역할을 넘나드는 과업 완결, 변경된 동작과 복구 범위, 해당 커밋의 required CI 통과 | 다음 이행 보류 |
| D5 생성기·재사용 산출물 → D6 출시 감사 | KRDS 적용 범위, 접근성, 성능, 시작 구성별 생성물, 운영 인계와 복구 증거 | 증거가 있는 범위만 완료로 표시 |

## 4. 실행 순서와 책임

1. **제품·UX와 도메인 소유자**가 [정보구조](../01-product/information-architecture.md)와 경로 원장을 대조한다. 일반 사용자 화면, 리다이렉트, 동적 진입점까지 포함한다. 누락·미확인은 담당자와 검토일을 둔 예외로만 허용한다. 파일을 제거할 때는 [안전 삭제 가이드](../04-operations/project-safe-deletion-analysis.md)에 따라 런타임·공개 계약·생성물·테스트 사용 여부와 빌드를 확인한다.
2. **디자인 시스템·접근성 담당자**가 [컴포넌트 경계](frontend-design-system.md)와 [디자인 토큰](../03-guides/design-tokens.md)을 점검한다. 공용 요소가 업무 기능에 의존하지 않게 한다. 한국어 우선 문구, 입력 레이블, 상태 설명과 실제 가능한 동작을 확인한다. 승인 없는 시각 기준선 변경, 누락 토큰, 초기 테마 깜박임과 CSP 오류를 해소한다.
3. **파일럿 담당자**는 단순 조회·목록, 역할 간 전달, 복잡한 편집을 먼저 검증한다. 조회에서는 필터·쪽 이동·권한·부분 실패를, 설문이나 FAQ에서는 작성부터 다른 역할의 이용·결과 확인까지를, 편집에서는 드래그 대안·자동 저장·복원·초점을 본다. 이후 복합 허브의 역할별 필드, 대량 데이터, 선택 상태, 목록·상세 무효화를 함께 검증한다.
4. **여정별 책임자**는 실제 소비 화면 3개 이상에서 반복되는 계약만 공통화한다. 한 번에 경로 3~5개 또는 완결 과업 하나를 묶고 복구 경계가 다르면 URL·IA와 시각 변경을 분리한다. 빈도·실패 비용·접근성 위험과 준비 상황을 근거로 순서를 정한다.
5. **생성기·품질 담당자**는 화면 생성 시 도메인·경로·화면 유형·API 작업·인가 분류·기능 소유를 명시한다. 기본 미리보기에서 덮어쓰기, 경로 이탈, 중복 경로와 쿼리 충돌을 거부한다. 프록시 허용 목록이나 실행 가능한 메뉴 SQL·Flyway 변경을 자동 생성하지 않는다. 메뉴 의도는 검토용으로만 제시하고 권한 예외와 DB 변경은 별도 승인받는다.
6. **릴리스 담당자**는 [재사용 가이드](../03-guides/reusable-base-guide.md)에 따라 정확한 릴리스 태그에서 [시작 구성](../../config/modules/presets.json)별 격리 산출물을 생성한다. 유지할 기능과 제거된 경로의 잔여 참조를 대조하고 설치, 타입·E2E 타입, lint, 테스트, 빌드, 번들, 기동을 확인한다. 독립 도입자 3명 이상의 첫 생성 과업을 기록한다.

### 필수 여정

- J1 인증·세션: 로그인 → 목적지 복귀 → 만료 경고 → 연장/재로그인.
- J2 사용자·권한: 사용자 등록 → 권한 배정 → 대상 사용자 메뉴/거부 확인.
- J3 설문: 생성·문항 → 게시 → 사용자 UI 응답 → 중복 방지 → 통계.
- J4 콘텐츠: 게시판 생성 → 글 작성·초안 복원·첨부 → 열람·댓글·추천.
- J5 도움말: FAQ 등록 → 일반 사용자 검색·열람.
- J6 프로모션: 배너/팝업 생성 → 포털 노출 → 닫기/다시 보지 않기.
- J7 업무: 부서 업무 등록 → 상세 → 수정·삭제 → 보고·결재.

일반 사용자 경로도 빠짐없이 분류하고 매 이행에 역할 간 과업을 최소 하나 포함한다. API는 시험 준비와 정리에만 쓴다. 과업을 화면에서 수행하고 제출 요청, 사용자 피드백, 저장 결과, 중복 방지와 권한 거부를 확인한다. 핵심 동작이나 피드백이 사라지면 해당 시험이 실패해야 한다.

## 8. 파일럿과 웨이브의 공통 증거 패키지

각 변경 세트는 다음 artifact를 남긴다. 원시 개인정보·토큰·쿠키·세션 로그는 포함하지 않는다.

| Artifact | 필수 내용 |
|---|---|
| Scope manifest | route, role, journey, profile, states, files, intentional behavior changes |
| Before/after evidence | task metrics, critical screenshots/regions, actual DOM/a11y result, route bundle |
| Parity checklist | field/action/permission/autosave/mobile/keyboard/current E2E 계약 |
| Gate evidence | local commands, current SHA, required CI contexts, non-empty population |
| Red proof | temp fixture 판정 red + runner/binding 제거 red, expected message |
| Waiver | id, criterion, scope, reason, owner, evidence, reviewBy |
| Rollback | trigger, exact files/flag/artifact, data compatibility, owner |

### 표준 화면 상태 checklist

- 정상, 최초 loading, background refresh.
- first-use empty, filtered-zero.
- long content, maximum realistic rows/columns.
- inline validation, server validation, conflict, rate-limit.
- 401/403/404/5xx, offline/timeout, partial failure.
- dialog/sheet/menu/tab open·disabled·error.
- mutation pending/success/failure, double submit prevention.
- dirty/autosave/restore/session expiry.
- light/dark and supported brand profiles.
- 320px/relevant breakpoint boundaries/zoom.
- keyboard, screen reader, pointer/touch, reduced motion/forced colors.

최초 빈 상태와 필터 결과 없음, 오류와 0건, 백그라운드 갱신 실패와 최초 실패를 구분한다. 재시도·재로그인으로 입력이나 표시 중인 데이터를 잃지 않아야 한다. 도메인에 실패를 주입하고 다른 영역의 상태와 쿼리가 유지되는지, 재시도가 실제로 복구하는지 본다.

## 9. 성과와 성능

사용자 성과와 중단 기준은 [제품 브리프 §11·12](../01-product/ui-ux-modernization-brief.md)의 동일 과업·환경 비교를 따른다. 응급 수정 이후의 측정을 수정 전 자료로 소급하지 않는다. 탐색 성공률, 첫 제출 성공·오류 회복, 도입자의 첫 화면 완성 시간, 관련 문의·재시도를 역할별로 비교한다. 비교할 기준선이 없으면 개선율을 약속하지 않는다. 첫 클릭·트리 탐색 성공률 각각 80% 이상과 p75 LCP 2.5초 이하·INP 200ms 이하·CLS 0.1 이하는 초기 참고값이다. 제품 소유자가 표본·기기·인프라와 위험을 확인한 뒤 목표를 확정한다.

- route별 initial client JS와 changed chunk delta.
- 실제 LCP element/resource bytes, CLS, INP 또는 controlled interaction latency proxy.
- cold/warm cache를 분리한 반복 측정의 중앙값과 분산.
- loading 노출 시간, duplicate request count, retry recovery.
- profile artifact별 CSS/JS budget.
- 가능한 운영 환경에서 privacy-approved p75 field Web Vitals. 없으면 lab 결과임을 명시한다.

도메인별 쿼리 키·무효화 범위와 서버·클라이언트의 데이터 소유를 검증한다. 같은 대표 화면에서 초기 표시, 중복 요청, 탐색과 갱신 동작을 비교해 서버 렌더링·사전 로딩·클라이언트 조회를 선택한다. 코드 줄 수나 hydration 횟수에 일률적인 할당량을 두지 않는다.

## 10. 접근성 준수 모델

### 10.1 목표

- 공통 base: WCAG 2.2 A 및 AA 성공기준을 제품 목표로 한다.
- 공공 profile: KWCAG 2.2와 pinned KRDS의 적용 항목을 추가로 매핑한다.
- 전수 평가 전에는 `compliant` 대신 `target`, `aligned`, `evaluated subset`을 사용한다.
- 준수 주장은 날짜, 표준 version, 대상 URI/process, role/state/viewport, 제외와 예외, 평가 방법을 함께 기록한 경우에만 허용한다.

### 10.2 대비

- normal text 4.5:1, large text 3:1, 적용되는 non-text UI/focus 3:1 등 각 성공기준의 실제 분기를 따른다.
- token pair test는 저비용 preflight다. alpha, gradient, image, blur, opacity, actual font, hover/focus/disabled/selected, forced colors는 실제 rendered state로 평가한다.
- `color-contrast` 자동 규칙을 끈 green은 대비 준수 증거가 아니다.

### 10.3 자동·수동 증거 분리

| 계층 | 역할 | 하지 못하는 주장 |
|---|---|---|
| Static/token contracts | 누락·set drift·명백한 ratio 사전 차단 | 실제 component 조합과 전체 WCAG 준수 |
| Unit/component browser tests | role/name/keyboard/focus/state contract | complete process usability와 AT 발화 품질 |
| axe representative scan | 자동 검출 가능한 실제 DOM 위반 | 모든 상태·키보드 과업·의미 적절성 |
| Manual AT/reflow | 실제 interaction·announcement·zoom 검증 | 모든 사용자 집단의 사용성 |
| User evaluation | 과업 성공·이해·오류 확인 | 전체 표준 conformance 판정 |

각 이행에서 320, 360/375, 767/768, 1023/1024, 1279/1280 CSS px와 필요 시 1535/1536, 가로·세로 방향, 400% 확대 상당 조건을 본다. 긴 한국어·URL, 오류, 열린 메뉴와 가상 키보드에서도 예상 밖 수평 스크롤 없이 핵심 동작에 도달해야 한다. 모바일 메뉴의 포커스 복귀와 스크롤 잠금을 확인한다. 대표 상태의 axe 위반 0건, 핵심 과업 전부 키보드로 완료, NVDA·Chrome 수동 기록을 확인한다. 대비 검사 제외는 만료일 있는 예외로 관리한다.

## 12. 품질 게이트 설계표

다음 표는 단계별 요구사항이다. 실제 집행 경로는 [게이트 원장](../../config/governance/gates.json)과 [필수 검사](../../.github/required-checks.json)에서 대조한다. [프런트엔드 헌법 제14조](../../.agent/knowledge/frontend-ux-constitution/artifacts/constitution.md)에 따라 담당자, 정확한 모집단과 빈 결과 차단, 실행 경로와 CI 소비자, 결과물, 의도적 위반과 실행 연결 제거 시 실패, 예외·만료 조건을 확인한다.

| Gate | 단계 | 실행 경로 | 반드시 필요한 red/비공허성 | 비고 |
|---|---|---|---|---|
| Route capability truth | G1 hard | operational contracts + required consumer | route 누락/중복/unknown/demo leakage | [라우트 원장](../../config/ui-route-capabilities.json) exact census |
| KRDS mapping | G2 hard | docs/operational contract | 필수 item 누락, stale version, expired deviation | 준수 claim과 분리 |
| Theme set equality | G2 hard | Vitest + frontend-build | 한 token 삭제/추가, selector 미적용 | profile×mode |
| Token contrast preflight | G2 hard | Vitest | foreground=background fixture, pair 누락 | WCAG 충분조건 아님 |
| Component a11y | G2/wave hard | unit/browser | role/name/keyboard/focus 파손 | 열린 state 실재 선단언 |
| Error recovery | wave hard | static + Playwright | boundary 제거, injected throw, reset 실패 | 파일 수 gate 금지 |
| Query semantics | wave hard | domain unit/integration | param 누락, collision, over-broad invalidation | 중앙 문자열 0 아님 |
| Responsive/reflow | wave hard | Playwright critical set | 320 overflow, breakpoint 양쪽, focus obscured | shell만 검사 금지 |
| Representative axe | PR hard subset | Playwright | 0 scenario, state selector miss, contrast disabled | broad set은 scheduled/release |
| Manual accessibility | pilot/release sign-off | human evidence | issue 재검증 전 close 불가 | owner 지정 |
| VRT regions | pilot/wave | Linux CI | critical region 작은 회귀 | baseline 갱신 이유/artifact |
| Route JS budget | wave | build artifact | artifact 0, budget 초과 | Client LOC 대체 |
| Generator semantic | D5 hard | operational temp fixture | overwrite/path traversal/auth/menu auto-change | snapshot 단독 금지 |
| Profile artifact | D5/release hard | isolated output verifier | route/static ref leakage, build failure | install부터 smoke까지 |

required CI에 연결되지 않은 local hook은 빠른 feedback이지 병합 권위가 아니다. 현재 SHA의 required aggregate contexts가 최종 병합 증거다. 신규 E2E spec은 duration profile과 0-test/skip contract를 같은 변경에서 갱신한다.

## 15. 즉시 중단 조건

다음 중 하나라도 발생하면 해당 작업을 멈추고 원인·증거·선택지를 보고한다.

- frozen baseline 증가, coverage threshold 하향, exclusion/waiver 무기한 확대, `max-warnings` 상향.
- access classification과 사용자 승인 없이 proxy allowlist 변경.
- live route, dynamic import, public/reusable contract가 남은 파일 삭제.
- physical schema 조회와 별도 승인 없이 menu/Flyway/운영 DB 변경.
- component 이동 후 RSC/client boundary error, hydration warning, dynamic import/mock 파손.
- query mutation 후 list/detail 불일치 또는 unrelated domain refetch.
- profile retained route 삭제, removed route static link 잔존, install/build 미검증.
- theme token 누락, actual contrast failure, CSP error, baseline drift.
- breakpoint 변경으로 primary navigation/action이 keyboard 또는 pointer에서 접근 불가.
- top-task 성공·입력 보존·권한 의미가 baseline보다 악화.
- 같은 원인 가설로 세 번 연속 실패.

## 19. 완료 정의

다음이 모두 충족될 때만 “UI/UX 전면 개선 완료”라고 표현할 수 있다.

1. [라우트 원장](../../config/ui-route-capabilities.json)의 모든 route의 role/surface/capability/profile/journey 분류가 현재 구현과 일치한다.
2. 활성 UX brief/PRD와 top-task baseline/after 결과가 있고 핵심 과업이 악화되지 않았다.
3. 승인된 IA에서 중복·고아·모호한 항목이 0이거나 명시된 예외다.
4. 일반 사용자 route를 포함한 핵심 complete process가 UI-only journey로 검증된다.
5. live surface의 fake metric, 비동작 action, 미표시 demo가 0이다.
6. 각 profile이 pinned KRDS mapping과 동일 semantic/accessibility contract를 가진다.
7. 대표 route×role×state×theme×viewport 자동 검사와 수동 keyboard/AT/reflow 결과가 release sign-off를 충족한다.
8. error recovery가 파일 수가 아니라 실제 injected failure에서 증명된다.
9. query key/invalidation과 server/client ownership이 domain contract로 검증된다.
10. core/collaboration/demo와 릴리스 대상 시작 구성의 산출물이 격리 환경에서 install부터 production build/smoke까지 통과한다.
11. 성능은 Client LOC가 아니라 route artifact와 사용자/field 또는 controlled lab 결과로 budget을 충족한다.
12. required CI가 현재 SHA에서 green이며 미실행 검증과 waiver가 명시돼 있다.

이 조건 전에는 “기반 완료”, “파일럿 완료”, “N개 여정 이식 완료”처럼 증거 범위에 맞는 표현만 사용한다.

## 20. ERP 업무 화면 트랙

[업무 화면 문법 카탈로그](work-screen-grammar-catalog.md#7-이행-순서와-소비-계약)에 W1~W5 이행과 화면 규칙을 기록했다. 표는 [StandardDataTable](../../frontend/src/app/components/ui/standard-data-table.tsx) 내부에서 headless TanStack을 사용한다. 전체 결과 내보내기는 [백엔드 헌법 제6조](../../.agent/knowledge/backend-api-constitution/artifacts/constitution.md)와 [XlsxExport](../../api-server/src/main/java/nuri/api/support/XlsxExport.java)를 따른다.

### 남은 과제의 재개 조건

- **열 제어**는 실제 가로 스크롤·과밀 문제가 보고되면 표 내부에서 검토한다. 사용자 설정은 브라우저 저장소에만 두고 URL에 싣지 않는다.
- **조회 조건 저장**은 반복 입력이 확인되면 진행한다. 저장 위치와 공유 범위는 ADR-0009에 따른 개인정보 검토가 선행한다.
- **업무 단축키**는 신규·저장·조회 등 필요한 조합을 카탈로그에 정의한 뒤 [등록 장치](../../frontend/src/app/components/ui/global-shortcut-provider.tsx)에 연결한다. 브라우저 기본 동작을 가로채지 않는다.
- **공통코드 선택**은 [CodePicker](../../frontend/src/app/components/ui/code-picker.tsx) 적용 화면과 서버 검증을 함께 정한다.
- **쪽 이동**은 표 내장 방식과 [PagePagination](../../frontend/src/components/common/PagePagination.tsx)의 역할을 카탈로그에 구분해 기록한다. 후자는 [pagination.tsx](../../frontend/src/components/ui/pagination.tsx)를 직접 사용한다.

[ADR-0006](decisions/ADR-0006-css-only-responsive-table.md)의 단일 SSR DOM과 CSS 전환을 유지한다. ERP 전용 컴포넌트 트리, 두 번째 라이브러리, 스타일 내장 그리드를 추가하지 않는다. 브랜드에 업무 밀도를 강제하거나 기준선을 높이고 비워 실패를 숨기지 않는다.
