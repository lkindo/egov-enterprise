# k6 부하 테스트 운영 가이드

현재 신뢰할 수 있는 통합 부하 시나리오는
[`test/load-tests/scenarios/load-levels.js`](../../test/load-tests/scenarios/load-levels.js)이고,
원격 실행 계약은 [`.github/workflows/load-test.yml`](../../.github/workflows/load-test.yml)이다.
부하 테스트는 PR 병합 게이트가 아니라 실제 환경에서 성능을 관측하는 주간·수동 경로다.

## 안전 경계

- 통합 시나리오는 로그인·조회뿐 아니라 **게시글 생성 요청**도 보낸다. 운영 DB를 기본 대상으로 삼지 않는다.
- disposable 또는 승인된 성능 환경과 전용 계정을 사용한다. 대상·계정·운영 창구가 없으면 상태는
  `blocked-external`이다.
- `BASE_URL`, 사용자명, 비밀번호, 토큰을 문서·명령 이력·리포트에 커밋하지 않는다.
- 테스트 전후 데이터량, DB 부하, 오류율, 대상 SHA와 환경 설정을 기록한다. 서로 다른 환경의 수치를 직접 비교하지 않는다.
- 500/1000 VU는 서버뿐 아니라 DB·네트워크·외부 연동에도 영향을 준다. 낮은 단계가 안정적인 것을 확인한 뒤 올린다.

## 현재 시나리오 계약

| 이름 | ramp-up / 유지 / ramp-down | 최대 VU |
|---|---|---:|
| `users-100` | 1분 / 3분 / 1분 | 100 |
| `users-500` | 2분 / 5분 / 2분 | 500 |
| `users-1000` | 5분 / 10분 / 5분 | 1000 |

통합 threshold는 `http_req_duration: p(95)<1000ms`, `http_req_failed: rate<1%`, `checks: rate==1`이다. `check()`는 상태와
응답 계약만 본다. 요청 종류별 지연은 요청 하나가 아니라 태그별 `http_req_duration{endpoint:…}` p95 임계로 판정하며
대시보드 800ms, 사용자 목록 600ms, 게시글 생성 1000ms 기준을 사용한다.
수치를 바꾸면 스크립트와 이 표를 같은 변경에서 갱신하고, 왜 바꾸는지 기준선 자료를 남긴다.

로그인은 둘로 나눠 판정한다. 부하를 걸기 전에 로그인을 하나씩 13번 보내 앞 3번을 뺀 10번의 중앙값이 450ms 미만이어야 하고
(`http_req_duration{probe:solo-login}`), 부하 중 로그인 p95 는 1500ms 미만이어야 한다. 로그인은 비밀번호 해시(비용 12)가 CPU 를
쓰는 요청이라 부하 중 p95 가 러너 CPU 에 묶인다. 같은 커밋(6a00968)을 동시에 세 번 돌린 2026-11-21 수동 실행에서 로그인 p95 가
284ms·693ms·722ms 로 갈렸고(가장 빠른 요청 199·297·298ms), 2026-11-29 실행 셋도 596~626ms 로 종전 기준 500ms 를 넘었다 — 그동안
다른 엔드포인트 p95 와 실패율은 정상이었다. 그래서 로그인 경로의 회귀는 러너 혼잡이 섞이지 않는 단독 중앙값으로 잡고, 부하 중 상한은
로그인끼리 줄을 서는 비정상(해시 동안 연결 풀을 붙잡던 2026-11-15 결함 같은)만 잡도록 관측 최댓값의 두 배쯤에 둔다. 단독 기준은 부하
실행에서 가장 빠른 요청(약 200~300ms — 단독 지연의 근사)에 여유를 둔 값이다. 첫 실측(2026-12-03, run 47040829633·47040840402)의
단독 중앙값은 AMD EPYC 7763 러너 327ms, EPYC 9V45 러너 225ms 였고 부하 중 로그인 p95 는 657·338ms 였다. 그래서 느린 러너에서는
약 1.4배, 빠른 러너에서는 약 2배 느려진 로그인부터 붉어지며, 해시 비용 한 단계(2배)는 빠른 러너에서 경계에 걸린다. 단독
표본이 10건이 아니면(태그 오타·측정 누락) 중앙값이 0 으로 통과하지 않게 `http_reqs{probe:solo-login}` 의 `count==10` 으로 실패시키고,
단독 로그인이 한 번이라도 실패하면 시험 계정이 잠기기 전에 setup 을 멈춘다. 실행 로그의 `Runner CPU:` 줄로 실행끼리 러너를 대조한다.

