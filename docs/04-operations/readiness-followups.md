# 완성도 후속 보강과 검증 경계

> 이 문서에는 지금도 gap·설정·결정의 근거로 읽히는 절만 둔다. 후속이 끝난 절은 지운다([문서 수명](../README.md)) — 그때의 실측과 경위는 Git 이력과 결정 보관 원문에 있다.
>
> 적용 범위: 여기 인용한 측정값(행 수·부하·리허설·경고 분류)과 OCI 적용·집계 결과는 이 저장소(원본)의 환경에서 잰 것이다. 재사용 생성물에서도 그 수치는 upstream 기록이며 도입 기관의 실측이 아니다 — 도입 기관은 같은 절차로 자기 환경에서 다시 잰다. 절차·설정·점검 방법을 적은 부분(첨부 정합성 점검의 결과 파일과 지속 볼륨 확인 등)은 그 구성에 남은 기능에 한해 도입 뒤에도 그대로 적용한다 — 이관 도구 절의 명령은 재사용 생성물에서 실행할 수 없다. 이관 도구 절이 가리키는 도구 설계와 복구 런북은 재사용 생성물에 싣지 않고 독립 이관 제품(`npm run migration:export`)의 `docs/` 에 싣는다.

## 의존성

애플리케이션 의존성과 Gradle 플러그인 classpath는 별도로 검사한다. 루트 `buildscript`
constraints는 Dependency-Check/Boot 플러그인 경로의 전이 패치 하한을 둔다. 애플리케이션 BOM만
바꾸면 이 경로는 보호되지 않는다. 프런트엔드 전이 의존의 패치는 `frontend/package.json`의
`pnpm.overrides`가 둔다. 두 곳 모두 항목별 사유와 제거 조건은 그 파일의 주석이 정본이다.
상위 패키지가 패치 버전을 직접 공급하면 override 제거 후 실제 해석 결과와 감사를 재검증한다.

GitHub 경고는 선언·전이 그래프와 실제 Gradle 해석 결과를 대조한다. 로컬 패치만으로 원격 경고가
닫혔다고 판정하지 않는다. 재현 절차는 [Dependabot 런북](dependabot-alert-census.md)을 따른다.

## 날짜·입력 계약

`foundation/.../core/validation/Ymd.java`의 달력 정규식이 Bean Validation `@Pattern`에서
OpenAPI와 생성 Zod로 전파된다. 일정 2, 행사 3, 설문지 2, 온라인 설문 2, 업무보고·메모보고·
외부인력 각 1개, 총 12필드가 대상이다. 윤년·월별 말일·0000년·공백을 검사하며 선택 날짜의
null/빈 문자열은 보존한다. 일정·행사·설문지·온라인 설문의 종료일은 시작일보다 빠를 수 없다.
행사 정원은 음수가 될 수 없고, 온라인 설문의 폐기 여부는 Y/N이다.

기존 조회 응답과 쓰기 입력의 차이는 `EventInfoRequest`, `OnlinePollManageRequest`로 표현한다.
조회 데이터가 과거 입력 기준을 따르더라도 관리자가 읽고 보정할 수 있어야 한다.
2026-09-10 OCI 읽기 전용 집계에서 다음 데이터 보정 필요성을 확인했다.

| 대상 | 실측 | 보정 조건 |
|---|---|---|
| `tb_onln_poll_manage` | 3행의 시작일·종료일 모두 길이 8의 `YYYY-MM-` 형태, 숫자 8자리 아님(2026-09-30 재집계도 3행) | 원래 일자를 확인해 수정 화면에서 재입력. 빠진 일을 추정하지 않는다. |
| `tb_event_info` | 107행 중 이름이 null 또는 공백인 행 24개. 2026-09-30 재집계는 25행·공백 0으로 보정 대상이 남아 있지 않다. | 이후 쓰기는 공백 이름을 거부한다. |

이 작업은 OCI 값을 변경하지 않았다. 나머지 대상 날짜의 형식 오류, 행사 음수 정원·기간 역전,
온라인 설문 Y/N 오류는 실측 집계에서 0건이었다. 표본 데이터 값을 문서에 복제하지 않는다.

## API와 화면 연결

설문 템플릿 수정은 상세 API에서 최신 상태를 읽고 유형·설명을 수정하며, 화면에 없는 템플릿
경로는 상세 응답의 값을 보존한다. 조회 실패 시 목록 값을 대신 사용하지 않고 재시도를 허용한다.
생성/수정/삭제의 중복 요청과 겹치는 작업을 막는다.
격리 API·DB와 실제 브라우저에서 수정 후 재조회·새로고침, 숨겨진 경로 값 보존,
삭제 후 404 응답까지 확인했다.

미소비 operation은 11에서 10으로 감소했다. 미소비·화면 고아의 현재 수치는 이 문서가 아니라
[operation census](../../config/governance/operation-consumer-census.json)의 `expected`가 정본이다. 공용 메모리
GAP-WIRING-001 행은 그 수를 다시 적지 않고 원장에 링크한다. 공용 메모리 계약은 라벨 가까이의 수치 표기(조사·기호·
굵게 표시·어순 변형 포함)를 막고, 라벨에서 떨어진 문장 속 서술은 보지 않는다.
이 수치는 이름 기반의 보수적 정적 분석이며 완전한 호출 그래프는 아니다. 예를 들어 다른
서비스의 `updateTemplate` 호출만으로 설문 서비스까지 소비 중인 것으로 집계될 수 있었다.
현재 설문 수정은 실제 화면 호출과 동작 테스트로 확인한다. 새로운 상세 메서드 이름도
`getSurveyTemplate`로 구체화해 다른 템플릿 도메인의 고아 메서드를 가리지 않는다.

나머지 미소비 API를 일괄 연결하지 않는다. 가입·중복 ID 검사는 관리자 계정 발급 결정,
기관코드 상세는 공급 명세, health 경로 폐기는 배포 환경 확인에 묶여 있다. 알림·일정·메뉴·
통계의 별도 단건/평면 조회는 현재 화면의 목록·범위 조회와 목적을 대조해야 한다.
관리자 메일 이력에 본문 조회를 붙이는 것은 프라이버시 경계(관리자 메일 이력은 발신 기록만 보이고 본문·첨부를 보이지 않는다)를 위반한다.
원장은 [operation census](../../config/governance/operation-consumer-census.json)와
[활성 gap](../../.agent/memory/known-gaps.md)의 GAP-WIRING-001이다.

[라우트 기능 원장](../../config/ui-route-capabilities.json)의 동작 열거는 서버가 그 동작을 처리한다는 뜻이 아니다. 화면 관리(`program.screen-list`)는 원장에 `dataSource: admin-menus-api` 와 `search`·`paginate`·`sort` 를 함께 적지만, 서버에서 읽는 것은 메뉴 연결 상태(`getMenuStructure`)뿐이다 — 화면 목록은 생성된 화면 목록(`SCREEN_REGISTRY`)이고 검색·쪽 나누기·정렬은 브라우저가 한다(`filterScreens`·`slice`). 이 화면에 서버 검색·페이징이 있는 것으로 읽지 않는다.

## 실시간 연결 표시 정정 (2026-09-27)

업무 홈 실시간 카드 이름을 정한 2026-09-26 결정의 승인 의도는 화면이 서버가 제공하는 값의 의미를 정확히 표시하는 것이다.
그 결정의 “1분마다 초기화되지 않는 재기동 이후 누적 연결”이라는 구현 전제는 현재 코드와 다르다.
[RealTimeDashboardService](../../business-app/src/main/java/nuri/business/service/dashboard/RealTimeDashboardService.java)는
새 WebSocket 연결마다 `visitsPerMinute`를 늘리고, `resetVisitsCounter`의 60,000ms 고정 주기에서 0으로 초기화한다.
동시에 유지하는 `activeUsers`는 현재 연결 세션 수다. 둘 다 해당 서버 인스턴스의 값이며 고유 사용자 수가 아니다.

[실시간 카드](../../frontend/src/components/features/dashboard/RealTimeDashboard.tsx)는 이를
“새 연결(이 서버, 1분마다 초기화)”와 “마지막 초기화 이후 연결 횟수”로 표시한다.
집계 방식·초기화 주기·이벤트 필드는 유지한다. 최근 60초 이동 구간이나 전 서버 합산으로 해석하지 않는다.
원래 승인 기록은 보존하고 구현 전제와 표시 문구를 이 후속 근거로 정정한다.
검증 경계는 [서버 초기화 테스트](../../business-app/src/test/java/nuri/business/service/dashboard/RealTimeDashboardServiceTest.java)와
[초기화 전후 프레임 표시 테스트](../../frontend/src/components/features/dashboard/__tests__/RealTimeDashboard.test.tsx)다.
이 코드는 스케줄러가 운영에서 지연 없이 실행된다는 실측 증거까지 제공하지는 않는다.

