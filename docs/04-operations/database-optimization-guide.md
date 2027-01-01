# PostgreSQL 성능 진단·최적화 가이드

DB 성능 변경은 추정이나 일반 권장값이 아니라 **현재 workload, live schema, 실행계획**을 근거로 한다.
이 문서의 기본 경로는 read-only 진단이다. extension·index·schema·parameter 변경과 VACUUM 같은 쓰기 작업은
[AGENTS.md](../../AGENTS.md)의 승인 경계와
[DB 헌법](../../.agent/knowledge/db-standard-constitution/artifacts/constitution.md)을 먼저 따른다.

## 현재 프로젝트 설정

- 기본 데이터소스는 PostgreSQL이며 접속정보는 [`application.yml`](../../api-server/src/main/resources/application.yml)에 있다.
- DataSource 는 Spring Boot 자동 설정이 만든다. 접속 주소는 `spring.datasource.url`, pool 설정은
  `spring.datasource.hikari.*` 가 정본이며 평평한 `spring.datasource.connection-timeout` 같은 키는 조용히 무시된다.
- 현재 기본 pool은 maximum 20, minimum idle 2, connection timeout 3초다. 환경변수 override가 우선한다.
- Hibernate batch는 `spring.jpa.properties.hibernate.jdbc.batch_size=25`, insert/update 정렬 활성 상태다.
- 상세 SQL·binding·Hibernate 통계는
  [`application-dev-performance.yml`](../../api-server/src/main/resources/application-dev-performance.yml)을 명시한
  개발 진단에서만 켠다. 운영에 verbose SQL·binding logging을 상시 적용하지 않는다.

설정값은 바뀔 수 있으므로 문서 숫자보다 현재 YAML과 런타임 actuator·JMX를 우선한다.

## 1. 증상과 기준선 고정

진단 기록에는 다음을 함께 남긴다.

- 대상 endpoint·job·query와 재현 입력
- application·DB SHA/schema version, profile, 데이터량
- p50/p95/p99, 처리량, 오류율, pool active/pending
- query 호출 수·평균/총 시간·반환 행 수
- `EXPLAIN (ANALYZE, BUFFERS)` 실행 조건과 plan
- 같은 시간대 CPU, I/O, lock, JVM pause

임의의 “응답 1초”, “cache hit 95%”, “bloat 20%”를 보편 합격선으로 쓰지 않는다. 서비스 SLO와 이전
기준선을 먼저 정한다.

## 1.5 스키마 최신성 확인 (실측 전 필수)

실측으로 스키마를 판단하기 전에 **그 DB 가 저장소와 같은 스키마인지** 먼저 본다. 뒤처진 DB 로 실측하면
현재가 아닌 과거 스키마를 근거로 결정하게 되며, 이는 실측을 하지 않는 것보다 위험할 수 있다
(2026-08-26 실측: 한 환경이 88개 중 38개만 적용된 상태였고, 그 사이 추가된 인덱스가 없어
"인덱스가 없다"는 잘못된 결론으로 이어질 뻔했다).

```sql
-- 적용 수와 최대 버전을 저장소의 마이그레이션 파일 수·최신 버전과 대조한다.
SELECT count(*) FILTER (WHERE success) AS applied,
       count(*) FILTER (WHERE NOT success) AS failed,
       max(installed_on) AS last_applied
FROM flyway_schema_history;
```

저장소 쪽 기준값은 `api-server/src/main/resources/db/migration/` 의 파일 수와 최신 `V*` 번호다.

### 뒤처진 환경 현행화

Flyway 는 앱 기동 시 실행된다(별도 CLI 태스크 없음). 기본 프로필은 비밀 값을 요구하지 않으므로(서명은 저장소의 개발용 키쌍,
`bootRun` 은 127.0.0.1 바인딩) 데이터소스 3개만 덮어 기동하면 마이그레이션이 적용된다(`prod` 프로필은 메일·암호화 키·서명 키링까지 요구한다).

```bash
DB_URL=jdbc:postgresql://<host>:<port>/<db>?currentSchema=public&prepareThreshold=0 DB_USERNAME=<user> DB_PASSWORD=<pass> ./gradlew :api-server:bootRun
```

