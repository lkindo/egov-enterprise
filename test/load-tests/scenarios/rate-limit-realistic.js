/**
 * 현실적 Rate Limit 모드(realistic) 부하·차단 검증 시나리오
 *
 * 일반 요청은 정상 한도 안에서 100% 성공(200)하고,
 * 로그인 버킷(30/min)을 넘는 비정상 버스트는 실제 429(Retry-After)로 차단됨을 검증합니다.
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { Config, defaultOptions, getTestAccount } from '../config.js';
import { AuthTokenManager } from '../utils.js';
import { hasPageResponse } from '../response-contracts.mjs';
import { createHtmlReport, textSummary } from '../utils/report.js';

export const rateLimit429Hits = new Counter('rate_limit_429_hits');

export const options = {
  summaryTrendStats: defaultOptions.summaryTrendStats,
  tags: {
    api: 'rate-limit-realistic',
    test_type: 'rate-limit-realistic',
  },
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1500'],
    'http_req_duration{endpoint:realistic-dashboard}': ['p(95)<800'],
    'http_req_duration{endpoint:realistic-users-list}': ['p(95)<600'],
    'http_req_duration{endpoint:realistic-login-burst}': ['p(95)<1500'],
    rate_limit_429_hits: ['count>=1'],
  },
  scenarios: {
    normal_traffic: {
      executor: 'constant-vus',
      vus: 5,
      duration: '15s',
      startTime: '0s',
      exec: 'normalTraffic',
    },
    login_burst_enforcement: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 1,
      startTime: '17s',
      exec: 'loginBurst',
    },
  },
};

export function setup() {
  const account = getTestAccount(1);
  const token = new AuthTokenManager().login(account.username, account.password);
  return { token, startTime: new Date().toISOString() };
}

export function normalTraffic(data) {
  const headers = Config.getAuthHeaders(data.token);
  const dashboard = http.get(`${Config.BASE_URL}${Config.API_PREFIX}/dashboard`, {
    headers,
    tags: { endpoint: 'realistic-dashboard' },
  });
  check(dashboard, {
    'realistic dashboard status is 200': (r) => r.status === 200,
    'realistic dashboard success': (r) => {
      try {
        return JSON.parse(r.body)?.success === true;
      } catch {
        return false;
      }
    },
  });

  const users = http.get(`${Config.BASE_URL}${Config.API_PREFIX}/admin/system/users?page=1&size=10`, {
    headers,
    tags: { endpoint: 'realistic-users-list' },
  });
  check(users, {
    'realistic users list status is 200': (r) => r.status === 200,
    'realistic users list matches ApiResponse PageResponse': (r) => hasPageResponse(r.body),
  });

  sleep(1);
}

export function loginBurst() {
  const url = `${Config.BASE_URL}${Config.API_PREFIX}/auth/login`;
  // 존재하지 않는 프로브 계정만 사용해 정상 시험 계정(webmaster/TEST1)이 잠기지 않게 한다.
  const payload = JSON.stringify({
    userId: '__k6_rate_limit_probe__',
    password: 'invalid-rate-limit-probe',
  });
  let seen429 = 0;
  for (let i = 0; i < 35; i++) {
    const res = http.post(url, payload, {
      headers: Config.getDefaultHeaders(),
      jar: new http.CookieJar(),
      responseCallback: http.expectedStatuses(401, 429),
      tags: { endpoint: 'realistic-login-burst' },
    });
    if (res.status === 429) {
      seen429 += 1;
      rateLimit429Hits.add(1);
    }
    check(res, {
      'burst login rejected with 401 or 429': (r) => r.status === 401 || r.status === 429,
    });
  }
  check({ seen429 }, {
    'realistic login burst triggered HTTP 429': (state) => state.seen429 >= 1,
  });
}

export function handleSummary({ root_group, options, state, metrics }) {
  const data = { root_group, options, state, metrics };
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  return {
    [`test/load-tests/results/summary-rate-limit-realistic-${timestamp}.json`]: JSON.stringify(data, null, 2),
    [`test/load-tests/results/report-rate-limit-realistic-${timestamp}.html`]: createHtmlReport(data, {
      title: `k6 Realistic Rate Limit Report (${timestamp})`,
      theme: 'dark',
      showChart: true,
    }),
    stdout: textSummary(data, { indent: ' ', enableColors: true }),
  };
}
