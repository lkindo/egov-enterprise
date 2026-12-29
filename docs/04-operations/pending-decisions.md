# 사용자 결정 대기 레지스트리

이 문서는 **현재 사용자·제품·운영 판단이 있어야 다음 단계로 갈 수 있는 항목만** 기록한다.
완료 과정, 커밋별 시행착오, 일회성 통계는 Git과 PR에 남기고 이 레지스트리에 복제하지 않는다.
구현 결함이나 외부 차단 상태는 [.agent/memory/known-gaps.md](../../.agent/memory/known-gaps.md)에서 찾는다.

## 상태와 처리 규칙

- `open`: 선택지가 현재 구현에 실제 영향을 주며 사용자 판단이 필요하다.
- `blocked-input`: 인수처 정책·외부 스펙·운영 토폴로지가 없으면 선택할 수 없다.
- 검토 때는 `open` 중 선택지·영향·권고 근거가 준비된 항목을 담당자별로 묶는다. `blocked-input`은 필요한 입력이 들어올 때 다시 본다. 같은 안건이라도 운영 데이터와 스키마 등 승인 범위가 다른 조치는 따로 판단한다.
- 결정 후에는 코드·ADR 등 정본을 먼저 갱신하고 이 행을 제거한다. 완료 이력은 이 파일에 누적하지 않는다.
- 각 행의 근거일은 서로 다를 수 있다. 착수 전 링크된 현재 코드·설정과 live DB·외부 설정을 다시 확인한다.

## 제품·보안 결정

