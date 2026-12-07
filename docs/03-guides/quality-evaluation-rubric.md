# 품질 평가 기준 (Quality Evaluation Rubric)

소스를 실측해 세부분야·도메인·종합점수를 매기는 평가에 쓰는 고정 채점표와 판정 목록이다. 이 문서에는 점수를 적지 않는다. 같은 채점표를 써야 회차와 모델(Claude·Gemini·Codex) 사이의 점수를 비교할 수 있다 — 회차마다 분야·가중치·종합식을 새로 만들면 코드가 그대로여도 점수가 크게 흔들린다.

## 1. 원칙

- 이전 평가의 점수는 근거로 쓰지 않는다. 판단은 현재 소스·시험·설정·같은 커밋의 CI 결과로만 한다.
- 기준 커밋은 `git fetch` 뒤의 `origin/main` 으로 하고 보고에 해시를 적는다. 로컬 `main` 은 다른 세션의 병합을 따라가지 않는다.
- 실행한 것과 하지 않은 것(빌드·시험·E2E·부하·DB 접속)을 나눠 적는다. 같은 커밋의 CI 결과를 쓰면 실행 주소를 적는다.
- 발견마다 `[확인함]`(파일을 읽고 흐름을 따라감)과 `[신호만]`(검색 결과만 봄)을 표시한다. 감점은 `[확인함]` 만 한다.
- 감점 전에 §5 판정 목록과 대조한다. 목록과 다르게 판단하면 새 근거(파일·줄·재현)를 적고 감점한다. 근거 없이 다시 감점하지 않는다.
- 결함은 "실제로 생길 수 있는 것"과 "꾸며야만 생기는 것"을 나눈다. 뒤의 것은 하 등급을 넘지 않는다.

## 2. 세부분야와 가중치

종합점수 = Σ(분야 점수 × 가중치). 소수 첫째 자리로 반올림한다. 도메인 점수(§4)는 종합에 넣지 않는다 — 도메인의 결함은 이미 해당 분야에서 감점된다.

| # | 분야 | 가중치 | 보는 것 |
|---|---|---:|---|
| 1 | 보안 | 15 | 인증·세션·MFA, 인가·소유권, 입력 검증·주입, 웹 계층(CSRF·CSP·쿠키·프록시 신뢰), 비밀·암호화·개인정보, 공급망 |
| 2 | 백엔드 구조·API | 12 | 모듈 경계·의존 방향, 서비스 코드 품질, 예외·오류 응답 계약, REST 일관성·OpenAPI |
| 3 | DB·트랜잭션·동시성 | 12 | 스키마·제약·인덱스, 마이그레이션 운용, JPA 매핑·쿼리, 잠금·유일 제약·멱등 |
| 4 | 프런트엔드 | 12 | 라우팅·서버/클라이언트 경계, 타입·API 계약 소비, 상태·폼, 디자인 시스템, 접근성, 오류·로딩 |
| 5 | 업무 정확성 | 10 | 있는 기능이 맞게 동작하는가 — 재현된 잘못된 결과·끊긴 흐름·화면 간 불일치 |
| 6 | 시험·검증 체계 | 10 | 시험이 실제 동작을 단언하는가, 실 PostgreSQL 범위, 커버리지·변이 게이트, CI 의 fail-closed |
| 7 | 성능·확장성 | 7 | 쿼리 경로와 인덱스, 페이징, 번들·첫 로드, 다중 노드 경계 |
| 8 | 배포·운영·관측 | 7 | 이미지·배포·되돌리기, 백업·복구, 로그·지표·경보, 운영 기본값 |
| 9 | 재사용성 | 8 | 기능 선언과 조합, 생성기 검증, 도입자가 생성→기동→기능 추가까지 가는 길, 확장 지점, 원본 갱신 추종 |
| 10 | 이관 도구 | 3 | 단계 분리·체크포인트·멱등, 쓰기 전 승인, 원천별 검증 수준 표시 |
| 11 | 문서·거버넌스 비용 | 4 | 문서가 코드와 맞는가, 제품 변경이 거버넌스 파일을 함께 고쳐야 하는 부담 |

