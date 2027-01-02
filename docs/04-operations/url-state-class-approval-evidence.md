# URL-state 부류 승인 근거와 현재 판정

> **지위**: 2026-09-05 owner 판정의 근거 기록. [`config/ui-url-state-approval.json`](../../config/ui-url-state-approval.json)은
> `class-governed` 상태의 **비규범 부류 컨테이너**이며 top-level 승인이나 단일 결정의 권위를 주장하지
> 않는다. 네 부류가 각각 `approved` 검토 기록을 가지고, `search-input`만 class-level `decisionRef`로
> [ADR-0009](../02-architecture/decisions/ADR-0009-controlled-url-search-state.md)에 결속한다.
>
> 2026-09-05 승인 당시 census 368 record / 부류 7개 · 승인 4개 / 미해결 3개. 현재 판정은 §3과 승인 원장을 따른다.
>
> 아래 **[직접 확인]**은 명령으로 재현한 근거이고 **[조사]**는 승인 당시 조사 기록이다.
> 재승인 시 현재 코드·설정과 외부 운영 토폴로지를 다시 확인한다.
> 2026-09-14 이후 일정 경과의 처리 방식은 [ADR-0018](../02-architecture/decisions/ADR-0018-governance-review-lifecycle-and-adoption.md)을 따른다. 이 문서의 2026-09-05 관측·승인 사실은 소급 변경하지 않는다.

## 0. 승인이 무엇을 여는가

`reviewState`가 `approved`이고 두 승인 근거가 완결돼도 부류의 selector에 고정된 기록만 승인 범위에 들어간다.
한 기록 안의 모든 상태 항목이 승인 범위에 들어갈 때만 전체 승인으로 집계한다.
`reviewBy` 경과는 별도 운영 보고의 재검토 신호이며 정상 승인 범위의 자동 만료가 아니다.
승인 근거에 요구하는 것은 셋이다.

| 필드 | 요구 |
|---|---|
| `reviewer` | 명명된 사람 또는 책임 역할. 빈 문자열은 승인이 아니다 |
| `reviewedAt` | ISO 날짜 |
| `evidence` | **비어 있지 않은** 문자열 배열 |

계약은 승인된 부류 목록을 exact하게 동결하고, 기록 ID 고정(census 해시 대신)·비규범 top-level authority·부류별 근거·
selector가 어긋나면 fail-closed한다. `decisionRef`는 `search-input`에만 요구하며 다른 부류나 top-level로
번지면 red다. 새 이름이나 route는 기존 승인에 조용히 편입되지 않는다.

## 1. 모든 부류에 공통으로 적용되는 사실

이 세 가지는 부류와 무관하게 "값이 어디까지 새는가" 의 경계를 정한다.

| 사실 | 근거 | 확인 |
|---|---|---|
| 응답 헤더가 `Referrer-Policy: strict-origin-when-cross-origin` 이라 교차 출처 요청에 **쿼리스트링이 실린 Referer 가 나가지 않는다** | [next.config.ts:77](../../frontend/next.config.ts) | **[직접 확인]** |
| 프런트 소스에 서드파티 텔레메트리(Sentry·GA·PostHog·Datadog 등)가 **0건** | `grep -rniE "sentry\|gtag\|googletagmanager\|posthog\|datadog\|mixpanel" frontend/src` → 0 | **[직접 확인]** |
| 감사 로그는 `request.getRequestURI()` 를 적재한다 — **쿼리스트링을 저장하지 않는다** | [OperationalAuditInterceptor.java:83](../../api-server/src/main/java/nuri/api/interceptor/OperationalAuditInterceptor.java) | **[직접 확인]** |

⚠ **저장소 밖은 여전히 미확인이다.** 리버스 프록시·WAF·CDN 의 액세스 로그가 쿼리스트링을
기록하는지, 보존 기간이 얼마인지는 저장소가 답할 수 없다(census `limitations` 가 스스로
그렇게 적어 두었다). 브라우저 히스토리·북마크도 구조적으로 남고 저장소가 지울 수 없다.

## 2. 부류별

### 2.1 `presentation-state` (stateItem 80) — **승인됨 (2026-09-05)**