## 화면 문구 규범 편차

2026-09-15 화면 용어 원장의 계약 수준 규범 검토에서 확인했지만 그 변경에서
고치지 않은 편차다. 결함으로 고친 것은 `mustNotImply` 위반, 미측정의 0 표시, 기능을 과장하거나 대상을 잘못 부르는
용어뿐이다. 아래는 필수 정보가 빠졌지만 잘못 암시하지는 않는 문구, 예외 검토가 필요한 용어, 소유자 결정이
필요한 항목이다. 원장 `reviewBy`의 다음 규범 검토에서 화면별로 처분하며 일괄 치환하지 않는다.

| 분류 | 대표 위치 | 규범 | 처분 조건 |
|---|---|---|---|
| 날짜 형식 | 원시 `yyyyMMdd`: 포상·메모보고·업무 허브 보고·기관코드·외부인사 목록. 점 구분: 부서 일정·행사·주소록·게시판 템플릿·설문 관리. 전송 원문: 쪽지 목록, 로그 내보내기(2026-11-07 확인: 사용자 로그 내보내기는 저장 형식 `yyyyMMdd` 를 그대로 쓴다). 가드 밖 표기: 일정 상세 제목 `yyyy년 M월 d일 (E)` | `formatRules.date`, `formatRules.time.dateTimeDisplay` | 날짜 표기 가드가 템플릿 조합 구분자를 보도록 넓히면서 함께 고친다 |
| 시간대 고지 | 로그·예약 화면(게시글 작성의 예약 게시 안내 포함), 메일 발송 화면의 로케일 시각 | `formatRules.time.zoneDisclosure` | 화면·내보내기마다 기준 시간대 한 번 |
| 파괴적 확인 | 권한 그룹 편집·프로그램 등록·부서 권한·결재 반려의 기본 `확인` 버튼, 기안 취소 옆의 `취소` 닫기. 2026-11-07 새 사례: 부서 삭제·일정 삭제 확인이 되돌릴 수 없다는 사실과 결과(부서 공유 일정은 부서원 달력에서도 사라진다)를 말하지 않는다(`confirmText` 는 충족) | `actionRules.destructive-action` | 확인 대화 가드를 `confirmText` 검사로 넓힐지 결정 |
| 안내용 확인 대화 | 게시판 목록의 영구 삭제 불가 안내 | `actionRules.verb-object` | toast·단일 버튼 모달 |
| 대기·저장 라벨 | 여론조사 등록 대화상자의 `저장 중…`(평소 라벨 `설문 등록`). 2026-11-15 해소: 부서·사용자 폼·온라인 매뉴얼·게시판 추천의 대상 없는 `처리 중…`(대상을 붙였다), 조직 계층·공통코드 저장 토스트의 `동기화`, 보안 그룹 등록 단추의 `배포`, 화면 대기 문구 `로딩 중` — `로딩 중`·대상 없는 `처리 중…` 은 ESLint `no-restricted-syntax` 가 0건에서 막는다 | `actionRules.pending-action` | 해당 폼 수정 시 |
| 허브 | 협업·공통코드·결재·모니터링 제목과 breadcrumb, 메뉴 9010100 이름, 템플릿 표시 이름 `지식 허브`, 사용자 관리의 `조직 정책 편집 기능은 이 허브가 아니라…` | `term-hub` | 메뉴 이름은 메뉴 결정과 Flyway, 화면 제목은 화면별 |
| 장식용 기술 용어 | 관리자 화면의 `아키텍처`·`프로토콜`·`코어`·`명세`(배너 수정 영역 이름 `배너 명세 수정` 등). 2026-11-15 해소: 공통코드 상세 코드 대화상자 제목(`상세 코드 수정`·`상세 코드 등록`)과 필드(`사용 여부`·`설명`), 보안 그룹 수정 알림, 팝업 상태 라벨(`사용 상태`), 문자 발송 화면 제목·안내 | `term-architecture-protocol-core` | 대상 독자·의미 예외 검토 또는 결과 중심 표현 |
| 영문·약어 | 게이지 임계 배지. 2026-11-15 해소: 모니터링 게이지 제목(`CPU 사용률`·`메모리 사용률`, e2e 함께 갱신), 사용자·공통코드·배너·팝업 폼의 괄호 영문 이중 표기, 로그인 정책의 `USER_ID`·`BLOCK_ACCOUNT_ACCESS`, 로그 검색 안내의 `사용자ID · 접속IP`(→`로그인 ID · 접속 IP`), 거버넌스 하네스 시연 탭의 영문 제목. 2026-11-07 새 사례: 전체 결과 내보내기 상한 토스트의 `export`·`-하십시오`(공용 full-result-export), 여론조사 목록의 `SN:`, 로그 메뉴 넷의 괄호 영문(`상세 사용자 로그 (User)` 등 — 메뉴 결정과 Flyway), 관리자 홈 요청자 칸의 `ANONYMOUS` | ADR-0002, `term-standard-acronyms` | e2e 갱신과 함께 |
| 필수 정보 누락 | 실패한 작업 없이 서버 메시지만 보이는 오류(일정 삭제 실패 포함), 대체 경로 없는 미지원 고지(업무 홈 게시판 카드의 `지금 이 게시판을 운영하지 않습니다.` 포함), 홈 권한 안내의 문의 경로, 목록 수준 403 을 일시 오류로 보이는 공용 오류 표시. 2026-11-07 새 사례: 사용자 관리 토스트 `상태 변경 중 오류 발생`·`부서 이동 중 오류 발생`·`구조 저장 중 오류 발생`(저장하지 않은 끌기 순서가 남는다는 말이 없다)과 `…중 오류가 발생했습니다.` 계열, 상세 조회 실패 때 이유 없이 비활성인 `정보 수정`, 공용 오류 표시의 보이는 글자 `다시 시도` 와 다른 접근 이름 `데이터 다시 불러오기` | `server-error`·`unavailable`·`permission-denied` | 화면별 |
| 서버 메시지 규칙 | 가이드 §5 의 "서버 메시지를 그대로 보여 주지 않는다" 와 업무함 관리 대화상자(삭제 실패 메시지를 그대로 드러낸다)·결재자 지정·응답 있는 항목 삭제 거부의 서버 문구 표시 | 소유자 결정 | `Accept-Language` 전달을 확인한 뒤 가이드나 결정을 정정 |
| route capability 원장 | 부재·검색·알림 health·결재·재가 엔진 상태 행의 낡은 판정, 알림 목록 capability 표시 이름 ⚠ 이 중 부재 행은 2026-09-23, 결재 허브·결재 기안 행은 2026-10-13 에 낡은 판정만 정정했다 — 결재 허브의 지표(demo) 판정과 서버 검색 미지원 판정, 결재 기안의 목업 판정을 걷었다. 두 행의 나머지 동작 목록은 다시 대조하지 않았고 빠진 동작이 있다(회수·재알림·결재자 변경·보완 요청과 답변·참조자 추가·재상신·임시저장). 나머지(검색·알림 health·재가 엔진 상태, 알림 목록 표시 이름)는 그대로 남는다. | `normativeSources` | route 원장 소유자 재검증 |
| 한 화면의 두 이름 | 여론조사 관리(목록·단추 `여론조사`, 등록 대화상자 `설문`, 유형 `투표` 와 같은 화면의 별도 제품 `온라인 투표 관리`, 문서 제목 `설문 관리`·메뉴 `설문·투표 관리` — 화면 용어 원장의 소유자 결정(`accepted-by-owner`) 문자열과 E2E `SurveyPage.ts` 를 함께 고친다), 업무 홈 로딩 제목 `통합 대시보드`, 일정 문서 제목 `일정 관리`, 사용자 폼 `연락처` 대 상세 `휴대전화`·`사무실 전화`, 부서 폼 `부서 설명명세`·`부서 명칭` 대 오류 `부서명`, 사용자 로그 화면 대 내보내기 머리글(`서비스설명`↔`서비스명`, `메소드명`↔`메서드명` — `메소드명` 은 화면 용어 원장의 소유자 결정 문자열). 관리자 홈 감사 이력 3종은 2026-11-07 해소(머리글 `최근 실패 요청`·카드 `실패 요청 기록`, 푸터는 건수만) — 행정 구역 코드(메타 제목·중복 PageHeader 제거·라우트 원장 `행정 구역 코드 관리`)와 투표 참여(메타 제목·로딩 h1·본문 h1·breadcrumb `투표 참여`)는 2026-10-16 통일 완료 | `term-hub`·ADR-0002 | E2E 갱신과 함께 정본 이름 하나를 정한다 |
| 한 용어의 두 표기 | 2026-10-16 해소 — 온라인 투표 관리의 `설문 명`→`설문명`, 게시판 마스터 설정 모달 설명의 `게시판 이름·설명`→`게시판 명칭·소개`로 화면 내 정본 통일 | `term-standard-acronyms` | 완료 |
| 파괴 동사 불일치 | 게시판 마스터 한 화면의 `영구 물리삭제`·`영구 삭제`·`완전 말소`, `일괄 비활성`↔`비활성화 처리 중...` | `actionRules.destructive-action`·`verb-object` | 화면 단위로 동사 하나를 정한다 |
| 불러오는 중 0건 | 셸 툴바 총 건수를 `\|\| 0`·`?? 0`·빈 배열 길이로 만들고 오류만 거르는 목록은 첫 조회가 끝나기 전 `총 0건` 을 보이고 읽어 준다. 2026-11-07 시범 셋(사용자 로그·여론조사·일정)과 로그 화면 넷(웹·로그인·개인정보·시스템)·행사 관리를 고쳤고, 2026-11-08 남은 후보를 화면별로 다시 읽어 열넷(스크랩·게시판 관리·게시판별 게시글·외부 인사·메모 보고·포상·로그인 정책·온라인 투표·행정 구역 코드·기관 코드·후속 작업·감사 일지·정책·SMS)과 같은 결함의 통합 로그·쪽지함을 고쳤다 — 받은 값이 없으면(조회 중·오프라인 일시 정지·실패) 비우고, 서버 선채움·이전 결과는 그대로 보인다. 같은 응답으로 센 툴바 요약(게시판 관리의 이 페이지 사용 수·메뉴 연결 고지, 메모 보고의 미열람 수, 온라인 투표의 진행중 수, 로그인 정책의 페이지 요약, 쪽지함 탭 배지)과 감사 일지 내보내기 잠금도 같이 가렸다. 포상·행정 구역 코드·기관 코드는 서버 선조회 실패를 빈 페이지(total 0)로 넘기던 것을 null 로 바꿔, 실패와 성공한 빈 첫 페이지(확인된 0건)를 가른다(외부 인사와 같다). 다시 조회가 실패하면 이전 값도 비운다(표가 오류를 먼저 보인다). 템플릿은 서버가 받은 목록으로만 그리므로(Suspense) 결함이 아니다. 남은 것: 오프라인으로 멈춘 조회에서 표가 `loading={isLoading}`(false)이라 빈 상태 문구(`등록된 … 없습니다`)를 보인다 | `loading` 의 `mustNotImply`·`formatRules.number.unknownAsZero` | 표의 빈 상태 문구는 셸·표가 조회 상태를 받는 공용 경로를 정할 때 함께 고친다(화면별 일괄 치환 금지) |
| 중복 실패 알림 | 화면 안에 실패를 보이는 조회가 전역 실패 토스트도 띄운다: 사용자 관리의 사용자 표·부서 트리·부재 경고(호출에 `suppressErrorToast` 없음), 게시글 작성의 게시판 선택지·게시판 정보·첨부 목록 조회 | [가이드 §5](../03-guides/frontend-content-style.md#5-오류와-회복-문구) | 해당 조회를 고칠 때 화면 쪽 표시만 남긴다 |
| 내용 없는 상호작용 | 관리자 홈 실패 요청 타임라인의 펼침 카드(펼칠 상세가 없는데 첫 행이 펼친 상태로 알려진다)와 검색(0건일 때 결과 없음 문구·초기화가 없고 푸터 건수는 그대로) | `unsupported-action`(G10)·`filtered-zero` | 타임라인이 상세를 받거나 펼침을 걷을 때 |
| 숫자·단위·보조기술 고지 | 업무 홈 카드 `실시간 연결 세션(이 서버)`·`오늘 등록된 글` 값의 단위 없음, `${count}건` 의 ko-KR 포매터 미사용(1,000 이상에서 구분 기호 없음), 일정 표의 접근 이름 기본값 `데이터 목록`, Skeleton 만 그리는 로딩(업무 홈 게시판·실시간 구역) | `formatRules.unit`·`formatRules.number.formatter`·`loading` | 해당 카드·표 수정 시 |
| 입력 안내와 표기 | 사용자 폼 휴대전화 자리표시자 `010-0000-0000` 과 최대 11자(하이픈 형식을 끝까지 칠 수 없다), 로그인 자리표시자의 말줄임표와 종결형 혼용, 타임라인 자리표시자 `검색..`, 게시글 임시저장 복구 대화의 `임시저장 데이터`↔`초안` 과 `새로 작성` 의 결과 미고지, 업무 홈 `새 공지사항이 없습니다.`(최근 5건이라 '새' 가 범위를 좁힌다), 설문 이름이 없을 때의 `N번 설문` | `validation-error`·가이드 §2.3·§2.4 | 해당 화면 수정 시 |
| 은유·콘솔 용어 | 게시판 마스터의 `마스터 아이템`·`메타 정보`·`작업 컨트롤`·`생성 마법사`(e2e 고정. `콘솔`은 2026-10-23 V2_138 로 메뉴 이름과 머리말을 '게시판 관리'로 바꿔 정리했다), 결재 양식 허브의 `아키텍처` | `term-architecture-protocol-core` | e2e·메뉴 시드와 함께 바꾼다 |

## 정기 첨부 점검

운영 프로파일은 매일 03:15 Asia/Seoul에 읽기 전용 점검을 실행한다.
`ATTACHMENT_INTEGRITY_ENABLED=false`로 끌 수 있고, cron과 `MAX_ITEMS`는 각각
`ATTACHMENT_INTEGRITY_CRON`, `ATTACHMENT_INTEGRITY_MAX_ITEMS`로 조정한다(기본 50,000).
전용 단일 스레드 executor를 사용해 대시보드 등의 공용 스케줄러를 점유하지 않는다.

파일 점검은 DB/저장소 열거 항목 수와 I/O 사이의 60초 경과를 검사한다. DB 트랜잭션도
60초 timeout을 둔다. 저장소 드라이버가 한 번의 I/O에서 멈추는 시간을 강제로 보장하는 것은
아니므로 네트워크 스토리지는 별도 드라이버 timeout도 설정해야 한다. 상한에 도달한 실행은
부분 결과를 성공으로 반환하지 않는다.

업무 참조 점검은 활성 `AttachmentSourceContributor`의 숫자 참조와 팝업의 두 파일 URL
형식을 대조한다. 개인정보 값·원본 파일명은 결과에 넣지 않는다. 접근권을 부여하지 않는
파생 다운로드 이력은 업무 참조 점검에서 제외하며, 인가 정책 자체는 바꾸지 않는다.
OCI에서 대상 11종의 물리 컬럼을 확인했고, 2026-09-10 집계 당시 대조할 업무 참조 값은
0건이었다. 누락 참조 탐지는 격리 PostgreSQL의 정상/누락 숫자·URL 참조로 별도 검증한다.

결과는 `storage/diagnostics/attachment-integrity/latest.json`과 `last-complete.json` 두 개다.
전자는 실패·미완료도 기록하고 후자는 완주한 결과만 갱신한다. 기존 Compose의 `/app/storage`
볼륨 아래에 있어 컨테이너 교체 후에도 유지된다. `ATTACHMENT_INTEGRITY_REPORT_DIRECTORY`로
위치를 바꾸면 지속 볼륨 내부인지 확인한다. 심볼릭 링크를 통과하는 기록 경로는 거부한다.

`nuri.attachment.integrity.runs{outcome=...}` 카운터의 PASS/DRIFT/INCOMPLETE/FAILED/REPORT_FAILED를
수집한다. 고아 후보는 커밋 전 업로드일 수 있으므로 자동 삭제하거나 확정 유실로 취급하지 않는다.
파일·업무 행·권한·보존 기간은 이 점검으로 변경하지 않는다. 운영에서 실제 실행됐다는 증거는
해당 환경의 결과 파일과 메트릭으로 확인한다.

## 혼합 부하와 장애 복구

재현 명령은 `./gradlew compileJava :api-server:readinessRuntimeClasspath -I scripts/readiness-runtime-classpath.gradle`
후 `node scripts/run-isolated-readiness.mjs`다. 설치된 k6, Docker, Java와 e2e 시드용
`TEST_USERNAME`/`TEST_PASSWORD` 환경변수가 필요하다. `K6_BINARY`로 실행 파일 위치를 지정한다.
8080 포트가 사용 중이면 중단하고, 새 loopback PostgreSQL만 생성한다. 기존 `.env`나 운영 DB
접속 설정은 적재하지 않는다. 컨테이너 소유 label을 확인한 뒤 장애를 주입하며 종료 시 제거한다.

5 VU smoke 후 60초 증가·60초 유지·15초 감소로 최대 100 VU를 실행한다. 매 반복은 사용자
목록·대시보드를 읽고, 다섯 반복마다 일정 생성→조회→수정→재조회→삭제→404 확인을 수행한다.
HTTP 성공뿐 아니라 실제 저장 결과를 검사하며, `checks == 1`, HTTP 오류율 <1%, p95 <1초가
종료 코드에 연결된다. 의도적으로 잘못된 HTTP 200 본문을 돌려주는 대조 서버에서 k6가
종료 코드 99로 실패하는 것도 확인했다.

2026-09-10 격리 Windows/Java 21/PostgreSQL 17, Hikari 최대 10의 첫 실행은 요청 15,429건,
check 24,930건, 오류율 0%, p95 41.93ms였다. 최종 소스로 백엔드·프론트 전체 검사와 함께
재실행한 결과는 요청 14,575건, check 23,534건, 오류율 0%, p95 180.01ms, 최대 779.98ms다.
두 실행 모두 남은 합성 일정은 0건이다. 동시 작업 조건이 다르므로 성능 증감 비교나 운영
데이터 규모·500/1000 VU 용량 보장의 근거로 사용하지 않는다.

장애 단계는 별도 API 프로세스의 풀을 2개로 제한한다. 두 연결의 DB lock 대기를 관측한 뒤
추가 요청의 실패를 검사하고, DB pause/unpause도 실행한다. `--recovery-only`는 혼합 부하를
생략하고 이 단계만 재현한다. JDBC connect/socket timeout은 격리 시험 프로세스에만 설정한다.

실측에서 JWT 자체가 유효해도 사용자 DB 조회 예외를 삼켜 401이 되는 경로를 발견했다.
`JwtAuthenticationFilter`는 저장소/트랜잭션/인증 서비스 장애에 503과 `Retry-After: 5`를 반환한다.
쿠키를 제거하지 않고 체인을 중단하며, 실제 잘못된 자격의 인증 거부는 유지한다. 프론트의
503 처리도 재발급·로그인 이동을 일으키지 않는지 검사한다. 재검증에서는 두 장애 모두 약
3초 후 503, 복구 후 같은 토큰으로 30~34ms의 정상 PageResponse를 확인했다.

## 이관 원천 탐색의 실제 Oracle 실측

Oracle Free 23.26.3과 ojdbc11 23.26.3에서 메타데이터 탐색을 확인했다. 컬럼 기본값·권한·파티션과 제한 계정의 PARTIAL 판정은 드라이버 시험에서 다룬다. 이 범위는 탐색에 한정된다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-원천-탐색의-실제-oracle-실측)