## 3. 점수 기준

**결함 등급**

| 등급 | 뜻 |
|---|---|
| 상 | 보안 경계 우회, 데이터 손상·유실, 기본 설정 그대로 운영 장애 — 실제로 생길 수 있음 |
| 중 | 사용자에게 보이는 잘못된 결과·흐름 단절, 장애 원인 추적 불가, 운영 규모에서 확실한 병목 |
| 하 | 일관성·유지보수성, 드문 경로, 꾸며야만 생기는 결함 |

**분야 점수**

| 점수 | 기준 |
|---|---|
| 95 이상 | 대표·실패·경합 경로가 구현과 시험으로 확인되고 확인된 결함이 없다 |
| 90~94 | 확인된 결함이 하 등급뿐이다 |
| 85~89 | 중 등급이 한두 건이거나, 알려진 한계(§5.2)가 도입자에게 뚜렷한 부담이다 |
| 75~84 | 중 등급이 셋 이상이거나, 완화 수단이 있는 상 등급이 있다 |
| 65~74 | 완화 수단이 없는 상 등급이 있다 |
| 65 미만 | 결함이 운영을 위협한다 |

알려진 한계는 해당 분야 점수에 반영하되 발견 목록에서는 "알려진 한계"로 따로 적는다. 한계가 같으면 회차마다 같은 무게로 센다.

## 4. 도메인 표

도메인마다 기능 완성도·규칙 견고성·API↔화면 배선·시험 충분성을 같은 비중으로 보고 네 점수의 평균을 도메인 점수로 적는다. 기능 완성도는 엔터프라이즈 베이스로서 있어야 할 기능의 폭이고, 범위를 넓히지 않기로 한 것(§5.3)은 감점하지 않는다. 도메인 목록과 순서는 아래로 고정한다.

| 묶음 | 도메인 |
|---|---|
| 코어 | 인가·권한 · 로그인·세션·MFA · 사용자 · 부서·조직·부서업무 · 메뉴 · 공통·행정·기관코드 · 첨부 파일 · 로그·감사 · 시스템(영속 작업·정책·통계) |
| 업무 | 게시판·댓글·스크랩·템플릿 · 약식 전자결재 · 설문·투표 · 콘텐츠·배너·팝업·도움말 · 메시징(메일·문자·쪽지·알림) · 일정·주소록·커뮤니티 · 행사·포상·보고 · 대시보드 |
| 도구 | 프로젝트 생성기 · 이관 도구 · 요구사항 작업공간 |

## 5. 판정 목록 — 감점 전에 대조한다

목록은 근거가 코드·주석·결정 기록에 있는 것만 둔다. 고치거나 판정이 바뀌면 같은 변경에서 이 목록을 고친다.

### 5.1 결함이 아닌 것 (의도된 설계)