`page` · `tab` · `view` · `orderBy` · `startDate` · `endDate`

**권고 `dataClass`: `non-sensitive-presentation`**

근거로 쓸 수 있는 사실:

1. 이 부류 stateItem 전부가 census 상 `riskSignals` 0건이고, 걸쳐 있는 route 가 전부 `/admin`
   아래라 인증·역할 게이트 뒤에서만 발행된다. **[조사]**
2. `page` 는 소비자 전원이 정수 변환 + 하한 클램프를 한다(`Math.max(1, Number(...) || 1)` 계열). **[조사]**
   ⚠ **2026-11-08 정정:** 그 계열은 `2.5`·`Infinity` 를 그대로 받는다 — 정수 보장이 아니다. 소급 확인(§2.7)에서 고친 화면은
   `parsePositivePage`(1 이상의 안전 정수만)를 쓴다. 나머지 소비자는 그대로이며 정수를 보장한다고 적지 않는다.
3. `tab` 소비자 전원이 닫힌 열거형에 대조하고 불일치는 기본 탭으로 내린다 — **"존재하지만 못 보는 탭"
   과 "존재하지 않는 탭" 이 화면상 구분되지 않아 열거 오라클이 성립하지 않는다.** **[조사]**
4. `orderBy` 는 URL 에 **컬럼명을 싣지 않는다.** 화면은 추상 토큰 3개(`date`·`views`·`comments`)만
   제공하고 서버가 화이트리스트 `switch` 로 Q-클래스 경로에 매핑한다. **[조사]**
5. `startDate`·`endDate` 는 화면에서 타이핑할 수 없다(Popover 안 Calendar 두 개). **[조사]**
   그리고 2026-09-05 에 **URL 읽기 경로의 검증 부재를 고쳤다** — 종전에는 `?startDate=bogus` 가
   SSR 을 죽였다. 이제 `fromQueryDate` 가 왕복 검증으로 거른다. **[직접 확인 — 이 PR]**

⚠ 서명 전 확인할 것: 이 부류 안 6 record 는 census 가 `deny-until-reviewed` 로 매겨 두었는데,
그것은 **발견된 위험이 아니라 이름 화이트리스트 부작용**이다(`CANDIDATE_VIEW_STATE_NAMES` 에
`orderBy`·`startDate`·`endDate` 가 없을 뿐). 나머지와 뭉뚱그리지 말고 위 4·5 근거로 개별 판단하라.

### 2.2 `resource-identifier` (stateItem 46) — **승인됨 (2026-09-05)**

`bbsId` · `pstSn` · `nttId` · `srvySn` · `groupId` · `[id]`

**권고 `dataClass`: `server-issued-identifier`**

근거:

1. 값은 항상 목록·검색 결과에서 나오며 사용자가 만들어 내지 않는다. **[조사]**
   ⚠ **2026-11-08 정정:** 댓글 관리는 관리자가 글 번호를 직접 입력하고, 링크 일부는 코드 상수(공지·업무 게시판 ID)를 쓴다.
   출처는 §2.7 의 넷(서버 데이터·코드 상수·형식 검사한 주소 입력·관리자 직접 입력)으로 나눠 적는다.
2. `bbsId` 는 화면 상태가 아니라 **DB 메뉴(`modern_route`)가 지목하는 라우팅 키**다.
   2026-09-04 운영(OCI) 실측에서 메뉴 84행 중 쿼리 보유 12행, distinct 키는 `tab` 1종이었다. **[직접 확인 — 이전 세션]**
3. 접근 통제는 URL 이 아니라 서비스 계층이 한다. **[조사]**

### 2.2.1 승인 조건 검증 결과 (2026-09-05) — **승인됨**

조건은 "열거 억제 부재와 객체 가드 목록 확인" 이었다. 둘 다 검증했다.

**열거 억제는 없다.** `RateLimitFilter.java:63` 의 기본 용량이 IP·분당 10,000 이다. **[직접 확인]**
따라서 이 부류의 안전성은 전적으로 객체 가드에 달려 있고, 그 목록을 다음과 같이 확인했다.