⚠ **데이터 정합성 가드에서 멈출 수 있다.** bigint identity 계열 마이그레이션은 부모 없는 자식 행이나
FK 자리의 빈 문자열이 있으면 키를 채울 수 없어 `RAISE EXCEPTION` 으로 중단한다 — 이는 결함이 아니라
**잘못된 데이터로 키를 채우는 것을 막는 정상 동작**이며, PostgreSQL 트랜잭션 DDL 이라 해당 마이그레이션은
통째로 롤백되고 실패 이력도 남지 않는다.

실제로 관측된 두 유형(2026-08-26):

| 지점 | 조건 | 성격 |
|---|---|---|
| `V2_49` 주소록 | `tb_adbk_info` 에 부모(`tb_adbk_manage`)가 없는 행 | `V2_12` 가 부모만 정리하고 자식을 남겨 생긴 고아 |
| `V2_71` 커뮤니티 | `tb_bbs_master.cmnty_id = ''` | 빈 문자열이 FK 로 오인됨(참조가 아니라 "없음") |

정리는 **데이터 변경이므로 사용자 승인이 필요하다**(AGENTS 안전 규칙). 승인 후에는 대상 건수를 먼저 세고,
삭제·정규화 뒤 같은 조건이 0건인지 확인하는 것을 한 트랜잭션으로 묶는다. 판단 근거를 남기려면 조치 전에
대상 행을 조회해 기록한다.

## 2. read-only 진단

저장소 스크립트:

```psql
\i config/db/performance-analysis.sql
```

이 스크립트의 실행 SELECT는 통계·lock·connection·크기 조회다. 뒤쪽 CREATE INDEX와 VACUUM은 주석 예시이며
승인 없는 실행 절차가 아니다. `pg_stat_statements`가 설치·preload되지 않은 환경에서는 관련 query가 실패할 수 있다.

주요 조회:

```sql
SELECT queryid, calls, total_exec_time, mean_exec_time, rows
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;

SELECT pid, usename, state, wait_event_type, wait_event,
       age(clock_timestamp(), xact_start) AS transaction_age,
       query
FROM pg_stat_activity
WHERE pid <> pg_backend_pid()
ORDER BY xact_start NULLS LAST;

SELECT schemaname, relname, seq_scan, idx_scan, n_live_tup, n_dead_tup
FROM pg_stat_user_tables
ORDER BY seq_scan DESC;
```

통계 reset 시각과 workload 기간을 확인하지 않은 `idx_scan=0`은 삭제 근거가 아니다. 작은 테이블의 seq scan도
정상일 수 있다.

## 3. 실행계획

먼저 쓰기를 실행하지 않는 `EXPLAIN`으로 plan을 확인한다.

```sql
EXPLAIN (VERBOSE, COSTS, SETTINGS)
SELECT ...;
```

`EXPLAIN ANALYZE`는 query를 **실제로 실행**한다. SELECT라도 부하가 클 수 있고 DML이면 데이터가 바뀐다.
승인된 복제·성능 환경에서 제한된 SELECT에만 사용한다.

```sql
EXPLAIN (ANALYZE, BUFFERS, WAL, SETTINGS)
SELECT ...;
```

확인할 항목:

- estimated row와 actual row 차이
- sequential/index/bitmap scan 선택과 filter 제거 행
- sort/hash spill, temp I/O
- nested loop 반복 수와 N+1 호출
- lock wait와 long transaction
- parameter 값에 따른 plan 차이

## 4. 최적화 선택

### query·fetch 구조

- ORM 호출 수를 먼저 센다. fetch join, projection, batch fetch는 반환 cardinality와 pagination 의미를 확인한 뒤 적용한다.
- 필요한 열·행만 조회하고 정렬·필터 술어를 index 후보와 함께 본다.
- 캐시는 stale 허용 범위와 invalidation 소비자를 먼저 정의한다. hit rate만 높이는 것이 목표가 아니다.

### index

index 변경 전 다음을 증명한다.

1. 실제 query predicate·join·order와 column 순서가 맞는다.
2. representative data에서 plan과 latency가 개선된다.
3. write amplification·storage·vacuum 비용이 허용된다.
4. 동등·prefix 중복 index가 없다.
5. Flyway migration, rollback, production lock 방식이 정의됐다.

`CREATE/DROP INDEX CONCURRENTLY`도 schema 변경이다. 문서 예시를 콘솔에 복사해 실행하지 않고 사용자 승인 뒤
migration으로 관리한다.

### pool·batch

