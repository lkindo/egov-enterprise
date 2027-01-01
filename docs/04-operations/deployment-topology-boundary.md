# 배포 토폴로지 및 다중 노드 경계 (Deployment Topology Boundary)

이 문서는 **Nuri SDLC 기본 단일 API 노드 전제**와 **다중 API 노드(수평 확장) 전환 시 공유 상태가 필요한 컴포넌트 경계**를 정리한다.

## 1. 기본 배포 전제 vs 다중 API 노드 전환 표

브라우저의 공개 접속 주소는 HTTPS로 제공한다. 사내 시험 서버도 루프백 밖에서는 TLS를 적용한다. 앞단에서 TLS를 종료해도 외부 호스트와 포트를 `Host`에 보존한다. Next 프록시와 스트리밍 업로드는 쓰기 요청의 `Origin` 또는 `Referer`가 이 HTTPS 주소와 다르면 403으로 거부한다. 개발용 루프백끼리는 HTTP와 포트 차이를 허용한다.

| 컴포넌트 | 현재 기본 구현 | 상태 성격 | 다중 API 노드(N대) 영향 | 전환·운영 방안 |
|---|---|---|---|---|
| **엣지 로그인 요청 제한** | Nginx `limit_req` ([ADR-0059](../02-architecture/decisions/ADR-0059-edge-login-rate-limit.md)) | 운영 오버레이 단일 edge 합산 | edge 1대 전제 하에 N대 API 앞단에서 합산 | 다중 edge 구성 시 앞단 LB/공유 rate limiter 필요 |
| **API 전역·거부 버킷** (`RateLimitFilter`) | Caffeine 인메모리 Token Bucket | 노드별 독립 메모리 | 한도가 `노드 수 × 설정치`로 배수 증가 | edge/LB 제한과 병행하거나 Redis/PG 공유 버킷 적용 |
| **메일·SMS·매뉴얼 AI 채팅 사용자 한도** (`MailUserRateLimiter` · `SmsUserRateLimiter` · `HelpChatRateLimiter`) | [`InMemoryUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/InMemoryUserRateLimitStore.java) | **`UserRateLimitStore` SPI** (기본 인메모리, PostgreSQL 공용 opt-in [`JdbcUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/JdbcUserRateLimitStore.java)) | `memory` 모드에서는 노드 수만큼 시간당 상한(메일·SMS 30건, AI 채팅 60건) 배수 증가 | `USER_RATE_LIMIT_STORE=database` 설정 시 `V2_161` `tb_sys_rate_lmt` + 자문 잠금 기반 공유 집계로 전환. [노드별 저장소 적용 확인](observability-baseline.md#다중-노드-접속-수와-발송-한도-확인) |
| **실시간 대시보드** (`RealTimeDashboardService`) | `todayPosts`: DB `COUNT` (30초 캐시)<br>접속 수: 세션 id 집합(같은 세션의 중복 연결·종료 이벤트는 한 번만 센다) / `visitsPerMinute`: `AtomicInteger` + Simple Broker | 혼재 (게시글 DB vs 접속/브로커 메모리) | 노드별 접속 세션만 카운트, STOMP 브로드캐스트 미공유 | [Grafana에서 전체 연결 수를 합산](observability-baseline.md#다중-노드-접속-수와-발송-한도-확인)한다. 브로드캐스트 공유에는 외부 브로커가 필요하다 |
| **앱 내 알림 실시간 전달** ([`NotificationPushPort`](../../foundation/src/main/java/nuri/foundation/core/notification/NotificationPushPort.java)) | [`StompNotificationPushAdapter`](../../business-app/src/main/java/nuri/business/service/notification/StompNotificationPushAdapter.java) — 이 노드의 STOMP 단순 브로커로 보낸다 | 혼재 (알림 원장은 DB, 실시간 전달은 노드 메모리) | 다른 노드에 연결한 사용자는 실시간으로 받지 못하고 화면의 60초 재조회로 받는다(원장이 DB 라 유실은 없다) | `nuri.notification.push.type=external` 이면 [`ExternalPubSubNotificationPushAdapter`](../../business-app/src/main/java/nuri/business/service/notification/ExternalPubSubNotificationPushAdapter.java)가 같은 알림을 외부 발행 엔드포인트에 서명해 함께 낸다 — 구독해 다른 노드로 나르는 쪽은 이 저장소에 없다. 본문에 받는 사람·알림 내용이 담기므로 개인정보 처리 위탁 범위에서 운영한다 |
| **로컬 캐시** | Spring `@Cacheable`은 사용하지 않는다. [실시간 대시보드](../../business-app/src/main/java/nuri/business/service/dashboard/RealTimeDashboardService.java)는 오늘 게시글 수를 30초간 재사용하고 한국 시간 자정 이후 첫 조회에서 다시 센다 | API 인스턴스별 메모리에 게시글 수, `RateLimitFilter` 버킷, 매뉴얼 AI 채팅의 검색 색인(`HelpKnowledgeRetriever`)을 둔다 | 집계 시점이 달라 노드별로 게시글 수가 잠시 다를 수 있다 | 게시글 수는 공통 DB의 값이므로 노드별 값을 합산하지 않는다. Redis 등 공유 캐시 도입 전에는 무효화 전파 방식을 정한다 |
| **배치·지속 작업 잠금** (`SchedulerLock`, `DurableJob`) | PostgreSQL DB 행 잠금/락 테이블 | **DB 공유 상태** | 배치는 잠금으로 중복 기동을 막는다. 영속 작업은 임대 만료 후 다른 작업자가 인수하며 이전 시도의 완료 통지를 거부한다. | 실행이 겹치거나 재전달될 수 있으므로 처리기는 멱등성을 보장한다. [영속 작업 복구 절차](durable-work-recovery.md#상태와-재개) |
| **이관 작업공간·CLI** (`migration-tool`) | 로컬 AES H2 scratch + 단일 실행 락 | 오프라인 단일 실행 도구 | API 수평 확장 대상 아님 | 정비창 오프라인 실행 유지 |

## 2. 발송 한도 SPI (`UserRateLimitStore`) 확장 지점

[사용자별 메일 발송 한도](https://github.com/lkindo/egov-enterprise/blob/0bea549bf74523b196d8be39e01c81d5d7345aef/docs/archived/operational-decisions-history.md#dec-ops-439)는 2026-11-27 승인한 대로 인증된 발송자별 최근 한 시간에 기본 30건이다. `MAIL_RATE_LIMIT_DISPATCHES_PER_HOUR`(`nuri.mail.rate-limit.dispatches-per-hour`)는 1 이상으로 설정한다. [제한기](../../business-app/src/main/java/nuri/business/service/mail/MailUserRateLimiter.java)는 수신자 한 명과 재발송 한 건을 각각 한 건으로 세며 초과 시 HTTP 429(`C015`)를 반환한다. 재발송 선점 실패(409), 작업 등록 실패와 트랜잭션 롤백은 한도를 소모하지 않는다. 시스템 업무 알림(`MailRequestedEvent`)은 제외한다.

- 인터페이스: [`UserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/UserRateLimitStore.java) (`canConsume`, `tryReserve`, `Reservation`)
- 기본 빈: [`InMemoryUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/InMemoryUserRateLimitStore.java) (`@Component`, `USER_RATE_LIMIT_STORE=memory`)
- 다중 노드 공유 빈: [`JdbcUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/JdbcUserRateLimitStore.java) (`@Primary`, `@ConditionalOnProperty(name = "nuri.rate-limit.store", havingValue = "database")`) — `V2_161` `tb_sys_rate_lmt` 원장과 `VendorSqlDialect` 트랜잭션 자문 잠금으로 다중 API 노드 간 한도 예약을 직렬화·공유한다. (`USER_RATE_LIMIT_STORE=database` 전환 전 대상 DB에 `V2_161` 적용 필수)
- `MailUserRateLimiter`·`SmsUserRateLimiter`와 [`HelpChatRateLimiter`](../../business-app/src/main/java/nuri/business/service/help/chat/HelpChatRateLimiter.java)(`help_chat` 네임스페이스, 기본 시간당 60건, `AI_CHAT_RATE_LIMIT_PER_HOUR` / `nuri.help.chat.rate-limit.requests-per-hour`)는 `ObjectProvider<UserRateLimitStore>`로 저장소를 주입받으므로 설정 전환만으로 세 서비스의 한도 집계를 노드 간 공유 상태로 바꿀 수 있다([`GAP-MAIL-001`](../../.agent/memory/known-gaps.md)).

### 공유 한도 확인

기본 Compose와 운영 오버레이 모두 API에 `USER_RATE_LIMIT_STORE`, `MAIL_RATE_LIMIT_DISPATCHES_PER_HOUR`, `SMS_RATE_LIMIT_DISPATCHES_PER_HOUR`, `AI_CHAT_RATE_LIMIT_PER_HOUR`를 전달한다. 설정하지 않으면 앱 기본값인 노드별 메모리와 채널별 시간당 메일·SMS 30건, 매뉴얼 AI 채팅 60건을 쓴다. 격리 환경에서 공유 동작을 확인할 때도 각 노드의 DB와 한도 설정을 일치시킨다. 운영 전환은 대상 DB의 `V2_161` 적용 확인과 별도 승인을 거친다.

[발송 한도 통합 시험](../../api-server/src/test/java/nuri/api/schema/JdbcUserRateLimitStoreIntegrationTest.java)은 격리 PostgreSQL 한 대에 연결한 저장소 인스턴스 1개와 2개를 비교한다. 같은 발송자의 메일 8건을 동시에 한 건씩 예약하면 시험 한도 5건까지 성공하고 나머지 3건은 한도 초과로 거절돼야 한다. 두 인스턴스에는 각각 4건을 보낸다. 한도를 따로 계산하면 8건이 모두 성공해 이 시험이 실패한다.

```sh
node scripts/heavy-run-queue.mjs run --kind gradle -- ./gradlew :api-server:schemaValidationTest --tests '*JdbcUserRateLimitStoreIntegrationTest'
```

위 비교는 한 JVM에서 같은 연결 풀을 쓴다. 같은 시험 클래스의 `sharesEachChannelQuotaAcrossIndependentConnectionPools`는 두 번째 연결 풀과 트랜잭션 관리자를 열어 같은 PostgreSQL에 접속한다. 같은 사용자의 메일·문자·매뉴얼 AI 채팅을 차례로 시험하며 앞 채널의 예약을 남겨 둔다. 각 채널에서 8건 중 5건이 성공하고 3건이 거절돼야 한다.

다중 호스트 전환 전에는 각 API 노드의 저장소 설정과 대상 DB가 일치하는지 확인하고, 실제 전송을 차단한 시험 환경에서 두 노드의 예약 성공 건수를 합산한다. API 전역 제한과 [대시보드 접속 수](observability-baseline.md#다중-노드-접속-수와-발송-한도-확인)는 별도로 확인한다.

## 3. 한 설문의 동시 제출 상한

PostgreSQL에서는 [설문 행의 공유 잠금](../../business-app/src/main/java/nuri/business/domain/survey/SurveyInfoRepository.java)으로 여러 응답자의 제출을 함께 처리한다. 같은 응답자가 같은 설문에 다시 제출하면 [응답자별 트랜잭션 잠금](../../business-app/src/main/java/nuri/business/service/survey/SurveyResultService.java)을 얻고 앞선 커밋을 확인한다. 편집·취소·삭제는 설문 행을 독점한다. 그 밖의 DB에서는 제출도 설문 행을 독점한다.

2026-12-16 사용자 승인으로 [제출 API](../../api-server/src/main/java/nuri/api/controller/foundation/controller/system/service/survey/SurveySubmissionApiController.java)는 노드마다 같은 설문 한 건만 서비스 트랜잭션에 진입시키는 기본값을 유지한다. PostgreSQL에서 별도 부하 시험을 거쳐 `--nuri.survey.submission-concurrency=4`처럼 양의 정수로 조정할 수 있다. 초과 요청은 DB 연결을 얻기 전에 최대 3초 기다린 뒤 자리가 없으면 저장 없이 503을 반환한다. 다른 설문은 별도로 처리한다. 이 제한은 전체 응답 시간의 상한이 아니다. 동시에 열리는 설문 수와 다른 API가 쓸 연결을 고려해 풀 대기 시간을 확인한다.

노드별 제한 적용 전 2026-12-03 격리 스택 실측(API 노드 1대, 연결 풀 20·대기 3초 기본값, 3문항 설문, 같은 순간 동시 제출, 두 번 반복):

| 같은 설문 동시 제출 | 결과 | 성공 요청 p95 |
|---|---|---|
| 50건 | 모두 성공 | 0.74초 |
| 200건 | 모두 성공 | 2.3~2.6초 |
| 500건 | 18~33% 가 503(연결 풀 대기 3초 초과). 실패한 제출은 저장되지 않는다 | 4.2~4.6초 |
| 200건을 설문 20개에 나눔 | 모두 성공 | 0.67~0.79초 |

제한 적용 전 한 설문의 처리량은 초당 약 70~100건이었다.

### 노드별 대기 제한 적용 후 격리 측정

2026-12-17에 PostgreSQL 17 한 대를 공유하는 Spring 애플리케이션 인스턴스 1개와 2개를 비교했다. 같은 JVM에 인스턴스별 컨트롤러·제출 대기열·Hikari 풀(최소·최대 20, 연결 대기 3초)을 따로 두었다. 각각 25건 예열 뒤 서로 다른 사용자가 3문항 설문에 동시에 제출하는 시험을 두 번씩 실행했다. 요청은 인가가 적용된 컨트롤러부터 호출했다. HTTP·프록시·인증 필터 구간과 서로 다른 호스트의 통신 비용은 포함하지 않았다. 앞의 API 노드 측정과 직접 비교하지 않는다.

| 앱 수 | 동시 요청 / 설문 수 | 성공 건수(1회·2회) | 과부하 거부율(503) | 성공 p95 | 동시 정책 목록 조회 p95 | 연결 획득 p95 |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 50 / 1 | 50·50 | 0% | 1.06~1.31초 | 7.70~10.19ms | 0.050~0.152ms |
| 1 | 200 / 1 | 95·160 | 20.0~52.5% | 2.87~2.88초 | 7.10~10.42ms | 0.043~0.133ms |
| 1 | 500 / 1 | 146·154 | 69.2~70.8% | 2.77~2.88초 | 6.54~7.67ms | 0.039~0.066ms |
| 1 | 200 / 20 | 200·200 | 0% | 0.57~0.61초 | 27.96~29.71ms | 14.300~27.897ms |
| 2 | 50 / 1 | 50·50 | 0% | 0.70~0.76초 | 5.34~6.60ms | 0.052~0.060ms |
| 2 | 200 / 1 | 200·200 | 0% | 2.57~2.77초 | 6.17~6.99ms | 0.051~0.055ms |
| 2 | 500 / 1 | 217·284 | 43.2~56.6% | 2.86~2.91초 | 4.35~5.18ms | 0.034~0.039ms |
| 2 | 200 / 20 | 200·200 | 0% | 0.31~0.50초 | 14.82~36.82ms | 12.222~15.943ms |

정책 조회 직전에 같은 풀에 별도로 연결을 요청하고, 요청부터 연결을 받을 때까지의 시간을 쟀다. 과부하는 `SERVER_OVERLOAD` 예외로 집계했다. 매 회차 저장된 응답자 수는 성공 건수와 같았고 답변 행 수는 그 3배였다.

표와 아래의 처리량은 제출 검증용 문항·항목 조회를 한 문장으로 합치기 전에 측정했다. [동시성 시험](../../api-server/src/test/java/nuri/api/schema/SurveySubmissionConcurrencyIntegrationTest.java)의 `submissionReadsQuestionsAndChoicesInOneStatementUnderLock`은 SQL 횟수만 검증한다.

한 설문에 500건이 몰리면 측정 구간의 성공 처리량은 인스턴스 1개에서 초당 48~51건, 2개에서 72~94건이었다. 당시에는 두 인스턴스에서도 설문 하나에 DB 쓰기 잠금 하나를 썼으며, 이 수치는 예열·기기 부하에 따라 달라진다. 한 설문에 많은 참여자가 몰리는 공지는 시간을 나눠 발송한다. 여러 설문을 동시에 열면 연결 획득 시간이 길어지므로 풀 대기와 다른 API 지연도 함께 본다. 배포 용량은 실제 HTTP 경로와 별도 호스트에서 다시 측정한다([`GAP-SURVEY-001`](../../.agent/memory/known-gaps.md)).

### 문항 수와 동시 제출 수에 따른 차이

2026-12-18에 문항과 선택 항목을 한 번에 조회하는 코드로 시험했다. 격리 PostgreSQL 17.9 한 대에 같은 JVM의 Spring 애플리케이션 두 개를 연결했다. 인스턴스마다 Hikari 풀 20개와 제출 대기열을 따로 두었다. 한 인스턴스에만 보내거나 두 인스턴스에 번갈아 보냈다. 매번 다른 합성 사용자가 한 설문의 각 문항에서 두 항목 중 하나를 골라 제출했다. 인가가 적용된 컨트롤러에서 측정해 HTTP·프록시·인증 필터 및 호스트 간 전송 시간은 제외했다.

조합마다 25건 예열 뒤 100건과 500건을 번갈아 두 번씩 동시에 제출했다. 각 칸은 1차 / 2차 결과다. 503 비율은 [제출 대기열](../../api-server/src/main/java/nuri/api/controller/foundation/controller/system/service/survey/SurveySubmissionApiController.java)의 과부하 예외를 전체 요청 수로 나눈 값이다. 매 회차 DB의 응답 행 증가분이 성공 건수와 문항 수의 곱과 일치했다.

| 문항 | 동시 요청 | 인스턴스 | 성공 건수 | 503 비율 | 성공 요청 p95(ms) |
|---:|---:|---:|---:|---:|---:|
| 3 | 100 | 1 | 100 / 100 | 0.0% / 0.0% | 1880 / 1493 |
| 3 | 100 | 2 | 100 / 100 | 0.0% / 0.0% | 1194 / 1342 |
| 3 | 500 | 1 | 165 / 196 | 67.0% / 60.8% | 2872 / 2874 |
| 3 | 500 | 2 | 281 / 205 | 43.8% / 59.0% | 2817 / 2868 |
| 50 | 100 | 1 | 31 / 26 | 69.0% / 74.0% | 2973 / 2986 |
| 50 | 100 | 2 | 33 / 50 | 67.0% / 50.0% | 3049 / 2945 |
| 50 | 500 | 1 | 25 / 30 | 95.0% / 94.0% | 2894 / 2922 |
| 50 | 500 | 2 | 53 / 50 | 89.4% / 90.0% | 2998 / 2998 |

### 답변 묶음 저장 후 같은 조건의 재측정

위 측정은 답변마다 INSERT를 실행했다. 현재 답변 2~50개는 INSERT 한 번으로 저장하고, 51개부터는 50개씩 나눠 저장한다. [격리 PostgreSQL 시험](../../api-server/src/test/java/nuri/api/schema/SurveySubmissionConcurrencyIntegrationTest.java)에서 INSERT 횟수와 행별 감사 값, 두 묶음의 롤백을 검증한다.

2026-12-20에 `661369158`의 제출 경로를 위와 같은 격리 PostgreSQL 17.9, 풀 20개씩, 같은 JVM의 애플리케이션 1개·2개로 측정했다. 각 조합에서 합성 사용자 25명으로 예열한 뒤 100명과 500명을 번갈아 두 번씩 동시에 출발시켰다. 16회 모두 응답 행 증가분은 성공 건수 × 문항 수와 같았다.

서비스 진입까지 3초를 넘긴 요청은 503에 해당하는 예외로 집계했다. p95는 성공한 요청만 대상으로 컨트롤러 호출부터 완료까지 잰 값이다. 대기 초과율이 높을수록 전체 사용자가 경험한 지연을 설명하기 어려우므로 성공 건수와 함께 읽는다.

| 문항 | 동시 요청 | 인스턴스 | 성공 건수 1차 / 2차 | 대기 초과율 1차 / 2차 | 성공 요청 p95(ms) 1차 / 2차 |
|---:|---:|---:|---:|---:|---:|
| 3 | 100 | 1 | 100 / 100 | 0% / 0% | 2835 / 2689 |
| 3 | 100 | 2 | 100 / 100 | 0% / 0% | 1256 / 1459 |
| 3 | 500 | 1 | 107 / 111 | 78.6% / 77.8% | 2879 / 2917 |
| 3 | 500 | 2 | 228 / 224 | 54.4% / 55.2% | 2892 / 2877 |
| 50 | 100 | 1 | 93 / 100 | 7% / 0% | 2887 / 2773 |
| 50 | 100 | 2 | 100 / 87 | 0% / 13% | 2681 / 2925 |
| 50 | 500 | 1 | 113 / 102 | 77.4% / 79.6% | 2885 / 2873 |
| 50 | 500 | 2 | 91 / 90 | 81.8% / 82.0% | 2945 / 2929 |

50문항 100건은 앞선 측정보다 대기 초과가 줄었으나 500건에서는 두 인스턴스도 80% 넘게 대기 시간을 넘겼다. 호스트 부하가 달라질 수 있어 개선 폭 전부를 INSERT 횟수 차이로 해석할 수 없다. 한 설문에 요청이 몰리면 공지를 분산하고 재시도 전에 저장 여부를 확인한다. 이 측정에는 HTTP·프록시·인증 필터가 포함되지 않았다. 배포 전 실제 호스트에서 대상 설문과 유사한 문항 수로 HTTP 경로를 검증한다.

### 응답자별 잠금과 동시 제출 4건 설정

2026-12-20 PostgreSQL 17 한 대에 같은 JVM의 앱 1개·2개를 연결했다. 각 앱은 연결 풀 20개를 쓰고 `nuri.survey.submission-concurrency=4`로 설정했다. 50문항 설문에 25건 예열 뒤 서로 다른 응답자 100명과 500명의 동시 제출을 번갈아 두 번씩 실행했다. 인가가 적용된 컨트롤러를 호출했고 모든 회차에서 성공 건수의 50배만큼 답변 행이 저장됐다.

| 앱 수 | 동시 요청 | 성공 건수 | 대기 초과율(503) | 성공 p95(ms) |
|---:|---:|---:|---:|---:|
| 1 | 100 | 100 / 100 | 0% / 0% | 1324 / 1396 |
| 1 | 500 | 203 / 298 | 59.4% / 40.4% | 2919 / 2921 |
| 2 | 100 | 100 / 100 | 0% / 0% | 827 / 804 |
| 2 | 500 | 403 / 419 | 19.4% / 16.2% | 2920 / 2911 |

같은 코드에서 동시 진입 수 설정을 빼고 노드당 기본값 1건으로 재측정했다.

| 앱 수 | 동시 요청 | 성공 건수 | 대기 초과율(503) | 성공 p95(ms) |
|---:|---:|---:|---:|---:|
| 1 | 100 | 66 / 81 | 34.0% / 19.0% | 2887 / 2898 |
| 1 | 500 | 80 / 77 | 84.0% / 84.6% | 2895 / 2920 |
| 2 | 100 | 100 / 100 | 0% / 0% | 1618 / 1806 |
| 2 | 500 | 176 / 137 | 64.8% / 72.6% | 2907 / 2904 |

앱 2개에서 500건이 몰리면 노드당 4건으로 늘려도 81~97건이 대기 시간을 넘긴다. 회차마다 예열·호스트 부하가 달라 수치 차이를 한 가지 원인에 귀속할 수 없다. 배포 전에 실제 HTTP 경로에서 다른 API의 지연과 거절률을 함께 확인한다.

### 인증을 포함한 단일 API 노드 HTTP 실측

2026-12-21에 격리 PostgreSQL 17.9와 내장 Tomcat 한 대에서 50문항 설문을 시험했다. Hikari 풀은 최대 20개, 연결 대기는 3초였다. 합성 사용자별로 발급한 JWT를 넣어 루프백 HTTP/1.1로 `POST /api/v1/surveys/{srvySn}/responses`를 동시에 보냈다. 별도 사용자가 `GET /api/v1/surveys`를 호출하고 응답 후 120ms를 기다려 제출이 끝날 때까지 반복했다. 클라이언트와 API가 같은 JVM에 있으며 edge·Next와 호스트 간 전송은 제외했다.

일회성 시험으로 실행 코드는 저장소에 포함하지 않았다. 노드당 동시 진입 수를 1건, 4건 순서로 설정했다. 설정마다 1건과 25건으로 예열 후 100건과 500건을 번갈아 두 번씩 보냈다. 매번 새 설문을 썼다. 각 칸은 1회차와 2회차 순서이며 p95는 성공한 요청의 클라이언트 경과 시간이다.

| 진입 수 | 동시 제출 | HTTP 200 건수 | HTTP 503 건수 | 제출 p95(ms) | 목록 조회 건수 | 목록 p95(ms) |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 100 | 89 / 100 | 11 / 0 | 3,334 / 2,668 | 20 / 17 | 177 / 224 |
| 1 | 500 | 240 / 284 | 260 / 216 | 9,201 / 8,905 | 19 / 20 | 5,950 / 466 |
| 4 | 100 | 100 / 100 | 0 / 0 | 1,008 / 1,175 | 6 / 6 | 95 / 226 |
| 4 | 500 | 500 / 500 | 0 / 0 | 4,858 / 4,221 | 12 / 12 | 2,937 / 2,257 |

예열을 제외한 8회 모두 성공 수와 저장된 응답자 수가 같았고 답변은 총 95,650행으로 성공 1,913건의 50배였다. 목록 조회 112건은 모두 성공했다. 500건이 몰렸을 때 기본 설정에서는 두 회차 합계 47.6%가 거절됐다. 동시 진입 4건에서는 모두 저장됐지만 목록 조회 p95가 두 번 모두 2초를 넘었다.

2026-12-22에 같은 방식으로 격리 PostgreSQL 17과 단일 API 노드에서 재측정했다. 합성 응답자 500명과 목록 조회 전용 계정 1명을 썼다. 수치는 예열을 제외한 두 회차의 결과다.

| 진입 수 | 동시 제출 | HTTP 200 건수 | HTTP 503 건수 | 제출 p95(ms) | 목록 조회 건수 | 목록 p95(ms) |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 100 | 94 / 100 | 6 / 0 | 3,368 / 2,346 | 20 / 16 | 117 / 219 |
| 1 | 500 | 262 / 309 | 238 / 191 | 8,966 / 8,491 | 17 / 21 | 6,266 / 462 |
| 4 | 100 | 100 / 100 | 0 / 0 | 1,824 / 1,396 | 9 / 7 | 307 / 348 |
| 4 | 500 | 401 / 500 | 99 / 0 | 8,168 / 4,855 | 17 / 12 | 4,680 / 2,777 |

8회 모두 저장된 응답자 수가 성공 수와 같았고 답변은 1,866건 × 50문항으로 93,300행이었다. 목록 조회 119건도 모두 성공했다. 500건 제출 두 회차 합계로 기본 설정은 42.9%, 4건 설정은 9.9%가 거절됐다. 4건 설정에서도 한 회차에 99건이 거절됐고 두 회차 모두 목록 p95가 2초를 넘었다.

같은 JVM에서 4건 설정을 나중에 시험해 예열 효과가 섞일 수 있고 회차별 조회 표본도 적다. 배포 기본값은 1건을 유지한다. 4건은 실제 배포 호스트에서 프록시를 포함해 연결 풀 대기와 다른 API의 지연 목표를 함께 확인할 후보값이다. 대규모 공지는 분산한다.

## 4. 업로드 본문과 컨테이너 메모리

요청 본문이 머무는 곳은 경로에 따라 다르다. 일반 경로는 edge(nginx)가 2MB 까지만 받고(`client_max_body_size 2m`), 다 받은 뒤에 Next 로 넘기며 받는 동안 `/tmp`(tmpfs 128MB — edge 메모리 상한에 든다)에 둔다. Next 는 프록시([`proxy.ts`](../../frontend/src/proxy.ts))를 지나는 요청의 본문을 로그인 전 요청까지 최대 2MB 메모리에 둔다([`next.config.ts`](../../frontend/next.config.ts)). 업로드 8종 경로는 edge 가 `EDGE_CLIENT_MAX_BODY_SIZE`(기본 50MB)까지 받되 `/tmp` 에 두지 않고(`proxy_request_buffering off`, [edge 템플릿](../../config/edge/default.conf.template)) Next 의 스트리밍 Route Handler([`streaming-multipart-proxy.ts`](../../frontend/src/lib/bff/streaming-multipart-proxy.ts))로 바로 넘기고, Route Handler 는 인증·CSRF·`Content-Length` 를 확인한 뒤에만 본문을 읽어 백엔드로 흘려 보낸다. 인증 BFF(로그인·2단계 인증)는 16KB 이하의 본문만 받는다 — 선언한 길이가 그보다 크면 읽지 않고, 길이 선언이 없거나 실제보다 작으면 읽은 양이 16KB 를 넘는 순간 끊고 413 으로 끝낸다([`bounded-json-body.ts`](../../frontend/src/lib/api/bounded-json-body.ts)). 운영 오버레이는 frontend 포트를 열지 않으므로 Next 에 닿는 본문은 모두 edge 를 지난다. `/tmp` 에 든 임시 파일(받는 중인 일반 요청 본문과 프록시 응답 임시 파일)의 합계가 128MB 에 닿으면 자리를 얻지 못한 요청이 500 으로 끝난다.

### 스트리밍 경로 격리 실측

2026-12-19 외부 연결과 호스트 포트를 닫은 Docker 네트워크에서 합성 클라이언트 → 운영 템플릿의 edge → frontend(`ca4b0e60d`) → HTTP 수신기로 `POST /api/v1/files`를 보냈다. edge와 frontend의 CPU 한도는 각각 2개, 메모리 한도는 192·768MiB, 각 `/tmp`는 128MiB였다. 각 행마다 두 컨테이너를 새로 띄웠다. 요청 한 건은 9,600,000바이트 파일 5개로, 멀티파트 헤더 등을 합하면 48,000,579바이트다.

| 동시 요청 × 반복 | HTTP 200과 수신 길이 일치 | Next 프로세스 최고 RSS | edge 컨테이너 메모리 최고점 | frontend·edge `/tmp` 관측 최대 |
|---|---|---|---|---|
| 1 × 1 | 1/1 | 145.0MiB | 17.0MiB | 4·8KiB |
| 2 × 3 | 6/6 | 161.7MiB | 22.6MiB | 4·8KiB |
| 3 × 1 | 3/3 | 149.0MiB | 25.2MiB | 4·8KiB |

RSS는 `/proc/1/status`의 `VmHWM`, edge는 cgroup의 `memory.peak`다. 각 컨테이너에서 스왑 최고점과 OOM 종료 횟수는 0이었다. `/tmp`는 약 50ms 간격으로 표본을 수집해 더 짧은 사용은 놓칠 수 있다. 이 측정의 성공 기준은 수신기까지의 본문 전달이다.

### 실제 API와 첨부 저장소를 연결한 격리 실측

2026-12-19에 같은 크기의 요청을 `2f2d57a2d` 배포 이미지로 검증했다. 외부 연결과 호스트 포트가 없는 네트워크에서 합성 관리자가 edge와 frontend를 거쳐 로그인한 뒤 세션 쿠키와 CSRF 헤더로 `POST /api/v1/files`를 호출했다. API는 [격리 인가 전환 리허설](authorization-cutover-runbook.md#격리-검증과-새-프로젝트-초기화)의 `e2e` 설정을 사용했다. 저장소는 일회용 로컬 볼륨이고 DB는 PostgreSQL 17이다.

**사용자별 기본 한도 100MB에서는 한 사용자의 48MB 요청 세 건 중 한 건이 거절됐다.** 세 건을 동시에 보내 두 건은 HTTP 201, 한 건은 한도 초과로 HTTP 400을 받았다. DB에 두 그룹이 생성됐고 상세 10건의 합계와 저장 파일 10개의 크기가 일치했다(96,000,000바이트). 반복 저장은 별도 격리 환경에서만 사용자 한도를 600MB로 설정했다. 10건 모두 HTTP 201을 받았고 그룹 10개, 상세 50건, 합계 480,000,000바이트를 확인했다. 두 시험 모두 저장된 모든 파일의 SHA-256 값이 요청 원본과 일치했다.

| 사용자 한도 | 동시 요청 × 반복 | 저장 성공 | edge | frontend | API | DB | API `/tmp` |
|---|---|---|---:|---:|---:|---:|---:|
| 100MB | 3 × 1 | 2/3 | 25.6 | 177.7 | 859.3 | 247.7 | 137.4 |
| 600MB | 1 × 1 | 1/1 | 13.4 | 115.4 | 736.3 | 201.7 | 45.8 |
| 600MB | 2 × 3 | 6/6 | 21.6 | 113.7 | 1,028.2 | 204.4 | 91.6 |
| 600MB | 3 × 1 | 3/3 | 29.7 | 120.2 | 1,122.7 | 204.4 | 126.5 |

메모리 수치는 MiB 단위다. 컨테이너별 CPU 한도는 2개, 메모리 한도는 열 순서대로 192·768·1,536·1,024MiB였다. 컨테이너는 cgroup `memory.peak`, API의 `/tmp`는 256MiB tmpfs를 약 50ms 간격으로 관측한 최대 사용량이다. 행마다 edge와 frontend를 새로 생성했고 API와 DB는 같은 사용자 한도 구간에서 앞 행의 최고점이 이어진다.

컨테이너 계측에는 tmpfs와 페이지 캐시 사용량도 포함된다. frontend 수치는 앞 표의 Next 프로세스 RSS와 직접 비교할 수 없다. API 컨테이너 최고점은 상한보다 413.3MiB 낮았으며 이 차이로 JVM 힙의 여유를 판단할 수 없다. OOM 종료는 없었고 DB에서만 최대 6.3MiB의 스왑을 관측했다. DB가 메모리 상한에 도달한 기록은 없었다.

### 업로드 5종과 느린 내려받기의 동시 처리

2026-12-19에 위와 같은 이미지와 컨테이너별 상한으로 별도 격리 환경을 구성했다. 사용자 한도는 시험용 600MB였다. 먼저 `POST /api/v1/files`로 9,600,000바이트 파일 하나를 저장했다. 각 묶음에서 이 파일을 두 연결로 내려받고 각 클라이언트의 읽기 속도를 초당 600,000바이트로 제한했다. 두 연결 모두 첫 데이터를 받은 뒤 업로드를 시작했고, 두 연결 모두 묶음의 마지막 업로드 응답 뒤에 최종 데이터를 받았다.

| 순서 | 동시에 보낸 요청(각각 9.6MB 파일 5개) | HTTP 상태와 소요 시간 | 모든 업로드 요청이 겹친 시간 |
|---|---|---|---:|
| 1 | `POST /api/v1/admin/{system,content,operation}/files` 3건 | 순서대로 201(2,193ms), 201(2,426ms), 201(2,466ms) | 2,020ms |
| 2 | 게시글 등록 `POST /api/v1/boards/{bbsId}/posts/with-files`와 기존 글 수정 `PUT /api/v1/boards/{bbsId}/posts/{pstSn}/with-files` | 201(1,886ms), 200(1,894ms) | 1,803ms |

내려받기 4건은 각각 15,892~15,987ms 걸렸다. 내려받은 파일과 저장소 파일의 SHA-256을 각각 원본과 대조했고 모두 일치했다. 준비 파일을 포함해 DB에 6그룹·상세 26건·249,600,000바이트, 저장소에 26개 파일을 확인했다. 게시글은 등록·수정 뒤 상세와 첨부 목록도 확인했다.

두 묶음을 통틀어 컨테이너 메모리 최고점은 edge 52.8MiB, frontend 124.5MiB, API 970.9MiB, DB 197.0MiB였다. 약 50ms 간격으로 본 `/tmp` 최대 사용량은 edge 18.0MiB, frontend 4KiB, API 128.3MiB였다. 네 컨테이너 모두 스왑 최고점과 OOM 종료 횟수가 0이었다. 시험은 동시 업로드 최대 3건과 내려받기 2건까지다. 이 결과로 호스트에 메모리 경합이 있거나 동시 요청 수가 더 많을 때의 여유를 보장할 수 없다([GAP-FE-002](../../.agent/memory/known-gaps.md)).

### 이전 버퍼링 방식의 비교 기준

아래 표와 건당 사용량·상한 지침은 Next가 프록시를 지나는 요청 본문을 최대 52MB까지 메모리에 두고 edge가 업로드 본문을 `/tmp`에 다 받은 뒤 넘기던 때의 기록이다. 측정 경로와 지표가 달라 위 표와 직접 비교해 상한을 낮추지 않는다.

2026-12-05 실측(배포 이미지를 운영 오버레이의 격리 설정 그대로 띄움, CPU 2개, 스왑 있는 호스트, 파일당 상한이 기본 10MB 라 48MB 저장은 9.6MB 파일 5개, 단계마다 frontend 를 새로 시작, 값은 frontend 컨테이너 메모리 최고점). 첫 표는 `/tmp` 가 64MB(edge 상한은 열 순서대로 128MiB·64MiB)일 때 잰 값이고 `/tmp` 128MB 에서 다시 재지는 않았다:

| edge 를 거친 요청 | frontend 768MiB(기본값) | frontend 384MiB |
|---|---|---|
| 화면 저장 48MB 1건 | 저장, 293MiB | 저장, 290MiB |
| 화면 저장 48MB 를 쉬지 않고 5회 | 모두 저장, 445MiB | 모두 저장, 2회째부터 상한에 닿아 스왑 최대 41MiB |
| 화면 저장 9.6MB 6건 동시 | 모두 저장, 348MiB | 모두 저장, 341MiB |
| 로그인 전 48MB JSON 을 로그인 BFF 로 1건 | 413, 129MiB | 413, 129MiB, 쉬지 않고 8회는 176MiB |
| 로그인 전 10MB JSON 을 로그인 BFF 로 6건 동시 | 모두 413, 144MiB | 모두 413, 130MiB, 쉬지 않고 3회는 194MiB |
| 로그인 전 48MB 를 화면 경로(`/login`)로 1건 | 125MiB | 129MiB, 쉬지 않고 8회는 180MiB |

본문 합계가 64MB 를 넘는 겹친 저장은 `/tmp` 128MB 에서 쟀다(edge 상한은 기본값 열이 192MiB, 낮춘 두 열이 160MiB):

| edge 를 거친 겹친 저장 | frontend 768MiB(기본값) | frontend 512MiB | frontend 384MiB |
|---|---|---|---|
| 화면 저장 48MB 2건 동시 | 둘 다 저장, 450MiB | 둘 다 저장, 449MiB | 둘 다 저장, 상한에 닿아 스왑 67MiB |
| 같은 2건 동시를 쉬지 않고 3회 | 모두 저장, 598MiB | 모두 저장, 2회째부터 상한에 닿아 스왑 최대 116MiB | 모두 저장, 매회 상한에 닿아 스왑 최대 224MiB |
| 화면 저장 9.6MB 12건 동시 | 모두 저장, 532MiB | 모두 저장, 상한에 닿아 스왑 4MiB | 모두 저장, 상한에 닿아 스왑 133MiB |
| 화면 저장 48MB 3건 동시 | 한 번 쟀을 때 셋 다 500(edge), 저장 0건 | 재지 않음 | 재지 않음 |

edge 컨테이너는 받는 중인 본문 합계에 7~25MiB 를 더 쓴다 — 48MB 2건에서 108~113MiB, 9.6MB 12건에서 136~140MiB 가 최고였다.

frontend 는 시작 직후 약 74MiB, 화면을 몇 개 연 뒤 약 130MiB 를 쓴다. 48MB 저장 한 건이 약 160MiB, 9.6MB 저장 한 건이 약 35MiB 를 더 쓰고, 끝난 뒤에도 다음 가비지 수집까지 남는다. 로그인 전 대용량 요청이 frontend 에 남기는 것은 BFF 경로든 화면 경로든 Next 프록시가 메모리에 두는 본문 몫(48MB 한 건에 약 55MiB)이다 — 로그인 BFF 두 행은 본문 상한을 넣은 소스를 같은 Dockerfile 로 빌드한 이미지로 쟀다.

edge 를 거치지 않고 Next 에 직접 보내면(운영 형상에서는 닿지 않는 경로다) 처리 중인 50MB 본문 하나가 약 55MiB 를 차지해 384MiB 는 6건, 768MiB 는 12건에서 상한에 닿는다. 48MB 화면 저장은 384MiB 에서 동시 2건이 스왑 67MiB, 3건이 스왑 266MiB(건당 16초), 4건이 OOM 종료였고, 768MiB 에서는 4건이 상한에 닿아 스왑 18MiB(건당 17초), 6건이 스왑 453MiB 에 2건 저장 실패였다.

- edge `/tmp` 의 크기와 edge·frontend 메모리 상한은 함께 정한다. `/tmp` 를 키우면 edge 가 겹친 저장을 더 받아 넘기는 만큼 frontend 가 쓰는 메모리가 늘어난다. 요청 상한(`EDGE_CLIENT_MAX_BODY_SIZE`)을 올리는 배포는 `/tmp` 도 그 두 건 분량 이상으로 맞춘다.
- `EDGE_MEM_LIMIT` 는 `/tmp` 크기에 32MiB 이상을 더해 둔다(기본 192MiB) — [`deploy.sh`](../../scripts/deploy.sh) 는 최종 compose 구성의 상한이 그보다 작으면 컨테이너를 바꾸기 전에 멈춘다. `/tmp` 에 든 본문은 edge 의 메모리다 — 상한을 64MiB 로 둔 edge 는 48MB 2건이 겹칠 때 상한에 닿아 스왑 47MiB 를 썼고, 로그인 전 48MB 3건이 겹치자(스왑을 쓰지 못하면 2건에서) OOM 으로 종료돼 받던 연결이 모두 끊겼다. 160MiB 는 위 부하에서 상한에 닿지 않은 값이고, 64MiB 와 160MiB 사이 어디서부터 OOM 이 나는지는 재지 않았다.
- frontend 상한을 기본값보다 낮춘 배포는 겹친 저장에서 스왑에 기댄다 — 384MiB 는 48MB 저장이 이어지거나 2건이 겹칠 때마다, 512MiB 는 겹친 저장이 이어질 때 상한에 닿는다. 파일당 상한이나 한 번 저장 합계를 올리는 배포는 위 건당 사용량으로 다시 계산한다.
- **2026-12-06 구조 개선(추천안 B+, `GAP-FE-002` 완화)**: Next 전역 본문 버퍼링(`proxyClientMaxBodySize` 및 `serverActions.bodySizeLimit`)을 `'52mb'` 에서 `'2mb'` 로 축소하고, 멀티파트 업로드 6종(`/api/v1/files`, `/api/v1/admin/{system,content,operation}/files`, `/api/v1/boards/{bbsId}/posts[/pstSn]/with-files`)만 `src/proxy.ts` `matcher` 에서 분리해 App Router 스트리밍 Route Handler(`frontend/src/lib/bff/streaming-multipart-proxy.ts`)로 보낸다. Route Handler 는 본문 스트림 소비 전에 동일 출처(`Origin`/`Referer`)·`Sec-Fetch-Dest`·HttpOnly `accessToken`·이중 제출 CSRF(`XSRF-TOKEN`)·`multipart/form-data`·`Content-Length` 를 검사해 미인증 요청을 `0바이트` 소비 상태로 즉시 `401`/`403` 차단하고, 유효 요청만 `52 MiB` 청크 상한 스트림으로 백엔드에 파이프한다. 게시판 첨부 저장(`BoardRegistClient`)도 `saveBoardArticleWithFiles` 로 직행해 Server Action 메모리 복사를 없앴으며, `config/edge/default.conf.template` 은 일반 `location /` 상한을 `client_max_body_size 2m;` 로 낮추고 업로드 6종 `location` 에만 `${EDGE_CLIENT_MAX_BODY_SIZE}` 와 `proxy_request_buffering off;` 를 적용했다. 이후 문서함(`docbox`)의 `/api/v1/documents(?:/[^/]+/versions)?/with-file` 2종이 같은 무버퍼·스트리밍 경로에 더해져 현재 `config/edge/default.conf.template` 과 `src/proxy.ts` `matcher` 기준 업로드 경로는 총 **8종**이며, 2026-12-19 [혼합 시험](#업로드-5종과-느린-내려받기의-동시-처리)에서는 관리자 업로드 3종과 게시글 등록·수정 2종을 측정했다. `/api/v1/files`는 별도 저장만 측정했고 `docbox` 2종은 부하 실측 전이다.
- 이 개선의 단위·통합 동작(미인증 본문 `0바이트` 차단, CSRF 불일치 차단, 청크 초과 시 `413` 스트림 중단, 실제 HTTP 업스트림 스트리밍 전달, 계약 테스트)은 검증했다. [`/api/v1/files`의 격리 저장 실측](#실제-api와-첨부-저장소를-연결한-격리-실측)은 위에서 확인할 수 있다.
- 위 변경 전 구형상(`proxyClientMaxBodySize: '52mb'`, edge 기본 버퍼링)에서 쟀던 `/tmp` 128MB·frontend 메모리 기준 표는 위에 유지한다. 재지 않은 것: 스왑이 없는 호스트의 frontend(스왑 없이 잰 것은 edge 뿐이다), 호스트 전체 메모리가 모자라 다른 컨테이너와 다투는 서버, 한 파일이 10MB 를 넘는 배포, [혼합 시험](#업로드-5종과-느린-내려받기의-동시-처리)보다 동시 요청이 많거나 다른 종류의 요청이 섞인 운영 트래픽 — 받는 쪽이 느린 큰 내려받기는 응답 임시 파일로 `/tmp` 를 함께 써 겹친 저장이 쓸 자리를 줄인다([`GAP-FE-002`](../../.agent/memory/known-gaps.md)).