**가드 목록은 이미 두 겹으로 존재한다 — 종전 서술 "읽기 census 없음" 은 틀렸다.**
- `SecurityAuthAnnotationLinterTest` 가 GET 인가 표면(route gate + `@PreAuthorize`)을 **해시로
  동결**한다. GET 이 늘거나 게이트가 바뀌면 red 다. **[직접 확인]**
- `authorization-policies.json` `serviceGuardPolicies` 에 **읽기 객체 가드 7건**이 등재돼 있다 —
  `getAddressBook`·`getPostDetail`·`getScrap`·`getSchedule`·`getSentMail`·`getWorkReport`·
  `getMemoReportList`. **[직접 확인 — 종전 "0건" 은 잘못된 필드를 본 측정 오류]**

**식별자 6종이 도달하는 읽기 엔드포인트 29개 중 26개는 가드가 확인됐다** — 게시판은 비밀글
owner-or-admin + 활성 게시판 술어, 주소록·스크랩은 PII IDOR 가드, 공통코드·투표·설문응답은
`/api/v1/admin/**` URL 게이트, 설문 열람 3종은 **의도된 개방**(설문은 일반 사용자가 응답하는 제품이라 열람·제출을 인증 사용자에게 연다). **[조사 + 3건 직접 확인]**

**미판정 3건의 판정** — 인가 의미 변경(H3)이라 "가드가 없다" 만으로 결함이라 부르지 않고,
**형제 자원이 무엇을 하는가**와 **결정 이력이 무엇을 말하는가**로 갈랐다.

| 대상 | 판정 | 근거 | 처리 |
|---|---|---|---|
| 만족도 목록·평균·등록 | **결함** | 형제(댓글)는 `assertCommentAccess` 로 비밀글을 막는데 만족도만 `useYn` 만 거름. 문서가 약속한 "서비스 소유권 재검증" 이 조회에 없음 | **PR #548 에서 수정** |
| 커뮤니티 사용자 상세 | **결함** | 7ec5e25fd 가 목록에 적용한 논리("관리자는 전체를 봐야 하므로 사용자용 분리")가 상세에 글자 그대로 적용되는데 상세만 빠짐 | **PR #548 에서 수정** |
| 부서업무 상세 | **제품 결정** | 컨트롤러가 `'dept' 만 전체 열람으로 해석`, `미지정 시 전체가 나오면 [위험]하므로 기본값 mine` 이라 **스스로 문서화**. `deptId` 를 호출자가 고르게 한 설계라 타 부서 열람이 의도. 미지정 시 전체 노출이 의도인지는 어떤 DEC 도 말하지 않음 | **손대지 않음 — owner 결정으로 남김** |

**`[id]` 세그먼트 검증** — 승인 당시 10 라우트 중 6곳이 `Number.isSafeInteger` 로 검증하고 2곳
(`admin/community/[id]`·`boards/[id]`)은 세그먼트를 읽지 않는다. 검증 없이 읽는 2곳은
`scraps/selectScrapDetail/[id]` 와 `dept-job/selectDeptJobDetail/[id]`(이후 제거된 내부 경로 redirect 통로)이며
둘 다 뒤에 소유자 가드 또는 정본 경로의 가드가 있다. **[직접 확인]**

⚠ **서명하지 않은 초안 문장** — 초안 §2.2 는 `srvySn` 을 "이 부류에서 유일한 사용자 타이핑,
`type="number" min={1}`" 이라 적었으나, 2026-09-05 grep 에서 `srvySn` 을 타이핑하는 입력 요소가
**0건**이었다. 확인되지 않은 문장은 승인 근거에 넣지 않았다.

### 2.3 `search-input` (stateItem 5) — **accepted-risk 승인됨 (2026-09-05)**

`q` · `searchWrd` · `searchCnd`

ADR-0009는 성명·사번·계정명 등 일반 개인정보를 포함할 수 있는 업무 검색어를 URL에 두는 잔여
위험을 명시적으로 수용했다. `privacyReview: accepted-risk`는 외부 노출 가능성이 없다는 뜻이
아니라, 검색 복원·공유·SSR 이점과 다음 제한을 함께 승인했다는 뜻이다.