부하 중 상한이 넓은 만큼 놓치는 범위가 있다. 단독 지연은 그대로인데 로그인끼리만 줄을 서 p95 가 700ms 에서 1200ms 로 느는 정도의
악화는, 다른 엔드포인트 p95 와 전체 p95(`http_req_duration` 1000ms)가 각 임계 안에 머물면 통과한다. 이런 경합은 실행마다 남는
로그인 p95 를 이어 보며 판단한다.

반복 하나는 로그인 10%·대시보드 45%·사용자 목록 30%·게시글 생성 15% 비율로 요청 하나를 고른다. 2026-11-17 에 로그인
비중을 40% 에서 10% 로 낮췄다 — 비밀번호 해시 비용을 12 로 올린 뒤(로그인 한 번의 CPU 작업량 4배) 40% 혼합은 실제 사용
(세션당 한 번 로그인)과 멀고 같은 러너의 CPU 를 해시가 차지했다. 같은 변경에서 로그인이 해시 동안 DB 연결을 붙잡아 다른
요청까지 연결 풀 대기 초과로 실패하던 결함을 고쳤다(2026-11-15 정기 실행: 100명에서 풀 대기 초과 829줄, 요청 실패 4.4%).

통합 시나리오의 전용 계정은 업무·공지 게시판을 조회하고 공지 글을 쓸 수 있어야 한다. 준비 단계는 두 게시판의 첫 5건과 전체 건수를 개별 게시판 API에서 읽는다. 양쪽에 합성 글을 한 건씩 두면 빈 목록을 잘못 반환하는 회귀도 확인할 수 있다. 같은 스냅샷에서 각 실행을 시작하고 실행 중에는 다른 작성자가 두 게시판을 바꾸지 않도록 한다.

주간 실행은 작업이 직접 띄운 Compose 스택을 대상으로 할 때만 빈 게시판마다 7일 뒤 게시가 끝나는 합성 글을 한 건 만든다. 로컬에서 같은 준비를 하려면 루프백 주소(localhost·127.0.0.1·[::1])가 폐기용 DB를 쓰는지 확인한 뒤 `LOAD_TEST_SEED_EMPTY_BOARDS=true`를 지정한다. 이 경우에는 업무 게시판의 글 쓰기 권한도 필요하다.

대상이 `nuri.boards.task-id` 또는 `nuri.boards.notice-id`를 변경했다면 해당 값을 `LOAD_TEST_TASK_BOARD_ID`와 `LOAD_TEST_NOTICE_BOARD_ID`에 설정한다. 로컬은 셸 환경 변수, GitHub Actions는 같은 이름의 저장소 변수로 전달한다.

준비·종료 단계는 대시보드의 두 위젯이 게시판 API와 같은 글 ID·전체 건수를 돌려주는지 확인한다. 부하 중 업무 게시판은 준비 때의 값을 유지해야 한다. 공지는 부하용 새 글이 처음의 글을 첫 5건 밖으로 밀어낼 수 있다. 각 응답에서 게시판 ID·중복 글·건수 하한을 검사하며, 운영 중지 또는 공급자 실패로 전체 건수가 null인 HTTP 200 응답도 실패로 센다.

실행 도중 게시 시작·종료 또는 상단 고정 해제가 예정된 글은 기준 데이터에서 제외한다. 공지 목록 조회와 총계 조회 사이에 추가 글이 커밋될 수 있다. 같은 가상 사용자가 다음에 읽는 목록은 직전에 확인한 건수만큼(최대 5건) 채워져야 한다. 종료 시 결과가 다르면 기준 게시판을 다시 읽고, 기준이 움직였을 때만 대시보드를 최대 두 번 더 비교한다.

사용자 목록은 실제 `ApiResponse.data`의 `PageResponse(list,total,page,size,totalPage)`를 검증한다.
2026-09-09 재검증에서 종전 `result.content` 검사 실패가 종료 코드에 반영되지 않는 것을 확인했다.
잘못된 응답 계약은 이제 k6 종료 코드 99로 실패한다. 응답 본문이나 인증 토큰은 실패 로그에 남기지 않는다.
회귀 검증은 `node --test scripts/load-test-response-contract.test.mjs`이며
`test:operational-contracts`와 CI의 운영 계약 검사에 포함된다. HTTP 200만으로 부하 검증을 통과했다고 판정하지 않는다.

