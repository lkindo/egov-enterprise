# Architecture Decision Records

이 디렉터리는 현재 제품·아키텍처 경계를 바꾸는 결정을 기록한다. 상태가 `Accepted`인 ADR은
코드와 운영 문서의 현행 기준이며, 변경하려면 기존 ADR을 직접 덮어쓰지 않고 후속 ADR로 대체한다.
상태 열의 `일부 …로 대체`는 후속 ADR이나 운영 결정(DEC-OPS)이 그 ADR의 일부를 대체했다는 뜻이다. 대체 범위는
각 ADR 머리의 `후속 결정` 줄에, 운영 결정 원문은 [보관 기록](../../archived/operational-decisions-history.md)에 있다.

| ADR | 결정 | 상태 |
|---|---|---|
| [ADR-0001](ADR-0001-core-app-product-boundary.md) | 코어/앱 제품 경계와 배포 기준 | Accepted — 일부 ADR-0028로 대체 |
| [ADR-0002](ADR-0002-korean-first-frontend.md) | 한국어 우선 프런트엔드와 API 메시지 범위 | Accepted — 일부 ADR-0063으로 대체 |
| [ADR-0003](ADR-0003-frontend-ux-modernization-principles.md) | 사용자 과업 중심 UX·브랜드 프로필·접근성·데이터 소유권 원칙 | Accepted — 일부 ADR-0009로 대체 |
| [ADR-0004](ADR-0004-provisional-hybrid-information-architecture.md) | 하이브리드 정보구조를 검증용 잠정 방향으로 채택 | Accepted — 일부 ADR-0007로 대체 |
| [ADR-0005](ADR-0005-ui-quality-durable-evidence.md) | UI 품질 증거를 버전형 compact summary와 tracked index로 보존 | Accepted |
| [ADR-0006](ADR-0006-css-only-responsive-table.md) | 반응형 표현은 단일 SSR DOM 위에서 CSS로만 전환 | Accepted |
| [ADR-0007](ADR-0007-reference-default-ia-approval.md) | 하이브리드 IA를 참조-기본 IA로 승인, 연구·live census 요건은 채택 시점 재검증으로 이전 | Accepted |
| [ADR-0008](ADR-0008-multi-source-approved-migration-workflow.md) | 다중 소스 DB→PostgreSQL 승인형 오프라인 마이그레이션 워크플로 | Accepted — 일부 대체(소스 adapter 열거, 머리의 후속 결정) |
| [ADR-0009](ADR-0009-controlled-url-search-state.md) | 화면별 계약 아래 개인정보성 검색어의 URL 사용을 허용 | Accepted |
| [ADR-0010](ADR-0010-frontend-session-cookie-secure-policy.md) | 프론트엔드 세션 쿠키의 Secure 예외를 명시적 평문 loopback으로 제한 | Accepted |
| [ADR-0011](ADR-0011-retire-anonymous-satisfaction-password-proof.md) | 익명 만족도와 비밀번호 소유 증명을 퇴역하고 수정·삭제를 인증 owner/admin으로 제한 | Accepted |
| [ADR-0012](ADR-0012-retire-blog-domain.md) | 비사용 블로그 도메인과 물리 스키마를 제거하고 데이터가 있는 환경의 제거는 차단 | Accepted |
| [ADR-0013](ADR-0013-standard-text-length-alignment.md) | 설계 보류 6개를 유지하며 표준 길이 24개와 SMS 정규화를 양단 계약에 적용 | Accepted — 일부 ADR-0014로 대체 |
| [ADR-0014](ADR-0014-deferred-standard-design-alignment.md) | 보류 6개를 프로그램 선택적 참조·HHmmss·암호화 주민번호 표준으로 정합 | Accepted — 일부 프로그램 목록 퇴역(V2_124·V2_127)으로 대체 |
| [ADR-0015](ADR-0015-secure-coding-ci.md) | CodeQL SAST의 High/Critical 차단을 CI·릴리스 필수 체크에 연결 | Accepted |
| [ADR-0016](ADR-0016-explicit-permissions-and-multiple-groups.md) | 인가 핵심 3개와 감사 1개, 복수 그룹·명시 기능 권한 및 수동 전환 | Accepted — 일부 ADR-0034로 대체 |
| [ADR-0017](ADR-0017-task-oriented-menu-navigation.md) | 현재 제품의 과업 중심 4개 메뉴 영역, 중복 진입점 통합과 NAV 보존 이행 | Accepted — 일부 ADR-0091로 대체 |
| [ADR-0018](ADR-0018-governance-review-lifecycle-and-adoption.md) | 기술 계약·정기 검토·기관별 온라인/이관 도입 승인 분리 | Accepted — 일부 ADR-0028·매니페스트 v2 전환(기능 소유·시작 구성)으로 대체 |
| [ADR-0019](ADR-0019-client-ip-trust-boundary.md) | 운영 앞단 프록시로 클라이언트 IP 신뢰 경계 수립, 요청 제한 한도 설정화 | Accepted — 일부 대체(운영 신뢰 대상은 Next 고정 주소, 로그인 한도는 ADR-0035) |
| [ADR-0020](ADR-0020-selectable-reusable-backend-layouts.md) | 원본 모듈 구조 유지와 재사용 백엔드 출력 형태 선택 | Accepted — 일부 ADR-0028·ADR-0047·ADR-0062로 대체 |
| [ADR-0021](ADR-0021-isolated-layered-testing-process.md) | 책임별 테스트 재편·격리 실행·전체 회귀와 영향 shadow | Accepted — 일부 ADR-0022·ADR-0023으로 대체 |
| [ADR-0022](ADR-0022-ci-independent-module-impact-and-cache.md) | 온라인·이관 독립 영향 분류, 커버리지·required 보존과 Gradle 캐시 | Accepted — 일부 ADR-0023·ADR-0026·ADR-0061·ADR-0068로 대체 |
| [ADR-0023](ADR-0023-e2e-impact-selection-and-cache-writer.md) | PR E2E 영향 선별·main 전수와 단일 캐시 writer | Accepted |
| [ADR-0024](ADR-0024-spring-boot-4-two-phase-migration.md) | Spring Boot 4.1 두 단계 전환(Jackson 2 호환 → Jackson 3) | Accepted — 일부 대체(`migration-tool` 범위, 머리의 후속 결정) |
| [ADR-0025](ADR-0025-enterprise-completeness-and-durable-operations.md) | D01~D15 A: 보호계정·최소 응답·업무 규칙·MFA·내구 알림/감사/삭제와 검증 범위 | Accepted — 일부 ADR-0054·ADR-0064·ADR-0065로 대체 |
| [ADR-0026](ADR-0026-ci-critical-path-and-reusable-impact.md) | backend/schema 병렬화, 재사용 profile 영향 선별과 실행시간 증거 수집 | Accepted — 일부 ADR-0027·ADR-0032·ADR-0037·ADR-0044·ADR-0068·매니페스트 v2 전환(기능 소유·시작 구성)으로 대체 |
| [ADR-0027](ADR-0027-ci-reusable-admission-layout-and-nightly.md) | 재사용 검증의 분류 직후 custom 입장, PR 의 시작 구성당 한 레이아웃·main 전수와 생성물 야간 시험(T2) | Accepted — 일부 ADR-0030·매니페스트 v2 전환(`ci.pr` 선언)으로 대체 |
| [ADR-0028](ADR-0028-presets-are-named-domain-lists.md) | 시작 구성은 이름 붙은 기능 목록이고 같은 목록은 같은 결과(해석·소스 투영)를 낸다 | Accepted |
| [ADR-0029](ADR-0029-legacy-standardization-migration.md) | 레거시 표준화 이관 — 도구가 후보·근거를 만들고 사람이 용어 매핑 원장으로 확정, L1~L4 단계 | Accepted — 일부 ADR-0031·ADR-0041, 용어 후보(L2b-2)로 대체 |
| [ADR-0030](ADR-0030-reusable-ci-selection-followup.md) | 기존 승인에 따른 재사용 PR 제외 선언과 야간 중복 구성 제거 | Accepted |
| [ADR-0031](ADR-0031-migration-ledger-confirmation-followup.md) | 기존 승인에 따른 이관 원장 확정 조건과 chunk 실패 처리 | Accepted |
| [ADR-0032](ADR-0032-migration-pit-two-slots.md) | 이관 PIT 여덟 범위의 두 슬롯 실행과 실측 긴 순서 | Accepted — 일부 ADR-0044로 대체 |
| [ADR-0033](ADR-0033-encrypted-mail-delivery-snapshot.md) | 메일 자동 복구용 접수 당시 수신주소의 암호화 보관과 완료 후 정리 | Accepted |
| [ADR-0034](ADR-0034-retire-ended-authorization-surfaces.md) | 종료한 구 인가·비공식결재 API 경로 제거와 집행 지점 없는 권한 퇴역 | Accepted |
| [ADR-0035](ADR-0035-login-rate-limit-default.md) | 로그인 요청 제한의 템플릿 기본값 인하(IP당 분당 30) | Accepted — 일부 ADR-0059로 대체 |
| [ADR-0036](ADR-0036-api-paging-and-created-status-conventions.md) | 목록의 1 기반 page·size 통일·잘못된 입력 400, 자원을 만드는 POST 의 201·새 식별자 본문 | Accepted |
| [ADR-0037](ADR-0037-product-pit-six-slots.md) | 제품 PIT 여섯 슬롯과 실측 긴 순서, 효과 없으면 4로 되돌림 | Accepted — 일부 ADR-0044로 대체 |
| [ADR-0038](ADR-0038-credential-cookie-csrf-token.md) | 쿠키 자격을 실은 쓰기 요청에 이중 제출 CSRF 토큰(SockJS는 허용 Origin) | Accepted |
| [ADR-0039](ADR-0039-cms-content-pages-first-scope.md) | 콘텐츠 페이지(CMS) 1차 범위 — 로그인 사용자 열람, 업무 홈 상단 조각, 서버 검증 jsonb 문서 | Accepted — 일부 ADR-0042·ADR-0067로 대체 |
| [ADR-0040](ADR-0040-board-operations-management.md) | 게시판 운영 화면, 사용 안 함 게시판의 읽기·쓰기 차단, 날짜 기준 예약 게시·게시 기준일 정렬, 상단 고정 컬럼과 BOARD_PIN | Accepted — 일부 ADR-0043으로 대체 |
| [ADR-0041](ADR-0041-local-migration-workspace-and-ai.md) | 독립 로컬 이관 작업공간, 직접 입력과 제한된 AI 질문·읽기 진행, 기관 전송 승인과 실행 경계 | Accepted |
| [ADR-0042](ADR-0042-cms-operations-follow-up.md) | 콘텐츠 페이지 운영 보완 — 초안·게시 판정 분리, 내려받기 파일 칸, 게시 중지 상태, 초안 삭제·사고 대응 파기(V2_143), 안내 페이지 목록 | Accepted |
| [ADR-0043](ADR-0043-board-publish-flow-and-designated-boards.md) | 게시판 공개 동선 — 메뉴와 분리한 생성, 사용 전환으로 공개, 공개 준비 기준(찾는 길 하나 이상), 지정 게시판 영구 삭제 거부, 템플릿 기준 화면 유형 이름 | Accepted |
| [ADR-0044](ADR-0044-ci-tuning-values-and-pit-scope-floors.md) | CI 튜닝값(슬롯 수·PIT 선언 순서)은 ci.yml·실측 profile 이 정본, PIT 범위별 하한, api-server 의 PIT 선별 유지 | Accepted — 일부 대체(원장의 PIT 범위 사본, 머리의 후속 결정) |
| [ADR-0045](ADR-0045-bookmark-cleanup-input-policy-and-memo-read-consistency.md) | 즐겨찾기 기본 보존·명시적 정리, 부서 업무 우선순위·팝업 크기의 엄격 저장, 읽은 메모 본문·첨부 기준 지시 | Accepted — 일부 ADR-0048 대체 |
| [ADR-0046](ADR-0046-empty-numeric-transition-and-log-duration-standard.md) | 빈 표·정비창 한정 숫자 세 컬럼 NUMERIC 전환과 처리소요밀리초 표준, 공유 DB 실행 별도 승인 | Accepted |
| [ADR-0047](ADR-0047-multi-database-composer-and-vendor-sql-boundary.md) | 프로젝트 생성기의 다중 DB 선택과 벤더 SQL 경계 — PostgreSQL 단일 정본, 벤더 어댑터, 포트·린터, 차등 시험 | Accepted |
| [ADR-0048](ADR-0048-personal-attachment-deletion-and-uploader-window.md) | 업로더 근거의 범위와 개인 귀속 첨부의 개별 삭제 | Accepted |
| [ADR-0049](ADR-0049-retire-workflow-demo-screens.md) | 워크플로우 목업 3개 화면 퇴역과 기존 WORKFLOW_READ 배정 호환 | Accepted |
| [ADR-0050](ADR-0050-local-requirements-workspace.md) | 요구사항 로컬 UI·외부 파일 작업공간·분석 기준선·개발 준비·인수 근거 결속 | Accepted |
| [ADR-0051](ADR-0051-ai-first-requirements-workflow.md) | 산출물 로컬 추출·OCR, 설치 CLI의 AI 요구사항·쟁점·에픽 생성과 사람의 확정 | Accepted — 일부 ADR-0055로 대체 |
| [ADR-0052](ADR-0052-ai-document-to-development-plan.md) | AI 원본 판독·상황별 프롬프트·통합 분석·계획 초안·한 번의 최종 확인 | Accepted — 일부 ADR-0055로 대체 |
| [ADR-0053](ADR-0053-private-analysis-sensitivity-advisories.md) | 비공개 원문 분석은 민감정보 패턴을 별도 안내하고 완료하며 공개 검증은 유지 | Accepted |
| [ADR-0054](ADR-0054-production-overlay-mfa-default-and-preflight.md) | 운영 오버레이 보호계정 MFA 기본 강제·배포 전 키링 선검증과 스모크 경계 | Accepted — 일부 ADR-0065로 대체 |
| [ADR-0055](ADR-0055-requirements-item-store.md) | 요구사항·산출물 항목 저장소, 조각 단위 점진 분석, 요청 크기 상한, 사람의 확정·기준선 | Accepted — 일부 ADR-0056·ADR-0058·ADR-0081로 대체 |
| [ADR-0056](ADR-0056-requirements-wording-notes.md) | 요구사항 스튜디오의 문서마다 다른 표기는 확정을 막지 않는 참고, 모델이 판정한 충돌·질문만 쟁점 | Accepted |
| [ADR-0057](ADR-0057-adopter-java-and-permission-registration.md) | 원본 인증·승인 기록을 보존하는 생성 프로젝트 Java·미배정 권한 추가분 등록과 별도 기술 검증 | Accepted — 일부 ADR-0066으로 대체 |
| [ADR-0058](ADR-0058-requirements-question-groups.md) | 요구사항 스튜디오의 같은 것을 묻는 질문은 한 묶음으로 한 번만 답하고, 확정을 막는 기준은 그대로 | Accepted |
| [ADR-0059](ADR-0059-edge-login-rate-limit.md) | 운영 앞단 프록시(edge)가 로그인·추가 인증·비밀번호 변경을 접속 주소당 백엔드와 같은 한도로 한 번 더 제한 | Accepted |
| [ADR-0060](ADR-0060-asymmetric-jwt-signing.md) | 접근·재발급 토큰을 ES256 키링으로 서명하고 Next 에는 공개키만 둔다 — 두 번 배포로 전환, 구현은 재기록 묶음 | Accepted |
| [ADR-0061](ADR-0061-pit-selection-and-test-targets.md) | 미지 경로는 PIT 가 읽을 때만 PIT 를 고르고(PIT 입력 census), 제품 PIT 시험 대상은 대상 패키지와 실제 탐지 시험으로 좁힌다 | Accepted |
| [ADR-0062](ADR-0062-exclude-migration-tool-from-generated-projects.md) | 모든 생성 애플리케이션 프로젝트에서 오프라인 이관 도구를 제외하고 원본 독립 `migration:export` 로 분리한다 | Accepted |
| [ADR-0063](ADR-0063-korean-english-ui-with-screen-completeness.md) | 프런트 UI는 기본으로 한국어를 제공하고 다국어를 켠 경우 번역을 마친 화면만 영어로 제공 | Accepted |
| [ADR-0064](ADR-0064-per-user-attachment-quota.md) | 사람당 첨부 저장 한도(기본 100MB, 관리자 포함, 사용자 행 잠금 아래 재판정)와 등록자 인덱스 | Accepted |
| [ADR-0065](ADR-0065-site-wide-mfa-switch.md) | 사이트 전체 2단계 인증 스위치(끄면 모든 계정이 비밀번호만으로 로그인, 자격 보존, 다시 켜면 대상 계정 재로그인) | Accepted |
| [ADR-0066](ADR-0066-adopter-detach-and-upstream-upgrade.md) | 생성 프로젝트의 원본 결속 해제(승인 원장에 승계 포기 기록, CI 는 일반 검증, 해시 덮어쓰기 없음)와 원본 업그레이드 방향(재생성 또는 이행 노트, 비교 도구·자동 키트 보류) | Accepted |
| [ADR-0067](ADR-0067-attachment-read-permissions.md) | 첨부 열람에 필요한 업무 조회 권한과 파일 관리자 범위 | Accepted |
| [ADR-0068](ADR-0068-backend-coverage-thresholds.md) | 백엔드 전체·온라인·이관 JaCoCo 하한과 게이트 원장 | Accepted |
| [ADR-0069](ADR-0069-department-task-status-deadline-and-comments.md) | 부서 업무의 세 상태·마감일·업무 자체 댓글과 하루 한 번의 마감 알림, 등록자는 상태를 바꾸지 못하고 변경 이력은 두지 않는다 | Accepted |
| [ADR-0070](ADR-0070-schedule-time-attendees-and-reminders.md) | 일정의 시각·참석자·참석 응답과 한 번만 가는 미리 알림, 참석자는 개인 일정도 보지만 고치지 못하고 입력 양식은 하나만 둔다 | Accepted — 일부 ADR-0090으로 대체 |
| [ADR-0071](ADR-0071-recurring-schedules.md) | 반복 일정은 회차마다 일정 행을 만들어 첫 회차의 번호로 묶고, 화면이 보여 준 같은 내용의 이후 회차만 버전을 대조해 함께 고친다 | Accepted |
| [ADR-0072](ADR-0072-room-and-vehicle-reservations.md) | 회의실과 차량을 자원 하나로 다루고 자원 행을 잠가 겹치지 않는 예약을 먼저 저장한 사람에게 확정하며, 남의 예약은 시간만 보인다 | Accepted |
| [ADR-0073](ADR-0073-work-reports-with-recipients-and-report-box.md) | 업무 보고를 쓸 때 받는 사람을 정하고, 자료를 옮기지 않은 채 메모 보고와 한 보고함에서 읽으며, 의견이 달리면 내용을 고정한다 | Accepted |
| [ADR-0074](ADR-0074-approval-input-forms-and-leave-requests.md) | 결재 입력 양식은 서버 코드로 정의해 차수마다 올린 값을 남기고, 최종 승인된 휴가를 부재 기간에 더하되 날짜는 결재에 참여한 사람만 본다 | Accepted |
| [ADR-0075](ADR-0075-notification-kinds-and-receive-settings.md) | 알림의 종류는 보내는 업무가 코드로 선언해 저장하고, 놓치면 안 되는 종류를 뺀 나머지는 받는 사람이 끄며 끈 알림은 만들지 않는다 | Accepted |
| [ADR-0076](ADR-0076-integrated-search-over-work-and-post-body.md) | 태그를 걷은 본문 열로 게시글 본문까지 찾고, 업무·일정·결재·보고는 업무마다 자기 권한과 범위 그대로의 검색을 통합 검색 화면에 꽂는다 | Accepted |
| [ADR-0077](ADR-0077-post-edit-history.md) | 게시판 설정으로 켠 곳에서만 글의 이전 제목과 본문을 남기고, 작성자와 그 내용을 고친 사람만 보고 수정 화면에 불러와 되돌린다 | Accepted |
| [ADR-0078](ADR-0078-work-request-desks.md) | 업무 요청은 사람이 아니라 창구로 받고, 요청한 사람과 그 창구의 담당자만 보며, 누가 한 번 맡으면 내용과 첨부를 고정한다 | Accepted |
| [ADR-0079](ADR-0079-requirements-replaced-words.md) | 요구사항 스튜디오에서 바뀐 결정이 남은 항목은 사람이 등록한 말로 찾고, 내용은 사람이 고친다 | Accepted |
| [ADR-0080](ADR-0080-requirements-screen-drawings.md) | 요구사항 스튜디오의 화면 그림은 영역·요소·상황 자료로 저장해 프로그램이 그리고, 요구사항 문장마다 반영 여부를 남긴다 | Accepted |
| [ADR-0081](ADR-0081-requirements-office-files-and-work.md) | 요구사항 스튜디오의 산출물은 순서도·구조도·화면을 담은 Word·Excel 파일로 내고, 프로세스는 한 벌로 정리한 절차만 그리며, 개발 작업은 업무마다 14개 항목의 설계 완료 점검을 모두 통과해야 화면 단위로 생긴다 | Accepted |
| [ADR-0082](ADR-0082-user-and-department-bulk-registration.md) | 새 사용자와 부서를 엑셀 파일로 한꺼번에 등록하되, 올린 파일은 저장하지 않고 검사만 하며, 첫 비밀번호는 화면이 사람마다 만들고 서버가 등록했다고 답한 사람의 것만 목록에 싣는다 | Accepted |
| [ADR-0083](ADR-0083-authorization-change-reason-and-end-date.md) | 권한을 바꾸는 요청은 사유를 받아 이력에 남기고, 사용자의 그룹 배정에 끝나는 날을 정할 수 있게 하며, 마지막 로그인 시각을 보인다 | Accepted |
| [ADR-0084](ADR-0084-periodic-access-review.md) | 권한 배정과 개인정보 조회 기록을 시작한 때의 사본으로 점검하고, 회수는 그 자리에서 실제로 거두며, 완료한 점검을 확인값과 함께 증적으로 남긴다 | Accepted |
| [ADR-0085](ADR-0085-approval-printing-and-table-fields.md) | 결재 문서는 상세에서 만든 인쇄용 문서만 인쇄하고, 품목처럼 줄을 늘리는 표 항목과 출장·구매 양식을 둔다 | Accepted |
| [ADR-0086](ADR-0086-organization-single-sign-on.md) | 기관의 인증 서버(OpenID Connect) 하나를 본인이 자기 계정에 이어 로그인하되 비밀번호 단계만 대신하며, 이름이나 사번으로 저절로 맞추지 않는다 | Accepted |
| [ADR-0087](ADR-0087-meeting-minutes.md) | 회의록은 적은 사람과 참석자만 보고, 확정하면 내용을 고정해 참석자가 확인하며, 할 일은 적은 사람이 고른 것만 부서 업무로 만든다 | Accepted |
| [ADR-0088](ADR-0088-document-box.md) | 부서 문서는 문서함에 폴더와 버전으로 두고, 볼 사람은 문서함 단위로 정하며, 저장 한도는 올린 사람이 아니라 문서함이 가진다 | Accepted |
| [ADR-0089](ADR-0089-help-assistant-external-ai.md) | 매뉴얼 도우미는 기관이 연결한 외부 AI에 질문과 근거만 보내고, 연결하지 않으면 찾은 글만 보인다 | Accepted |
| [ADR-0090](ADR-0090-schedule-ownership.md) | 개인 주관과 부서·전사 공식 일정을 구분하고, 공유 범위와 참석 및 담당 인수를 분리한다 | Accepted |
| [ADR-0091](ADR-0091-work-menu-groups.md) | 나의 업무의 메뉴를 네 묶음 아래에 두고, 묶음은 펼친 채로 시작한다 | Accepted |