1. 허용 키는 `q`, `searchCnd`, `searchWrd`뿐이며 unknown query를 일괄 전달하지 않는다.
2. 자격증명·쿠키·세션 비밀·인증/복구 토큰·주민등록번호 등 고유식별정보·금융·건강·생체정보·
   응답 원문을 의미하는 전용 URL field/state를 만들거나 일반 검색창에서 그런 입력을 요구·유도하지 않는다.
3. 검색어를 클라이언트 로그·분석 이벤트·오류 로그 payload에 복제하지 않는다.
4. URL은 인가 증거가 아니며 서버가 인증·역할·객체 소유권을 계속 판정한다.
5. 브라우저 이력·북마크, same-origin referrer, 저장소 밖 프록시·WAF·CDN 로그의 잔여 위험을
   알고 수용한다. 파생 제품은 운영 환경에 따라 더 좁은 정책을 택할 수 있다.

자유 입력의 의미는 클라이언트가 완전 판별할 수 없다. 따라서 사용자가 일반 검색창에 예상 밖의
자격증명·고위험 값을 직접 붙여 넣을 가능성도 accepted residual risk에 포함되며, 아래
`credential-name-signal` 검사는 전용 URL **key**의 신설만 차단한다. 이는 고위험 검색 용도의
승인이나 내용 기반 DLP 보장이 아니다.

이 census와 승인은 프런트엔드 내비게이션·검색 상태의 범위다. 당시 별도 API 계약이었던 만족도
삭제 `pswd` query는 이 승인의 근거가 아니며, 2026-09-05
[ADR-0011](../02-architecture/decisions/ADR-0011-retire-anonymous-satisfaction-password-proof.md)이 익명
비밀번호 증명과 함께 퇴역을 결정했다. 따라서 이 증거 자체를 저장소 전체 자격증명 URL 0건의
근거로 확대해석하지 않고, 백엔드 request-target 계약은 별도 게이트로 검증한다.

승인 selector는 다음 **census recordId 5건**을 exact하게 고정한다.

- `URL-204665E3AB9C4A`
- `URL-3E36A25946033C`
- `URL-A13AC14823B70F`
- `URL-E28F88902ADC75`
- `URL-E910532B42785F`

route-key binding도 다음 **2건**으로 제한한다(2026-09-25 현행화).

| route | 키 | 구현 근거 |
|---|---|---|
| `/search` | `q` | server/client 검색 결과 복원 |
| `/admin/community/boards/select-board-list` | `searchCnd`, `searchWrd` | `LIST_PARAM_KEYS` exact allowlist + `replace` |

같은 키를 쓰는 새 route는 자동 승인되지 않는다. 로그 목록이 검색어를 주소창에 동기화하지 않는
현행도 유지한다. 허용은 모든 화면에 URL 상태를 강제하는 의무가 아니다.

### 2.4 `control-flag` (stateItem 8) — **승인됨 (2026-09-05)**

`expired` · `auth_error`

**권고 `dataClass`: `enumerated-control-flag`**

근거:

1. producer·consumer 양쪽이 **리터럴 상수를 정확 일치 비교**한다 — `expired=true` / `=== 'true'`,
   `auth_error=unauthorized` / `=== 'unauthorized'`. 값 도메인이 실제로 코드에 고정돼 있다. **[조사]**
2. 두 값 다 **개인을 식별하지 않는다** — 세션이 끊겼다는 사실, 권한이 부족했다는 사실뿐이다.
3. 2026-09-04 에 두 값의 소비처를 신설했다(로그인 화면 만료 안내, 홈 권한 안내). 그 안내는
   **막힌 자원의 이름을 말하지 않는다** — 계약이 그 축을 고정한다. **[직접 확인 — 이전 세션]**

⚠ `redirect` 는 이 부류에서 **분리했다**(`path-intent`). 그 값 도메인은 라우트 전체라
`enumerated` 가 거짓이기 때문이다.

### 2.5 `path-intent` — 판정 보류