## 이관 Oracle 후속 단계 실측

Oracle Free 합성 환경에서 탐색·계획·검토·검증·DRY_RUN, 대상 변경 거절과 엔진 복구를 리허설했다. 공개 workflow COMMIT에는 `UNVERIFIED` 차단이 적용된다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-oracle-후속-단계-실측)

## 이관 MySQL 후속 단계 실측

MySQL 8.4.11과 Connector/J 26.7.0의 격리 환경에서 메타데이터·DRY_RUN·엔진 재개를 관찰했다. 제한 권한의 가시성과 재시작 사이 동일 스냅숏은 도입 환경에서 확인한다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-mysql-후속-단계-실측)

## 이관 MariaDB 후속 단계 실측

MariaDB 11.4.13과 Connector/J 3.5.10의 격리 환경에서 권한·DRY_RUN·엔진 복구를 확인했다. 실제 freeze와 대용량 처리량은 도입 환경에서 검증한다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-mariadb-후속-단계-실측)

## 이관 SQL Server 후속 단계 실측

SQL Server 2022와 Microsoft JDBC Driver 13.6을 사용해 드라이버 결속, 공개 DRY_RUN과 COMMIT 거절, 엔진 복구를 확인했다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-sql-server-후속-단계-실측)

## Tibero 및 Oracle 19c 실행 환경 점검