- pool 크기는 `CPU * 2 + 1` 같은 공식으로 단정하지 않는다. DB `max_connections`, app instance 수, query latency,
  pending·timeout을 함께 측정한다.
- pool을 키우기 전에 slow query와 long transaction을 해결한다. 인스턴스 수 × pool max가 DB 예산을 넘지 않아야 한다.
- batch size 변경은 SQL round trip 개선과 메모리·lock duration·generated key 동작을 함께 검증한다.

### VACUUM·통계

autovacuum 지연, dead tuple, transaction age를 확인한 뒤 원인을 판정한다. 수동 `VACUUM ANALYZE`나 DB parameter
변경은 운영 창구와 승인 아래 수행한다. 장기 transaction이 vacuum을 막는다면 vacuum 반복보다 transaction 원인을
먼저 해결한다.

## 5. 변경 검증

### DB 오류 응답과 timeout

[전역 예외 처리기](../../foundation/src/main/java/nuri/foundation/core/exception/GlobalExceptionHandler.java)는
Spring이 변환한 DB 예외를 다음처럼 구분한다. SQL과 실패한 입력값을 응답에 넣지 않는다.

| 원인 | HTTP / 코드 | 처리 의미 |
|---|---|---|
| 길이·숫자 범위·날짜·형식 오류 (`22001`, `22003`, `22007`, `22008`, `22P02`) | 400 / `C001` | 입력값 확인 |
| CHECK·NOT NULL (`23514`, `23502`) | 400 / `C001` | 허용 값·필수 값 확인 |
| UNIQUE·FK 등 무결성 제약 충돌 | 409 / `C008` | 현재 데이터와의 충돌 확인 |
| Spring의 비관적 잠금/트랜잭션 충돌, 미분류 예외의 `55P03`·`40001`·`40P01` | 409 / `C013` | 최신 상태를 확인한 뒤 재시도 여부 판단 |
| Spring의 쿼리 시간초과·연결 불가 | 503 / `S002`, `Retry-After: 5` | 일시적 처리 불가 |
| 0으로 나누기·시퀀스 고갈 등 다른 data/internal 오류 | 500 / `C004` | 서버 결함 조사 |