`redirect` 는 로그인한 뒤 돌아갈 내부 경로다. 스키마의 `dataClass` 에 이것을 가리키는 값이 없어 `indeterminate` 로 둔다.
어휘를 늘리는 일은 별도 판단이다.

현재 경계는 다음과 같다(2027-01-02 확인). **[직접 확인]**

- 싣는 쪽: [`loginReturnPath`](../../frontend/src/lib/auth/login-return-path.ts)가 경로와 구조 키 5개(`bbsId`·`pstSn`·`nttId`·`tab`·`page`)만, 값의 형식이 맞을 때 넘긴다. 검색어 같은 자유 입력은 넘기지 않는다. 서버 화면 3곳은 고정 경로를 싣는다.
- 읽는 쪽: [`resolveInternalRedirect`](../../frontend/src/app/login/LoginClient.tsx)가 다른 출처, `//`, 역슬래시, 제어 문자, 계정이 든 주소를 거부하고 조각(`#`)과 그 밖의 질의를 버린다. 들어갈 수 없는 화면이면 `/?auth_error=unauthorized` 에서 멈춘다.

승인하려면 다음을 정해야 한다.

- [정보구조 문서](../01-product/information-architecture.md)의 조건은 로그인 복귀 경로에서 `/api`·`/ws`·`/login`, 질의, 조각, 자료 번호가 든 경로를 거부하라고 한다. 지금은 조각과 모르는 질의만 버리고, `/api`·`/ws`·`/login` 과 `/documents/123` 같은 경로는 그대로 받는다.
- 보던 자리로 돌아가게 하려고 게시글 번호를 포함한 구조 키를 일부러 살렸다([`loginReturnPath`](../../frontend/src/lib/auth/login-return-path.ts) 머리 주석). 문서의 조건과 이 동작 가운데 어느 쪽을 기준으로 할지 먼저 고른다.
- `redirect` 를 가리키는 `dataClass` 를 정한다.

### 2.6 `opaque` — 승인 불가

`reviewState: blocked-input` 으로 고정돼 있고 계약이 강제한다. census 가 "이게 뭔지 모르겠다"
고 표시한 것을 "안전하다" 로 승인하면 그것이 바로 이 오버레이가 막으려는 조작이다.

### 2.7 소급 확인 — 9/5 뒤 이름으로 들어온 기록 55건 (2026-11-08)

9/5 승인은 이름(`stateItemNames`)으로 기록을 골랐다. 그래서 그 뒤 같은 이름을 쓰는 새 기록이 사람의 확인 없이 승인에 들어왔다. 고유 기록 55개(부류별 56건·stateItem 64개, 생산 파일 31개)다. 정기 검토 1차 소유자 결정이 그 기록을 `recordIds` 로 묶었고, 이 절은 그 55건을 기록마다 다시 확인한 결과다. 대상 목록은 `config/ui-url-state-approval.json` 의 두 부류 `recordIds` 에 있다.

**값의 출처와 근거(묶음별):**

