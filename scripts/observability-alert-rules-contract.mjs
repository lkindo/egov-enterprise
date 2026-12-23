#!/usr/bin/env node
/**
 * 경보 규칙 ↔ 메트릭 원천 결속 계약.
 *
 * [왜 필요한가] Prometheus 경보는 메트릭 이름·라벨이 틀려도 오류를 내지 않는다. 쿼리가 빈 결과를 돌려줄 뿐이라
 *   경보는 **영원히 조용하고**, 그 조용함은 "문제가 없다" 와 구분되지 않는다. 이 저장소는 같은 형태를 이미 겪었다 —
 *   Boot 2 키 이름으로 적힌 prometheus 설정이 아무것도 설정하지 않은 채 설정처럼 보였다(application.yml [W1-12]).
 *
 * [무엇을 보나] config/observability/prometheus-alert-rules.yml 의 각 경보가
 *   1. 형식을 갖추고(expr·for·severity·summary),
 *   2. 참조하는 메트릭이 모두 METRIC_BINDINGS 에 있으며,
 *   3. 그 메트릭의 원천 코드와 **실제 노출 이름·태그를 확인한 테스트**가 주석이 아닌 코드로 존재하고,
 *   4. 쓰는 라벨이 그 메트릭의 라벨이며, 라벨 값 매처(`uri="..."` 등)도 테스트가 확인한 값인지.
 *
 * [한계] PromQL 문법 전체를 해석하지 않는다. 메트릭은 `이름{` 또는 `이름[` 형태로만 인식하고, 라벨은
 *   `by (...)`·`without (...)` 과 `{...}` 매처만 본다. 문법 검사는 `promtool check rules` 로 한다
 *   (docs/04-operations/observability-baseline.md).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PATHS = Object.freeze({
  rules: 'config/observability/prometheus-alert-rules.yml',
  scrapeConfig: 'config/observability/prometheus.yml',
  blackboxConfig: 'config/observability/blackbox.yml',
  alertmanager: 'config/observability/alertmanager.yml',
  observabilityCompose: 'docker-compose.observability.yml',
  grafanaDatasource: 'config/observability/grafana/provisioning/datasources/prometheus.yml',
  grafanaDashboardProvider: 'config/observability/grafana/provisioning/dashboards/dashboards.yml',
  goldenSignalsDashboard: 'config/observability/grafana/dashboards/egov-golden-signals.json',
  applicationYml: 'api-server/src/main/resources/application.yml',
  sessionMetrics: 'business-app/src/main/java/nuri/business/service/dashboard/RealTimeDashboardService.java',
  sessionMetricsTest: 'business-app/src/test/java/nuri/business/service/dashboard/RealTimeDashboardServiceTest.java',
  quotaMetrics: 'foundation/src/main/java/nuri/foundation/core/ratelimit/DispatchQuotaMetrics.java',
  quotaMetricsTest: 'foundation/src/test/java/nuri/foundation/core/ratelimit/JdbcUserRateLimitStoreTest.java',
  rateLimitFilter: 'business-core/src/main/java/nuri/business/security/filter/RateLimitFilter.java',
  rateLimitTest: 'business-core/src/test/java/nuri/business/security/filter/RateLimitFilterTest.java',
  loginIntegrationTest: 'api-server/src/test/java/nuri/auth/AuthenticationControllerIntegrationTest.java',
  attachmentScheduler: 'business-core/src/main/java/nuri/business/service/file/AttachmentIntegrityScheduler.java',
  attachmentMetrics: 'business-core/src/main/java/nuri/business/service/file/AttachmentIntegrityMetrics.java',
  attachmentSchedulerTest: 'business-core/src/test/java/nuri/business/service/file/AttachmentIntegritySchedulerTest.java',
  durableDispatcher: 'business-core/src/main/java/nuri/business/service/system/job/DurableWorkDispatcher.java',
  durableDispatcherTest: 'business-core/src/test/java/nuri/business/service/system/job/DurableWorkDispatcherTest.java',
  durableMetrics: 'business-core/src/main/java/nuri/business/service/system/job/DurableWorkMetrics.java',
  durableWorkTest: 'api-server/src/test/java/nuri/api/schema/DurableWorkIntegrationTest.java',
  goldenSignalMetricsTest: 'api-server/src/test/java/nuri/api/config/GoldenSignalMetricsTest.java',
  asyncConfig: 'foundation/src/main/java/nuri/foundation/core/config/AsyncConfig.java',
  promtoolFixtures: 'config/observability/prometheus-alert-rules.test.yml',
  promtoolRunner: 'scripts/run-prometheus-alert-tests.mjs',
  packageJson: 'package.json',
  requiredCi: '.github/workflows/ci.yml',
});

/** 템플릿이 약속한 경보. 빠지면 red 다(ADR 없이 예시가 사라지는 것을 막는다). */
export const REQUIRED_ALERTS = Object.freeze(['EgovRateLimitRejectionsSustained', 'EgovLoginFailureSpike',
  'EgovAttachmentIntegrityNoHealthyRun', 'EgovAttachmentIntegrityDisabled', 'EgovAttachmentIntegrityUnhealthy',
  'EgovAttachmentIntegrityObservationFailed', 'EgovDurableWorkFailed', 'EgovDurableWorkDueBacklog',
  'EgovDurableWorkObservationFailed', 'EgovApiServerErrorRateHigh', 'EgovDbConnectionPoolTimeout',
  'EgovDbConnectionPoolPendingHigh', 'EgovApiLatencyHigh', 'EgovApiTargetDown', 'EgovApiTargetAbsent',
  'EgovEdgeTargetDown', 'EgovFrontendTargetDown', 'EgovDiskSpaceLow',
  'EgovAuditLogTasksRejected', 'EgovNotificationTasksRejected', 'EgovAsyncUncaughtExceptions']);