| 항목 | 근거 |
|---|---|
| 메뉴·권한 판정에 캐시가 없다 | 노드 사이 일관성과 권한 회수의 즉시 반영 — [MenuService](../../business-core/src/main/java/nuri/business/service/menu/MenuService.java), [AuthorizationSnapshotService](../../business-core/src/main/java/nuri/business/security/authorization/AuthorizationSnapshotService.java) |
| 업로드 악성코드 검사기 구현이 기본으로 없다 | 운영 기동은 검사기를 등록하거나 검사 없이 받겠다고 명시해야 한다 — [UploadContentScanGuard](../../api-server/src/main/java/nuri/api/config/UploadContentScanGuard.java), [운영 문서](../04-operations/upload-malware-scanning.md) |
| 프록시를 거치는 백엔드 요청이 `Connection: close` 다 | 유휴 소켓 재사용이 500 이 되던 것을 막는 선택 — [proxy.ts](../../frontend/src/proxy.ts) 주석 |
| 화면 번역이 로그인·홈·셸·오류 화면뿐이다 | 화면 단위로 완결해서 옮긴다 — [ADR-0063](../02-architecture/decisions/ADR-0063-korean-english-ui-with-screen-completeness.md) |
| 감사 실행기가 포화되면 일반 감사 기록을 버린다 | 최선 노력 설계, 거부를 지표와 경고로 남긴다(민감 감사는 업무 트랜잭션과 묶여 버리지 않는다) — [AsyncConfig](../../foundation/src/main/java/nuri/foundation/core/config/AsyncConfig.java), [#1301](https://github.com/lkindo/egov-enterprise/pull/1301) |
| 서비스 코드만 바꾼 PR 에서 원본의 실 PostgreSQL 스키마 시험이 돌지 않는다 | 생성물 검증이 `schemaValidationTest` 를 돌리고 required `backend-build` 에 집계된다 — [verify-reusable-artifact.mjs](../../scripts/verify-reusable-artifact.mjs), [#1301](https://github.com/lkindo/egov-enterprise/pull/1301) |
| 쪽지 빈 제목을 받는다 | 서버가 "(제목 없음)"으로 다루는 관용 — [#1302](https://github.com/lkindo/egov-enterprise/pull/1302) |
| 댓글을 끈 게시판에서도 기존 댓글을 고치고 지울 수 있다 | [BoardAccessService](../../business-app/src/main/java/nuri/business/service/board/BoardAccessService.java) 주석의 의도 |
| 분류 그룹 삭제가 존재·버전을 확인하지 않는다 | 화면이 "되돌릴 수 없다"고 고지하고, 권한 그룹 삭제는 확인한다 — [#1302](https://github.com/lkindo/egov-enterprise/pull/1302) |
| 대체 보안 구성(`SecurityConfig`)이 느슨한 규칙을 가진 채 남아 있다 | 조건부 빈과 스캔 제외로 운영에서 닿지 않는다 — [SecurityConfig](../../business-core/src/main/java/nuri/business/security/config/SecurityConfig.java) |
| 결재 보완 답변으로 본문이 바뀌어도 앞선 승인이 유지된다 | 승인자에게 바뀌었다고 알리고 이전 본문을 이력으로 남기는 설계 — [InformalSanctionFollowUpCoordinator](../../business-app/src/main/java/nuri/business/service/informalsanction/InformalSanctionFollowUpCoordinator.java) |
| 조직도 깊이 상한(50)이 옮긴 가지의 후손까지 검사하지 않는다 | 상한은 무한 반복 방지용이고 실제 조직은 닿지 않는다 — [DeptManageService](../../business-core/src/main/java/nuri/business/service/department/DeptManageService.java) |
| 게시글 본문을 읽을 때 다시 정화하지 않는다 | 저장 때 서버가 허용 목록으로 정화하고 화면이 DOMPurify 로 한 번 더 거른다 |
| 로그아웃이 서버에서 실패해도 쿠키를 지운다 | 의도된 동작 |
| 운영 프로필에서 루프백 출처를 받는다 | 요청 출처와 서버 이름이 모두 루프백일 때만 통과한다 — [OriginValidationFilter](../../foundation/src/main/java/nuri/foundation/security/filter/OriginValidationFilter.java) |
| 일괄 부서 이동이 보호 계정을 막지 않는다 | 일반 사용자 관리자가 보호 관리자의 부서를 바꿀 수 있는 권한 의미를 유지한다 — [decisions.md](../../.agent/memory/decisions.md#do-not-break-체크리스트-자동-게이트-미커버-확정-규칙) 3항 |
| 시간대 있는 컬럼을 쓰지 않는다, 적용된 마이그레이션을 고치지 않는다 | 같은 체크리스트 7항(KST 벽시계)·4항(적용된 Flyway 불변) |
| 게시판 답글을 등록할 수 없다, 업무 보고에 승인·수신자가 없다 | [ADR-0043](../02-architecture/decisions/ADR-0043-board-publish-flow-and-designated-boards.md) 의 답글 퇴역, 업무 보고는 개인 기록 |

### 5.2 알려진 한계 — 점수에는 반영하되 새 발견으로 세지 않는다

- [known-gaps.md](../../.agent/memory/known-gaps.md) 의 활성 항목 전부(예: 한 설문 제출의 행 잠금 직렬화, 이관 원천 6종 미검증, PostgreSQL 외 DB 인증 중단, 기관코드 앱 쓰기 경로 없음, 생성 프로젝트의 기존 소스 수정 미지원, `style-src 'unsafe-inline'`).
- 다중 API 노드 경계(대시보드 접속 수는 노드별, 요청 한도 기본 저장소는 메모리 등) — [배포 토폴로지 경계](../04-operations/deployment-topology-boundary.md).
- 아래는 known-gaps 밖의 한계다. 고치는 변경에서 지운다.

| 한계 | 근거 |
|---|---|
| 기본 백업이 API·프런트를 멈추고 받는다 | DB 와 첨부를 한 시점에 맞추는 설계 — [backup-consistent.sh](../../scripts/backup-consistent.sh) |
| 경보 수신처 기본값이 비어 있어 경보가 어디로도 가지 않는다 | 기관이 통보 채널을 연결해야 한다 — [alertmanager.yml](../../config/observability/alertmanager.yml) |
| 배포는 컨테이너를 다시 만들어 짧게 중단되고, 헬스 실패 시 자동으로 되돌리지 않는다 | [deploy.sh](../../scripts/deploy.sh) |
| 단일 세션이지만 다른 기기에서 다시 로그인해도 이전 접근 토큰은 만료(최대 1시간)까지 유효하다 | [AuthServiceImpl](../../business-core/src/main/java/nuri/business/service/auth/impl/AuthServiceImpl.java) 주석 |

### 5.3 하지 않기로 한 것 (사용자 결정)

기능 완성도·분야 점수에서 감점하지 않는다. 다시 권하지 않는다.

| 결정일 | 항목 |
|---|---|
| 2026-12-07 | 포매터·정적 분석 도입, 부서 폐지 이력, 행정구역 일괄 적재, 무중단(블루그린) 배포, 자동 업그레이드 키트, 공통코드 표시 순서 컬럼 |
| 2026-12-06 | 배포 때 이미지 출처 증명 검증 — 다시 넣을 조건은 known-gaps `GAP-DEPLOY-001` |
| 2026-11-28 | `UserService` 분할, 시연 화면 둘(패턴 갤러리·테마) 제거 |
| 2026-11-25 | 병합 리뷰 인원 요구 — 단독 운영 리뷰 정책 유지 |
| 2026-11-21 | PostgreSQL 외 DB 벤더의 인증 재개 — `preview` 유지 |

### 5.4 실측된 사실

| 항목 | 결과 | 출처 |
|---|---|---|
| 접속 로그 검색(24개월·500만 행, 기간 없음) | 목록 1~549ms, 건수 191~471ms. 최근 1개월을 주면 목록 24ms·건수 42ms | [#1291](https://github.com/lkindo/egov-enterprise/pull/1291) 의 `EXPLAIN (ANALYZE)` |

## 6. 보고 형식

1. 기준 커밋과 실행한 것·하지 않은 것.
2. 종합점수와 계산식.
3. 세부분야 표 — §2 의 11행을 같은 순서로.
4. 도메인 표 — §4 의 순서로.
5. 발견 목록 — 새 결함 / 알려진 한계 / 판정 목록과 다르게 본 것(새 근거 포함)으로 나눠, 등급·파일:줄·`[확인함]`/`[신호만]` 을 적는다.
6. 직전 회차와의 차이 — 분야별 점수 차이와 원인(코드 변경 / 새로 찾은 결함 / 재분류)을 적는다.

## 7. 여러 모델의 결과를 합칠 때

- 같은 채점표를 썼는지 먼저 본다. 다르면 분야별로만 비교하고 종합점수 차이는 해석하지 않는다.
- 다른 모델의 결함 주장은 소스로 대조한 것만 개선 과제에 올린다. 대조 결과 결함이 아니면 근거와 함께 §5.1 에 더한다.
- 개선 과제는 확인된 결함 → 결정이 필요한 구조 항목 → 측정이 먼저인 것 순으로 나눈다.