## 로컬 실행

2026-09-09 검증에서는 별도 빌드가 없는 Windows·Tomcat 10.1.59·loopback PostgreSQL 17(e2e/Flyway seed)에서
사용자 목록 조회만 60초 증가·60초 유지·15초 감소, 최대 100 VU로 실행했다. 요청 3,271건의
HTTP 오류율은 0%, p95 22.60ms, 최대 102.49ms였고 9,812개 check가 모두 통과했다(k6 종료 코드 0).
이는 위 통합 `users-100` 시나리오나 운영 데이터 규모, 500/1000 VU 용량을 검증한 수치가 아니다.
앞선 순간 부하 중 발견한 인가 매핑 조회 실패의 5분 캐시 문제는 장애를 캐시하지 않도록 수정했으며,
당시 요청 거부와 DB 복구 후 재조회는 `DbUrlAuthorizationManagerTest`로 검증했으나, 그 URL 인가 관리자는 ADR-0016 전환으로 제거되었다.

### 1. 도구와 대상 준비

Windows 설치 스크립트:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-k6.ps1
k6 version
```

개발용 compose를 쓸 때:

```powershell
docker compose up -d --wait db api
Invoke-WebRequest http://localhost:8080/actuator/health
```

실제 부하 기준선을 얻으려면 production과 유사한 승인 환경을 사용한다. 로컬 compose 결과를 운영 용량으로
일반화하지 않는다.

대상이 응답하지 않으면 k6를 재실행하기 전에 compose 상태와 API·DB 로그를 확인한다.

```powershell
docker compose ps -a
docker compose logs --tail 150 db api
```

### 2. 단일 부하 단계 실행

`BASE_URL`, `TEST_USERNAME`, `TEST_PASSWORD`는 실행 전에 현재 셸에 secure channel로 주입한다. 실제 값을
문서, 스크립트, 셸 기록에 저장하지 않는다.

```powershell
k6 run `
  --out json=test-results/k6/results.json `
  -e "BASE_URL=$env:BASE_URL" `
  -e "TEST_USERNAME=$env:TEST_USERNAME" `
  -e "TEST_PASSWORD=$env:TEST_PASSWORD" `
  -e K6_SCENARIO=users-100 `
  test/load-tests/scenarios/load-levels.js