Tibero 7.2.6은 JDBC 드라이버를 확인했고 라이선스와 발급 호스트 이름이 없어 실행 검증이 막혔다. Oracle 19c는 폐기용 커뮤니티 이미지에서 리허설했으며, 도입 기관이 사용할 공식 배포 환경은 별도로 확인한다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#tibero-및-oracle-19c-실행-환경-점검)

## 이관 Oracle 19c 후속 단계 실측

Oracle 19.3 폐기용 환경에서 승인 workflow, 패키징 CLI, 엔진 복구를 리허설했다. 도입 환경의 버전·드라이버 조합은 별도 검증 대상이다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-oracle-19c-후속-단계-실측)

## 이관 Oracle Free 표준화 리허설

합성 원천을 대상으로 표준 용어 원장·매핑 생성, 공개 DRY_RUN과 내부 엔진 적재를 분리해 검증했다. 업무 데이터의 승인된 전환 근거는 기관에서 확보한다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-oracle-free-표준화-리허설)

### O2 — 분할·조회·보관 덤프·load 안 대사(ADR-0029 L4)

[ADR-0029](../02-architecture/decisions/ADR-0029-legacy-standardization-migration.md) · [후속 시험 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#o2--분할조회보관-덤프load-안-대사adr-0029-l4)

## 이관 CUBRID 실행 환경과 검증 경계

격리 환경에서 CUBRID 11.4.6과 JDBC 11.3.1을 확인했다. 이관 어댑터는 `UNVERIFIED/MANUAL_ONLY`이며 공개 COMMIT을 차단한다. [현재 지원 범위](../02-architecture/legacy-migration-tool-design.md#source-adapter와-discovery-범위) · [실측 원문](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#이관-cubrid-실행-환경과-검증-경계)

## 이관 프로세스 종료와 큰 필드

`./gradlew :migration-tool:test --tests '*EtlCrashRecoveryPostgresIntegrationTest'`는 별도 JVM을
실제로 강제 종료한다. 격리 PostgreSQL에 1,501행, 최대 1MiB binary 필드와 대형 Unicode text,
합계 30MB를 넘는 payload를 만들고, 자식 JVM heap은 128MiB로 제한한다.

첫 500행과 체크포인트가 커밋된 뒤 다음 청크의 DB 작업을 대기시켜 JVM을 종료한다. 미완료
청크가 남지 않는지 확인한 다음 새 JVM으로 재개하고 전체 값의 일치, 재반복의 무중복,
바이너리 변조의 검증 실패를 확인한다. `EtlPartialLoadRecoveryPostgresIntegrationTest`의
일반 오류 후 재개 시험도 함께 유지한다.

Gradle `test`와 PIT의 minion JVM 모두 `migration.drill.classpath`를 전달한다. 전달이 빠지면
테스트 자체가 실패하며, 기존 PostgreSQL 종료·재개 검사는 PIT에도 계속 포함한다. 자식 JVM은 별도로
실행되므로 그 프로세스의 코드를 PIT가 변이했다는 뜻은 아니다. 동일 JVM의 검증·변환 단위
테스트가 각 변이 분석 범위의 탐지율을 책임진다.

이것은 PostgreSQL text/bytea와 ETL·체크포인트 엔진의 복구 증거다. 다른 vendor의 JDBC
Blob/Clob 스트리밍, GB/TB 규모, 운영 승인·cutover 전체 절차를 검증했다는 뜻은 아니다.
실제 도입 DB의 버전·최소권한·스냅샷·LOB 형식에 대한 도입 시험은 계속 필요하다.

## 클라이언트 IP 신뢰 경계 리허설

2026-09-14에 운영 오버레이(`docker-compose.yml` + `docker-compose.prod.yml`)를 격리 Docker 스택으로 올려
[ADR-0019](../02-architecture/decisions/ADR-0019-client-ip-trust-boundary.md)의 경계를 전체 경로로 실측했다.
환경은 Windows Docker Desktop 29.1이다. 이 PC의 기존 컨테이너·네트워크와 겹치지 않게 저장소 밖 오버레이로
컨테이너 이름·서브넷(172.29.50.0/24)·루프백 호스트 포트만 바꿨다. edge 덮어쓰기, Next 비공개,
`TRUSTED_EDGE_PROXY`, `SPRING_PROFILES_ACTIVE: prod`는 그대로 뒀다.

재현 순서는 다음과 같다. 비밀값은 폐기용으로 생성해 파일로만 전달한다.

1. 현재 작업 트리로 api·frontend 이미지를 빌드한다.
2. 새 운영 DB이므로 [인가 전환 런북](authorization-cutover-runbook.md)과 같은 순서를 따른다.
   앱의 Flyway를 `SPRING_FLYWAY_TARGET=2.99`로 실행하고, 폐기용 표식 해시로 Contract SQL을 실행한 뒤 스택을 올린다.
3. 네트워크 안의 고정 주소(172.29.50.200) 컨테이너와 호스트에서 초기 관리자로 로그인한다.
   성공 로그인만 `tb_login_log.lgn_ip_addr`에 남으므로 그 값을 판정에 쓰고,
   `tb_login_policy.ip_addr`로 허용 IP를 하나만 둔 뒤 거부 여부를 본다.

| 경로 | 수정 전(신뢰 = 서브넷 /24) | 수정 후(신뢰 = Next 고정 주소 /32) |
|---|---|---|
| 컨테이너 → edge, 위조 XFF | 실제 주소 기록 | 실제 주소 기록 |
| 호스트 → edge, 위조 XFF | 게이트웨이 주소 기록(위조 무시) | 같음 |
| 호스트 → api 공개 포트, 위조 XFF | **위조 IP 기록** | 게이트웨이 주소 기록 |
| 컨테이너 → api:8080, 위조 XFF | **위조 IP 기록** | 실제 주소 기록 |
| IP 제한: 호스트 → edge, 허용 IP로 위조 | 403 | 403 |
| IP 제한: 호스트 → api 공개 포트, 허용 IP로 위조 | **200(우회)** | 403 |
| 컨테이너 → Next:3000 직접, 위조 XFF | 위조 IP 기록 | 위조 IP 기록(잔여 위험) |

원인은 신뢰 대역에 도커 게이트웨이가 포함된 것이다. 공개 포트로 직접 온 요청은 Docker Desktop·rootless Docker·
호스트 루프백 경유에서 출발지가 게이트웨이 주소로 바뀐다. 그래서 Next 컨테이너에 고정 주소를 주고 운영
`TRUSTED_PROXIES`를 그 /32 하나로 좁혔다. 동적 할당은 `ip_range`로 분리하고, 게이트웨이는 명시한다.
`ip_range`를 주면 도커가 게이트웨이를 그 구간 첫 주소로 잡는 것도 이 리허설에서 확인했다.
`ConfigSafetyLinterTest`가 이 정합과 위반 형태 12종을 고정한다.

남은 경계는 다음과 같다.

- egov-net 안의 다른 컨테이너가 edge를 거치지 않고 Next에 직접 요청하면 위조 XFF가 전달된다.
  Next는 edge만 도달한다는 네트워크 가정에 의존한다. 스크레이퍼 등 부가 컨테이너를 같은 네트워크에 둘 때 이 가정이 약해진다.
- 기존 배포에 `ip_range`를 더하면 compose가 네트워크를 다시 만들어야 하므로 점검 창에서 `down` 뒤 `up`으로 반영한다.
- 운영 호스트의 실제 LB·TLS 종단·Linux iptables 경로와 IPv6는 이 리허설 범위 밖이다.

## ZAP 주간 스캔 경고 분류

주간 실행 `35489408892`(2026-09-20, 리포트 아티팩트 `zap_baseline_frontend`·`zap_fullscan_api`)의
WARN-NEW 11건을 인스턴스 근거까지 열어 전수 분류했다. 이 워크플로는 2026-08-02 이후 매주 성공했지만
경고를 사람이 읽은 기록이 없었다 — WARN 은 빌드를 막지 않으므로 신호가 쌓이기만 했다.

### 수리한 것

| 규칙 | 실측 근거 | 조치 |
|---|---|---|
| `10024` 민감정보 URL 노출 | 스캐너가 `/login?password=…&userId=…` 를 실제로 만들어 냈다. 로그인 `<form>` 에 `method` 가 없어 HTML 기본값이 GET 이었다. | 폼에 `method="post"`. `handleSubmit` 이 `preventDefault` 하므로 하이드레이션 뒤 동작은 불변이고, 그 전 제출만 URL 에 값을 남기지 않게 된다. |
| `90004` COOP 부재(프런트 3건) | 문서 응답에 `Cross-Origin-Opener-Policy` 가 없었다. | `same-origin` 을 문서 응답 공통으로 부여한다. 새 창 링크 3곳은 이미 `rel="noopener noreferrer"` 라 동작 변화가 없고, 규율이 개별 링크에서 문서 단위로 올라간다. |
| `90004` CORP 부재(API 1건) | `/v3/api-docs` 에 `Cross-Origin-Resource-Policy` 가 없었다. | `same-origin`. 브라우저가 이 서버 바이트를 직접 `<img src>` 로 읽는 경로가 없다(첨부는 전부 인증 axios → object URL) 하고 CORS fetch 는 이 헤더의 대상이 아니라 안전하다. |

분류 중 ZAP 이 지목하지 않은 결함 하나가 함께 드러났다 — 두 CSP 가 `report-to csp-endpoint` 를
선언하는데 그 그룹을 정의하는 `Reporting-Endpoints` 헤더가 저장소 어디에도 없어 **최신 리포팅
경로가 선언만 있고 동작하지 않았다.** 수집기는 이미 `application/reports+json` 을 파싱하고 있었으므로
빠진 것은 그룹 정의 하나였다. 선언·그룹 정의·수집기 세 자리가 같은 경로를 가리키는지는
`csp-policy` 계약이 묶는다.

### URL-state census 가 같은 자리를 다르게 판정하고 있었다

`method="post"` 를 넣고 census 를 재생성하자 기록 하나가 사라졌다(form-producer 55 → 54).
지워진 `URL-B5F403F23CA8B7` 은 이 로그인 폼을 `form-producer`·`intercepted-submit` 으로 분류하고
`currentBehavior` 에 이렇게 적고 있었다 — *"Form submission is intercepted before native navigation
(named-handler-prevent-default); no URL state is emitted."*

그 문장은 **하이드레이션 뒤에만 참이다.** census 는 소스의 `preventDefault` 를 보고 "URL 상태가
나오지 않는다" 고 판정했고, 스캐너는 그 판정이 성립하지 않는 창에서 실제로 그 URL 을 만들어 냈다.
정적 분석이 런타임 가정을 사실로 승격한 형태이며, 같은 축의 다른 `intercepted-submit` 기록도
같은 가정 위에 있다 — 이 절은 그 사실을 남기고 일괄 점검은 하지 않는다.

### 기록하고 유지하는 것

| 규칙 | 판정 근거 |
|---|---|
| `10055` style-src unsafe-inline (10) | [GAP-FE-001](../../.agent/memory/known-gaps.md) 의 accepted-risk. 재개 조건은 sonner 의 nonce 지원 또는 교체이며 `csp-policy` 계약이 세분화 시도를 red 로 잡는다. |
| `10049` Non-Storable Content (8) | nonce CSP 가 전 페이지를 동적 렌더로 돌린 결과의 `no-store`([프런트엔드 헌법 제10조](../../.agent/knowledge/frontend-ux-constitution/artifacts/constitution.md)). 의도한 동작이다. |
| `10094` Base64 Disclosure (5) | 근거가 CSS module 해시 클래스명과 생성 operation 이름이다. 오탐이지만 우리 응답 내용을 보는 규칙이라 끄지 않는다 — 진짜 base64 노출이 생기면 같은 규칙이 말해야 한다. |
| `10019` Content-Type 부재 (2) | `/help` 는 307 리다이렉트, `/sitemap.xml` 은 라우트가 없어 404 다. 둘 다 본문 없는 응답이다. |
| `10031` 사용자 제어 HTML 속성 (2) | `redirect` 파라미터다. `resolveInternalRedirect` 가 내부 절대경로만 통과시킨다. |
| `10111` 인증 요청 식별 (1) | 로그인 폼을 찾았다는 정보성 보고다. |
| `40042` Spring Actuator 정보 노출 (1) | `/actuator/health` 의 `{"status":"UP"}`. health probe 는 DB·디스크 indicator 까지 보는 이 경로로 두기로 결정했고, 운영 오버레이는 actuator 를 앱 포트에 노출하지 않는다. |
| `10104` User Agent Fuzzer (5) | 스캐너가 User-Agent 를 바꿔 응답 차이를 보는 정보성 규칙이다. |

`90005`(Sec-Fetch-* 부재, 12건)만 [.zap/rules.tsv](../../.zap/rules.tsv) 에 `IGNORE` 로 등재했다 —
그 헤더는 브라우저가 요청에 붙이는 것이고 ZAP 의 클라이언트는 붙이지 않으므로 응답 쪽에서
고칠 대상 자체가 없다. 나머지는 WARN 으로 남겨 다음 실행에서도 보이게 한다.

### 이 분류가 증명하지 않는 것

이 스캔은 **미인증 공개 표면**만 본다(baseline 40 URL · full 8 URL). 로그인 뒤 관리자 화면은
대상이 아니며, 인증 ZAP 증거는 [기관 채택 수명](../03-guides/governance-review-lifecycle.md#3-온라인-제품의-기관-도입)의
`operational-assurance` 통제로 이전했다. WARN 이 0 이 되는 것도 목표가 아니다 — 유지 판정한
8건은 다음 실행에서도 그대로 보고된다.

### API 스캔이 API 를 스캔하지 않고 있었다 (2026-09-24)

위 분류의 API 리포트(`zap_fullscan_api`)는 경고가 난 URL 이 `/v3/api-docs`·`/actuator/health`·
`/robots.txt`·`/sitemap.xml`·`/` 다섯 개뿐이었다. full-scan 은 대상 URL 에서 링크를 따라가는 방식이라
JSON 문서 안의 API 경로를 찾지 못한다 — **문서화된 연산 387개 중 어느 것도 스캔된 적이 없었고,**
워크플로는 매주 성공했다. 인증도 없어 두드렸더라도 대부분 401 에서 멈췄을 것이다.

바꾼 것:

- API 는 `zaproxy/action-api-scan` 으로 OpenAPI 정의를 읽어 스캔한다. 그 앞에서 E2E 개발 시드 관리자로
  로그인해 토큰을 `/api/v1/auth/me` 로 확인하고(값은 로그에서 가린다), 능동 스캔은 액세스 토큰 유효시간
  (60분) 안인 40분에서 끊으며, 스캔 뒤 세션이 살아 있었는지 확인해 끊겼으면 잡을 실패시킨다.
- OpenAPI 서버 URL 이 `/api/v1` 을 다시 붙이고 있었다. 경로가 이미 `/api/v1` 로 시작하므로 "서버 URL +
  경로" 를 호출 주소로 삼는 도구(Swagger UI 의 Try it out, API 스캐너)는 `/api/v1/api/v1/...` 을 불렀다.
  서버 URL 에서 기본 경로를 뺐고, 두 번 붙는 조합은 `OpenApiDocumentationTest` 가 막는다.
- 첫 실행에서 응답 535건이 429 였다. 스캔 잡에서만 요청 제한 한도를 올린다(compose 는 값 없이 전달하므로
  다른 실행은 앱 기본값 그대로다).
- `WorkflowManifestLinterTest` 가 이 형태 — OpenAPI 스캔, 스캔 앞 로그인·토큰 확인, 40분 상한(60분 미만),
  스캔 뒤 세션 확인, 요청 제한 상향 — 를 고정한다. 변형 8종이 red 다.

| 실행 | 가져온 URL | 스캔한 URL | 429 | 세션 유지 | WARN |
|---|---|---|---|---|---|
| 2026-09-20 주간(full-scan) | — | 경고 URL 5개 | — | 인증 없음 | 4종 |
| 2026-09-24 `35995292959`(API 스캔·인증) | 341 | 1956 | 535 | 200 | 7종 |
| 2026-09-24 `36000424317`(한도 상향) | 341 | 2008 | 0 | 200 | 7종 |

한도를 올리자 SQL 인젝션 경고가 730건에서 130건으로, 경로 조작이 45건에서 30건으로 줄었다 — 1차 경고의
대부분은 429 와 정상 응답의 차이였다. 반대로 서버 오류 응답은 98건에서 166건으로 늘었다 — 요청이 실제로
핸들러에 닿으며 숨어 있던 500 이 드러난 것이다. 2차의 서버 오류 166건, SQL 인젝션 130건, 경로 조작 30건,
오류 정보 노출 12건, JSON 응답의 저장형 XSS 약점 6건, 버퍼 오버플로 2건, CORP 1건의 분류와 수리는 다음
변경에서 한다. 500 응답의 대부분은 입력 오류가 500 으로 떨어지는 처리 누락으로 재현됐다(필수 파라미터 누락,
없는 필드로 정렬, 정렬 식이 아닌 값). `/api/v1/public/debug/error` 의 500 은 의도다 — 운영
프로파일에서 등록되지 않는 오류 처리 확인용 엔드포인트이고, 스캔 환경이 e2e 프로파일이라 잡혔다.

### API 스캔 경고 분류와 수리 (2026-09-24)

한도 상향 실행 `36000424317` 의 경고 7종을 인스턴스 근거까지 열고, 로컬 격리 스택(버리는 DB `authz_e2e`)에서
같은 요청을 다시 보내 분류했다. 수리는 두 번이다 — 1차 수리 뒤 CI 실행 `36010895046` 에 남은 서버 오류 127건을
원인별로 다시 묶고, 로컬 스캔에서 API 로그의 예외 타입으로 남은 원인을 확인해 2차로 고쳤다.

| 규칙 | 건수(수리 전 → 1차 뒤) | 판정 | 근거 | 조치 |
|---|---|---|---|---|
| `100000` 서버 오류 응답 | 166 → 127 | 수리 | 잘못된 입력이 500 이 됐다. 1차에 고친 것은 필수 파라미터 누락(`GET /api/v1/comments`), 없는 필드로 정렬(`sort=sort`), 정렬 식이 아닌 값(`sort=[crtDt,DESC]`)이다 — 전역 예외 처리기가 `ResponseEntityExceptionHandler` 를 상속하지 않아 Spring 이 기본으로 400 을 주는 예외까지 최상위 처리로 떨어졌다. 1차 뒤 127건은 이름 없는 쿼리 파라미터(`?=`) 88건, 수천 자 정렬 값 16건(속성 경로 깊이 가드), 점 경로 정렬 10건(`sort=www.google.com`), 잘리거나 경계가 없는 multipart 본문 6건, 날짜가 아닌 팝업 게시 일자 1건과 의도한 6건이다. | 누락 예외·모르는 정렬 필드·정렬 검사 거부·`?=` 는 400. 정렬 쪽은 같은 예외 타입이 코드 결함에서도 나오므로 정렬 검사 프레임이거나 해석하지 못한 속성이 요청의 `sort` 값에 있을 때만 좁힌다. `sort` 값 형식(속성 경로 최대 5단·조각 64자)은 저장소에 닿기 전에 인터셉터가 본다. multipart 는 가장 안쪽 원인이 형식 거부일 때만 400 이고 서버 쪽 IO 실패는 500 으로 남긴다. 팝업 게시 일자는 `YYYY-MM-DD` 날짜가 아니면 400. 의도한 6건은 미구현 표면의 501 3건과 운영에서 등록되지 않는 `/api/v1/public/debug/error` 3건이다. |
| `30001` 버퍼 오버플로 | 2 → 22 | 수리 | 수리 전 2건의 실체는 첨부 포함 게시글 등록·수정의 입력 검사 누락이다. `@RequestPart("board")` 에 `@Valid` 가 없어 JSON 경로의 제목 필수·본문 4000자·비밀글 Y/N 검사를 통째로 건너뛰었고, 서비스가 실패한 뒤 `finally` 의 메트릭 기록이 null 태그로 NPE 를 내 500 이 됐다. 화면은 첨부가 있으면 이 경로를 쓴다. 1차 뒤 22건은 수천 자 정렬 값 16건과 잘린 multipart 6건이라 위 서버 오류와 원인이 같다. | 두 파라미터에 `@Valid`. 입력 계약 게이트가 제약 있는 요청 DTO 를 `@Valid`/`@Validated` 없이 받는 컨트롤러를 막는다(목록 본문은 원소 타입의 `@Valid` 만 인정). |
| `90022` 오류 정보 노출 | 12 → 2 | 수리 | 수리 전 12건은 모두 정렬 오류의 500 이고, 1차 뒤 2건은 디버그 엔드포인트와 팝업 날짜다. 응답 본문은 일반 문구라 내부 정보는 새지 않았다. | 위 수리로 사라진다(디버그 엔드포인트는 의도). |
| `90004` CORP 부재 | 1 → 0 | 수리 | `/v3/api-docs` 는 두 번째(레거시) 보안 체인이 처리한다. 2026-09-23 수리가 CORP 를 API 체인에만 붙여 정작 지적된 이 경로에는 헤더가 가지 않았다. | 레거시 체인에도 `same-origin`. |
| `40018` SQL 인젝션 | 130 → 123 | 오탐 | 등록·수정(POST·PUT)은 참·거짓 조건 비교이고 근거가 비어 있다. `POST /api/v1/schedules` 를 같은 두 값으로 재현하자 응답 차이는 새 번호(3 대 4) 하나, 수정은 응답 `timestamp` 1초 차이뿐이었고 두 값은 글자 그대로 저장됐다. 조회(GET)는 ZAP 이 비교한 두 조건값을 로컬에서 그대로 다시 보내자 CI 두 실행의 28건과 로컬 두 실행의 324건이 모두 상태와 본문(응답 시각 제외)이 같았다. 로컬 쓰기 334건은 요청 본문 공격이라 표본으로 판정했고, 그중 42건은 서버가 요청에서 읽지 않는 서버 소유 필드(`frstRgtrId`·`lastMdfrId`·`mdfcnDt`)가 대상이다. `size=12-2` 같은 수식형은 숫자가 아니면 페이지 요청이 기본값으로 떨어지는 것이라 전혀 다른 문자열을 넣어도 같은 응답이다. 네이티브 SQL 은 모두 이름 붙은 파라미터로 바인딩하고 문자열 결합은 0건이며, 사용자 입력으로 QueryDSL 경로를 만드는 것은 `QuerydslDynamicPathLinterTest` 가 막는다. | 유지(WARN). |
| `6` 경로 조작 | 30 → 31 | 오탐 | 공격값이 URL 에 이미 있는 이름·숫자(`community`·`events`·`10`)이고 대상은 코드값 필드다. 이 필드들은 파일 경로로 쓰이지 않으며 첨부 접근은 숫자 키다. 차이는 위와 같은 번호·시각이다. | 유지(WARN). |
| `2` 사설 IP 노출 | 0 → 0(로컬 1) | 유지 | 관리자 전용 로그인 로그 상세가 기록된 접속 IP(로컬 도커 망 주소)를 보여 준 것이다. 그 화면의 목적이 접속 IP 확인이다. | 유지(WARN). |
| `40014` JSON 응답의 저장형 XSS 약점 | 6 → 3 | 유지 | 저장한 `<script>` 가 `application/json` 응답에 그대로 돌아온 것이다(ZAP 도 낮은 신뢰로 표시). 화면은 React 가 글자로 이스케이프하고, HTML 로 그리는 두 곳은 `DOMPurify` 를 거치며, 알림 링크는 내부 경로로 정규화된다. | 유지(WARN). |

한도를 넘는 업로드는 스캔이 아니라 재현 중에 찾았다 — 11MB 파일을 올리면 "서버 내부 오류" 가 났다. 서블릿
업로드 한도 예외를 받는 처리기가 없었다. edge nginx 가 본문 한도를 넘긴 요청에 주는 것과 같은 413 으로 돌려준다.

`/v3/api-docs` 의 CORP 누락은 2026-09-23 분류가 "수리했다" 고 적은 항목이다. 그 수리는 헤더 계약 테스트
(`/api/v1/health`)만 보고 지적된 URL 을 다시 확인하지 않았다 — 이번에 문서 경로 단언을 함께 두었다.

| 실행 | 환경 | 스캔한 URL | 서버 오류 | SQL 인젝션 | 경로 조작 | 오류 정보 노출 | 버퍼 오버플로 | CORP | 의도 밖 500 |
|---|---|---|---|---|---|---|---|---|---|
| `36000424317`(수리 전) | CI | 2008 | 166 | 130 | 30 | 12 | 2 | 1 | 160 |
| `36010895046`(1차 수리 뒤) | CI | 1981 | 127 | 123 | 31 | 2 | 22 | 0 | 121 |
| 2차 수리 뒤 | 로컬 | 1432 | 6 | 477 | 23 | 1 | 0 | 0 | 0 |

"의도 밖 500" 은 서버 오류에서 의도한 501·디버그 엔드포인트를 뺀 수다. 로컬 실행은 CI 와 같은 ZAP 이미지·OpenAPI
가져오기·관리자 인증·규칙 파일·40분 상한이고, 의도 밖 500 은 API 로그의 최상위 오류 기록으로도 셌다(스캔 중 5건 모두 디버그 엔드포인트). 로컬의 SQL 인젝션 경고가 CI 보다 많은 것은 위 재현대로 조건과 무관한 응답 차이다. 2차 수리 도중의
첫 로컬 실행은 같은 PC 에서 빌드를 함께 돌려 응답이 느려졌다 — 40분 안에 URL 896개만 스캔했고 두 요청의 응답 시각이
갈려 참·거짓 비교 경고가 562건으로 늘어 수치 비교에서 뺐다. 그 실행에서 쓴 것은 남은 500 의 예외 타입뿐이다(잘린
multipart 본문 110건·팝업 날짜 96건의 로그). 병합 뒤 main 의 주간 스캔이 CI 에서 다시 확인한다.

### 병합 뒤 확인과 쓰기 요청 전수 재현 (2026-09-25)

main 수동 실행 `36062669102`(URL 1981개)의 서버 오류 6건은 모두 의도였다 — 디버그 엔드포인트 3건과 당시 남아
있던 네트워크 모니터링 쓰기 API 의 501 3건이다(뒤의 것은 그 뒤 퇴역으로 걷었다). 의도 밖 500 과 버퍼 오버플로는
0건이다.

위 분류는 쓰기 요청 경고를 표본으로만 판정했다. 트래디셔널 리포트에는 요청 본문이 없어 재현할 수 없었기
때문이다. 스캔 종료 직전에 경고의 요청 원문을 내보내는 훅(`zap-api-scan.py --hook`)을 붙여 같은 main 코드를
로컬에서 부하 없이 다시 돌리고(URL 1983개) 전수 재현했다.

| 경고 | 건수 | 재현 방법 | 결과 |
|---|---|---|---|
| SQL 인젝션(조회) | 96 | ZAP 이 비교한 두 조건값을 같은 파라미터로 다시 보낸다 | 96건 모두 같은 응답 |
| SQL 인젝션(쓰기) | 279 | 요청 원문의 공격값을 두 조건값으로 각각 바꿔 보낸다 | 279건 모두 같은 응답. 198건은 입력 검증(400)에서 끝나 SQL 까지 가지 않았고, 나머지는 404·409·410·501 이거나 정상 저장(200) 14건이다 |
| 경로 조작 | 23 | 같은 필드에 경로 의미가 없는 같은 길이의 대조값을 넣는다 | 23건 모두 같은 응답 |

비교에서는 응답 시각, 서버가 새로 매긴 번호, 입력 검증 오류 목록의 순서를 정규화했다. 마지막 것은 이번에 새로
확인한 원인이다 — Bean Validation 은 위반 순서를 보장하지 않아 같은 요청이라도 `errors` 배열과 합친 메시지의
순서가 바뀐다. ZAP 은 그 차이를 조건에 따른 응답 변화로 읽는다. 같은 원인으로 한 필드에 위반이 둘 이상이면
필드마다 첫 오류만 보여 주는 화면의 문구도 요청마다 달라졌다. 2026-09-25 에 서버가 오류를 필드 → 제약 코드 →
문구 순으로 정렬해 내려보내도록 고쳤다([GlobalExceptionHandler](../../foundation/src/main/java/nuri/foundation/core/exception/GlobalExceptionHandler.java)).
제약 코드는 언어와 무관하므로 한국어·영어 응답이 같은 제약의 문구를 고른다. 화면의 첫 오류 포커스는 원래
DOM 순서로 정하므로 바뀌지 않는다. 경로 조작의 대조값은 공격값과 같은 길이로
맞추고 먼저 한 번 저장해 두어, 코드 길이 제한(12자)과 중복 코드 거부가 비교를 가리지 않게 했다.

## 도메인 정합성 보강 (2026-09-25)

템플릿 생성, 첨부 삭제, 회원 승인 경쟁, 메모 보고 권한 표시, 통계 날짜 경계와 대시보드의 집계 의미를
L2 범위로 보강했다. 기존 도메인 권한과 제품 범위를 유지하며 Entity·DDL·공유 DB 데이터는 바꾸지 않는다.

| 대상 | 동작 | 회귀 검증 경로 |
|---|---|---|
| 템플릿 | 등록은 INSERT 전용이다. 기존 ID와 경합 중복은 409로 거부하고 내용·감사 필드를 덮어쓰지 않는다. 사전 존재 확인이 오래됐어도 PK와 persist가 생성 경계를 지킨다. | [실제 JPA·PK 경합](../../api-server/src/test/java/nuri/api/schema/TemplateCreationIntegrityIntegrationTest.java), [HTTP 생성·수정 권한](../../api-server/src/test/java/nuri/api/controller/foundation/controller/system/template/TemplateApiControllerTest.java) |
| 첨부 | 단건 삭제는 삭제 인가 후 DB를 변경하고, 커밋 뒤 실물을 지운다. DB 실패·바깥 트랜잭션 롤백이면 원본 파일이 남는다. 첨부 묶음 전체 삭제 메서드(`deleteFiles`)는 호출자가 없어 2026-10-07 걷었다. | [실물 파일·트랜잭션 완료](../../business-core/src/test/java/nuri/business/service/file/FileDeletionTransactionTest.java) |
| 커뮤니티 | 승인과 반려가 같은 회원 행의 쓰기 잠금을 얻은 뒤 상태를 판정한다. 후행 요청이 이미 승인된 회원을 반려로 지우지 않는다. | [양방향 실제 DB 경합](../../api-server/src/test/java/nuri/api/schema/CommunityDecisionConcurrencyIntegrationTest.java) |
| 메모 보고 | editable은 수정, deletable은 삭제 가능 여부다. 각각 기본 기능 권한과 owner 또는 해당 ALL 권한을 함께 평가한다. 두 필드는 응답 전용이며 실제 쓰기 인가는 서비스가 계속 집행한다. | [권한 조합](../../business-app/src/test/java/nuri/business/service/memoreport/MemoReportServiceTest.java), [생성 계약·요청 위조 차단](../../frontend/src/services/business/memoreport/__tests__/memoReportService.generated-contract.test.ts) |
| 통계 | 날짜 단위 조회는 시작일 0시 이상·종료일 다음날 0시 미만이다. ISO와 yyyyMMdd를 정규화하며 마지막 마이크로초를 포함하고 다음날 행은 제외한다. 형식이 틀리거나 시작일이 늦은 기간은 400이다(통합 검토 후속). | [통계 기간 경계](../../business-core/src/test/java/nuri/business/service/stats/ReportStatsServiceTest.java), [자료 이용 경계](../../business-app/src/test/java/nuri/business/domain/board/DtaUseStatsDateRangeRepositoryTest.java), [게시글 경계](../../business-app/src/test/java/nuri/business/domain/board/BoardRepositoryTest.java) |
| 대시보드 | 오늘 게시글은 한국 시간 하루의 활성 게시글을 기존 통계 포트로 읽는다. 재시작·자정에도 프로세스의 이벤트 누적에 의존하지 않는다. 집계 실패는 가용 여부를 전송해 화면에서 실제 0건과 구분한다. | [시계·집계 실패](../../business-app/src/test/java/nuri/business/service/dashboard/RealTimeDashboardServiceTest.java), [표시·복구](../../frontend/src/components/features/dashboard/__tests__/RealTimeDashboard.test.tsx) |
| 로그인 E2E | SSR 제목·폰트가 먼저 보이더라도 익명 세션 확인의 GET 401을 관찰한 뒤 검사를 끝낸다. 기대 오류의 최소 발생 횟수와 flaky 차단은 유지한다. | [로그인 품질 spec](../../frontend/e2e/quality/login-accessibility.spec.ts) |

### 감사와 증거의 범위

백엔드 헌법의 의존 방향·DTO 경계·권한 재검증·커밋 후 부수효과 규범을 유지한다. 대시보드는 이미 있는
foundation 통계 포트를 쓰며 형제 업무 서비스에 직접 의존하지 않는다. 메모 보고의 loginId 소유 판정과
esntlId 열람 관계를 바꾸지 않는다. 서버는 요청에 섞인 권한 표시값을 역직렬화에서 무시하고 응답 전용으로
선언하며, 생성 Zod·transport는 해당 필드를 요청에 넣으면 거부한다. 실제 쓰기 인가는 별도로 집행한다.

DB 변경 전 읽기 전용 information_schema·표준 메타 조회로 통계 crt_dt가 timestamp(6)이고 게시판명 컬럼은
bbs_ttl임을 확인했다. 날짜 경계 repository 검증은 H2에서 실제 쿼리를 실행하는 증거이며 운영 DB 정합성 증거와
구분한다. 템플릿·회원 경합은 Flyway를 적용한 일회용 PostgreSQL에서 JPA와 실제 Lock 대기를 확인한다.
첨부 검증의 저장소는 실제 임시 파일이지만 repository는 mock이고 커밋 실패를 Spring 트랜잭션 관리자에 주입한다.

새 경합 테스트는 기존 schemaValidationTest에 연결한다. 도메인을 제외한 생성물에는 해당 테스트도 빠지도록
기존 [게이트 원장](../../config/governance/gates.json), [프로필 제거 승인](https://github.com/lkindo/egov-enterprise/blob/52527499a62d/config/reusable-base-profiles.json),
[custom 도메인 소유 선언](../../scripts/project-composer-source.mjs)을 함께 결속한다. 보고서 날짜 검증은 게시판
의존 테스트와 분리해 board가 빠져도 남는다. 전역 MockitoSpyBean 없이 기존 TC 컨텍스트를 공유한다.

첨부 삭제는 DB와 파일시스템의 완전한 원자성을 보장하지 않는다. 커밋 뒤 저장소 장애나 프로세스 종료가 발생하면
DB에서 접근할 수 없는 실물이 남을 수 있고, 기존 첨부 무결성 점검에서 고아 **후보**로 조사한다. 자동 복구나
반드시 경보가 발생한다는 의미는 아니다. 대시보드의 날짜 기준은 공식 Docker의 Asia/Seoul 설정과 일치하며,
다른 시간대의 직접 JVM 실행은 감사 시각 저장 기준도 함께 확인해야 한다. 장애 표시 개선은 양쪽 배포가 필요하다.

### 수정 전후 검증 (2026-09-25)

템플릿의 기존 ID 등록, 첨부의 롤백, 메모 권한 조합과 통계 경계는 수정 전 실패를 확인했다. 커뮤니티는
잠금 호출만 원래 조회로 돌린 대조 실행에서 승인 후 반려가 승인 행을 삭제하고, 반대 순서에서는 도메인 오류
대신 DB 오류가 발생함을 확인했다. 수정본에서는 PostgreSQL의 실제 잠금 대기를 관찰한 경합 5건이 모두 통과했다.

Java 전체 모듈의 compileJava·compileTestJava, 파일 영향 검증 52건, 업무 영역 선별 검증과 HTTP 생성·수정 권한
검증을 실행했다. 업무 검증 132건 중 H2 CHAR 반환형의 테스트 비교 1건을 바로잡아 해당 검증을 재실행했다.
하네스 102건은 새 테스트·원장 변경에 따른 동결 manifest 차이만 있었으며, 예상 변경만 반영한 뒤 무결성 검사를
다시 통과했다. 기존 예외나 제외 범위는 늘리지 않았다.

프론트엔드 영향 검증 49건, 앱·E2E TypeScript 검사와 대상 ESLint가 통과했다(기존 hooks/refs 경고 3건).
OpenAPI와 TypeScript·Zod·operation 계약 생성물을 함께 갱신했다. 이 결과는 로컬 영향 검증이며, 전체 CI나
운영 부하 검증을 대신하지 않는다.

로그인 E2E는 전용 워크트리에서 소유권을 검증하는 격리 runner로 일회용 PostgreSQL·API·운영 프론트 빌드를
띄워 실행했다. 익명 세션 요청을 3초 지연한 대조 실행에서 기존 코드는 폰트 검사를 먼저 끝내 기대 401 미발생으로
실패했다. trace의 미완료 요청, 화면과 서버 ERROR 0건을 대조했다. 수정본은 접근성 2종·폰트 각 3회와 인증 준비
2건을 합쳐 11건 모두 통과했고, retry·flaky·skip은 0이었다. 폰트 trace 3개 모두 실제 401을 받았다.
지연 주입은 검증 뒤 제거했고 기대 오류의 발생 횟수·유효기간은 바꾸지 않았다. 생성·원장·독립 모듈 계약 108건도
통과했다. 공유 DB 쓰기는 수행하지 않았으며 격리 runner가 생성한 프로세스·DB만 정리했다.

## 과거 운영 계약 비용 측정

[실행 당시 측정과 검토](https://github.com/lkindo/egov-enterprise/blob/48aad327eb4d6cc29533a1da6ca7f33520eb5685/docs/04-operations/readiness-followups.md#운영-계약-비용-실측-2026-10-19) · [현재 검증 시간 예산](../03-guides/orchestration-protocol.md#6-연속-배치-작업의-시간-예산-batch-time-budget)
