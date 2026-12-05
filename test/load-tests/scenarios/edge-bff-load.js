/**
 * Edge → Next.js BFF → API 전체 경로 부하 테스트 시나리오
 *
 * 브라우저와 동일하게 BFF(/api/auth/login -> HttpOnly accessToken 쿠키 -> /api/v1/* 프록시)를
 * 경유하며 다중 테스트 계정 풀(LOAD_TEST_ACCOUNTS)을 VU별로 라운드로빈 할당합니다.
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Config, defaultOptions, getTestAccount, TEST_ACCOUNTS } from '../config.js';
import { formatCookieHeader, mergeCookieMap } from '../utils.js';
import { hasDashboardResponse, hasPageResponse, verifySettledDashboard } from '../response-contracts.mjs';
import { createHtmlReport, textSummary } from '../utils/report.js';

const NOTICE_BOARD = __ENV.LOAD_TEST_NOTICE_BOARD_ID || 'BBSMSTR_AAAAAAAAAAAA';
const TASK_BOARD = __ENV.LOAD_TEST_TASK_BOARD_ID || 'BBSMSTR_CCCCCCCCCCCC';
const BASE = Config.EDGE_BASE_URL;
const EDGE_ORIGIN = (() => {
  const m = /^https?:\/\/[^/]+/i.exec(BASE);
  return m ? m[0] : BASE;
})();

let vuCookies = {};
let observedNoticeTotal = 0;

const ALL_SCENARIOS = {
  'edge-smoke': {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '10s', target: 10 },
      { duration: '20s', target: 10 },
      { duration: '10s', target: 0 },
    ],
    gracefulRampDown: '5s',
    tags: { load_level: 'smoke', target_path: 'edge-bff' },
  },
  'users-100': {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '1m', target: 100 },
      { duration: '3m', target: 100 },
      { duration: '1m', target: 0 },
    ],
    gracefulRampDown: '10s',
    tags: { load_level: '100', target_path: 'edge-bff' },
  },
  'users-500': {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '2m', target: 500 },
      { duration: '5m', target: 500 },
      { duration: '2m', target: 0 },
    ],
    gracefulRampDown: '10s',
    tags: { load_level: '500', target_path: 'edge-bff' },
  },
  'users-1000': {
    executor: 'ramping-vus',
    startVUs: 0,
    stages: [
      { duration: '5m', target: 1000 },
      { duration: '10m', target: 1000 },
      { duration: '5m', target: 0 },
    ],
    gracefulRampDown: '10s',
    tags: { load_level: '1000', target_path: 'edge-bff' },
  },
};

function selectedScenarios() {
  const name = __ENV.K6_SCENARIO || 'edge-smoke';
  const picked = ALL_SCENARIOS[name];
  if (!picked) {
    throw new Error(
      `알 수 없는 K6_SCENARIO: "${name}". 가능한 값: ${Object.keys(ALL_SCENARIOS).join(', ')}`
    );
  }
  return { [name]: picked };
}

export const options = {
  summaryTrendStats: defaultOptions.summaryTrendStats,
  tags: {
    api: 'edge-bff',
    test_type: 'edge-bff-load',
  },
  thresholds: {
    checks: ['rate==1'],
    http_req_duration: ['p(95)<1500'],
    'http_req_duration{endpoint:bff-login}': ['p(95)<1500'],
    'http_req_duration{endpoint:bff-dashboard}': ['p(95)<1000'],
    'http_req_duration{endpoint:bff-users-list}': ['p(95)<800'],
    'http_req_duration{endpoint:bff-create-post}': ['p(95)<1200'],
    http_req_failed: ['rate<0.01'],
  },
  scenarios: selectedScenarios(),
};

function bffHeaders(cookieMap, withWriteOrigin = false) {
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'User-Agent': 'k6 Edge-BFF Tester/1.0',
  };
  const cookieHeader = formatCookieHeader(cookieMap);
  if (cookieHeader) {
    headers['Cookie'] = cookieHeader;
  }
  if (withWriteOrigin) {
    headers['Origin'] = EDGE_ORIGIN;
    if (cookieMap['XSRF-TOKEN']) {
      headers['X-XSRF-TOKEN'] = cookieMap['XSRF-TOKEN'];
    }
  }
  return headers;
}

function seedCsrfCookie(cookieMap) {
  const res = http.get(`${BASE}/login`, { jar: new http.CookieJar() });
  mergeCookieMap(cookieMap, res);
  return cookieMap;
}

function bffLogin(account, cookieMap, params = {}) {
  if (!cookieMap['XSRF-TOKEN']) {
    seedCsrfCookie(cookieMap);
  }
  const url = `${BASE}/api/auth/login`;
  const payload = JSON.stringify({ userId: account.username, password: account.password });
  const response = http.post(url, payload, {
    ...params,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Origin': EDGE_ORIGIN,
    },
    jar: new http.CookieJar(),
  });
  mergeCookieMap(cookieMap, response);
  return response;
}

function isAuthenticatedResponse(res, cookieMap) {
  if (res.status !== 200) return false;
  try {
    const parsed = JSON.parse(res.body);
    return parsed?.success === true && parsed?.data?.accessToken === undefined && Boolean(cookieMap.accessToken);
  } catch {
    return false;
  }
}

function createBffPost(cookieMap, boardId, params = {}) {
  const url = `${BASE}${Config.API_PREFIX}/boards/posts`;
  const uniqueId = Math.random().toString(36).substring(2, 10);
  const expiresOn = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  const payload = {
    bbsId: boardId,
    pstTtl: `[BFF부하] 게시글 ${uniqueId}`,
    pstCn: `k6 Edge-BFF 부하 테스트 게시글 (ID: ${uniqueId})`,
    pstEndYmd: expiresOn,
  };
  return http.post(url, JSON.stringify(payload), {
    ...params,
    headers: bffHeaders(cookieMap, true),
    jar: new http.CookieJar(),
  });
}

function bffBoardReference(cookieMap, boardId, seedEmpty) {
  const url = `${BASE}${Config.API_PREFIX}/boards/${boardId}?page=1&size=5`;
  const response = http.get(url, { headers: bffHeaders(cookieMap), jar: new http.CookieJar() });
  if (response.status !== 200 || !hasPageResponse(response.body)) throw new Error('Cannot read BFF dashboard reference board');
  const page = response.json('data');
  if (page.list.length > Math.min(page.total, 5)) throw new Error('Unexpected BFF dashboard reference page size');
  if (page.total === 0 && seedEmpty) {
    const created = createBffPost(cookieMap, boardId);
    if (created.status !== 201 || created.json('success') !== true) throw new Error('Cannot seed BFF reference board');
    const id = created.json('data');
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid BFF fixture post ID');
    return { boardId, total: 1, ids: [id] };
  }
  return { boardId, total: page.total, ids: page.list.map(item => item.pstSn) };
}

function readBffDashboardReferences(cookieMap, seedEmpty) {
  return {
    task: bffBoardReference(cookieMap, TASK_BOARD, seedEmpty),
    notice: bffBoardReference(cookieMap, NOTICE_BOARD, seedEmpty),
  };
}

function readBffDashboard(cookieMap) {
  const response = http.get(`${BASE}${Config.API_PREFIX}/dashboard`, {
    headers: bffHeaders(cookieMap),
    jar: new http.CookieJar(),
  });
  if (response.status !== 200) throw new Error('Cannot read BFF dashboard');
  return response.body;
}

export function setup() {
  const setupCookies = {};
  const primary = getTestAccount(1);
  const res = bffLogin(primary, setupCookies);
  if (!check(res, { 'bff setup login ok': (r) => isAuthenticatedResponse(r, setupCookies) })) {
    throw new Error(`Edge-BFF setup 로그인 실패(HTTP ${res.status}).`);
  }
  const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(BASE);
  const seedEmpty = loopback && __ENV.LOAD_TEST_SEED_EMPTY_BOARDS === 'true';
  const references = readBffDashboardReferences(setupCookies, seedEmpty);
  if (!hasDashboardResponse(readBffDashboard(setupCookies), references)) {
    throw new Error('BFF Dashboard does not match the reference boards');
  }
  return {
    references,
    accountCount: TEST_ACCOUNTS.length,
    startTime: new Date().toISOString(),
    loadLevel: __ENV.K6_SCENARIO || 'edge-smoke',
  };
}

export default function (data) {
  const account = getTestAccount(__VU);
  if (!vuCookies.accessToken) {
    const initRes = bffLogin(account, vuCookies, { tags: { endpoint: 'bff-login' } });
    check(initRes, { 'bff login status 200 and session cookie issued': (r) => isAuthenticatedResponse(r, vuCookies) });
  }

  const roll = Math.random();
  if (roll < 0.1) {
    const res = bffLogin(account, vuCookies, { tags: { endpoint: 'bff-login' } });
    check(res, { 'bff login status 200 and session cookie issued': (r) => isAuthenticatedResponse(r, vuCookies) });
    sleep(1);
  } else if (roll < 0.55) {
    const res = http.get(`${BASE}${Config.API_PREFIX}/dashboard`, {
      headers: bffHeaders(vuCookies),
      jar: new http.CookieJar(),
      tags: { endpoint: 'bff-dashboard' },
    });
    check(res, {
      'bff dashboard status is 200': (r) => r.status === 200,
      'bff dashboard serves both reference boards': (r) => {
        if (!hasDashboardResponse(r.body, data.references, true, observedNoticeTotal)) return false;
        observedNoticeTotal = r.json('data.notiListTotal');
        return true;
      },
    });
    sleep(2);
  } else if (roll < 0.85) {
    const page = Math.floor(Math.random() * 5) + 1;
    const res = http.get(`${BASE}${Config.API_PREFIX}/admin/system/users?page=${page}&size=10`, {
      headers: bffHeaders(vuCookies),
      jar: new http.CookieJar(),
      tags: { endpoint: 'bff-users-list' },
    });
    check(res, {
      'bff users list status is 200': (r) => r.status === 200,
      'bff users list matches ApiResponse PageResponse': (r) => hasPageResponse(r.body),
    });
    sleep(2);
  } else {
    const res = createBffPost(vuCookies, NOTICE_BOARD, { tags: { endpoint: 'bff-create-post' } });
    check(res, { 'bff create post status is 201': (r) => r.status === 201 });
    sleep(3);
  }
}

export function teardown(data) {
  const teardownCookies = {};
  const res = bffLogin(getTestAccount(1), teardownCookies);
  if (isAuthenticatedResponse(res, teardownCookies)) {
    verifySettledDashboard(() => readBffDashboardReferences(teardownCookies, false), () => readBffDashboard(teardownCookies));
  }
  console.log(`Edge-BFF load test completed (${data.loadLevel}, accounts=${data.accountCount}).`);
}

export function handleSummary({ root_group, options, state, metrics }) {
  const data = { root_group, options, state, metrics };
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const loadLevel = __ENV.K6_SCENARIO || 'edge-smoke';
  return {
    [`test/load-tests/results/summary-edge-bff-${loadLevel}-${timestamp}.json`]: JSON.stringify(data, null, 2),
    [`test/load-tests/results/report-edge-bff-${loadLevel}-${timestamp}.html`]: createHtmlReport(data, {
      title: `k6 Edge-BFF Load Test Report - ${loadLevel} (${timestamp})`,
      theme: 'dark',
      showChart: true,
    }),
    stdout: textSummary(data, { indent: ' ', enableColors: true }),
  };
}