const APPLICATION_TAG_EVIDENCE = [PATHS.applicationYml, 'application: ${spring.application.name'];
// job 이름은 값 전체가 같아야 한다 — 앞부분만 같은 이름(egov-api-prod)이면 규칙의 job="egov-api" 가 대상을 잃는다.
const scrapeJobEvidence = (name) => [PATHS.scrapeConfig, new RegExp(`^\\s*-?\\s*job_name\\s*:\\s*["']?${name}["']?(?:\\s+#.*)?\\s*$`, 'm')];
const SCRAPE_JOB_EVIDENCE = scrapeJobEvidence('egov-api');
const EDGE_PROBE_JOB_EVIDENCE = scrapeJobEvidence('egov-edge-probe');
const FRONTEND_PROBE_JOB_EVIDENCE = scrapeJobEvidence('egov-frontend-probe');
const BLACKBOX_IMAGE = 'prom/blackbox-exporter@sha256:92e05d5fe0df01d3980518dc42f07b778a8997048b57392ebc7f7391ebd7bb06';
const applicationGauge = (...evidence) => ({
  labels: ['application'], evidence: [APPLICATION_TAG_EVIDENCE, ...evidence], labelValues: {},
});
const hikariBinding = (metric) => ({
  labels: ['application', 'pool'],
  evidence: [APPLICATION_TAG_EVIDENCE, [PATHS.applicationYml, 'pool-name: egov-hikaricp'], [PATHS.goldenSignalMetricsTest, metric]],
  labelValues: { pool: { 'egov-hikaricp': [PATHS.goldenSignalMetricsTest, 'pool=\\"egov-hikaricp\\"'] } },
});
const executorRejectionBinding = (constant, name, metric) => ({
  labels: ['application'],
  evidence: [APPLICATION_TAG_EVIDENCE, [PATHS.asyncConfig, `${constant} = "${name}"`],
    [PATHS.asyncConfig, `registry.counter(${constant}).increment()`],
    [PATHS.goldenSignalMetricsTest, `${metric}{application=\\"egov-enterprise\\"} 1.0`]],
  labelValues: {},
});

/**
 * 경보가 참조할 수 있는 메트릭. 새 메트릭을 경보에 쓰려면 원천과 **노출 이름·태그를 실제로 확인한 테스트**를 함께 적는다.
 * evidence 는 [파일, 코드 조각 또는 정규식] 이며 주석을 제거한 원문에 있어야 한다.
 */
