/**
 * k6 테스트 설정
 * 
 * 환경 변수와 기본 설정을 관리합니다.
 */

export function parseTestAccounts(raw, fallbackUser, fallbackPass) {
  const entries = String(raw || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const parsed = [];
  for (const entry of entries) {
    const sep = entry.indexOf(':');
    if (sep <= 0 || sep === entry.length - 1) continue;
    parsed.push({
      username: entry.slice(0, sep).trim(),
      password: entry.slice(sep + 1),
    });
  }
  return parsed.length > 0 ? parsed : [{ username: fallbackUser, password: fallbackPass }];
}

const DEFAULT_USERNAME = __ENV.TEST_USERNAME || 'webmaster';
const DEFAULT_PASSWORD = __ENV.TEST_PASSWORD || '1';
const LOOPBACK_TARGET = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
  (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/$/, ''),
);
const DEFAULT_LOGIN_USERNAME = __ENV.LOGIN_TEST_USERNAME || (LOOPBACK_TARGET ? 'TEST1' : '');
const DEFAULT_LOGIN_PASSWORD = __ENV.LOGIN_TEST_PASSWORD || (LOOPBACK_TARGET ? DEFAULT_PASSWORD : '');

/**
 * 단일 세션 정책에서는 로그인 부하 계정이 setup() 세션 계정(sessionUsername)과 겹치면
 * 공유 토큰이 즉시 무효화된다. 명시 전용 풀 → 공용 풀 → 기본 계정(루프백 또는 명시 자격) 순서로
 * 겹치지 않는 고유 계정만 고른다.
 */
export function resolveLoginAccounts(rawLoginAccounts, rawAccounts, sessionUsername, fallbackUser, fallbackPass) {
  const parseDistinct = (raw) => {
    const seen = new Set();
    const out = [];
    for (const entry of String(raw || '').split(',')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const sep = trimmed.indexOf(':');
      if (sep <= 0 || sep === trimmed.length - 1) continue;
      const username = trimmed.slice(0, sep).trim();
      if (!username || username === sessionUsername || seen.has(username)) continue;
      seen.add(username);
      out.push({ username, password: trimmed.slice(sep + 1) });
    }
    return out;
  };
  const dedicated = parseDistinct(rawLoginAccounts);
  if (dedicated.length > 0) return dedicated;
  const shared = parseDistinct(rawAccounts);
  if (shared.length > 0) return shared;
  if (fallbackUser && fallbackPass && fallbackUser !== sessionUsername) {
    return [{ username: fallbackUser, password: fallbackPass }];
  }
  return [];
}

export const TEST_ACCOUNTS = parseTestAccounts(__ENV.LOAD_TEST_ACCOUNTS, DEFAULT_USERNAME, DEFAULT_PASSWORD);
export const LOGIN_TEST_ACCOUNTS = resolveLoginAccounts(
  __ENV.LOAD_TEST_LOGIN_ACCOUNTS,
  __ENV.LOAD_TEST_ACCOUNTS,
  DEFAULT_USERNAME,
  DEFAULT_LOGIN_USERNAME,
  DEFAULT_LOGIN_PASSWORD,
);

export function getTestAccount(vuNumber = 1) {
  const idx = (Math.max(1, Math.trunc(Number(vuNumber) || 1)) - 1) % TEST_ACCOUNTS.length;
  return TEST_ACCOUNTS[idx];
}

export function getLoginTestAccount(vuNumber = 1) {
  if (LOGIN_TEST_ACCOUNTS.length === 0) {
    throw new Error('로그인 부하 계정이 세션 계정(TEST_USERNAME)과 분리되어 있어야 합니다.');
  }
  const idx = (Math.max(1, Math.trunc(Number(vuNumber) || 1)) - 1) % LOGIN_TEST_ACCOUNTS.length;
  return LOGIN_TEST_ACCOUNTS[idx];
}

/**
 * 환경별 설정
 */
export const Config = {
  // 기본 URL (환경 변수 BASE_URL 로 오버라이드 가능)
  BASE_URL: (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/$/, ''),
  EDGE_BASE_URL: (__ENV.EDGE_BASE_URL || __ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, ''),

  // API 프리픽스
  API_PREFIX: '/api/v1',

  // 테스트 데이터 설정
  // [2026-08-09 정정] 종전 기본값 admin/admin123! 은 **어느 시드에도 없는 계정**이었다.
  //   docker compose 스택이 적재하는 seed-dev 의 실제 계정은 webmaster / TEST1 이고
  //   비밀번호는 둘 다 '1' 이다(frontend/e2e/test-credentials.ts 와 결속).
  //   존재하지 않는 계정으로는 setup() 이 토큰을 못 얻어 시나리오가 시작조차 못 한다.
  TEST_USERNAME: DEFAULT_USERNAME,
  TEST_PASSWORD: DEFAULT_PASSWORD,

  /**
   * 기본 헤더 생성
   * @param {string|null} token - JWT 토큰 (선택)
   * @returns {object} 헤더 객체
   */
  getDefaultHeaders(token = null) {
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'k6 Load Tester/1.0',
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    return headers;
  },

  /**
   * 인증이 필요한 헤더 생성
   * @param {string} token - JWT 토큰
   * @returns {object} 헤더 객체
   */
  getAuthHeaders(token) {
    return {
      ...this.getDefaultHeaders(),
      'Authorization': `Bearer ${token}`,
    };
  },
};

/**
 * 기본 k6 옵션
 */
export const defaultOptions = {
  // 요약 리포트 통계
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],

  // HTTP 타임아웃
  httpTimeout: '30s',

  // 기본 임계값
  thresholds: {
    http_req_duration: ['p(95)<500'], // 95% 요청이 500ms 이내
    http_req_failed: ['rate<0.01'],   // 1% 미만 실패
  },
};
