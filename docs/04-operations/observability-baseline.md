# 관측성 기본값 — 메트릭·JSON 로그·경보 예시

이 템플릿이 운영 관측을 위해 **이미 갖춘 것**과 **인수처가 정해야 하는 것**을 구분한다. 수집·보존 스택(PD-OPS-001)과
경보를 받을 주소는 저장소가 정하지 않는다 — 관측 스택은 메일 수신처(`ALERT_SMTP_SMARTHOST`·`ALERT_EMAIL_FROM`·`ALERT_EMAIL_TO`)가 없으면 기동하지 않는다. 여기 적힌 수치는 모두 시작점이며 운영 트래픽으로 다시 정한다 — 그 운영 증거는 [기관 채택 통제 `operational-assurance`](../03-guides/governance-review-lifecycle.md#3-온라인-제품의-기관-도입)가 요구한다.

## 1. 템플릿이 기본 제공하는 것

| 축 | 제공 형태 | 정본 |
|---|---|---|
| 메트릭 노출 | api 서비스 관리 포트(9090)의 `/actuator/prometheus`. 컨테이너 네트워크 안에서만 연다(호스트 공개 금지) | [application-prod.yml](../../api-server/src/main/resources/application-prod.yml), [docker-compose.prod.yml](../../docker-compose.prod.yml) |
| 요청 제한(429) 카운터 | `security_ratelimit_rejected_total{bucket="login"\|"denied"\|"all"\|"login-hash"}` | [RateLimitFilter](../../business-core/src/main/java/nuri/business/security/filter/RateLimitFilter.java), `login-hash` 는 [EgovAuthenticationProvider](../../business-core/src/main/java/nuri/business/security/iam/EgovAuthenticationProvider.java)(로그인 해시 동시 실행 상한) |
| 매뉴얼 AI 채팅 한도 거절 카운터 | `nuri.help.chat.rate_limit.rejected`(Prometheus 노출명 `nuri_help_chat_rate_limit_rejected_total`) — 기본 경보 규칙·Grafana 대시보드 미연결 | [HelpChatRateLimiter](../../business-app/src/main/java/nuri/business/service/help/chat/HelpChatRateLimiter.java) |
| 로그인 실패 | 표준 요청 메트릭 `http_server_requests_seconds_count{uri="/api/v1/auth/login",status="401"}` | [로그인 통합 테스트](../../api-server/src/test/java/nuri/auth/AuthenticationControllerIntegrationTest.java) |
| HTTP 5xx·지연·HikariCP | 표준 `http_server_requests_seconds_{count,sum,bucket}` (유한 SLO 버킷 9개) 와 `hikaricp_connections_{timeout_total,pending,active,max}{pool="egov-hikaricp"}` | [application.yml](../../api-server/src/main/resources/application.yml), [GoldenSignalMetricsTest](../../api-server/src/test/java/nuri/api/config/GoldenSignalMetricsTest.java) |
| 콘솔·파일 로그 PII 마스킹 | 기본은 텍스트(`!json-logs`), `json-logs` 로 ECS·Logstash·GELF JSON 전환. 두 경로 모두 출력 직전 하이픈 주민번호·월·일·성별 자리 패턴에 맞는 독립된 무하이픈 주민번호 13자리·`01x` 휴대전화·하이픈 유선/`070` 전화번호·이메일·Bearer/JWT 마스킹 적용(공백/국제 전화·비문자열 `KeyValuePair` 제외) | [logback-spring.xml](../../api-server/src/main/resources/logback-spring.xml), [PiiMaskUtil](../../foundation/src/main/java/nuri/foundation/core/util/PiiMaskUtil.java) |
| 사용자 활동 집계 | 적재 시 사용자가 없어 건너뛴 집계 키는 `audit.useractivity.user.missing`, 실제 저장 예외는 `audit.useractivity.persist.failure`로 구분한다. 두 카운터는 버퍼에서 꺼낸 키 수를 센다. | [UserActivityLogAggregator](../../business-core/src/main/java/nuri/business/service/log/UserActivityLogAggregator.java) |
| 첨부 점검 상태 | `nuri_attachment_integrity_enabled`·`nuri_attachment_integrity_healthy_age_seconds`·`nuri_attachment_integrity_last_run_unhealthy`·`nuri_attachment_integrity_observation_healthy` — 점검 비활성화 상태에도 등록. 다중 인스턴스는 공유 진단 디렉터리로 `health.json` 을 동기화하며 `EgovAttachmentIntegrityNoHealthyRun` 경보는 `enabled == 1` · `observation_healthy == 1` 인스턴스에 대해 `min by (application)` 으로 판정 | [AttachmentIntegrityMetrics](../../business-core/src/main/java/nuri/business/service/file/AttachmentIntegrityMetrics.java), [상태 저장소](../../business-core/src/main/java/nuri/business/service/file/AttachmentIntegrityReportStore.java) |
| 내구 작업 상태 | `nuri_durable_work_jobs{status=...}`·`nuri_durable_work_oldest_due_age_seconds{status=...}`·`nuri_durable_work_enabled`·`nuri_durable_work_observation_healthy`·`nuri_durable_work_observation_age_seconds` — 커밋된 작업을 읽기 전용으로 집계 | [DurableWorkMetrics](../../business-core/src/main/java/nuri/business/service/system/job/DurableWorkMetrics.java), [DurableJobRepository](../../business-core/src/main/java/nuri/business/domain/system/job/DurableJobRepository.java), [후속 작업 재처리](durable-work-recovery.md) |
| 내구 작업 실패 카운터 | `nuri_durable_work_failed_total{type=...}` — 실행기가 재시도 예산 소진(일반 실패·만료 임대 회수 포함)에 따른 FAILED 전이를 기록한 보조 신호. 재기동 전 누적 실패와 실행기 비활성 상태의 실패는 상태 gauge로 확인 | [DurableWorkDispatcher](../../business-core/src/main/java/nuri/business/service/system/job/DurableWorkDispatcher.java) |
| OTLP 메트릭 push | 기본 꺼짐. `OTLP_METRICS_EXPORT_ENABLED=true` 와 `OTLP_METRICS_URL` 로 켠다(Boot 4 자체 기본값은 켜짐이라 설정으로 끈다) | [application.yml](../../api-server/src/main/resources/application.yml), [OtlpMetricsExportOptInTest](../../api-server/src/test/java/nuri/api/config/OtlpMetricsExportOptInTest.java) |
| 경보 규칙 예시 | 429 지속·로그인 실패·첨부 점검 4건·내구 작업 3건 + 수집 대상 다운·부재 2건 + 진입점 프로브(`edge`·`frontend`) 2건 + 디스크 여유 공간 1건 + API 5xx·지연·Hikari 풀 타임아웃/대기 4건 + 비동기 실행기(감사·알림 거부, 처리하지 못한 예외) 3건(`critical` 6건·`warning` 15건), 총 21건 | [prometheus-alert-rules.yml](../../config/observability/prometheus-alert-rules.yml) |
| Alertmanager 기본 템플릿 | 메일 수신처(`email-default`) + `critical`→증상 `warning`(풀 대기·지연) 및 풀 고갈→5xx 억제 규칙, 웹훅 주석 예시(`127.0.0.1:9093`, `obs-net` 전용). 기동할 때 `ALERT_SMTP_SMARTHOST`·`ALERT_EMAIL_FROM`·`ALERT_EMAIL_TO` 로 자리 표시(`*.invalid`)를 바꾼 사본을 읽으며, 셋 중 하나라도 비면 compose 단계에서 멈춘다. SMTP 인증은 `ALERT_SMTP_AUTH_USERNAME`·`ALERT_SMTP_AUTH_PASSWORD_FILE` 을 둘 다 지정할 때만 켠다 | [alertmanager.yml](../../config/observability/alertmanager.yml), [docker-compose.observability.yml](../../docker-compose.observability.yml) |
| Grafana 기본 대시보드 | Golden Signals 대시보드 JSON 1종(API up·5xx 비율/RPS·p95 지연·HikariCP 활성/대기/타임아웃·429/로그인 401·`tb_sys_job` 상태/적체/실패·edge/frontend 프로브·디스크 여유 비율) 자동 프로비저닝 | [egov-golden-signals.json](../../config/observability/grafana/dashboards/egov-golden-signals.json), [dashboards.yml](../../config/observability/grafana/provisioning/dashboards/dashboards.yml) |

⚠ 요청 제한 필터는 HTTP 관측 필터보다 먼저 응답을 끝낸다. 그래서 **429 는 `http_server_requests` 에 나타나지 않는다.**
429 추세는 반드시 전용 카운터로 본다.

### 다중 노드 접속 수와 발송 한도 확인

Golden Signals의 `Connected Sessions and Dispatch Quota Storage` 패널은 `egov-api` 수집 대상만 집계한다. 대상 하나라도 수집에 실패하면 두 시계열을 모두 비운다. 수집은 성공했지만 특정 지표를 내보내지 않는 서버가 있으면 해당 시계열만 비운다. 빈 구간을 접속 0건이나 한도 공유 성공으로 해석하지 않는다.

수집 대상에서 빠진 서버는 패널이 감지할 수 없다. `up{job="egov-api"}`의 `instance` 목록이 실제 배포 대상과 일치하고 각 서버가 한 번씩 포함되는지 확인한다. 여러 환경을 함께 수집할 때는 두 지표와 `up`을 같은 환경으로 제한한다.

- `nuri_dashboard_sessions`는 애플리케이션별로 인증된 소켓 연결 수를 합산한다. 한 사람이 여러 탭을 열면 여러 연결로 센다. 화면의 실시간 값은 접속한 서버 범위로 유지한다.
- `nuri_dispatch_quota_jdbc`의 애플리케이션별 최솟값이 0이면 내장 JDBC 저장소를 쓰지 않는 노드가 있다. 1이면 해당 애플리케이션의 모든 수집 대상이 내장 JDBC를 쓴다. 메일·문자·매뉴얼 AI 채팅 한도를 공유하려면 [배포 조건](deployment-topology-boundary.md)에 따라 모든 노드에 `USER_RATE_LIMIT_STORE=database`를 적용하고 같은 PostgreSQL 원장을 가리키는지 별도로 확인한다. 이 값으로 API 전역 요청 한도의 공유 여부를 판단할 수 없다.

2026-12-31에 [패널의 두 쿼리](../../config/observability/grafana/dashboards/egov-golden-signals.json)를 `promtool test rules`로 검증했다. 합성 노드 둘의 접속 수 2·3건은 5건, 두 노드가 모두 0건일 때는 0건으로 표시됐다. 한 노드만 메모리 저장소이면 JDBC 최솟값은 0이었다. 한 노드의 수집 실패 시 두 결과가 모두 사라졌고, 수집에 성공한 노드에서 지표 하나만 누락하면 해당 결과만 사라졌다. 실제 배포 대상 목록과 DB 연결은 위 절차로 따로 대조한다.

## 2. JSON 로그 켜기

수집기(Filebeat·Fluent Bit·Loki 등)를 붙일 때 API 의 프로파일에 `json-logs` 를 더한다. 서버 overlay 에 둔다.

```yaml
# 서버 overlay(DEPLOY_COMPOSE_OVERLAY) — services.api.environment
SPRING_PROFILES_ACTIVE: prod,json-logs
```

- 형식은 ECS(Elastic Common Schema)이며 MDC 의 `traceId`·`spanId` 가 함께 실린다. `logging.structured.format.console`
  에 `logstash`·`gelf` 를 주면 그 형식을 쓴다.
- `prod` 를 빼지 않는다. `ConfigSafetyLinterTest` 가 운영 오버레이에 `prod` 가 있는지 검사한다.
- 서버에 있는 `docker-compose.prod.yml` 을 제자리에서 고치지 않는다. [지속 배포](continuous-deploy.md)를 쓰는 서버는 수신기가 배포마다 체크아웃을
  그 릴리스 커밋으로 되돌려 고친 줄이 사라지고, 그 전까지는 [정기 백업](backup-and-restore-runbook.md)이 두 compose 파일 중 하나라도 커밋과 다르면 멈춘다.
  저장소의 `docker-compose.prod.yml` 에 커밋해 릴리스하는 길도 없다 — 릴리스 스모크가 API 프로파일을 `prod` 하나로만 받는다.
  overlay 는 `deploy.sh`·배포 수신기·정기 백업이 같은 변수(`DEPLOY_COMPOSE_OVERLAY`)로 겹친다 — 배포와 백업의 환경 파일 양쪽에 같은 경로를 준다
  (백업 쪽을 빼면 overlay 가 바꾼 형상을 보지 못한 채 백업한다).
- 프로파일 이름을 잘못 적으면 **텍스트 로그로 남는다**. 로그가 사라지는 실패는 나지 않는다. 켠 뒤 `docker logs` 첫 줄이 `{` 로 시작하는지 확인한다.
- 환경변수 값으로 형식을 고르게 하지 않은 이유는 [logback-spring.xml](../../api-server/src/main/resources/logback-spring.xml) 머리주석에 있다.
  logback 은 값으로 appender 를 고를 수 없어, 오타가 나면 로그를 통째로 잃는 설계가 된다.

## 3. 경보 규칙 적재

1. Prometheus 가 `obs-net` 안에서 api 서비스 관리 포트(9090)의 `/actuator/prometheus` 를 스크레이프하도록 설정한다.
   기본 운영 오버레이(`docker-compose.prod.yml`)는 관리 포트를 컨테이너 안 루프백(`MANAGEMENT_ADDRESS=127.0.0.1`)에만 열고,
   관측 오버레이(`docker-compose.observability.yml`)는 `obs-net`(`172.29.0.0/24`)의 `api` 고정 주소(`OBSERVABILITY_API_IP`, 기본 `172.29.0.10`)에만 `MANAGEMENT_ADDRESS`를 바인딩한다.
   `0.0.0.0` 으로 열지 않으므로 `egov-net`(`frontend`·`edge`·`db`)의 다른 컨테이너는 무인증 `/actuator/prometheus` 에 닿을 수 없으며, `api` 헬스체크도 같은 `obs-net` 주소를 사용한다.
2. `rule_files` 에 [prometheus-alert-rules.yml](../../config/observability/prometheus-alert-rules.yml) 을 넣는다.
3. 적재 전에 고정 digest의 Prometheus 2.55.1 `promtool`과 Alertmanager v0.28.1 `amtool`로 규칙 문법·합성 시계열·Alertmanager 설정을 확인한다.

```bash
npm run verify:alerts
```

[실행기](../../scripts/run-prometheus-alert-tests.mjs)는 로컬 Docker daemon에서
`prom/prometheus@sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3`와
`prom/alertmanager@sha256:27c475db5fb156cab31d5c18a4251ac7ed567746a2483ff264516437a39b15ba`를 사용한다.
규칙 디렉터리를 읽기 전용으로 연결하고 네트워크 없이 `promtool check rules`, `promtool test rules`,
`amtool check-config`를 차례로 실행한다. [합성 시계열](../../config/observability/prometheus-alert-rules.test.yml)은
26개 테스트 그룹으로 임계값·지속 시간 전후의 침묵과 발화, 상태 해제, 복제본 집계, 첫 사건 때 생기는 카운터와 재기동 직후 같은 값으로 다시 생기는 카운터를 검사한다.

2026-12-28 로컬 검증에서 경보 규칙 21개와 위 테스트 그룹이 모두 통과했다. Alertmanager 기본 템플릿
([alertmanager.yml](../../config/observability/alertmanager.yml))은 `critical` 이 울리는 동안 같은 application 의 증상 경고(`EgovDbConnectionPoolPendingHigh`·`EgovApiLatencyHigh`)만 억제하고, `EgovDbConnectionPoolTimeout`→`EgovApiServerErrorRateHigh` 억제를 포함하며 경보를 메일로 보낸다. 원인이 따로인 `warning`(요청 제한·로그인 실패·첨부 무결성·내구 작업·비동기 실행기)은 장애 중에도 억제하지 않는다 — 모든 `warning` 을 억제하면 5xx 장애 동안 로그인 실패 급증 같은 보안 신호가 조용해진다.
관측 오버레이를 켤 때 메일 값 셋을 함께 준다 — 기동 명령은 아래 [선택형 관측 스택 오버레이](#선택형-관측-스택-오버레이)에 있다.
Alertmanager 는 주소 형식을 첫 발송 때에야 보므로 기동 스크립트가 미리 본다: 값에는 영문·숫자와 `@ . _ + : , -` 만 쓰고,
보내는 주소는 하나, 받는 주소는 쉼표로 이은 메일 주소, SMTP 서버는 `host:port` 다. 587·25 는 STARTTLS 로, 465 는 처음부터 TLS 로 붙는다.

SMTP 인증은 별도 overlay 로 비밀 파일을 읽기 전용 마운트(`uid 65534` 읽기 가능)한 뒤 `ALERT_SMTP_AUTH_USERNAME` 과 `ALERT_SMTP_AUTH_PASSWORD_FILE`(컨테이너 안 절대 경로)을 둘 다 줄 때만 기동 스크립트가 `/tmp/alertmanager.yml` 에 주입한다(한쪽만 주거나 파일·문자 검사가 실패하면 기동을 멈추며, `Alertmanager` 가 멈추면 `depends_on` 으로 Prometheus 도 함께 멈춘다).

```yaml
# 서버 overlay 예시 — alertmanager SMTP 인증
services:
  alertmanager:
    volumes:
      - /etc/egov-service/alertmanager-smtp-password:/run/secrets/alertmanager_smtp_password:ro
```

`OBSERVABILITY_SUBNET` 을 바꿀 때는 `OBSERVABILITY_API_IP`(기본 `172.29.0.10`)와 `OBSERVABILITY_BLACKBOX_IP`(기본 `172.29.0.11`)도 같은 서브넷 안의 `ip_range` 밖 주소로 함께 맞춘다. TLS 없는 내부 중계·웹훅 전환은 템플릿 머리주석을 따라 기관이 고친다
(웹훅만 쓰면 오버레이의 메일 필수값·기동 스크립트와, 두 라우트가 메일 수신처를 가리키는지 보는 [경보 계약](../../scripts/observability-alert-rules-contract.mjs)의 수신처 증거도 웹훅 `url_file` 기준으로 함께 고친다). 템플릿이나 메일 값을 바꾸면 `/-/reload` 가 아니라 컨테이너를
다시 만든다(`... up -d --force-recreate alertmanager`) — 기동 때 만든 사본을 읽기 때문이다. 실제 전달은 시험 경보 한 건으로
확인한다(`amtool alert add` 또는 임계값을 잠시 낮춘 규칙).

| 경보 | 조건(시작점) | 먼저 볼 것 |
|---|---|---|
| `EgovRateLimitRejectionsSustained` | bucket별 분당 429가 30건을 넘는 상태가 10분 지속 (`warning`) | api 로그의 `[RATE-LIMIT]` 줄(ip·uri). 한도를 방금 낮췄다면 한도 부족을 먼저 의심한다. `bucket=login-hash` 는 ip·uri 가 없다 — 같은 시각의 로그인 요청량·CPU 와 `nuri.security.login.max-concurrent-hashes` 를 본다 |
| `EgovLoginFailureSpike` | 분당 로그인 401이 20건을 넘는 상태가 5분 지속 (`warning`) | 같은 시각의 `bucket=login` 429 여부, 특정 계정 집중 여부 |
| `EgovAttachmentIntegrityNoHealthyRun` | 마지막 PASS 또는 최초 활성화 후 26시간 초과 상태가 5분 지속 (`warning`) | `health.json`의 최초 활성화·PASS 시각과 `latest.json`의 결과. 활성화 후 한 번도 실행되지 않은 상태도 포함한다 |
| `EgovAttachmentIntegrityDisabled` | `nuri_attachment_integrity_enabled=0`인 상태가 5분 지속 (`warning`) | `ATTACHMENT_INTEGRITY_ENABLED` 설정과 기관의 점검 정책 |
| `EgovAttachmentIntegrityUnhealthy` | 최근 실행이 DRIFT·INCOMPLETE·FAILED·REPORT_FAILED인 상태가 5분 지속 (`warning`) | `latest.json`의 결과와 저장소 상태. PASS 시각을 미완료 실행 시각으로 덮지 않는다 |
| `EgovAttachmentIntegrityObservationFailed` | 활성 점검의 상태 복원·재저장 또는 결과 기록 실패가 5분 지속 (`warning`) | 진단 디렉터리 권한·링크·디스크와 `health.json`의 형식·크기. 비활성화는 별도 경보가 본다 |
| `EgovDurableWorkFailed` | 커밋된 FAILED 작업이 1건 이상인 상태가 5분 지속 (`warning`) | `DWORK_READ`로 실패 작업을 조회하고 원인을 고친 뒤 `DWORK_RETRY`로 재처리한다 |
| `EgovDurableWorkDueBacklog` | PENDING·RETRY의 예정 시각 또는 RUNNING의 임대 만료 시각이 15분 이상 지난 상태가 5분 지속 (`warning`) | 실행기·전달 채널과 시도 예산. 미래 예약·재시도 대기·유효 임대는 제외한다 |
| `EgovDurableWorkObservationFailed` | 집계 실패 또는 마지막 정상 집계 후 90초 초과 상태가 5분 지속 (`warning`) | DB 연결·읽기 권한·집계 제한 시간과 갱신 실행 경로. 이전 정상 집계 값은 유지한다 |
| `EgovApiTargetDown` | 수집 대상(`up{job="egov-api"}`)의 스크레이프 실패가 2분 지속 (`critical`) | api 프로세스·컨테이너 상태와 관리 포트(`MANAGEMENT_PORT`·`MANAGEMENT_ADDRESS`) 도달 여부. 이 상태에서는 아래 경보가 발화하지 않는다 |
| `EgovApiTargetAbsent` | `job="egov-api"` 수집 대상이 하나도 없는 상태가 5분 지속 (`critical`) | 스크레이프 설정의 `job_name` 과 대상 목록 |
| `EgovEdgeTargetDown` | `blackbox-exporter` 의 `http://edge:8080/__edge/health` 프로브 또는 스크레이프 실패가 2분 지속 (`critical`) | `edge` 컨테이너 상태와 `obs-net`(`172.29.0.11:9115`) 프로브 경로 |
| `EgovFrontendTargetDown` | `blackbox-exporter` 의 `http://frontend:3000/login` 프로브 또는 스크레이프 실패가 2분 지속 (`critical`) | `frontend` 컨테이너 상태와 프로브 응답 상태 |
| `EgovDiskSpaceLow` | `disk_free_bytes / disk_total_bytes` 최소 비율이 15% 미만으로 10분 지속 (`warning`) | API 작업 경로(`.`)가 속한 볼륨 사용량과 보존 정리 스케줄러 상태(별도 첨부 볼륨은 `management.metrics.system.diskspace.paths` 추가 필요) |
| `EgovApiServerErrorRateHigh` | HTTP 5xx(`outcome="SERVER_ERROR"`) 비율 5% 초과 AND 분당 5건 이상이 5분 지속 (`critical`) | api 오류 로그·DB 연결·최근 배포 및 503 풀 고갈 경보 동반 여부 |
| `EgovDbConnectionPoolTimeout` | HikariCP 풀(`egov-hikaricp`) 획득 시간 초과가 5분 평균 분당 1건 이상 3분 지속 (`critical`) | 장기 트랜잭션·잠금 경합·`DB_POOL_MAX_SIZE` 와 외부 I/O의 DB 연결 점유 |
| `EgovDbConnectionPoolPendingHigh` | 단일 복제본 최대 HikariCP 대기 스레드가 5개 이상 5분 지속 (`warning`) | 슬로우 쿼리·배경 실행자와 요청 풀 경합. `503` 타임아웃 전 조기 경보 |
| `EgovApiLatencyHigh` | 전체 HTTP 요청 p95 응답 시간이 1.5초 초과(분당 10건 이상) 5분 지속 (`warning`) | 느린 엔드포인트·장시간 내보내기(`XlsxExport`/스트리밍 응답)·DB 대기·외부 발송/SMTP 지연 |
| `EgovAuditLogTasksRejected` | 감사 실행기가 큐 포화로 감사 기록을 버림(10분 안 1건 이상, 1분 지속) (`warning`) | api 로그의 `[AUDIT]` 줄 시각의 요청 급증·DB 지연. 버린 기록은 되살리지 못한다 |
| `EgovNotificationTasksRejected` | 알림 실행기가 큐 포화로 작업을 수락하지 못함(10분 안 1건 이상, 1분 지속) (`warning`) | api 로그의 `[NOTIFICATION]` 줄 시각의 알림 발행량. 이 실행기에 작업을 넘기는 코드가 있을 때만 값이 생긴다 |
| `EgovAsyncUncaughtExceptions` | 반환값 없는 `@Async` 작업이 처리하지 못한 예외로 끝남(10분 안 1건 이상, 1분 지속, `class`·`method` 별) (`warning`) | api 로그의 `[ASYNC-UNCAUGHT]` 줄의 예외와 대상 작업 |

API 가용성 경보 운영 메모:
- 프로세스가 죽으면 그 인스턴스의 앱 메트릭이 수집되지 않아 다른 경보의 식은 빈 결과가 되거나(인스턴스가 하나일 때) 남은 인스턴스의 값만으로 계산되고, 어느 쪽도 죽은 인스턴스를 알리지 않는다. 그때 남는 신호는 Prometheus 가 스크레이프마다 남기는 `up` 뿐이라 `EgovApiTargetDown`·`EgovApiTargetAbsent` 가 그것을 본다. 두 경보의 `job="egov-api"` 는 [prometheus.yml](../../config/observability/prometheus.yml) 의 `job_name` 과 같아야 한다 — 기관 Prometheus 가 다른 job 이름으로 스크레이프하면 규칙의 값을 그 이름으로 바꾼다(바꾸지 않으면 `EgovApiTargetAbsent` 가 계속 발화해 불일치를 알린다).
- DB 풀이 고갈되면 HTTP 요청이 `503` 으로 실패해 `EgovDbConnectionPoolTimeout` 과 `EgovApiServerErrorRateHigh` 가 함께 발화할 수 있으므로, Alertmanager 도입 시 억제(inhibition) 규칙을 함께 둔다. 새 `warning` 을 더할 때 장애의 증상이면 기본 템플릿의 `critical` 억제 대상(`alertname =~`)에 넣고, 원인이 따로면 넣지 않는다.
- 비동기 실행기 경보 3건의 카운터는 프로세스마다 첫 사건 때 생겨 첫 값이 `increase()` 에 잡히지 않으므로, 10분 안에 새로 나타난 시계열(`unless … offset 10m`)도 함께 본다. 앱이 다시 뜬 직후의 첫 사건은 새 카운터가 재기동 전과 같은 값이면 두 쪽 모두 못 보므로, 뜬 지 10분이 안 된 프로세스(같은 `instance` 의 `process_start_time_seconds`)의 양수 카운터도 본다. 수집이 1분 넘게 끊기거나, 이 메트릭만 잠시 빠지거나, 수집 대상 라벨(`instance`·`job`)이 바뀌거나, 이력 없는 Prometheus 가 이미 양수인 카운터를 처음 수집하면 그 전 사건으로 10분 뒤 한 번 울릴 수 있다 — 그 프로세스가 실제로 버리거나 실패한 적이 있을 때만이다.
- `EgovDbConnectionPoolPendingHigh` 는 복제본 간 중복 합산을 피하기 위해 `max by (application, pool)` 로 집계하므로, 발화 시 인스턴스별 `hikaricp_connections_pending` 을 조회해 포화 복제본을 특정한다.
- `EgovApiLatencyHigh` 는 `application.yml` 에 선언한 유한 SLO 버킷(`50ms`~`10s`, 기본 지수 버킷·클라이언트 percentile 비활성) 위에서 `histogram_quantile(0.95, ...)` 로 측정하므로 카디널리티를 고정한 채 꼬리 지연을 잡는다. 대용량 Excel 내보내기 등 정상 장기 요청 비중에 따라 기관 환경에서 임계값·제외 URI 를 조정한다.

### 선택형 관측 스택 오버레이

기본 [docker-compose.prod.yml](../../docker-compose.prod.yml) 은 `MANAGEMENT_ADDRESS=127.0.0.1` 격리를 유지한다. Prometheus 와 Grafana 를 함께 띄울 때만 [docker-compose.observability.yml](../../docker-compose.observability.yml) 을 마지막 `-f` 로 겹친다.

```bash
ALERT_SMTP_SMARTHOST=smtp.example.go.kr:587 \
ALERT_EMAIL_FROM=alertmanager@example.go.kr \
ALERT_EMAIL_TO=ops@example.go.kr,oncall@example.go.kr \
GRAFANA_ADMIN_USER=admin GRAFANA_ADMIN_PASSWORD='<강한_비밀번호>' \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.observability.yml up -d
```

- `api` 관리 포트(`MANAGEMENT_PORT`, 기본 `9090`)는 `obs-net`(`172.29.0.0/24`) 전용 고정 주소(`OBSERVABILITY_API_IP`, 기본 `172.29.0.10`)에만 바인딩해 Prometheus·Grafana 내부 스크레이프용으로만 연다. `0.0.0.0` 바인딩을 쓰지 않으므로 `egov-net` 의 `frontend`·`edge`·`db` 컨테이너에서 무인증 `9090` 으로 접근할 수 없고 호스트에도 노출하지 않는다. `api` 헬스체크도 같은 고정 주소(`http://${OBSERVABILITY_API_IP:-172.29.0.10}:${MANAGEMENT_PORT:-9090}/actuator/health`)를 사용한다.
- Prometheus(`127.0.0.1:9091`), Alertmanager(`127.0.0.1:9093`, v0.28.1, `obs-net` 전용), Grafana(`127.0.0.1:3002`, v12.1.2, 가입·익명 접근 비활성) 모두 기본 루프백 바인딩과 `read_only`·`cap_drop: ALL`·`no-new-privileges` 하드닝을 적용한다. Prometheus 는 [prometheus.yml](../../config/observability/prometheus.yml) 을 `MANAGEMENT_PORT` 와 동기화하고 `alertmanager:9093` 으로 경보를 전송하며, Grafana 는 데이터소스([datasources/prometheus.yml](../../config/observability/grafana/provisioning/datasources/prometheus.yml), `uid: prometheus`)와 Golden Signals 대시보드([dashboards.yml](../../config/observability/grafana/provisioning/dashboards/dashboards.yml), [egov-golden-signals.json](../../config/observability/grafana/dashboards/egov-golden-signals.json))를 자동 프로비저닝한다.

첨부 상태 파일은 진단 디렉터리의 고정 이름 `health.json`(`schemaVersion: 1`, 4필드)에 집계 값만 저장한다. 최초 활성화 시각·마지막 PASS
시각·최근 실행 실패 여부는 재기동 후에도 유지되므로, 미실행 유예가 다시 시작되거나 DRIFT가 PASS로 바뀌지 않는다.
`last-complete.json`은 완주한 DRIFT도 담으므로 마지막 정상 PASS의 근거로 쓰지 않는다. 상태 파일은 4 KiB 상한,
링크를 따르지 않는 읽기, 원자 교체를 사용한다. 비활성화 상태에서는 네 상태 gauge를 0으로 노출하고 파일을
읽거나 쓰지 않는다. 잘못된 상태 파일과 기동·발행 시 쓰기 검증 실패는 정상 관측으로 처리하지 않는다.

내구 작업 집계는 기본 30초마다 수행하고, 스크레이프는 DB를 조회하지 않는다. 상태 라벨은
`PENDING`·`RUNNING`·`RETRY`·`SUCCEEDED`·`FAILED` 다섯 개로 한정하며 작업 ID·업무 유형·본문을 넣지 않는다.
실행기가 꺼져 있어도 상태 집계는 계속되므로 오래된 FAILED와 만료 임대가 남는다. 이미 시도 예산을 소진한
RUNNING이 만료 임대 회수로 FAILED로 전환될 때도 전이 카운터와 상태 gauge에 함께 반영된다. DB 조회 실패 시 이전 값과
마지막 정상 집계 시각을 보존하고 관측 실패를 함께 노출한다. 공유 DB의 복제본 값은 `max by (application)` 또는
`max by (application, status)`로 집계하여 중복 합산하지 않는다.

## 4. 드리프트 방지

Prometheus 경보는 메트릭 이름이나 라벨이 틀려도 오류를 내지 않고 조용해질 뿐이다. 다음 검증이 이 결속을 지킨다.

- [observability-alert-rules 계약](../../scripts/observability-alert-rules-contract.test.mjs)은 경보·Grafana 대시보드 패널이 참조하는 메트릭·라벨·라벨 값을
  원천 코드와 테스트에 대조하고, Alertmanager 설정·하드닝 오버레이·`amtool`/`promtool` 실행 결속까지 검증한다(수집 대상 경보의 `job` 값은 스크레이프 설정의 `job_name` 에 대조한다). `npm run test:operational-contracts` 로 실행되며 CI 는 required `secret-scan` 이 돌린다.
- `RateLimitFilterTest` 는 Prometheus 레지스트리의 실제 scrape 출력으로 카운터 이름을 고정한다.
- `AuthenticationControllerIntegrationTest` 는 실패한 로그인 요청이 `uri`·`status` 태그로 기록되는지 확인한다.
- [GoldenSignalMetricsTest](../../api-server/src/test/java/nuri/api/config/GoldenSignalMetricsTest.java) 는 실제 `ServerHttpObservationFilter` 의 `outcome="SERVER_ERROR"`·`http_server_requests_seconds_{sum,bucket}`(유한 SLO 버킷 9개와 `+Inf`) 및 `DataSourcePoolMetricsAutoConfiguration` 의 `hikaricp_connections_{timeout_total,pending}` (`pool="egov-hikaricp"`) scrape 출력을 고정한다.
- [AttachmentIntegritySchedulerTest](../../business-core/src/test/java/nuri/business/service/file/AttachmentIntegritySchedulerTest.java)는 실제 Prometheus 노출 이름과 비활성화·미실행·초기 실패·PASS 후 DRIFT 재기동·상태 파일 오류를 확인한다.
- [DurableWorkIntegrationTest](../../api-server/src/test/java/nuri/api/schema/DurableWorkIntegrationTest.java)는 격리 PostgreSQL의 누적 FAILED·재기동·미래 예약과 만료 임대·소진된 시도 예산·DB 조회 실패 및 스크레이프의 조회 부재를 확인한다.
- `LogbackConsoleFormatTest` 는 텍스트·ECS·형식 재정의 경로의 encoder, JSON 구조, `traceId`/`spanId` 보존 및 PII·토큰 마스킹 출력을 고정한다.

required CI의 [`secret-scan`](../../.github/workflows/ci.yml)은 Node 운영 계약과 `npm run verify:alerts`를 모두
호출하도록 연결되어 있다. 경보 계약은 메트릭·라벨·실제 scrape 근거 삭제와 복제본 `max`의 `sum` 치환뿐 아니라,
고정 이미지 digest·`test rules` 호출·package 명령·required CI 실행 단계가 빠져도 red가 되는지 검사한다.
2026-10-01 로컬 Node 계약 6개, 첨부 스케줄러 테스트 8개, 격리 PostgreSQL 내구 작업 테스트 13개도 통과했다.
실제 `promtool`에서도 FAILED 임계값을 의도적으로 999로 바꾸면 발화 기대가 실패했고, 원복 후 9개 규칙·12개 그룹이
다시 통과했다. 이 로컬 결과는 required CI 실행 결과나 운영 수집·전달 성공의 증거를 대신하지 않는다.

새 메트릭으로 경보를 만들려면 계약의 `METRIC_BINDINGS` 에 원천과, 노출 이름·태그를 실제로 확인한 테스트를 함께 등록한다.

## 5. 제공하지 않는 것

- 로그 수집·보존 스택과 보존 기간: [PD-OPS-001](pending-decisions.md), [로그 보존 정책](log-retention-policy.md)
- 외부 경보 수신 채널 자격·라우팅 확정(webhook/Slack/PagerDuty), 기관별 업무 대시보드, 온콜 책임
- API 밖 구성 요소 중 내부 진입점(`edge`·`frontend`) 프로브와 API 볼륨 디스크 여유 비율은 관측 오버레이의 `blackbox-exporter`(`obs-net` `172.29.0.11:9115` 전용 바인딩) 및 Boot `DiskSpaceMetricsBinder` 로 포함한다. 외부 DNS·인증서·DB 서버 자체 메트릭과 호스트 수준 exporter(CPU·메모리·다중 마운트)는 도입 기관이 더한다
- 운영 규모에서 정한 임계값: [기관 채택 통제 `operational-assurance`](../03-guides/governance-review-lifecycle.md#3-온라인-제품의-기관-도입)