export const METRIC_BINDINGS = Object.freeze({
  // up 은 앱이 내보내지 않고 Prometheus 가 스크레이프 대상마다 남긴다 — 원천은 스크레이프 설정의 job 이름이다.
  up: {
    labels: ['job', 'instance'],
    evidence: [SCRAPE_JOB_EVIDENCE],
    labelValues: { job: {
      'egov-api': SCRAPE_JOB_EVIDENCE,
      'egov-edge-probe': EDGE_PROBE_JOB_EVIDENCE,
      'egov-frontend-probe': FRONTEND_PROBE_JOB_EVIDENCE,
    } },
  },
  probe_success: {
    labels: ['job', 'instance'],
    evidence: [
      [PATHS.blackboxConfig, 'http_2xx:'],
      [PATHS.observabilityCompose, BLACKBOX_IMAGE],
      EDGE_PROBE_JOB_EVIDENCE,
      FRONTEND_PROBE_JOB_EVIDENCE,
    ],
    labelValues: { job: {
      'egov-edge-probe': EDGE_PROBE_JOB_EVIDENCE,
      'egov-frontend-probe': FRONTEND_PROBE_JOB_EVIDENCE,
    } },
  },
  disk_free_bytes: {
    labels: ['application', 'path'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.goldenSignalMetricsTest, 'SystemMetricsAutoConfiguration.class'],
      [PATHS.goldenSignalMetricsTest, 'disk_free_bytes{application=\\"egov-enterprise\\",path='],
    ],
    labelValues: {},
  },
  disk_total_bytes: {
    labels: ['application', 'path'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.goldenSignalMetricsTest, 'SystemMetricsAutoConfiguration.class'],
      [PATHS.goldenSignalMetricsTest, 'disk_total_bytes{application=\\"egov-enterprise\\",path='],
    ],
    labelValues: {},
  },
  security_ratelimit_rejected_total: {
    labels: ['application', 'bucket'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.rateLimitFilter, 'REJECTION_METRIC = "security.ratelimit.rejected"'],
      [PATHS.rateLimitFilter, 'REJECTION_BUCKET_TAG = "bucket"'],
      [PATHS.rateLimitTest, 'security_ratelimit_rejected_total{bucket=\\"login\\"} 1.0'],
    ],
    labelValues: {},
  },
  nuri_dashboard_sessions: applicationGauge(
    [PATHS.sessionMetrics, 'Gauge.builder("nuri.dashboard.sessions", activeSessions'],
    [PATHS.sessionMetricsTest, 'nuri_dashboard_sessions 2.0'],
  ),
  nuri_dispatch_quota_jdbc: applicationGauge(
    [PATHS.quotaMetrics, 'Gauge.builder("nuri.dispatch.quota.jdbc", store'],
    [PATHS.quotaMetricsTest, 'nuri_dispatch_quota_jdbc 1.0'],
    [PATHS.quotaMetricsTest, 'nuri_dispatch_quota_jdbc 0.0'],
  ),
  nuri_attachment_integrity_enabled: applicationGauge(
    [PATHS.attachmentMetrics, 'ENABLED = "nuri.attachment.integrity.enabled"'],
    [PATHS.attachmentMetrics, 'Gauge.builder(ENABLED, this'],
    [PATHS.attachmentSchedulerTest, 'nuri_attachment_integrity_enabled 1.0'],
    [PATHS.attachmentSchedulerTest, 'nuri_attachment_integrity_enabled 0.0'],
  ),
  nuri_attachment_integrity_healthy_age_seconds: applicationGauge(
    [PATHS.attachmentMetrics, 'HEALTHY_AGE = "nuri.attachment.integrity.healthy.age.seconds"'],
    [PATHS.attachmentMetrics, 'Gauge.builder(HEALTHY_AGE, this'],
    [PATHS.attachmentSchedulerTest, 'nuri_attachment_integrity_healthy_age_seconds 0.0'],
  ),
  nuri_attachment_integrity_last_run_unhealthy: applicationGauge(
    [PATHS.attachmentMetrics, 'LAST_RUN_UNHEALTHY = "nuri.attachment.integrity.last.run.unhealthy"'],
    [PATHS.attachmentMetrics, 'Gauge.builder(LAST_RUN_UNHEALTHY, this'],
    [PATHS.attachmentSchedulerTest, 'nuri_attachment_integrity_last_run_unhealthy 0.0'],
  ),
  nuri_attachment_integrity_observation_healthy: applicationGauge(
    [PATHS.attachmentMetrics, 'OBSERVATION_HEALTHY = "nuri.attachment.integrity.observation.healthy"'],
    [PATHS.attachmentMetrics, 'Gauge.builder(OBSERVATION_HEALTHY, this'],
    [PATHS.attachmentSchedulerTest, 'nuri_attachment_integrity_observation_healthy 1.0'],
  ),
  nuri_durable_work_jobs: {
    labels: ['application', 'status'],
    evidence: [APPLICATION_TAG_EVIDENCE,
      [PATHS.durableMetrics, 'JOBS = "nuri.durable.work.jobs"'],
      [PATHS.durableMetrics, 'STATUS_TAG = "status"'],
      [PATHS.durableMetrics, 'Gauge.builder(JOBS, this'],
      [PATHS.durableMetrics, 'List.of("PENDING", "RUNNING", "RETRY", "SUCCEEDED", "FAILED")'],
      [PATHS.durableWorkTest, 'nuri_durable_work_jobs{status=\\"FAILED\\"}']],
    labelValues: { status: Object.fromEntries(['PENDING', 'RUNNING', 'RETRY', 'SUCCEEDED', 'FAILED']
      .map(status => [status, [PATHS.durableWorkTest, `nuri_durable_work_jobs{status=\\"${status}\\"}`]])) },
  },
  nuri_durable_work_oldest_due_age_seconds: {
    labels: ['application', 'status'],
    evidence: [APPLICATION_TAG_EVIDENCE,
      [PATHS.durableMetrics, 'OLDEST_DUE_AGE = "nuri.durable.work.oldest.due.age.seconds"'],
      [PATHS.durableMetrics, 'Gauge.builder(OLDEST_DUE_AGE, this']],
    labelValues: { status: Object.fromEntries(['PENDING', 'RETRY', 'RUNNING']
      .map(status => [status, [PATHS.durableWorkTest, `nuri_durable_work_oldest_due_age_seconds{status=\\"${status}\\"}`]])) },
  },
  nuri_durable_work_observation_healthy: applicationGauge(
    [PATHS.durableMetrics, 'OBSERVATION_HEALTHY = "nuri.durable.work.observation.healthy"'],
    [PATHS.durableMetrics, 'Gauge.builder(OBSERVATION_HEALTHY, this'],
    [PATHS.durableWorkTest, 'nuri_durable_work_observation_healthy 1.0'],
    [PATHS.durableWorkTest, 'nuri_durable_work_observation_healthy 0.0'],
  ),
  nuri_durable_work_observation_age_seconds: applicationGauge(
    [PATHS.durableMetrics, 'OBSERVATION_AGE = "nuri.durable.work.observation.age.seconds"'],
    [PATHS.durableMetrics, 'Gauge.builder(OBSERVATION_AGE, this'],
    [PATHS.durableWorkTest, 'nuri_durable_work_observation_age_seconds 300.0'],
  ),
  http_server_requests_seconds_count: {
    labels: ['application', 'uri', 'status', 'method', 'outcome', 'exception', 'error'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.loginIntegrationTest, 'meterRegistry.find("http.server.requests")'],
      [PATHS.goldenSignalMetricsTest, 'http_server_requests_seconds_count'],
    ],
    labelValues: {
      uri: { '/api/v1/auth/login': [PATHS.loginIntegrationTest, '.tag("uri", "/api/v1/auth/login")'] },
      status: { 401: [PATHS.loginIntegrationTest, 'loginRequests("401")'] },
      outcome: { SERVER_ERROR: [PATHS.goldenSignalMetricsTest, 'outcome=\\"SERVER_ERROR\\"'] },
    },
  },
  http_server_requests_seconds_sum: {
    labels: ['application', 'uri', 'status', 'method', 'outcome', 'exception', 'error'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.goldenSignalMetricsTest, 'http_server_requests_seconds_sum'],
    ],
    labelValues: {},
  },
  http_server_requests_seconds_bucket: {
    labels: ['application', 'uri', 'status', 'method', 'outcome', 'exception', 'error', 'le'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.applicationYml, 'http.server.requests: 50ms, 100ms, 250ms, 500ms, 1s, 1500ms, 2500ms, 5s, 10s'],
      [PATHS.goldenSignalMetricsTest, 'http_server_requests_seconds_bucket'],
    ],
    labelValues: {},
  },
  hikaricp_connections_timeout_total: hikariBinding('hikaricp_connections_timeout_total'),
  hikaricp_connections_pending: hikariBinding('hikaricp_connections_pending'),
  hikaricp_connections_active: hikariBinding('hikaricp_connections_active'),
  hikaricp_connections_max: hikariBinding('hikaricp_connections_max'),
  audit_log_executor_rejected_total: executorRejectionBinding('AUDIT_REJECTED_METRIC',
    'audit.log.executor.rejected', 'audit_log_executor_rejected_total'),
  notification_dispatch_executor_rejected_total: executorRejectionBinding('NOTIFICATION_REJECTED_METRIC',
    'notification.dispatch.executor.rejected', 'notification_dispatch_executor_rejected_total'),
  async_uncaught_exceptions_total: {
    labels: ['application', 'class', 'method'],
    evidence: [APPLICATION_TAG_EVIDENCE,
      [PATHS.asyncConfig, 'ASYNC_UNCAUGHT_METRIC = "async.uncaught.exceptions"'],
      [PATHS.asyncConfig, '"class", method.getDeclaringClass().getSimpleName()'],
      [PATHS.asyncConfig, '"method", method.getName()).increment()'],
      [PATHS.goldenSignalMetricsTest,
        'async_uncaught_exceptions_total{application=\\"egov-enterprise\\",class=\\"AsyncProbe\\",method=\\"run\\"} 1.0']],
    labelValues: {},
  },
  // 비동기 카운터 경보가 재기동 직후의 첫 사건을 가리는 데 쓴다. Boot 시스템 메트릭(UptimeMetrics)이 낸다.
  process_start_time_seconds: {
    labels: ['application'],
    evidence: [APPLICATION_TAG_EVIDENCE,
      [PATHS.goldenSignalMetricsTest, 'SystemMetricsAutoConfiguration.class'],
      [PATHS.goldenSignalMetricsTest, 'process_start_time_seconds{application=\\"egov-enterprise\\"}']],
    labelValues: {},
  },
  nuri_durable_work_failed_total: {
    labels: ['application', 'type'],
    evidence: [
      APPLICATION_TAG_EVIDENCE,
      [PATHS.durableDispatcher, 'FAILED_METRIC = "nuri.durable.work.failed"'],
      [PATHS.durableDispatcher, 'TYPE_TAG = "type"'],
      [PATHS.durableDispatcherTest, 'nuri_durable_work_failed_total{type=\\"TEST\\"} 1.0'],
    ],
    labelValues: {},
  },
});