SQLState `22` 전체를 사용자 입력 오류로 바꾸지 않는다. 분류의 의미는
[PostgreSQL 오류 코드](https://www.postgresql.org/docs/17/errcodes-appendix.html)를 대조하며,
[실제 DB 계약 테스트](../../api-server/src/test/java/nuri/api/schema/DatabaseExceptionTranslationIntegrationTest.java)가
PostgreSQL → `JdbcTemplate` → HTTP 응답과 잠금·시간초과 후 연결 회복을 확인한다.
`Retry-After`는 쓰기 요청의 무조건 재전송을 허용하지 않는다. 쓰기 재시도는 트랜잭션 결과와 멱등성을 먼저 확인한다.

timeout을 정하기 전 `pg_settings`의 `setting`, `reset_val`, `source`와 해당 role/database 설정을 함께 읽는다.
[db-bridge](../../.agent/scripts/db-bridge.js)는 진단용 트랜잭션에 `statement_timeout`과 `lock_timeout`을
각각 3초로 설정하므로, 그 세션의 `setting`을 애플리케이션 설정으로 오인하지 않는다.
애플리케이션 접속의 유효 설정은 별도로 확인하며 migration·배치의 상한은 운영 승인 후 적용한다.

문장 시간 상한은 애플리케이션이 건다. `DB_QUERY_TIMEOUT_MS`(기본 30000)가 JPA 질의(JPQL·Criteria·`createNativeQuery(sql)`)와
자동 구성 `JdbcTemplate` 에 기본값으로 실리고, 넘기면 드라이버가 문장을 취소해 위 표의 503 으로 끝난다. DB 의
`statement_timeout` 이나 역할 설정으로 걸지 않는 것은 같은 접속을 쓰는 Flyway 마이그레이션까지 끊지 않기 위해서다.

- 적용 순서: 이 기본값 → `@Transactional(timeout)` 안에서는 트랜잭션의 남은 시간이 기본값을 대신한다(JPA 질의·`JdbcTemplate` 모두.
  첨부 정합성 점검은 60초라 기본값보다 길다) → 질의 힌트를 따로 둔 질의는 그 힌트가 마지막에 적용된다(영속 작업의 리스 갱신·큐
  집계, 문자 수신 확인 조회 2~3초). 트랜잭션 기한이 이미 지났으면 문장을 준비할 때 실패하고, 남은 시간이 0.5초 아래일 때 만든 JPA
  질의는 0초로 반올림돼 상한 없이 돈다.
- 대상이 아닌 문장: `em.find` 와 flush 가 내는 문장, 결과 매핑 이름을 함께 주는 `createNativeQuery(sql, 이름)`, 직접 만든
  `JdbcTemplate`(스케줄러 잠금·기동 때 인가 스키마 확인·첨부 참조 점검).
- 저장소(Repository) 밖에서 `EntityManager`·`JPAQueryFactory` 로 직접 만든 질의(커뮤니티 목록)도 같은 상한에서 취소되지만, Spring 의
  예외 변환을 거치지 않아 응답은 503 이 아니라 500 이다.
- 요청 밖에서 도는 스케줄러·보존 배치의 JPA 질의에도 같은 상한이 걸린다. 지금의 보존 배치는 묶음(100~1000건)마다 트랜잭션을 끊어
  문장이 짧다. 문장 하나가 오래 도는 배치를 새로 만들면 그 질의에 힌트를 따로 둔다.
- 값은 1000 의 배수로 쓴다. 드라이버에는 초 단위로 실리는데 JPA 는 반올림하고 `JdbcTemplate` 은 버려, 배수가 아니면 두 경로의 상한이
  달라진다. 잠금 대기 상한(5초)보다 짧게 두면 `@Lock` 경합이 409 가 아니라 503 으로 끝날 수 있다.
- `0` 은 이 기본값만 끈다. 트랜잭션 기한과 질의 힌트는 그대로 적용된다.
- 이 상한은 느린 질의가 요청 스레드와 연결을 끝까지 쥐는 것을 막을 뿐, 느린 질의를 고치지 않는다. 503 이 반복되면 실행 계획을 본다.

PostgreSQL 연결 풀에는 멈춘 연결을 놓아주는 소켓 읽기 제한(`socketTimeout`)도 걸린다. `DB_URL` 과 풀 속성에 없으면
[VendorSqlConfig](../../foundation/src/main/java/nuri/foundation/core/persistence/VendorSqlConfig.java)가 60초와 문장 시간 상한보다 15초
긴 값 가운데 큰 쪽을 채운다. 관리형 DB 는 `DB_URL` 에 1~600초를 적어야 배포된다.

- 기동 때 Flyway 가 쓰는 연결에서는 이 제한을 푼다([FlywayConnectionConfig](../../api-server/src/main/java/nuri/api/config/FlywayConnectionConfig.java)).
  마이그레이션 문장의 상한은 그 파일이 `statement_timeout` 으로 정하고, 정하지 않은 파일은 상한이 없다.
- 마이그레이션이 바뀐 배포에서 `deploy.sh` 는 API 시작 유예를 35분으로 늘린다. 그보다 길어져 api 상태 점검이 `unhealthy` 가 되면
  `deploy.sh` 는 실패로 끝난다. API 컨테이너는 남아서 마이그레이션을 계속하고, 끝나면 `healthy` 로 바뀐다. 그동안 컨테이너를 다시
  만들지 말고 `flyway_schema_history` 에 적용이 끝난 것을 확인한 뒤 배포를 다시 실행한다. 자동 배포가 되돌리는 조건은
  [지속 배포 4절](continuous-deploy.md#4-되돌리기)에 있다.
- 기동이 멈췄는데 `pg_stat_activity` 에 마이그레이션 문장이 없으면 DB 와의 연결이 응답 없이 끊긴 것이다. 그때는 API 컨테이너를 다시 시작한다.

### 변경 전후 비교

1. 같은 데이터 snapshot과 workload로 변경 전·후를 여러 회차 비교한다.
2. latency뿐 아니라 error, CPU/I/O, lock, pool pending, write throughput을 함께 본다.
3. schema 변경은 live `information_schema`와 Flyway history, application mapping을 대조한다.
4. backend 영향 테스트와 `./gradlew compileJava compileTestJava`를 실행한다.
5. 실제 부하가 필요하면 [k6 가이드](load-test-guide.md)를 따르고, 미실행이면 그렇게 보고한다.
6. 개선이 noise보다 작거나 다른 SLO를 악화시키면 원복한다.

관련: [성능 최적화 가이드](performance-optimization-guide.md),
[DB 표준화 매뉴얼](../03-guides/db-standardization-manual.md).