| 묶음 | 기록 | 값의 출처 | 소비·재발행 | 서버 권한 |
|---|---|---|---|---|
| 코드 고정값 | 9(리다이렉트·링크의 tab 리터럴 — 커뮤니티·게시판 옛 경로, 관측·감사 옛 경로, 설문 링크) | 코드 상수 | 목적지 화면이 닫힌 탭 목록으로 해석 | 목적지 화면의 페이지 권한 |
| 게시판·글 번호 링크 | 게시판·글 번호를 싣는 이동(지식 허브·운영 화면·업무 홈·커뮤니티 상세 등) | 서버 행 데이터(`item.bbsId`·`post.pstSn`·`detail.bbsId`·`board.bbsId`)와 코드 상수(`TASK_BOARD_ID`·`NOTICE_BOARD_ID`). 커뮤니티 게시판·게시글 상세가 주소의 게시판 ID 를 다시 쓸 때는 형식 검사(`normalizeRouteKey`)한 값만 인코딩해 싣는다 | 받는 화면 가운데 커뮤니티 게시판·게시글 상세·댓글 관리는 형식 검사한다. 게시판 목록(`BoardListClient`)은 형식 검사 없이 읽고 서버 조회·인가에 기댄다(후속) | 게시판 읽기 권한·공개 범위(서비스 계층) |
| 읽기만 하는 소비자 | 메뉴 활성·게시판 메뉴 링크, 운영 화면 tab, 댓글 관리 page·bbsId·pstSn | 현재 주소 | 형식이 맞을 때만 쓴다 — 댓글 관리는 `normalizeRouteKey`·`isPositiveIntegerText` 를 통과한 값만 서버로 보낸다 | 댓글 관리는 `COMMENT_READ_ALL`(전체 댓글에 조건을 거는 관리 조회)이며 게시판별 읽기 권한이 아니다 |
| 허용 목록 재구성 | 17 생산자(키 하나 13 — 탭 6·페이지 7, 키 여럿 4) | 화면 상태 | 키 하나 화면은 갱신마다 그 키를 새로 쓰거나 지운다. 배너·댓글 관리는 모든 키를 다시 쓴다. 메모 보고·모니터링 허브는 바꾸지 않는 키도 해석한 값(권한을 반영한 탭·1 이상의 정수 쪽)으로 다시 쓰고, 기본값이면 지운다 | 각 화면의 페이지 권한 |
| 화면 상태를 쓰는 생산자 | 운영 화면 tab, 댓글 관리 page·bbsId·pstSn | 닫힌 탭 목록, 쪽 번호, 관리자가 고른 게시판·형식 검사한 글 번호 | 위와 같다 | 위와 같다 |
| 경로 세그먼트 | 게시판 운영 화면 `[id]` | 서버 목록에서 고른 게시판 | 화면이 게시판을 조회 | 게시판 운영 권한 |

**확인하며 고친 것(같은 변경):**
- 메모 보고·모니터링 허브는 페이지만 바꾸면 주소의 원래 tab(모르는 값·일반 사용자의 `ALL`)을 그대로 옮겼다. 이제 화면이 쓰는 값으로 다시 싣는다. 모니터링 허브의 새 쓰기·지우기 4개 기록은 이 수정의 것이라 같은 부류에 묶었다.
- 커뮤니티 게시판·게시글 상세는 주소의 게시판 ID 를 검사·인코딩 없이 다시 이어 붙여, `&` 로 다른 쿼리 키를 끼울 수 있었다. 이제 형식이 아니면 쓰지 않고(기본 게시판·지식 허브), 다시 실을 때 인코딩한다.
- 댓글 관리는 글 번호 입력 검사(정규식)와 주소 읽기 검사(안전 정수)가 달라, `9007199254740992` 가 입력은 통과하고 읽을 때 버려져 글 번호 조건이 조용히 빠졌다. 이제 같은 함수를 쓰고, 거부하면 기존 조건을 유지한다.
- 규칙은 `frontend/src/lib/navigation/url-state-values.ts` 에 하나로 두었다. `pickAllowedParams` 는 이름만 거르므로 호출부가 검증·해석한 값으로 다시 쓰거나 지운다(함수 머리 주석).

게시판 목록의 필터 초기화는 두 진입점 모두 같은 처리기를 쓴다. [게시판 목록 시험](../../frontend/src/app/admin/community/boards/select-board-list/__tests__/BoardListClient.empty-state.test.tsx)이 구분 문자를 포함한 게시판 ID도 한 값으로 유지하는지 확인한다. 다른 화면의 URL 재구성은 별도 검토한다.

### 2.8 정기 검토 — census 전체와 부류 12개 (2027-01-02)

검토일이 2026-12-31 로 지난 census 기록 615건과 부류 8개를 현재 코드로 다시 확인했다. 기한이 남은 부류 4개도 그 기록에 걸려 있어 함께 봤다. 저장소 소유자가 검토와 정리를 Claude 에 맡겼고, 기록 40건 추가와 부류 통합을 보고받은 뒤 병합을 지시했다. 소유자가 기록마다 직접 읽은 것은 아니다. 기록 번호별 승인 범위는 [승인 원장](../../config/ui-url-state-approval.json)의 `recordIds` 가 정본이다.