/** 문자열·문자 리터럴을 보존하며 Java 주석을 지운다. 주석 속 증거 문구로 계약을 통과시키지 않기 위해서다. */
export function stripJavaComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
    } else if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\\') {
          out += source[i];
          i += 1;
        }
        out += source[i] ?? '';
        i += 1;
      }
      out += source[i] ?? '';
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function stripYamlCommentLines(source) {
  return source.split(/\r?\n/).map((line) => (/^\s*#/.test(line) ? '' : line)).join('\n');
}

function codeOf(path, source) {
  if (path.endsWith('.java')) return stripJavaComments(source);
  if (/\.ya?ml$/.test(path)) return stripYamlCommentLines(source);
  return source;
}

function unquote(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** 경보 규칙 파일을 규칙 목록으로 읽는다. 이 계약이 쓰는 평면 형태만 인식한다. */
export function parseAlertRules(source) {
  const errors = [];
  const rules = [];
  const lines = stripYamlCommentLines(source).split('\n');
  if (!lines.some((line) => /^groups:\s*$/.test(line))) errors.push(`${PATHS.rules}: 최상위 groups: 가 없습니다.`);
  let current = null;
  for (const line of lines) {
    const alert = line.match(/^\s*-\s+alert:\s*(.+)$/);
    if (alert) {
      current = { alert: unquote(alert[1]) };
      rules.push(current);
      continue;
    }
    if (/^\s*-\s+record:/.test(line)) {
      errors.push(`${PATHS.rules}: record 규칙은 이 계약이 결속을 확인하지 않습니다 — 경보(alert)만 둡니다.`);
      current = null;
      continue;
    }
    if (/^\s*-\s+name:/.test(line)) {
      current = null;
      continue;
    }
    const field = line.match(/^\s*(expr|for|severity|summary|description):\s*(.*)$/);
    if (current && field) {
      if (field[2].trim() === '|' || field[2].trim() === '>') {
        errors.push(`${PATHS.rules}: ${current.alert} 의 ${field[1]} 는 한 줄로 적습니다(블록 스칼라는 계약이 읽지 못합니다).`);
      }
      current[field[1]] = unquote(field[2]);
    }
  }
  return { rules, errors };
}

/** PromQL 에서 `이름{` 또는 `이름[` 형태의 메트릭 이름을 뽑는다. */
export function metricNames(expr) {
  const withoutMatchers = expr.replace(/\{[^}]*\}/g, (block) => `{${' '.repeat(block.length - 2)}}`);
  return [...new Set([...withoutMatchers.matchAll(/([a-zA-Z_:][a-zA-Z0-9_:]*)\s*[{[]/g)].map((m) => m[1]))];
}

/** `by (a, b)`·`without (a)` 의 라벨과 `{k="v"}` 매처를 뽑는다. */
export function labelUsage(expr) {
  const grouping = [...expr.matchAll(/\b(?:by|without)\s*\(([^)]*)\)/g)]
    .flatMap((m) => m[1].split(',').map((label) => label.trim()).filter(Boolean));
  const matchers = [...expr.matchAll(/\{([^}]*)\}/g)]
    .flatMap((m) => [...m[1].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!=|!~|=)\s*"([^"]*)"/g)])
    .map((m) => ({ label: m[1], op: m[2], value: m[3] }));
  return { grouping, matchers };
}

function validatePromQlBindings(owner, expr, requireEvidence, errors) {
  const metrics = metricNames(expr);
  if (metrics.length === 0) errors.push(`${owner}: expr 에서 메트릭을 찾지 못했습니다 — 결속을 확인할 수 없는 표현은 두지 않습니다.`);
  const bindings = [];
  for (const metric of metrics) {
    const binding = METRIC_BINDINGS[metric];
    if (!binding) {
      errors.push(`${owner}: 메트릭 ${metric} 이 METRIC_BINDINGS 에 없습니다 — 원천 코드와 노출 이름을 확인한 테스트를 함께 등록하십시오.`);
      continue;
    }
    bindings.push(binding);
    for (const evidence of binding.evidence) requireEvidence(`${owner} (${metric})`, evidence);
  }
  if (bindings.length === 0) return;

  const { grouping, matchers } = labelUsage(expr);
  for (const label of grouping) {
    if (!bindings.some((binding) => binding.labels.includes(label))) {
      errors.push(`${owner}: 라벨 ${label} 은 참조한 메트릭의 라벨이 아닙니다 — 집계 결과에서 조용히 사라집니다.`);
    }
  }
  for (const { label, op, value } of matchers) {
    const owners = bindings.filter((binding) => binding.labels.includes(label));
    if (owners.length === 0) {
      errors.push(`${owner}: 매처 라벨 ${label} 은 참조한 메트릭의 라벨이 아닙니다.`);
      continue;
    }
    if (op !== '=') {
      errors.push(`${owner}: ${label}${op}"${value}" — 정확 일치(=) 매처만 결속을 확인할 수 있습니다.`);
      continue;
    }
    const evidence = owners.map((binding) => binding.labelValues[label]?.[value]).find(Boolean);
    if (!evidence) {
      errors.push(`${owner}: ${label}="${value}" 는 테스트가 확인한 값이 아닙니다 — 오타면 경보가 영원히 조용합니다. METRIC_BINDINGS.labelValues 에 증거와 함께 등록하십시오.`);
    } else {
      requireEvidence(`${owner} (${label}="${value}")`, evidence);
    }
  }
}

export function evaluateAlertRules(files) {
  const errors = [];
  const rulesSource = files[PATHS.rules];
  if (rulesSource == null) return [`${PATHS.rules}: 경보 규칙 파일이 없습니다.`];

  const hasEvidence = ([path, snippet]) => files[path] != null
    && (snippet instanceof RegExp ? snippet.test(codeOf(path, files[path])) : codeOf(path, files[path]).includes(snippet));
  const requireEvidence = (owner, evidence) => {
    if (!hasEvidence(evidence)) {
      errors.push(`${owner}: 결속 증거가 코드에 없습니다 — ${evidence[0]} 에 \`${evidence[1]}\` (주석은 증거가 아닙니다).`);
    }
  };

  const { rules, errors: parseErrors } = parseAlertRules(rulesSource);
  errors.push(...parseErrors);

  const seen = new Set();
  for (const rule of rules) {
    const owner = `${PATHS.rules}: ${rule.alert}`;
    if (!/^Egov[A-Za-z0-9]+$/.test(rule.alert)) errors.push(`${owner}: 경보 이름은 Egov 로 시작하는 PascalCase 입니다.`);
    if (seen.has(rule.alert)) errors.push(`${owner}: 경보 이름이 중복됩니다.`);
    seen.add(rule.alert);
    if (!rule.expr) errors.push(`${owner}: expr 가 없습니다.`);
    if (!/^\d+[smh]$/.test(rule.for ?? '')) errors.push(`${owner}: for 가 없거나 형식(예: 5m)이 아닙니다 — 순간 튐으로 경보가 울립니다.`);
    if (!['warning', 'critical'].includes(rule.severity)) errors.push(`${owner}: labels.severity 는 warning 또는 critical 입니다.`);
    if (!rule.summary) errors.push(`${owner}: annotations.summary 가 없습니다.`);
    if (!rule.expr) continue;
    validatePromQlBindings(owner, rule.expr, requireEvidence, errors);
  }

  for (const required of REQUIRED_ALERTS) {
    if (!seen.has(required)) errors.push(`${PATHS.rules}: 템플릿 기본 경보 ${required} 가 없습니다.`);
  }
  if (!rules.some((rule) => rule.severity === 'critical')) {
    errors.push(`${PATHS.rules}: 최소 1건 이상의 critical 경보가 필요합니다.`);
  }
  errors.push(...evaluatePromtoolFixtures(files, rules));
  for (const evidence of [
    [PATHS.promtoolRunner, "prom/prometheus@sha256:2659f4c2ebb718e7695cb9b25ffa7d6be64db013daba13e05c875451cf51b0d3"],
    [PATHS.promtoolRunner, "prom/alertmanager@sha256:27c475db5fb156cab31d5c18a4251ac7ed567746a2483ff264516437a39b15ba"],
    [PATHS.promtoolRunner, "'check', 'rules', '/rules/prometheus-alert-rules.yml'"],
    [PATHS.promtoolRunner, "'test', 'rules', '/rules/prometheus-alert-rules.test.yml'"],
    [PATHS.promtoolRunner, "'check-config', '/rules/alertmanager.yml'"],
    [PATHS.promtoolRunner, BLACKBOX_IMAGE],
    [PATHS.promtoolRunner, "'--config.check', '--config.file=/rules/blackbox.yml'"],
    [PATHS.scrapeConfig, 'alertmanager:9093'],
    [PATHS.alertmanager, /^ {2}receiver: email-default\r?$[\s\S]*^ {8}- severity = "critical"\r?\n {6}receiver: email-default\r?$[\s\S]*^ {2}- name: email-default\r?\n {4}email_configs:\s+- to: 'alert-recipient@alert-recipient\.invalid'\r?$/m], [PATHS.observabilityCompose, 'ALERT_EMAIL_TO:?'],
    [PATHS.alertmanager, 'inhibit_rules:'],
    [PATHS.observabilityCompose, 'prom/alertmanager@sha256:27c475db5fb156cab31d5c18a4251ac7ed567746a2483ff264516437a39b15ba'],
    [PATHS.observabilityCompose, BLACKBOX_IMAGE],
    [PATHS.observabilityCompose, 'ALERTMANAGER_HOST_BIND:-127.0.0.1'],
    [PATHS.observabilityCompose, 'ALERT_SMTP_AUTH_USERNAME 과 ALERT_SMTP_AUTH_PASSWORD_FILE 은 함께 설정해야 합니다'],
    [PATHS.observabilityCompose, 'ALERT_SMTP_AUTH_PASSWORD_FILE 은 읽을 수 있는 비어 있지 않은 일반 파일이어야 합니다'],
    [PATHS.observabilityCompose, 'smtp_require_tls 줄을 찾지 못해 SMTP 인증을 주입하지 못했습니다'],
    [PATHS.observabilityCompose, '/var/lib/grafana/dashboards:ro'],
    [PATHS.grafanaDatasource, 'uid: prometheus'],
    [PATHS.grafanaDashboardProvider, '/var/lib/grafana/dashboards'],
    [PATHS.packageJson, '"verify:alerts": "node scripts/run-prometheus-alert-tests.mjs"'],
    [PATHS.requiredCi, 'run: npm run verify:alerts'],
  ]) requireEvidence('promtool execution binding', evidence);
  if (files[PATHS.alertmanager] && /https?:\/\//i.test(codeOf(PATHS.alertmanager, files[PATHS.alertmanager]))) {
    errors.push(`${PATHS.alertmanager}: 기본 템플릿에는 주석 밖 외부 webhook URL 을 두지 않습니다.`);
  }
  const dashRaw = files[PATHS.goldenSignalsDashboard];
  if (dashRaw == null) {
    errors.push(`${PATHS.goldenSignalsDashboard}: Grafana 대시보드 JSON 이 없습니다.`);
  } else {
    try {
      const dash = JSON.parse(dashRaw);
      const panels = Array.isArray(dash.panels) ? dash.panels : [];
      if (panels.length === 0) errors.push(`${PATHS.goldenSignalsDashboard}: 패널이 비어 있습니다.`);
      for (const panel of panels) {
        if (panel.datasource?.uid !== 'prometheus') errors.push(`${PATHS.goldenSignalsDashboard}: ${panel.title} 데이터소스 uid 가 prometheus 가 아닙니다.`);
        for (const target of panel.targets ?? []) {
          if (target.datasource?.uid !== 'prometheus') errors.push(`${PATHS.goldenSignalsDashboard}: ${panel.title} 타깃 데이터소스가 prometheus 가 아닙니다.`);
          validatePromQlBindings(`${PATHS.goldenSignalsDashboard}: ${panel.title}`, target.expr ?? '', requireEvidence, errors);
          if (/\bsum\b/.test(target.expr ?? '') && /(?:nuri_durable_work_jobs|nuri_durable_work_oldest_due_age_seconds|hikaricp_connections_pending)/.test(target.expr ?? '')) {
            errors.push(`${PATHS.goldenSignalsDashboard}: ${panel.title} 는 복제본 합산 대신 max/min 집계를 써야 합니다.`);
          }
        }
      }
    } catch {
      errors.push(`${PATHS.goldenSignalsDashboard}: 유효한 JSON 이 아닙니다.`);
    }
  }
  return errors;
}

/** Static fixture ownership only; the pinned promtool executes PromQL syntax and timing semantics. */
export function evaluatePromtoolFixtures(files, rules = parseAlertRules(files[PATHS.rules] ?? '').rules) {
  const source = files[PATHS.promtoolFixtures];
  if (source == null) return [`${PATHS.promtoolFixtures}: timed promtool fixtures are missing`];
  const errors = [];
  if (!/^rule_files:\r?\n  - "prometheus-alert-rules\.yml"\r?\nevaluation_interval: "1m"/m.test(source)) {
    errors.push(`${PATHS.promtoolFixtures}: bind the exact current rule file and evaluation interval`);
  }
  const checks = [...source.matchAll(/^\s+eval_time: "[0-9a-z]+"\r?\n\s+alertname: "([A-Za-z0-9]+)"\r?\n\s+exp_alerts:( \[\])?/gm)];
  for (const required of REQUIRED_ALERTS) {
    if (!checks.some(check => check[1] === required && check[2])
        || !checks.some(check => check[1] === required && !check[2])) {
      errors.push(`${PATHS.promtoolFixtures}: ${required} requires both quiet and firing timing assertions`);
    }
  }
  for (const check of checks) if (!rules.some(rule => rule.alert === check[1])) {
    errors.push(`${PATHS.promtoolFixtures}: unknown alert timing assertion ${check[1]}`);
  }
  for (const match of source.matchAll(/^\s+expr: ("[^\r\n]+")\s*$/gm)) {
    let expr;
    try { expr = JSON.parse(match[1]); } catch { errors.push(`${PATHS.promtoolFixtures}: invalid quoted expression`); continue; }
    if (!rules.some(rule => rule.expr === expr)) errors.push(`${PATHS.promtoolFixtures}: query expectation drifted from the current alert expression`);
  }
  return errors;
}

export function loadRepositoryFiles(root) {
  const files = {};
  for (const path of Object.values(PATHS)) {
    const absolute = join(root, path);
    if (existsSync(absolute)) files[path] = readFileSync(absolute, 'utf8');
  }
  return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const errors = evaluateAlertRules(loadRepositoryFiles(root));
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
  console.log('observability alert rules: OK');
}
