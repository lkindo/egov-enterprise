# 문서 인덱스 (Documentation Index)

이 파일은 `docs/` 전체의 **단일 진입점**이다. 현행 정본과 비정본 역사 자료를 분리해 표시하며, 저장소에 남아 있는 문서는 여기서 도달할 수 있어야 한다.

> **분류 규칙**([AGENTS.md](../AGENTS.md#documentation-and-memory)): `01-product/`(기획) · `02-architecture/`(설계) · `03-guides/`(개발 지침) · `04-operations/`(운영) · `archived/`(구버전 보관). 파일명은 **`kebab-case.md`**. 새 문서를 추가하면 **이 인덱스에도 한 줄 추가**한다.

---

## 🧭 어디부터 읽나

| 상황 | 문서 |
|---|---|
| 이 프레임워크로 **새 프로젝트를 시작**한다 | [getting-started.md](03-guides/getting-started.md) — 온보딩 런북 |
| 생성 프로젝트에 **Java·미배정 권한을 추가**하거나 **원본 결속을 해제**한다 | [generated-project-additions.md](03-guides/generated-project-additions.md) — 원본 인증·승인과 분리한 추가분 등록·검증, 승계 포기 기록과 일반 검증(ADR-0066) |
| **초기 요구사항 수집부터 단계별로 에이전트에게 작업을 지시**한다(`P0~P5`) | [design-to-deliverables-guide.md §7](03-guides/design-to-deliverables-guide.md#7-요구사항-입구intake통합-전환cutover최종-종료closeout-연결) — 요구사항 작업공간 CLI·3축 Fit-Gap·에이전트 지시 플레이북 |
| **에이전트로 작업**한다(작업 등급·승인·검증 절차) | [orchestration-protocol.md](03-guides/orchestration-protocol.md) — SOP |
| 이 저장소의 **코드를 처음 고친다**(무엇을 읽고 무엇을 돌리나) | [AGENTS.md 작업 시작 시 필수 읽기](../AGENTS.md#작업-시작-시-필수-읽기) → 자동 로드되는 [decisions.md](../.agent/memory/decisions.md)(`Do-Not-Break`)·[known-gaps.md](../.agent/memory/known-gaps.md) 확인 → 그 변경을 읽는 시험은 `node scripts/impact-tests.mjs --diff origin/main` → 범위별 검증은 [AGENTS.md 검증 표](../AGENTS.md#verification-by-change-scope)와 [.githooks/README.md](../.githooks/README.md)(무거운 검증은 [대기열](03-guides/orchestration-protocol.md#63-무거운-검증은-하나씩)이 하나씩 돌린다). 모듈 지도는 [project-context.md](../.agent/memory/project-context.md#모듈런타임-지도) |
| **테스트를 쓴다** | [testing-guide.md](03-guides/testing-guide.md) (SSOT) → [e2e-test-guide.md](03-guides/e2e-test-guide.md) |
| 이 저장소의 **유지보수를 넘겨받는다**(정기 작업·결정 권한) | [maintainer-handover.md](04-operations/maintainer-handover.md) — 정본 링크 지도 |
| **게이트가 red 인데 원인을 모른다** | [verification-blindspots.md](04-operations/verification-blindspots.md) · [.githooks/README.md](../.githooks/README.md) |
| **DB 객체를 설계**한다 | [db-standardization-manual.md](03-guides/db-standardization-manual.md) → [DB 헌법](../.agent/knowledge/db-standard-constitution/artifacts/constitution.md) |

> **규범의 SSOT 는 `docs/` 가 아니다.** 프로젝트 공통 규칙은 [AGENTS.md](../AGENTS.md), 코드 규범은 3대 헌법([백엔드](../.agent/knowledge/backend-api-constitution/artifacts/constitution.md) 18조 · [프론트엔드](../.agent/knowledge/frontend-ux-constitution/artifacts/constitution.md) 17조 · [DB](../.agent/knowledge/db-standard-constitution/artifacts/constitution.md) 10조)이 우선하며, `docs/` 는 이를 실무에 적용하는 가이드다.

> **에이전트 규칙 로드 경계**: 도구별 진입점과 글로벌 규칙의 로드 경계는 [AGENTS.md](../AGENTS.md#도구별-진입점)가 정본이다.

---

## 01-product — 기획

[01-product/README.md](01-product/README.md) — 현행 제품 정의의 상태와 이력 원본 위치.

[ui-ux-modernization-brief.md](01-product/ui-ux-modernization-brief.md) — 참조 구현·재사용 base의 adopter/end-user 분리 제품 brief와 사용자 연구 protocol(승인 전 Draft).

[information-architecture.md](01-product/information-architecture.md) — ADR-0007의 참조-기본 IA와 route disposition 경계. 개인정보성 업무 검색어의 현행 URL 정책은 ADR-0009가 규율한다. 별도의 비규범 `class-governed` 컨테이너에는 부류별 승인과 미해결 범위를 기록한다.

[01-product/user-manual/README.md](01-product/user-manual/README.md) — 사용자·관리자 상세 매뉴얼 허브 및 하위 색인(개별 업무 문서는 이 하위 색인에 등록하고 `npm run manual:build` / `npm run manual:capture`로 HTML·PDF를 생성한다).


## 02-architecture — 설계

DB 전환 승인: [ADR-0046](02-architecture/decisions/ADR-0046-empty-numeric-transition-and-log-duration-standard.md) — 빈 표 숫자 타입 전환·로그 밀리초 표준과 실제 적용 승인 경계.

승인 정책: [ADR-0045](02-architecture/decisions/ADR-0045-bookmark-cleanup-input-policy-and-memo-read-consistency.md) — 즐겨찾기 정리·입력 검증·메모 지시의 내용 기준.

화면 퇴역: [ADR-0049](02-architecture/decisions/ADR-0049-retire-workflow-demo-screens.md) — 워크플로우 목업 3개 화면 제거와 실제 결재·템플릿·기존 권한 배정 호환의 보존 경계.

| 문서 | 내용 |
|---|---|
| [backend-architecture.md](02-architecture/backend-architecture.md) | Backend Architecture Blueprint — 멀티모듈 구조·레이어 |
| [project-composer-design.md](02-architecture/project-composer-design.md) | 선택형 프로젝트 생성 설계 — 공통 구성·PostgreSQL·멀티/단일모듈 출력과 업무 선택·로컬 UI의 단계별 완료조건 |
| [multi-database-composer-design.md](02-architecture/multi-database-composer-design.md) | 생성기 다중 DB 설계 — PostgreSQL 단일 정본, 벤더 어댑터, 벤더별 실측과 없앨 수 없는 한계 |
| [frontend-architecture.md](02-architecture/frontend-architecture.md) | Frontend Architecture (Next.js App Router 기준) |
| [frontend-design-system.md](02-architecture/frontend-design-system.md) | Design System |
| [approval-workflow-ux.md](02-architecture/approval-workflow-ux.md) | 다단계·병렬 전원 결재의 UX 근거, 차수·회수·재상신·열람 규칙 |
| [krds-profile-mapping.md](02-architecture/krds-profile-mapping.md) | KRDS 공식 자산과 standard/aligned/premium 프로필의 채택·조정·보류 매핑(승인 전 Draft) |
| [ui-ux-modernization-plan.md](02-architecture/ui-ux-modernization-plan.md) | UI/UX 현대화 단계·검증 기준·ERP 업무 화면 과제 |
| [work-screen-grammar-catalog.md](02-architecture/work-screen-grammar-catalog.md) | 포털형→업무형 전환의 화면 문법 SSOT — 공통 규칙 G1~G15·archetype 8종·밀도 계약(globals.css 결속) |
| [url-state-approval-overlay-design.md](02-architecture/url-state-approval-overlay-design.md) | 비규범 `class-governed` URL-state 부류 컨테이너의 설계·운영 계약 — 4개 부류의 독립 승인 기록을 관리하며 `search-input`만 ADR-0009에 결속 |
| [authorization-simplification-design.md](02-architecture/authorization-simplification-design.md) | 인가 핵심 3개·감사 1개, 복수 그룹·명시 기능·API·전환 전 소스 및 OCI 조사 범위 |
| [domain-resilience.md](02-architecture/domain-resilience.md) | 도메인 보안 및 회복탄력성 |
| [testing-process-redesign.md](02-architecture/testing-process-redesign.md) | 테스트 책임·격리 설계와 이행 근거; 현재 명령·CI 설정은 테스트·E2E·CI 가이드 참조 |
| [jpa-performance-guardrail.md](02-architecture/jpa-performance-guardrail.md) | JPA N+1 쿼리 가드레일 |
| [zero-downtime-migration.md](02-architecture/zero-downtime-migration.md) | 무중단 배포 4단계 이행 및 DDL 린터 |
| [user-reference-key-policy.md](02-architecture/user-reference-key-policy.md) | 사용자 참조 키 규약 |
| [db-naming-exceptions.md](02-architecture/db-naming-exceptions.md) | DB 명명 표준 **예외 대장** |
| [legacy-migration-tool-design.md](02-architecture/legacy-migration-tool-design.md) | 다중 source→PostgreSQL 승인형 offline 이관 도구 설계·운영 경계 |
| [pitest-mutation-testing.md](02-architecture/pitest-mutation-testing.md) | PITest Mutation Testing 연동 설계(스코프별 전체 재계산) |
| [board-management-expansion-design.md](02-architecture/board-management-expansion-design.md) | 게시판 운영 관리 확장 설계(확정, 구현 완료) — 운영 화면·사용 안 함 게시판·예약·정렬·상단 고정·설정·메뉴 연결 판정, 배치별 계약·검증, 후속 설계 선행 조건(ADR-0040) |

### 02-architecture 참조 보존 tombstone

아래 문서는 적용된 Flyway의 immutable 주석이 특정 절을 참조하므로 최소 근거만 남긴다. 현행 판단에는 대체 정본을 사용한다.

| 문서 | 상태 | 대체 정본 |
|---|---|---|
| [db-standardization-assessment.md](02-architecture/db-standardization-assessment.md) | tombstone 유지 | 적용된 Flyway 주석의 immutable 참조; DB 헌법·예외 대장·live metadata로 대체 |
| [a-group-decision-recommendations.md](02-architecture/a-group-decision-recommendations.md) | tombstone 유지 | 적용된 `V2_32` 주석의 immutable 참조; [pending-decisions.md](04-operations/pending-decisions.md)로 대체 |

### 02-architecture/decisions — ADR

백엔드 전체·온라인·이관 커버리지 하한과 검증 범위는 [ADR-0068](02-architecture/decisions/ADR-0068-backend-coverage-thresholds.md)을 따른다.
부서 업무의 상태·마감일·댓글·마감 알림은 [ADR-0069](02-architecture/decisions/ADR-0069-department-task-status-deadline-and-comments.md)를 따른다.

일정 주관과 공유 범위는 [ADR-0090](02-architecture/decisions/ADR-0090-schedule-ownership.md)을, 일정의 시각·참석자·참석 응답·미리 알림은 [ADR-0070](02-architecture/decisions/ADR-0070-schedule-time-attendees-and-reminders.md)을, 반복 일정은 [ADR-0071](02-architecture/decisions/ADR-0071-recurring-schedules.md)을 따른다. 회의실·차량 예약은 [ADR-0072](02-architecture/decisions/ADR-0072-room-and-vehicle-reservations.md)를, 업무 보고의 받는 사람과 보고함은 [ADR-0073](02-architecture/decisions/ADR-0073-work-reports-with-recipients-and-report-box.md)을, 결재 입력 양식과 휴가 신청은 [ADR-0074](02-architecture/decisions/ADR-0074-approval-input-forms-and-leave-requests.md)를 따른다. 창구로 보내는 업무 요청은 [ADR-0078](02-architecture/decisions/ADR-0078-work-request-desks.md)을, 회의록은 [ADR-0087](02-architecture/decisions/ADR-0087-meeting-minutes.md)을, 부서 문서함은 [ADR-0088](02-architecture/decisions/ADR-0088-document-box.md)을 따른다.

ADR 목록·상태·작성 규약은 [decisions/README.md](02-architecture/decisions/README.md)가 정본이며, 저장소 전역 활성 운영 결정과 `Do-Not-Break` 체크리스트는 [공용 결정 인덱스](../.agent/memory/decisions.md)에 있다. 운영 결정 번호(DEC)는 규칙·경계에 새로 만들지 않고 번호가 필요한 사용자 승인에만 쓰며([AGENTS.md](../AGENTS.md#documentation-and-memory)), 아직 규범 문서로 옮기지 않은 결정의 원문은 [운영 결정 보관 원문](archived/operational-decisions-history.md)에 남아 있다.

권한을 바꾸는 사유와 종료일은 [ADR-0083](02-architecture/decisions/ADR-0083-authorization-change-reason-and-end-date.md)을, 권한과 개인정보 조회 기록의 정기 점검은 [ADR-0084](02-architecture/decisions/ADR-0084-periodic-access-review.md)를 따른다. 첨부 열람과 파일 관리자 권한은 [ADR-0067](02-architecture/decisions/ADR-0067-attachment-read-permissions.md)을 참고한다.

## 03-guides — 개발 지침

| 문서 | 내용 |
|---|---|
| [getting-started.md](03-guides/getting-started.md) | **온보딩 런북** — 새 프로젝트 시작 |
| [orchestration-protocol.md](03-guides/orchestration-protocol.md) | **SOP** — 작업 등급·위임·감사·증거 기반 검증 |
| [quality-evaluation-rubric.md](03-guides/quality-evaluation-rubric.md) | 소스 실측 품질 평가의 고정 채점표(분야·가중치·종합식·도메인 표)와 감점 전에 대조할 판정 목록(결함 아님·알려진 한계·하지 않기로 한 것·실측 사실), 보고 형식 |
| [harness-improvement-pilot.md](03-guides/harness-improvement-pilot.md) | 통합 검증 비용 비교와 시각 회귀 사례의 행동 평가 방법·한계 |
| [design-to-deliverables-guide.md](03-guides/design-to-deliverables-guide.md) | 설계 검토 예산·패턴 갤러리·토큰 키트·등록 점검기·감리·검수 입력 자료 초안 내보내기의 쓰임과 증거 경계, 공공 SW 규범 대응, 앞단 요구사항 작업공간(`P0~P5`)·에이전트 지시 플레이북 |
| [requirements-workspace-guide.md](03-guides/requirements-workspace-guide.md) | 요구사항 스튜디오(문서 → 요구사항 → 산출물 → 개발 작업)와 이전 화면의 AI 판독·검수·복구 경계(ADR-0050~0053·0055·0056·0058) |
| [governance-review-lifecycle.md](03-guides/governance-review-lifecycle.md) | 실제 시계 검토 보고, 기관 도입 preflight, 프로필 원장·메모리 투영과 무결성, 독립 이관 검증 |
| [testing-guide.md](03-guides/testing-guide.md) | **테스트 SSOT** — 단위/통합/E2E 전략 |
| [e2e-test-guide.md](03-guides/e2e-test-guide.md) | E2E 운영 Runbook |
| [non-e2e-verification-guide.md](03-guides/non-e2e-verification-guide.md) | E2E 범위 밖 기능의 정밀 검증 |
| [cicd-pipeline.md](03-guides/cicd-pipeline.md) | CI/CD 파이프라인 |
| [api-documentation-guide.md](03-guides/api-documentation-guide.md) | API 설계·문서화 (OpenAPI) |
| [db-standardization-manual.md](03-guides/db-standardization-manual.md) | DB 표준화·거버넌스 매뉴얼 |
| [legacy-non-data-migration-guide.md](03-guides/legacy-non-data-migration-guide.md) | 레거시 이관의 권한·메뉴·첨부·시퀀스·공통코드·암호 컬럼 등 비데이터 객체 처리 절차 |
| [migration-workspace-guide.md](03-guides/migration-workspace-guide.md) | 로컬 이관 작업공간 실행기 시작(실행 비밀 주소), 연결·소스·검토·실행 순서, 결과 불명 작업 확인, AI 설정·전송 기록과 현재 한계(ADR-0041) |
| [identity-model-guide.md](03-guides/identity-model-guide.md) | 정체성 모델 사용 규약 |
| [security-hardening-playbook.md](03-guides/security-hardening-playbook.md) | 보안 강화·인증 플레이북 |
| [cross-cutting-conventions.md](03-guides/cross-cutting-conventions.md) | 횡단관심사 관례 |
| [design-tokens.md](03-guides/design-tokens.md) | 디자인 토큰 & 브랜딩 규약 (+ 색 하드코딩 게이트) |
| [frontend-content-style.md](03-guides/frontend-content-style.md) | 한국어 우선 UI 문구·오류·복구·도메인 용어 계약 |
| [frontend-form-validation-loop.md](03-guides/frontend-form-validation-loop.md) | 입력·수정 화면의 제약 보존, 오류 위치 이동, 서버 field error, 중복 제출 잠금과 exact census 운영 루프 |
| [ui-ux-task-flow-optimization.md](03-guides/ui-ux-task-flow-optimization.md) | 로그인·공통 셸·편집 이동 보호·지식 탐색·게시판 부분 성공·설문 결과 선택, 관리 콘솔의 메뉴 관리·화면 관리·권한 작업대의 현재 구현과 검증 경계 |
| [content-operations-guide.md](03-guides/content-operations-guide.md) | 운영자·도입 담당자용 콘텐츠 운영 안내 — 콘텐츠 종류별 관리 화면과 메뉴 위치, 콘텐츠 페이지 작성·게시·게시 중지·보관·삭제, 작성자·게시자 분담, 개인정보 오게시 사고 대응(파기), 첨부 규칙, 게시판 공개 절차·설정 변경 영향·지정 게시판·정정 절차(ADR-0039·ADR-0042·ADR-0040·ADR-0043) |
| [reusable-base-guide.md](03-guides/reusable-base-guide.md) | 릴리스 생성과 시작 구성 다섯의 DB·소스 기술 검증, 근거 투영·기관 도입 경계 |
| [generated-project-additions.md](03-guides/generated-project-additions.md) | 재사용 생성 프로젝트의 기능 추가·검증·원본 결속 해제 절차 |
| [project-composer-guide.md](03-guides/project-composer-guide.md) | 로컬 UI·recipe로 도메인과 출력 구조를 선택하여 독립 PostgreSQL 프로젝트 생성 |

## 04-operations — 운영

[SAST 오탐 예외 검토 결과](04-operations/sast-findings-review.md)는 승인 예외를 코드에서 해소한 결과(2026-10-21 부터 승인 목록 0건)와 예외를 다시 둘 때의 결속 형식을 기록한다.

| 문서 | 내용 |
|---|---|
| [verification-blindspots.md](04-operations/verification-blindspots.md) | **검증 사각지대** — "빌드 성공"과 "실제 작동"의 차이 |
| [secure-coding-weakness-baseline.md](04-operations/secure-coding-weakness-baseline.md) | 행안부 구현단계 보안약점 49개를 CWE·OWASP·현재 탐지 수단과 대응시킨 사전 점검 기준선(공식 진단을 대신하지 않음) |
| [pending-decisions.md](04-operations/pending-decisions.md) | 사용자 결정 대기 항목 트래커 |
| [vendor-rerecord-batch.md](04-operations/vendor-rerecord-batch.md) | 벤더 증거 재기록 묶음 대기 목록 — 인증 벤더의 증거 입력을 바꾸는 작업은 모아서 한 번에(모든 에이전트 공용) |
| [maintainer-handover.md](04-operations/maintainer-handover.md) | **유지보수자 인수인계 지도** — 결정 권한, 정기 실행(한국 시간), 일이 생길 때의 정본, 처음 맡았을 때 확인 순서 |
| [url-state-class-approval-evidence.md](04-operations/url-state-class-approval-evidence.md) | URL-state 부류별 owner 승인 근거와 현재 판정 — 비규범 컨테이너 안의 부류별 승인(`search-input`만 ADR-0009 `accepted-risk`)과 미해결 범위 |
| [ui-ux-baseline-protocol.md](04-operations/ui-ux-baseline-protocol.md) | 긴급 수리 후·파일럿 전 8개 대표 시나리오 reference baseline·접근성·성능·증거 수집 프로토콜 |
| [ui-quality-assisted-accessibility.md](04-operations/ui-quality-assisted-accessibility.md) | 수동 접근성 평가를 대체하지 않는 keyboard·viewport·forced-colors·reduced-motion 자동 보조 증거 |
| [ui-ux-modernization-user-action-runbook.md](04-operations/ui-ux-modernization-user-action-runbook.md) | 자동화 완료 후 사용자·제품·운영 책임자가 남은 작업을 한 단계씩 검증·승인하는 마감 런북 |
| [backup-and-restore-runbook.md](04-operations/backup-and-restore-runbook.md) | DB·첨부 실물·암호화 키를 한 세트로 백업/복원하는 절차, 복원 확인, 주기·보존·RTO/RPO 의 템플릿 권장 시작값, 복원 훈련 도구와 기록 양식(실제 값·증거는 기관 몫) |
| [durable-work-recovery.md](04-operations/durable-work-recovery.md) | 후속 작업 상태·시도 한도·감사와 결속한 재처리, 교체 파일 보호와 중단 후 재개 |
| [sms-provider-operations.md](04-operations/sms-provider-operations.md) | SENS 설정, 접수·최종 전달 구분과 불확실한 발송의 재전송 방지 |
| [continuous-deploy.md](04-operations/continuous-deploy.md) | main 병합 → CI 성공 → 이미지 게시 → SSH 로 단일 서버 배포까지의 지속 배포, 켜는 법·서버 준비·되돌리기 |
| [release-runbook.md](04-operations/release-runbook.md) | `v*` 태그 릴리스 — 태그가 하는 일과 하지 않는 일, 버전 번호의 정본, 자르는 시점(최소 월 1회), 사전 점검·태그·확인 절차, 도입자 이행 노트 항목 |
| [upload-malware-scanning.md](04-operations/upload-malware-scanning.md) | 업로드 악성코드 검사 — 기본 형식 검사의 한계, 운영 기동 조건(검사기 등록 또는 `FILE_UPLOAD_ALLOW_UNSCANNED=true`), 검사기 계약과 ClamAV 연동 |
| [mfa-operations.md](04-operations/mfa-operations.md) | TOTP 등록·로그인·분실 복구, 키 설정·백업, 세션 폐기·감사와 보호계정 단계 적용 경계 |
| [single-sign-on.md](04-operations/single-sign-on.md) | 통합로그인(OpenID Connect) 켜는 법 — 인증 서버에 등록할 값, 환경 변수, 켜기 전 확인, 인증 서버를 바꾸거나 멈췄을 때 |
| [authorization-cutover-runbook.md](04-operations/authorization-cutover-runbook.md) | 구 writer 중지·백업·V2_98/99·검증·수동 Contract·새 앱 기동 및 복구 경계 |
| [migration-recovery-runbook.md](04-operations/migration-recovery-runbook.md) | 대상 DB 환경 결속·스키마 허용 목록·실행 증거·부분 적재 재개·백업을 통한 전체 롤백 |
| [migration-release-log.md](04-operations/migration-release-log.md) | 마이그레이션이 어느 릴리스로 언제 배포됐는지의 기록 — Contract waiver의 선행 Expand 관측 기간 근거 |
| [shared-oci-migration-apply-log.md](04-operations/shared-oci-migration-apply-log.md) | 공유 OCI DB에 마이그레이션을 적용한 기록 — 승인 요지·병합 PR·사전 읽기·백업·validate·확인·롤백 원본, 이전 DEC 기록 색인 |
| [crypto-key-rotation.md](04-operations/crypto-key-rotation.md) | 암호화 마스터 키 로테이션·PII 재암호화 런북 |
| [log-retention-policy.md](04-operations/log-retention-policy.md) | 로그 보존기간·개인정보 파기 정책 |
| [log-duration-transition-proposal.md](04-operations/log-duration-transition-proposal.md) | 로그 밀리초 표준의 Expand·500행 Sync·Redirect 조건·복구 및 후속 Contract 적용 패킷 |
| [numeric-column-transition-proposal.md](04-operations/numeric-column-transition-proposal.md) | 승인된 빈 표·정비창 한정 숫자 NUMERIC 전환의 적용·복구 패킷 |
| [observability-baseline.md](04-operations/observability-baseline.md) | 요청·첨부 점검·영속 작업 상태 지표, [경보 21개](../config/observability/prometheus-alert-rules.yml)와 promtool 시계열 검증 |
| [database-optimization-guide.md](04-operations/database-optimization-guide.md) | DB 최적화 |
| [performance-optimization-guide.md](04-operations/performance-optimization-guide.md) | 성능 최적화 |
| [load-test-guide.md](04-operations/load-test-guide.md) | k6 부하 테스트 |
| [data-volume-measurements.md](04-operations/data-volume-measurements.md) | 데이터 규모 실측(게시판 50만·CMS 이력 5,000·공통코드 3,000·화면 LCP)과 기준 판정 |
| [dependabot-alert-census.md](04-operations/dependabot-alert-census.md) | 의존성 취약점 판정 절차 |
| [third-party-notices.md](04-operations/third-party-notices.md) | 서드파티 오픈소스·표준프레임워크(Apache-2.0)·외부 스킬·DB 벤더 드라이버/이미지 라이선스 고지 |
| [readiness-followups.md](04-operations/readiness-followups.md) | 운영 검증 경계 — 날짜·입력, 화면 연결·문구 편차, 첨부 점검, IP 신뢰, ZAP, 이관 리허설 범위와 실측 원문 |
| [standard-metadata-disposition.md](04-operations/standard-metadata-disposition.md) | 표준 용어가 없거나 도메인과 물리 타입이 다른 컬럼마다 등록·정정·예외 처분 후보와 승인 단위(GAP-STD-001, 승인 전 검토 자료) |
| [project-safe-deletion-analysis.md](04-operations/project-safe-deletion-analysis.md) | 프레임워크 간접 소비를 포함한 안전 삭제 절차 |
| [adopter-baseline-refreeze.md](04-operations/adopter-baseline-refreeze.md) | 파생 제품(adopter)이 base 채택 후 밀도·브랜드·래칫 기준선을 자기 실측으로 재동결하는 절차 (D10) |
| [deployment-topology-boundary.md](04-operations/deployment-topology-boundary.md) | 단일 API 노드 기본 전제와 다중 노드 수평 확장 경계(`UserRateLimitStore` SPI·대시보드·캐시·스케줄러 락) |

## archived — 구버전 보관

> 아래 문서의 수치·환경 상태·평가는 **적힌 시점의 것**이다. 현재 실측이나 현행 규칙으로 인용하지 말 것. 결정 보관 원문에 남은 결정 가운데 아직 규범 문서로 옮기지 않은 것은 예외로, 옮길 때까지 결정의 본문이다.

**끝난 기록은 지운다(문서 수명).** 이 저장소는 다른 프로젝트의 베이스다. 여기까지 온 경위는 Git 이력·PR 에 있고, 문서로 따로 두면 링크 검사·인덱스 비용만 남는다. 이곳은 끝난 문서를 모으는 곳이 아니라 아래 예외만 두는 곳이며, 이곳의 문서는 생성 프로젝트에 싣지 않는다(제거 원장, [문서 계약](../scripts/reusable-source-docs.test.mjs)).

- 설계서·제안서는 구현이 끝나면 현행 동작의 사양과 열린 조건만 남기고, 구현 기록·경위·당시 실측은 지운다.
- 날짜가 붙은 검토·평가 의견은 후속 처리가 끝나면 통째로 지운다.
- 실측·재검토를 쌓는 로그형 문서는, 그 절을 근거로 삼는 열린 gap·설정·결정이 없어지면 그 절을 지운다. 열린 gap 의 근거인 절은 지우지 않는다.
- 지우기 전에 그 문서를 통독해, 지금도 판단에 쓰이는 문장 — 닫힌 gap 의 재개 조건, 결정의 후속 정정, 고치지 않고 남긴 관찰 — 이 그 문서에만 있으면 현행 문서([known-gaps.md](../.agent/memory/known-gaps.md)·가이드)로 먼저 올린다. 제목과 요약만 보고 지우지 않는다.
- 현행 문서·ADR·헌법 산출물·열린 gap·설정·워크플로가 사용하는 기록과 효력이 있는 결정 전문을 남긴다. 종료된 결정과 실측의 전문은 기준 커밋에서 확인하고, 기존 인용을 따라갈 수 있도록 필요한 ID·절과 고정 링크를 둔다. 가리키는 것이 없어지면 지운다. 보관 문서의 절차를 "따른다"고 가리키는 현행 문장은 남기지 않는다 — 그 절차를 현행 문서로 올린다.
- 지우는 변경에서 들어오는 링크를 함께 걷는다(결정 보관 원문과 ADR 은 링크만 풀고 문장은 그대로 둔다). 옛 경로에 제목을 남기는 것은 고칠 수 없는 참조 — 적용이 끝난 Flyway 주석 등 — 가 그 경로를 가리킬 때뿐이다(위 「참조 보존 tombstone」).
- 함께 볼 것: 헌법 `metadata.json` 의 references, 그 문서의 본문을 읽는 계약.

| 문서 | 내용 |
|---|---|
| [legacy-standardization-migration-design.md](archived/legacy-standardization-migration-design.md) | 레거시 표준화 이관의 채택 전 진단(2026-10-13)과 표준용어 식별 방법론 — [ADR-0029](02-architecture/decisions/ADR-0029-legacy-standardization-migration.md)·0031로 채택, 현행 동작은 이관 도구 설계 |
| [operational-decisions-history.md](archived/operational-decisions-history.md) | 운영 결정(DEC) 가운데 아직 규범 문서로 옮기지 않은 절의 원문 — 새 절은 번호가 필요한 사용자 승인만 한 행으로 더하고, 절을 지울 때는 살아 있는 규칙을 규범 문서로 먼저 옮긴다([AGENTS.md](../AGENTS.md#documentation-and-memory)). 결정의 현재 효력은 후속 ADR과 `supersedes`를 함께 확인한다 |

---

## 📌 docs 밖 주요 문서

| 문서 | 위치 |
|---|---|
| 프로젝트 개요·설치·실행 | [README.md](../README.md) |
| 공통 프로젝트 규칙 SSOT | [AGENTS.md](../AGENTS.md) |
| Gemini 자동 로드 어댑터 | [GEMINI.md](../GEMINI.md) |
| Claude Code 자동 로드 어댑터 | [CLAUDE.md](../CLAUDE.md) |
| 공용 프로젝트 컨텍스트 | [.agent/memory/project-context.md](../.agent/memory/project-context.md) |
| 공용 결정 인덱스 | [.agent/memory/decisions.md](../.agent/memory/decisions.md) |
| 공용 활성 gap 인덱스 | [.agent/memory/known-gaps.md](../.agent/memory/known-gaps.md) |
| 게이트 계층·훅 규약 | [.githooks/README.md](../.githooks/README.md) |
| 3대 헌법 | [.agent/knowledge/](../.agent/knowledge/) |