| ID | 상태 | 결정할 것 | 현재 확인된 경계 | 권장안·재개 조건 | 근거 |
|---|---|---|---|---|---|
| PD-CSP-002 | blocked-input | CSP 위반 리포트를 자체 로그로 보관할지 외부 수집기로 보낼지 | 수신 Route Handler는 있으나 장기 수집·경보 소유자는 정해지지 않았다. | 보존기간, 개인정보 마스킹, 경보 담당자와 외부 SaaS 허용 여부가 정해질 때 재개한다. | [CSP report route](../../frontend/src/app/api/security/csp/route.ts) |
| PD-NOTE-001 | blocked-input | 쪽지 수거를 복구 유예 또는 야간 배치로 바꿀지 | 현재는 각자 사본을 숨긴다. 발신자와 해당 발신 건의 모든 수신자가 삭제하면 그 관계를 즉시 수거하며, 남은 참조가 없는 본문과 미참조 첨부만 수거 대상이다. | 현행을 유지한다. 복구 요구·감사 보존·예상 데이터량을 받은 뒤 변경 여부를 별도 결정한다. | [쪽지 삭제](../../business-app/src/main/java/nuri/business/service/note/NoteService.java), [보존 범위](log-retention-policy.md#보존-결정-전-읽기-전용-실측) |
| PD-NOTE-002 | blocked-input | 미개봉 쪽지 회수 기능을 제품에 넣을지 | 회수는 삭제 정책과 다른 사용자 계약이다. | 요구사항이 없으면 구현하지 않는다. 채택 시 수신·읽음과 동시성 의미를 먼저 정의한다. | [NoteApiController](../../api-server/src/main/java/nuri/api/controller/business/note/NoteApiController.java) |
| PD-BIZ-001 | blocked-input | 별도 사업코드/BIZ master 개념을 향후 지원할지 | 현재 이벤트의 잘못된 `biz_cd`는 제거됐고, 별도 권위 원천은 없다. | 인수처의 사업코드 원천과 소비자가 제시될 때만 신규 모델을 설계한다. | [DB migration](../../api-server/src/main/resources/db/migration) |
| PD-BIZ-002 | blocked-input | 남아 있는 `biz_yr` 의미를 `evnt_yr`로 개명할지 | 이름 변경은 API·DB·문서 소비자 계약을 함께 바꾼다. | 실제 의미와 외부 소비자를 확인한 후 별도 DB 변경으로 수행한다. | [DB constitution](../../.agent/knowledge/db-standard-constitution/artifacts/constitution.md) |
| PD-DIP-001 | blocked-input | 2026-09 도메인 개선 프로그램(DIP)이 범위 밖으로 둔 기능을 만들지: ① 업무 진척률 ② 부재 대리결재를 넘어서는 일반 위임·대결 ③ 공지 읽음 표시, 조회수의 사용자별 중복 제거 ④ 엑셀 대량 등록(행정구역·공통코드), 공통코드를 화면 라벨 원천으로 전환 ⑤ 다중 인스턴스 공유 집계·캐시 ⑥ 투표 자동폐기 스케줄러 | 게시글 상단 고정은 [ADR-0040](../02-architecture/decisions/ADR-0040-board-operations-management.md)에 따라 구현했다. 게시판별로 허용해야 하며 공지 지정 게시판에서는 [고정 권한과 편집 권한](../../business-app/src/main/java/nuri/business/service/board/BoardPostOperationService.java)이 모두 필요하다. 결재의 서버 임시저장·첨부·부재 대리결재는 구현했다([결재 설계](../02-architecture/approval-workflow-ux.md#저장-구조와-연관-기능)). 대시보드 30초 재사용·실시간 연결 수는 인스턴스마다 따로 센다. 알림 WebSocket 은 메모리 브로커라 다른 인스턴스에서 생긴 알림을 즉시 밀어 주지 않고, 보이는 탭의 60초 REST 되맞춤이 보정한다. 주소록 사용자 검색 UI·공개 가입 UI는 만들지 않기로 한 현 상태 유지 결정(공개 가입은 관리자 프로비저닝만, 주소록 검색은 개인정보 노출 표면을 새로 열지 않는다)이라 이 행의 대상이 아니다. 2026-10-17 활성 Gap 인덱스의 GAP-DIP-001에서 옮겼다. 업무 상태·마감은 [ADR-0069](../02-architecture/decisions/ADR-0069-department-task-status-deadline-and-comments.md)에 따라 구현했다. 일정의 시각은 [ADR-0070](../02-architecture/decisions/ADR-0070-schedule-time-attendees-and-reminders.md)에 따라 참석자·미리 알림과 함께, 반복은 [ADR-0071](../02-architecture/decisions/ADR-0071-recurring-schedules.md)에 따라 구현했다. 업무보고 수신자는 [ADR-0073](../02-architecture/decisions/ADR-0073-work-reports-with-recipients-and-report-box.md)에 따라 구현했다. | 기관 요구가 확인되면 항목마다 설계·결정을 따로 연다. 일괄로 만들지 않는다. | [결정 인덱스](../../.agent/memory/decisions.md) |

## 데이터·운영 결정

| ID | 상태 | 결정할 것 | 현재 확인된 경계 | 권장안·재개 조건 | 근거 |
|---|---|---|---|---|---|
| PD-DB-001 | blocked-input | 공통코드형 컬럼을 FK로 강제할지, 안정된 소수 값만 CHECK로 둘지 | 런타임 변경 가능한 공통코드와 고정 enum은 같은 제약 전략을 쓸 수 없다. | 컬럼별 권위 원천과 변경 주기를 먼저 분류한다. 동적 코드는 FK, 불변 상태값은 CHECK를 기본안으로 삼는다. | [DB constitution](../../.agent/knowledge/db-standard-constitution/artifacts/constitution.md), [migrations](../../api-server/src/main/resources/db/migration) |
| PD-DB-002 | blocked-input | `tb_menu_info.route_mdfcn_yn`의 실제 의미를 정의하고 개명할지 | `_yn` 이름과 달리 불리언 제약에서 명시 제외돼 있으며 마이그레이션이 비불리언 값을 사용한다. | 메뉴 원천 시스템의 필드 의미를 확보한 뒤 값 정리·개명·소비자 전환을 한 변경으로 설계한다. | [V2_24](../../api-server/src/main/resources/db/migration/V2_24__add_yn_check_and_meta_fk_index.sql), [write smoke](../../api-server/src/test/java/nuri/api/schema/WriteSmokeIntegrationTest.java) |
| PD-DB-003 | blocked-input | `tb_com_dtl_cd`의 표준 상세코드 값을 어디서 공급할지 | 그룹·테이블 구조는 있으나 인수처별 실제 코드값의 권위 원천은 저장소가 정할 수 없다. | 인수처 export 또는 공식 코드 사전을 받으면 seed와 검증 계약을 만든다. 원천 없이 임의 값을 시드하지 않는다. | [framework seed](../../api-server/src/main/resources/db/migration/R__seed_framework.sql) |
| PD-DB-004 | blocked-input | `tb_inst_cd_rcptn_log.etc_cd`를 외부 스펙에 맞춰 정의할지 제거할지 | 이름·길이의 권위 원천이 없고 V2_18에서 의도적으로 보류됐다. | 기관코드 연계 스펙을 받으면 표준화하고, 소비 계획이 없다는 제품 결정이 내려지면 안전 삭제 절차를 적용한다. | [V2_18](../../api-server/src/main/resources/db/migration/V2_18__normalize_column_lengths_finalize.sql) |
| PD-DB-005 | blocked-input | 빈 통계 테이블 `tb_dta_use_stats`(자료 사용 통계)·`tb_rptp_stats`(보고서 통계)를 걷을지 | 2026-12-19 원본 저장소의 공유 OCI 재집계에서 두 테이블 모두 0행이었고 제품 실행 경로에서 행을 쓰지 않았다(보고서 통계의 등록 메서드는 호출자가 단위 시험뿐이었고 2026-10-19 에 걷었다). 두 표를 읽던 화면·조회 API·메뉴는 걷었고(보고서 통계 2026-10-19, 자료이용현황 2026-12-06) 자료 이용 기록은 표와 엔티티 매핑이 남았다(생성기의 표 소유 판독과 첨부 참조원 등록이 그 매핑과 짝을 이룬다). 표를 걷으면 스키마 변경 승인이 필요해 그대로 둔다. 생성 프로젝트에서는 선택한 구성에 있는 표만 해당한다(게시판을 뺀 구성에는 `tb_dta_use_stats` 가 없다). | 쓰는 경로나 제거 요구가 실제로 생길 때 다시 판단한다. | [보고서 통계 메뉴 퇴역](authorization-cutover-runbook.md#보고서-통계-메뉴-퇴역v2_134), [자료이용현황 메뉴 퇴역](authorization-cutover-runbook.md#자료이용현황-메뉴-퇴역v2_163) |
| PD-DB-006 | open | 앱이 쓰지 않는 `tb_user_info.pswd_hint`·`pswd_crans`(비밀번호 힌트·정답) 컬럼을 걷을지 | 계정 등록은 두 값을 받지 않고(보내면 400) 엔티티도 매핑하지 않는다. 읽는 기능은 없었다. 원본 저장소의 공유 OCI 에 남아 있던 2행의 값은 2026-12-23 사용자 승인으로 표를 백업한 뒤 NULL 로 비웠다(컬럼 삭제는 승인 범위 밖). 그 전에 만든 백업에는 값이 남아 있다. | 매핑을 걷은 배포가 자리 잡은 뒤 컬럼을 걷는다. 스키마 변경은 따로 승인과 백업이 필요하다. 도입 기관은 자기 DB 의 건수를 먼저 확인하고, 남은 값이 있으면 승인과 백업을 거쳐 NULL 로 비운다. 새 이관은 두 컬럼을 매핑하지 않는다 — 이관 도구의 보호 컬럼 목록에 없어 평문이 그대로 옮겨진다. | [User](../../business-core/src/main/java/nuri/business/domain/user/entity/User.java), [표준 처분 후보](standard-metadata-disposition.md#disposition-table-20261018) |
| PD-LOG-001 | blocked-input | 접속기록을 보존기간 동안 원형 유지할지 사용자 삭제 시 가명화를 추가할지 | 접속기록 보존 기본값은 24개월이다. [사용자 삭제](../../business-core/src/main/java/nuri/business/service/user/UserService.java) 시 접속기록은 원형으로 보존하고 개인별 사용 통계만 정리하는 현행 방식을 유지한다. | 법무·개인정보 책임자가 감사 추적성과 파기 요구를 판정한 뒤 결정한다. 가명화한다면 모든 행위자 컬럼을 같은 정책으로 다룬다. | [log retention policy](log-retention-policy.md) |
| PD-OPS-001 | blocked-input | stdout 운영 로그를 어떤 외부 수집·보존 스택으로 보낼지 | 컨테이너 로컬 로그만으로는 재배포·호스트 장애를 넘는 보존을 보장하지 못한다. | 배포 환경, 보존기간, 검색·경보 책임, 비용 상한을 받은 뒤 Loki/CloudWatch 등 구체 스택을 선택한다. | [production compose](../../docker-compose.prod.yml), [log policy](log-retention-policy.md) |

## 거버넌스·UX 결정

| ID | 상태 | 결정할 것 | 현재 확인된 경계 | 권장안·재개 조건 | 근거 |
|---|---|---|---|---|---|
| PD-UX-001 | open (범위 축소) | 참조-기본 IA 는 2026-08-23 G1 워크숍에서 **승인 완료**(ADR-0007, 사용자 연구 없는 승인은 accepted-risk 영구 기록). 잔여 결정 = exact label/group/order/visibility 와 [route·external alias 원장](../../config/ui-navigation-disposition-proposal.json)의 **개별 승인** | 증거 기준이 ADR-0007 로 재정의돼 연구·live DB 없이 owner PR 리뷰로 진행 가능해졌다. disposition overlay 는 `proposed` 유지 — 개별 승인 전에는 메뉴·생성기에서 사용할 수 없다. [현재 두 연결은 비활성 상태다](../../scripts/ui-navigation-disposition-contract.test.mjs). | 처분 원장에서 아직 `proposed`인 경로만 골라 담당자가 PR에서 개별 검토한다. 이미 승인한 경로와 외부 별칭의 범위는 유지한다. 기관 채택 시 §11.8 원 기준 재검증이 의무다. | [ADR-0007](../02-architecture/decisions/ADR-0007-reference-default-ia-approval.md), [IA §14.3](../01-product/information-architecture.md#143-2026-08-23-g1-decision-workshop-기록) |
| PD-UX-002 | open (범위 축소) | [URL 상태 원장](../../config/ui-url-state-approval.json)의 미승인 부류와 승인 범위 밖 기록을 어떻게 검증할지 | 승인된 네 부류 중 `search-input`만 [ADR-0009](../02-architecture/decisions/ADR-0009-controlled-url-search-state.md)에 결속된다. 미승인 부류와 승인 범위 밖의 새 기록은 이름이 같아도 개별 검토한다. | [부류별 검토 항목](url-state-class-approval-evidence.md#3-승인-당시-영향과-현재-남은-경계)을 확인하고 각 부류의 `reviewBy`를 따른다. 기한 경과는 운영 검토 신호이며 새 검색·자격증명 위반은 즉시 차단한다. | [오버레이 설계](../02-architecture/url-state-approval-overlay-design.md), [검토 수명](../03-guides/governance-review-lifecycle.md) |
| PD-EOL-001 | open | `.gitattributes` 기본을 `* text=auto eol=lf` 로 바꾸고, 이미 있는 Windows 체크아웃을 언제 LF 로 다시 꺼낼지 | 기본이 `* text=auto` 뿐이라 `core.autocrlf=true` 인 Windows 작업 트리만 CRLF 다(index 는 LF). 그래서 바이트·첫 줄을 보는 계약(생성 화면 목록 등)이 로컬에서만 붉고, 파일별 `eol=lf` 지정이나 시험마다 줄 끝 정규화를 덧대 왔다. index 가 이미 LF 라 커밋 내용은 바뀌지 않는다. 다시 꺼내는 방법에 따라 공유 워킹트리의 WIP 를 건드릴 수 있다. | 공유 워킹트리의 WIP 를 보존할 수 있는 시점을 사용자가 정한다. 그때 속성을 바꾸고 각 체크아웃을 다시 꺼내며 `*.bat`·`gradlew.bat` 의 CRLF 지정은 유지한다. 그 전에는 줄 끝만 바뀐 생성물을 생성기로 다시 쓴다. | [`.gitattributes`](../../.gitattributes), [화면 목록 생성 계약](../../scripts/generate-screen-registry.test.mjs) |

## 결정과 별개로 남은 실행 조건

- CSP의 `style-src 'unsafe-inline'`은 2026-08-30 런타임 style 주입 검토 후 accepted-risk로 유지한다. nonce 기반 `script-src`는 적용돼 있으며 style 세분화 재개 조건은 [GAP-FE-001](../../.agent/memory/known-gaps.md)을 따른다.
- 격리 PostgreSQL의 혼합 100 VU k6와 장애 복구는 [검증 기록](readiness-followups.md#혼합-부하와-장애-복구)에 있다. 운영 규모 부하·NVD 전체 스캔·운영 환경의 인증 ZAP(원본 저장소는 [ZAP 워크플로](../../.github/workflows/zap-scan.yml)로 주간 인증 API 스캔을 돌린다 — 도입 환경의 실행 증거는 그 환경에서 따로 확보한다)은 [검증 사각지대 런북](verification-blindspots.md)의 외부 증거 경계로 관리한다.
- spring-retry 는 유지하고 Spring Framework 7 core retry 로 옮기지 않는다(백엔드 헌법 제10조 1항). 다시 볼 조건은 Framework 7 minor 에서 spring-retry 호환이 깨지거나 spring-retry 가 bootJar 에서도 빠질 때다 — 2026-10-19 Spring Batch 를 걷은 뒤에도 `foundation`·`business-core`·`business-app` 이 직접 선언해 bootJar 에 남으므로 둘째 조건은 아직 성립하지 않는다(2026-11-22 확인). 옮길 때는 `@Recover` 가 없어 달라지는 의미(문자 루프의 Error 처리·백오프 중 인터럽트·지연값 해석 실패)를 시험으로 먼저 고정한다.
- 단순 리팩터 아이디어나 완료 항목은 이 레지스트리에 두지 않는다. 필요해지면 구체적 목표·근거·소유자를 갖춘 이슈로 새로 만든다.
