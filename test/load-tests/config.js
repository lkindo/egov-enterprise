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
export const TEST_ACCOUNTS = parseTestAccounts(__ENV.LOAD_TEST_ACCOUNTS, DEFAULT_USERNAME, DEFAULT_PASSWORD);

export function getTestAccount(vuNumber = 1) {
  const idx = (Math.max(1, Math.trunc(Number(vuNumber) || 1)) - 1) % TEST_ACCOUNTS.length;
  return TEST_ACCOUNTS[idx];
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