공통 사실(§1)은 그대로다. `Referrer-Policy`, 서드파티 수집기 0건, 감사 로그의 쿼리 제외를 다시 확인했다. 기본 배포의 접속 기록도 쿼리와 `Referer` 의 쿼리를 뺀다([edge 설정](../../config/edge/default.conf.template)의 `edge_safe`). 따라서 저장소 밖 미확인 범위는 기관이 앞단에 두는 프록시·WAF·CDN 과 브라우저 방문 기록으로 좁혀진다.

**결과.** 아래에서 고친 화면의 기록 2건이 없어져 지금은 613건이다.

| 구분 | 기록 | 확인한 것 |
|---|---:|---|
| 승인 범위 | 196 | 기존 156건을 유지하고 40건을 더했다(표현 상태 23·식별자 17). |
| 주소에 상태를 싣지 않음 | 203 | 고정 경로 화면 이동 122건은 목적지가 모두 현재 화면 목록에 있다. 2건은 2단계 인증 상태를 읽는 고정 API 주소다. 폼 79건은 제출을 가로채 주소로 보내지 않는다. |
| 도구가 목적지나 키를 읽지 못함(이름 없음) | 170 | 코드를 읽어 아래처럼 나눴다. 승인하지 않는다. |
| 도구가 이름만 표시한 미해소 항목 | 37 | `opaque`. 아래 참고. 승인하지 않는다. |
| `path-intent` | 5 | §2.5 의 결정이 남아 보류한다. |
| `sso-answer` | 2 | 기관 로그인(기본 꺼짐)의 1회용 `code`·`state` 다. 화면이 읽자마자 주소에서 지우고, 서버는 시작할 때 준 쿠키와 짝이 맞을 때만 받는다. 코드의 재사용은 기관 인증 서버가 막는다([ADR-0086](../02-architecture/decisions/ADR-0086-organization-single-sign-on.md)). 기관 인증 서버와 앞단 장비의 기록까지 봐야 하므로 보류한다. |

이름 없는 170건의 실제 값은 다음과 같다.

| 값 | 기록 |
|---|---:|
| 코드에 적힌 고정 경로와 슬롯 기여 링크 | 45 |
| 서버가 준 번호를 붙인 상세 화면 경로 | 29 |
| 메뉴·알림·배너·스크랩·콘텐츠·매뉴얼에 저장된 주소. 내부 경로나 허용한 주소 형식인지 검사한 뒤 쓴다 | 32 |
| 허용한 키만으로 다시 만든 지금 화면의 주소 | 27 |
| 로그인·로그아웃·오류 복구·저장하지 않은 변경 보호 | 17 |
| 제출을 가로채는 폼(처리기를 직접 확인) | 11 |
| API 요청과 파일 내려받기 주소 | 5 |
| 전화 앱, 인증 앱, 첨부 파일, 기관 인증 서버 | 4 |

`opaque` 37건은 설정 리다이렉트가 넘기는 원래 쿼리 11건, 계산된 키·목적지 20건, 주소 관찰 5건, `/search` 검색 폼 1건이다. 리다이렉트 목적지 화면은 자기가 아는 키만 읽고, 목적지에 적힌 키가 원래 쿼리보다 앞선다. 계산된 키는 화면이 선언한 허용 목록, 메뉴에 저장된 주소, 생성 API 계약에서 온다.

**부류 정리.** 값의 뜻과 경계가 기존 부류와 같아 다섯 부류를 합쳤다. 기록은 번호로 묶으므로 같은 이름의 새 화면이 저절로 들어오지 않는다.