```

`k6 run --scenario ...`은 유효한 CLI 옵션이 아니다. `K6_SCENARIO`를 빠뜨리면 현재 스크립트는 세 단계
전체를 동시에 구성하므로 항상 명시한다. 허용되지 않은 이름은 스크립트가 즉시 실패한다.

### 3. 종료와 증적

- exit code와 threshold 결과
- `test-results/k6/results.json`
- `test/load-tests/results/report-*.html`
- `test/load-tests/results/summary-*.json`의 요청별 p95·p99, 오류율과 처리량
- 같은 시간대의 API/JVM·DB 로그와 자원 메트릭
- 생성 데이터의 정리 결과

HTML 하나만으로 성공을 선언하지 않는다. report가 실제 실행 조건과 같은 `K6_SCENARIO`, target SHA,
환경을 가리키는지 함께 확인한다.

## GitHub Actions 실행

`Performance Load Test` workflow는 주간 schedule 또는 `workflow_dispatch`로 실행한다. 수동 실행에서
100/500/1000 중 하나를 선택하며, workflow는 compose로 `db`와 `api`를 health 상태까지 기동한 뒤 k6를 실행한다.

필요한 저장소 secret:

- `LOAD_TEST_BASE_URL`
- `LOAD_TEST_USERNAME`
- `LOAD_TEST_PASSWORD`
- 선택: `LOAD_TEST_ACCOUNTS` (`user1:pass1,user2:pass2` 형식의 다중 테스트 계정 풀 — 미지정 시 단일 `TEST_USERNAME`/`TEST_PASSWORD` 로 폴백)
- 선택: `LOAD_TEST_LOGIN_ACCOUNTS` (`load-levels.js` 의 로그인 부하 전용 계정 풀 — 단일 세션 정책으로 `TEST_USERNAME` 공유 토큰이 무효화되지 않도록 분리. 미지정 시 자체 Compose 실행은 VU 수만큼 일회용 `k6login*` 계정을 시드하고, 그 밖의 실행은 `LOAD_TEST_ACCOUNTS` 의 세션 계정 외 계정 → 루프백(또는 명시 `LOGIN_TEST_USERNAME`·`LOGIN_TEST_PASSWORD`) 기본 계정 순서로 고르며, 유효한 계정이 없으면 `setup()` 에서 중단한다)

`workflow_dispatch` 는 기존 `load_level`(`100`/`500`/`1000`) 외에 두 실행 모드를 제공한다.

- `target_path`: `api-direct`([`load-levels.js`](../../test/load-tests/scenarios/load-levels.js), 기본값) 또는 `edge-bff`([`edge-bff-load.js`](../../test/load-tests/scenarios/edge-bff-load.js) — `Edge`/`Next.js BFF(/api/auth/login -> HttpOnly accessToken -> /api/v1/*)` 전체 경로 검증)
- `rate_limit_mode`: `capacity`(기본값, IP 한도 `1,000,000/min` 완화) 또는 `realistic`([`rate-limit-realistic.js`](../../test/load-tests/scenarios/rate-limit-realistic.js) — 로그인 `30/min`·일반 `10,000/min` 한도에서 정상 트래픽 200 과 로그인 버스트 429 차단을 함께 검증)

secret 미설정 fallback은 개발 compose용일 뿐 운영 성능 계정 정책이 아니다. workflow 완료 뒤 다음 artifact를 확인한다.

- `k6-results-<run-id>`: 개별 k6 측정값, 원본 지표 JSON(`summary-*.json`), backend log. 임계값 실패 때도 업로드한다. 요약 JSON과 HTML에는 지표·검사·실행 옵션과 상태만 전달한다.
- `k6-html-report-<run-id>`: HTML report
- 로컬 API의 가상 스레드 고정 횟수와 Compose 실패 진단. JDK 25에서 JVM 종료 후 JFR 조각을 합쳐 `jdk.VirtualThreadPinned` 이벤트를 센다. 고정이 발생하면 k6 산출물의 `pinning.log`에 해당 이벤트만 남긴다. 외부 대상은 측정하지 않으며, 기록 수집이나 판독에 실패하면 해당 단계가 실패한다.
- 로컬에서 `./gradlew :api-server:bootRun -Ptrace-pinned=full`로 재현하면 정상 종료 후 `api-server/build/bootRun-pinning/`의 실행별 하위 폴더에서 `jfr print --events jdk.VirtualThreadPinned <기록 파일.jfr>`로 원인과 스택을 확인할 수 있다.

스케줄 잡이므로 초록이라고 PR 품질을 보증하지 않고, 오래 실행되지 않았거나 artifact가 없으면
[검증 사각지대 런북](verification-blindspots.md)에 따라 `not-run`/`unverified`로 판정한다.

## 해석 순서

1. check 실패와 HTTP 실패율을 먼저 본다. 4xx/5xx가 섞인 응답시간 평균은 성능 기준선이 아니다.
2. p50/p95/p99와 처리량을 함께 보고 tail latency 악화를 분리한다.
3. 같은 구간의 Hikari active/pending, JVM pause·heap, DB lock·slow query, CPU를 대조한다.
4. 단일 병목 가설만 바꾸고 같은 환경·시나리오로 재실행한다.
5. 개선 효과가 noise보다 큰지 여러 회차로 확인하고, 부작용이 있으면 원복한다.

## 격리 혼합 부하·장애 복구

`node scripts/run-isolated-readiness.mjs`는 별도의 loopback PostgreSQL과 API를 생성해
사용자·대시보드 조회 및 일정 CRUD를 섞어 검사한다. 100 VU 시험과 별도로 연결 풀 고갈,
DB pause/unpause를 실행하고 같은 토큰의 복구를 확인한다. 운영 `.env`를 적재하지 않으며
자신이 생성한 프로세스와 컨테이너만 정리한다. 이 경로는 위 주간 workflow와 별도다.

사전 classpath 생성 명령, 실행 환경, 실제 결과와 한계는
[완성도 후속 보강의 혼합 부하와 장애 복구](readiness-followups.md#혼합-부하와-장애-복구)에 있다.

## CI 실측: 한 IP 요청 한도와 DB 연결 풀

CI 의 workflow 는 GitHub 공용 러너 한 대에서 `db`·`api`(e2e 프로필)·k6 를 함께 돌린다. 2026-11-08 주간 100명 실행과 2026-11-09 수동 500·1000명 실행을 산출물의 `backend.log` 로 판정했다.

로그 열은 `backend.log` 의 줄 수다. 예외 하나가 메시지와 원인 스택으로 여러 줄에 나올 수 있어 발생 건수와 같지 않다. 최대 대기는 로그에 찍힌 값 가운데 가장 큰 것이고, 찍히지 않았다고 대기가 없었다는 뜻은 아니다.

| 단계 | 요청 | 실패 | 요청 한도 429 로그 줄(로그인·전체) | DB 연결 풀 시간 초과 로그 줄 | 로그에서 관측한 최대 대기 |
|---|---:|---:|---:|---:|---:|
| 100명 | 13,590 | 0% | 0 · 0 | 0 | 관측 없음 |
| 500명 | 61,392 | 29.9% | 6,148 · 0 | 32,642 | 439 |
| 1000명 | 273,892 | 59.8% | 69,615 · 27,180 | 141,521 | 627 |
| 500명(한도 해제) | 56,348 | 27.1% | 0 · 0 | 43,375 | 497 |
| 1000명(한도 해제) | 183,311 | 65.1% | 0 · 0 | 289,194 | 830 |

'한도 해제' 행은 2026-11-10 이 workflow 의 한도를 푼 브랜치에서 다시 돈 실행이다(run 42677034691·42673821695). 429 가 없어져도 실패가 남아, 이 러너의 병목이 연결 풀이라는 판정을 확인했다.

- **실패의 상당 부분은 CI 형상 탓이다.**
  - k6 의 모든 요청이 compose 게이트웨이 한 IP 에서 들어와, e2e 프로필의 IP 당 한도(전체 10,000·로그인 2,000/분)에 걸렸다.
  - 2026-11-10 부터 이 workflow 는 ZAP 처럼 실행 동안 두 한도를 풀어 이 단일 출발 IP 의 영향을 뺀다. 요청 제한 자체는 `RateLimitFilterTest` 가 본다.
  - 운영에서도 기관 NAT·사내 프록시가 여러 사용자를 한 IP 로 모을 수 있다(ADR-0035). 운영의 IP 분포와 `[RATE-LIMIT]` 거절 로그는 따로 확인해 한도를 정한다.
- **서버 쪽 병목은 DB 연결 풀이다.**
  - 측정 당시 기본값은 `DB_POOL_MAX_SIZE=10`(현행 템플릿 기본값은 `20`), 대기 3초(`DB_POOL_CONNECTION_TIMEOUT_MS`)다. 500명부터 연결 10개가 모두 쓰인 채 수백 개가 기다리다 시간 초과됐다.
  - 이 값은 템플릿 기본값이다. 운영 규모에 맞는 풀 크기는 DB 의 최대 연결 수·인스턴스 수와 함께 기관이 정한다.
  - 공용 러너 한 대의 수치는 운영 용량이 아니다. 같은 러너에서 단계 사이의 비교로만 쓴다.
- **실행 화면의 요약.** `Summarize API pressure` 단계가 같은 로그 줄 수와 관측한 최대 대기를 실행 화면에 바로 남긴다.

## 현재 한계

- 공식 주간 실행은 `load-levels.js`(`capacity` + `api-direct`) 하나다. `edge-bff-load.js`·`rate-limit-realistic.js`는 `workflow_dispatch` 로 선택 실행하며, `users-list-test.js`·`mixed-workload.js`는
  같은 응답 계약(`response-contracts.mjs`)과 `checks: rate==1`을 쓰는 수동 시나리오이고 주간 workflow의 증적이 아니다.
  2026-10-07 현재 API와 맞지 않던 legacy 시나리오(`/login`·`body.token`·`/version` 등 이전 경로를 쓰던
  `login-test.js`·`simple-login-test.js`·`post-create-test.js`·`create-test-user.js`·`scripts/basic-test.js`·`k6.config.js`)는
  거짓 green 을 낼 수 있어 걷었다. 2026-10-19 에는 `checks` 임계가 없어 check 가 실패해도 통과하던 수동
  `dashboard-test.js`도 걷었다 — 대시보드 조회는 `load-levels.js`의 `endpoint:dashboard` 태그가 본다.
- 통합 시나리오는 고정된 혼합 비율과 테스트 게시판 ID를 사용한다. 다른 workload를 대표한다고 가정하지 않는다.
- k6는 브라우저 렌더링 성능을 재지 않는다. 프론트 런타임은 [Lighthouse workflow](../../.github/workflows/lighthouse.yml)를 본다.

관련: [성능 최적화 가이드](performance-optimization-guide.md),
[DB 최적화 가이드](database-optimization-guide.md).
