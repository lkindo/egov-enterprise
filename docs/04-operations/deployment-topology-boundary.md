# 배포 토폴로지 및 다중 노드 경계 (Deployment Topology Boundary)

이 문서는 **eGov Enterprise 기본 단일 API 노드 전제**와 **다중 API 노드(수평 확장) 전환 시 공유 상태가 필요한 컴포넌트 경계**를 정리한다.

## 1. 기본 배포 전제 vs 다중 API 노드 전환 표

| 컴포넌트 | 현재 기본 구현 | 상태 성격 | 다중 API 노드(N대) 영향 | 전환·운영 방안 |
|---|---|---|---|---|
| **엣지 로그인 요청 제한** | Nginx `limit_req` ([ADR-0059](../02-architecture/decisions/ADR-0059-edge-login-rate-limit.md)) | 운영 오버레이 단일 edge 합산 | edge 1대 전제 하에 N대 API 앞단에서 합산 | 다중 edge 구성 시 앞단 LB/공유 rate limiter 필요 |
| **API 전역·거부 버킷** (`RateLimitFilter`) | Caffeine 인메모리 Token Bucket | 노드별 독립 메모리 | 한도가 `노드 수 × 설정치`로 배수 증가 | edge/LB 제한과 병행하거나 Redis/PG 공유 버킷 적용 |
| **메일·SMS 사용자 한도** (`MailUserRateLimiter` · `SmsUserRateLimiter`) | [`InMemoryUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/InMemoryUserRateLimitStore.java) | **`UserRateLimitStore` SPI** (기본 인메모리, PostgreSQL 공용 opt-in [`JdbcUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/JdbcUserRateLimitStore.java)) | `memory` 모드에서는 노드 수만큼 시간당 상한(30건) 배수 증가 | `USER_RATE_LIMIT_STORE=database` 설정 시 `V2_161` `tb_sys_rate_lmt` + 자문 잠금 기반 공유 집계로 전환 |
| **실시간 대시보드** (`RealTimeDashboardService`) | `todayPosts`: DB `COUNT` (30초 캐시)<br>`activeUsers` / `visitsPerMinute`: `AtomicInteger` + Simple Broker | 혼재 (게시글 DB vs 접속/브로커 메모리) | 노드별 접속 세션만 카운트, STOMP 브로드캐스트 미공유 | STOMP External Broker(RabbitMQ/Redis) 또는 공유 집계 소스로 확장 |
| **로컬 캐시** (미사용) | Spring `@Cacheable` 0건 (`CacheConfig` 제거됨) | 로컬 캐시 상태 없음 (`RateLimitFilter` 제외) | 캐시 노드 불일치 없음 | 공유 캐시 필요 시 `RedisCacheManager` 및 무효화 전파 설계 선행 |
| **배치·지속 작업 잠금** (`SchedulerLock`, `DurableJob`) | PostgreSQL DB 행 잠금/락 테이블 | **DB 공유 상태** | 다중 노드 안전(단일 실행 보장) | 추가 변경 불필요 |
| **이관 작업공간·CLI** (`migration-tool`) | 로컬 AES H2 scratch + 단일 실행 락 | 오프라인 단일 실행 도구 | API 수평 확장 대상 아님 | 정비창 오프라인 실행 유지 |

## 2. 발송 한도 SPI (`UserRateLimitStore`) 확장 지점

- 인터페이스: [`UserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/UserRateLimitStore.java) (`canConsume`, `tryReserve`, `Reservation`)
- 기본 빈: [`InMemoryUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/InMemoryUserRateLimitStore.java) (`@Component`, `USER_RATE_LIMIT_STORE=memory`)
- 다중 노드 공유 빈: [`JdbcUserRateLimitStore`](../../foundation/src/main/java/nuri/foundation/core/ratelimit/JdbcUserRateLimitStore.java) (`@Primary`, `@ConditionalOnProperty(name = "nuri.rate-limit.store", havingValue = "database")`) — `V2_161` `tb_sys_rate_lmt` 원장과 `VendorSqlDialect` 트랜잭션 자문 잠금으로 다중 API 노드 간 한도 예약을 직렬화·공유한다. (`USER_RATE_LIMIT_STORE=database` 전환 전 대상 DB에 `V2_161` 적용 필수)
- `MailUserRateLimiter`와 `SmsUserRateLimiter`는 `ObjectProvider<UserRateLimitStore>`로 저장소를 주입받으므로 설정 전환만으로 두 서비스의 한도 집계를 노드 간 공유 상태로 바꿀 수 있다([`GAP-MAIL-001`](../../.agent/memory/known-gaps.md)).

## 3. 한 설문의 동시 제출 상한

설문 제출은 설문 행을 먼저 잠가 한 설문의 제출을 하나씩 처리한다([`findByIdForSubmission`](../../business-app/src/main/java/nuri/business/domain/survey/SurveyInfoRepository.java)). 중복 응답과 편집 중 제출을 막는 경계라 DB 에 있고, API 노드를 늘려도 한 설문의 처리량은 늘지 않는다. 잠금을 기다리는 요청은 DB 연결을 쥔 채 기다리므로, 한 설문에 제출이 몰리면 연결 풀이 차서 다른 API 도 연결을 기다린다.

2026-12-03 격리 스택 실측(API 노드 1대, 연결 풀 20·대기 3초 기본값, 3문항 설문, 같은 순간 동시 제출, 두 번 반복):

| 같은 설문 동시 제출 | 결과 | 성공 요청 p95 |
|---|---|---|
| 50건 | 모두 성공 | 0.74초 |
| 200건 | 모두 성공 | 2.3~2.6초 |
| 500건 | 18~33% 가 503(연결 풀 대기 3초 초과). 실패한 제출은 저장되지 않는다 | 4.2~4.6초 |
| 200건을 설문 20개에 나눔 | 모두 성공 | 0.67~0.79초 |

한 설문의 처리량은 초당 약 70~100건이었다. 한 설문에 초당 100건이 넘는 동시 제출이 예상되거나 운영에서 연결 풀 대기 초과가 보이면, 잠금 전에 제출 동시성을 제한하거나 응답자 단위 유일 제약으로 바꾸는 설계를 따로 승인받는다([`GAP-SURVEY-001`](../../.agent/memory/known-gaps.md)).