| 걷은 부류 | 옮긴 곳 | 근거 |
|---|---|---|
| `status-filter`(`status`) | `presentation-state` | 화면은 처리 상태 다섯 값만 받는다. 서버도 같은 다섯 값만 받고(대소문자 무시) 나머지는 400 이다. |
| `opened-record`(`doc`·`report`·`revision`) | `resource-identifier` | 형식이 맞는 번호만 읽고, 열람은 결재·보고함·수정 이력의 서버 조회가 판정한다. 보고함은 작성자와 받는 사람만 연다. |
| `manual-document`(`[documentId]`) | `resource-identifier` | 서버가 읽을 수 있는 매뉴얼 목록에서만 찾고, 권한 없는 관리자 매뉴얼은 없는 이름과 같은 404 다. |
| `content-page-path`(`[slug]`) | `resource-identifier` | 서버가 형식을 다시 검사하고 게시본만 돌려준다. 미게시·게시 중지·보관은 404 다. |
| `hand-assembled-segment`(`[type]`) | `resource-identifier` | 도움말 화면이 `PRIVACY`·`COPYRIGHT` 로 연결하므로 "사람이 조립한 주소로만 들어온다" 는 이전 근거가 사라졌다. 서버는 `[A-Z0-9_]+` 형식의 등록된 정책만 돌려준다. |

**확인하며 고친 것(같은 변경).**

- 행사·외부 인사·배너 관리와 게시판 목록은 `page=2.5`·`Infinity`(게시판 목록은 음수도)를 쪽 번호로 써서 조회가 실패했다. 이제 1쪽으로 읽는다.
- 게시판 목록의 서버 첫 조회는 `2026-02-30` 같은 없는 날짜를 그대로 보내 400 을 받았다. 화면과 같은 검증을 거친다.
- 게시판 목록의 글쓰기·글 링크는 주소에서 읽은 게시판 ID 를 인코딩하지 않아, ID 에 든 `&` 가 다른 키로 갈라졌다. 이제 한 값으로 싣는다.
- 후속 작업 목록은 쪽을 옮길 때 모르는 `status` 를 주소에 계속 실었다. 이제 화면이 읽은 값으로 주소를 만든다.

**남은 한계.** 게시판 목록은 쪽을 옮길 때 형식에 맞지 않는 기간 값을 주소에 남긴다. 조회에는 쓰지 않는다. 보고 번호는 안전 정수 범위를 검사하지 않아, 손으로 넣은 16자리 번호가 이웃한 번호로 읽힐 수 있다. 열람은 그 번호의 보고로 서버가 판정한다.

## 3. 승인 당시 영향과 현재 남은 경계

2026-09-05 네 부류의 독립 승인 기록 직후 생성 census를 기준으로 한 실측은 다음과 같다.

| 지표 | 값 |
|---|---:|
| census record | 368 |
| 승인 부류 | 4 |
| 승인 selector로 완전히 덮인 state-bearing record | 119 |
| 그중 `search-input` 승인으로 추가된 record | 5 |
| 당시 구현에 2027-01-01 시계를 주입했을 때의 만료 red | 258 |

`119`는 승인 selector의 완전 포괄 record 수이고 `258`은 당시 구현의 미래 시계 오류 수이므로
단순 합계로 census 총수를 계산하는 지표가 아니다. ADR-0018 이후 일반 검토 일정은 기술 CI를
만료시키지 않는다. 이 표는 과거 검토 근거이며 현행 실패 예측으로 사용하지 않는다.

[현재 원장](../../config/ui-url-state-approval.json)의 미승인 부류는 다음과 같다. 승인된 부류에서도 기록 ID가 승인 범위 밖이면 별도 검토한다.

- `path-intent`: 로그인 복귀 경로에서 무엇을 거부할지와 데이터 분류 어휘를 정한다(§2.5).
- `opaque`: 합성 마커를 실제 키·경로로 해소하도록 detector나 코드 형태를 개선한다. 의미를 모르는
  상태에서 승인하지 않는다.
- `sso-answer`: 기관이 통합로그인을 켤 때 인증 서버와 앞단 장비의 기록까지 함께 확인한다.

부류별 `reviewBy` 일정은 실제 시계 기반 운영 검토로 추적한다. 남은 부류의 미검토 상태를 날짜
갱신으로 지우지 않는다. 코드·정책의 변경 검토와 기관의 운영 토폴로지 검토는
[검토 수명 가이드](../03-guides/governance-review-lifecycle.md)에 따라 각각 수행한다.

## 관련

- [승인 오버레이 설계](../02-architecture/url-state-approval-overlay-design.md)
- [ADR-0009](../02-architecture/decisions/ADR-0009-controlled-url-search-state.md)
- [PD-UX-002](pending-decisions.md)
