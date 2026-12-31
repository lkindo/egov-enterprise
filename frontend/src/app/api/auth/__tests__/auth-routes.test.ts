// @vitest-environment node
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import axios from 'axios';

import { POST as login } from '../login/route';
import { POST as logout } from '../logout/route';
import { POST as reissue } from '../reissue/route';
import { POST as aliasLogin } from '../../v1/auth/login/route';
import { POST as aliasLogout } from '../../v1/auth/logout/route';
import { POST as aliasReissue } from '../../v1/auth/reissue/route';

/**
 * 인증 프록시 라우트(login · logout · reissue) 계약 테스트.
 *
 * [존재 이유 — 2026-08-15 신설] 이 세 파일은 커버리지가 **0 / 0 / 0** 이었다.
 * 프런트에서 세션을 실제로 만들고 지우는 유일한 지점인데 자동 검증이 한 줄도 없었다.
 *
 * 이 계층에서 조용히 틀어질 수 있는 것들 — 전부 예외를 던지지 않아 타입검사·빌드로는 안 잡힌다:
 *
 *   ① 쿠키 플래그가 빠지면 → HttpOnly 가 없으면 XSS 로 토큰이 읽히고,
 *      SameSite 가 없으면 CSRF 표면이 열린다. 화면은 멀쩡히 동작한다.
 *   ② 응답 바디에 토큰이 실리면 → HttpOnly 로 감춘 의미가 사라진다(JS 메모리 노출).
 *      reissue 는 이 이유로 바디에서 토큰을 뺀 이력이 있다.
 *   ③ 쿠키 수명이 토큰 수명과 어긋나면 → "로그인된 것처럼 보이는데 아무것도 안 되는" 구간이 생긴다.
 *      종전 86400(24시간) 하드코딩 vs 백엔드 기본 1시간이 정확히 그 상태였다.
 *   ④ 백엔드 Set-Cookie(refreshToken) 포워딩이 빠지면 → 재발급이 영영 불가능해진다.
 *      증상은 "한참 쓰다 갑자기 로그아웃" 이라 원인 추적이 어렵다.
 *   ⑤ 로그아웃이 백엔드 실패 시 쿠키를 안 지우면 → 사용자는 로그아웃했다고 믿는데 세션이 남는다.
 *
 * 이 저장소에는 인증 무음 실패로 CI 를 여러 회차 태운 이력이 있다(JWT 시크릿 비대칭 ·
 * Edge realm ArrayBuffer 거부). 그 경로를 로컬에서 볼 수 있게 고정한다.
 */

vi.mock('axios', () => ({
  default: { post: vi.fn() },
}));

const mockedPost = vi.mocked(axios.post);
const LOGIN_ERROR_COPY = '로그인에 실패했습니다. 아이디 또는 비밀번호를 확인해주세요.';
const authorization = { groups: ['USER'], permissions: [], authorizationVersion: 'v1' };

function tokenEnvelope(data: Record<string, unknown>) {
  return successEnvelope({ ...authorization, ...data });
}

function successEnvelope<T>(data: T) {
  return {
    success: true as const,
    status: 200,
    code: 'SUCCESS',
    message: '요청이 정상적으로 처리되었습니다.',
    data,
    timestamp: '2026-08-31T19:00:00',
  };
}

/** 서명은 검증되지 않으므로(만료힌트 전용 디코더) 페이로드만 실제 형식으로 만든다. */
function tokenWithExp(expSeconds: number): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS384', typ: 'JWT' })}.${b64({ sub: 'webmaster', exp: expSeconds })}.signature`;
}

const inOneHour = () => Math.floor(Date.now() / 1000) + 3600;

describe.each([
  { path: '/api/v1/auth/login', handler: aliasLogin, body: { userId: 'fixture', password: 'fixture' } },
  { path: '/api/v1/auth/reissue', handler: aliasReissue, body: undefined },
])('$path 브라우저 별칭 계약', ({ path, handler, body }) => {
  it('토큰을 HttpOnly 쿠키로만 전달하고 표시 권한과 refresh 쿠키를 보존한다', async () => {
    const token = tokenWithExp(inOneHour());
    const refreshCookie = 'refreshToken=fixture; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Strict';
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: 'ROLE_USER' }),
      headers: { 'set-cookie': [refreshCookie] },
    });

    const response = await handler(postRequest(path, body, { cookie: 'refreshToken=fixture' }));
    const result = await response.json();

    expect(response.status).toBe(200);
    expect(result.data).toMatchObject(authorization);
    expect(Object.keys(result.data)).not.toContain('accessToken');
    expect(Object.keys(result.data)).not.toContain('refreshToken');
    expect(JSON.stringify(result)).not.toContain(token);
    expectSessionCookiePolicy(response, true);
    expect(response.headers.getSetCookie()).toContain(refreshCookie);
  });

  it.each([401, 429, 503])('upstream %s를 안전한 오류로 전달한다', async status => {
    const privateMessage = 'synthetic private upstream detail';
    mockedPost.mockRejectedValue(axiosError(status, { message: privateMessage }));

    const response = await handler(postRequest(path, body));

    expect(response.status).toBe(status === 503 ? 502 : status);
    expect(JSON.stringify(await response.json())).not.toContain(privateMessage);
    expect(setCookie(response, 'accessToken')).toBeNull();
  });
});

describe('/api/v1/auth/logout 브라우저 별칭 계약', () => {
  it('/api/auth/logout 과 동일한 핸들러로 세션을 폐기하고 인증·표시·MFA 쿠키를 모두 안전하게 만료시킨다', async () => {
    expect(aliasLogout).toBe(logout);
    mockedPost.mockResolvedValue({ status: 200, data: { success: true }, headers: {} });

    const response = await aliasLogout(postRequest('/api/v1/auth/logout', undefined, {
      cookie: 'accessToken=t; refreshToken=r',
    }));

    expect(response.status).toBe(200);
    expectClearedAuthCookies(response, true, '/api/v1/auth');
  });
});

interface ParsedCookie {
  value: string;
  attrs: Map<string, string>;
}

/** Set-Cookie 헤더를 직접 파싱한다 — 쿠키 객체 API 가 아니라 **실제 전송되는 헤더**를 본다. */
function setCookie(response: Response, name: string): ParsedCookie | null {
  const raw = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  if (!raw) return null;
  const [pair, ...rest] = raw.split(';');
  const attrs = new Map<string, string>();
  for (const part of rest) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq < 0) attrs.set(trimmed.toLowerCase(), '');
    else attrs.set(trimmed.slice(0, eq).toLowerCase(), trimmed.slice(eq + 1));
  }
  return { value: pair!.slice(name.length + 1), attrs };
}

function postRequest(
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  origin = 'http://localhost:3001',
  signal?: AbortSignal,
): NextRequest {
  const requestOrigin = new URL(origin);
  const forwardedClient = requestOrigin.hostname === '[::1]'
    ? '::1'
    : requestOrigin.hostname === 'localhost'
      ? '127.0.0.1'
      : requestOrigin.hostname;

  return new NextRequest(`${origin}${path}`, {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      host: requestOrigin.host,
      'x-forwarded-host': requestOrigin.host,
      'x-forwarded-proto': requestOrigin.protocol.slice(0, -1),
      'x-forwarded-for': forwardedClient,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** axios 가 던지는 에러의 모양(response 를 가진 객체)을 그대로 흉내낸다. */
function axiosError(status: number, data: unknown) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data },
  });
}

type SessionRouteName = 'login' | 'reissue';

describe.each([
  { path: '/api/auth/login', handler: login, body: { userId: 'fixture', password: 'fixture' }, status: 500 },
  { path: '/api/auth/reissue', handler: reissue, body: undefined, status: 502 },
  { path: '/api/auth/logout', handler: logout, body: undefined, status: 200 },
  { path: '/api/v1/auth/logout', handler: aliasLogout, body: undefined, status: 200 },
])('$path transport failure boundary', ({ path, handler, body, status }) => {
  it('bounds upstream wait and returns only the safe failure contract', async () => {
    const privateDetail = 'synthetic-private-network-detail';
    mockedPost.mockRejectedValueOnce(Object.assign(new Error(privateDetail), { code: 'ECONNABORTED' }));
    const request = postRequest(path, body);
    const response = await handler(request);
    expect(mockedPost.mock.calls[0]![2]).toEqual(expect.objectContaining({
      timeout: 15_000, signal: expect.any(AbortSignal),
    }));
    expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain(privateDetail);
    if (handler === logout) {
      for (const name of ['accessToken', 'refreshToken', 'session_exp', 'mfa_challenge', 'mfa_reauth']) {
        expect(setCookie(response, name)?.value).toBe('');
        expect(setCookie(response, name)?.attrs.get('expires')).toBe(new Date(0).toUTCString());
      }
    }
  });

  it('forwards cancellation except when logout must finish revocation', async () => {
    const controller = new AbortController();
    const request = postRequest(path, body, {}, 'http://localhost:3001', controller.signal);
    let rejectPending: (error: Error) => void = () => {};
    mockedPost.mockImplementationOnce((_url, _body, config) => new Promise((_resolve, reject) => {
      rejectPending = reject;
      config?.signal?.addEventListener?.('abort', () => reject(new Error('synthetic-abort-detail')), { once: true });
    }));
    const responsePromise = handler(request);
    try {
      await vi.waitFor(() => expect(mockedPost).toHaveBeenCalled());
      expect(mockedPost.mock.calls[0]![2]?.signal?.aborted).toBe(false);
      controller.abort();
      expect(mockedPost.mock.calls[0]![2]?.signal?.aborted).toBe(handler !== logout);
      if (handler === logout) rejectPending(new Error('synthetic-abort-detail'));
      const response = await responsePromise;
      expect(response.status).toBe(status);
      expect(JSON.stringify(await response.json())).not.toContain('synthetic-abort-detail');
      if (handler === logout) expect(setCookie(response, 'refreshToken')?.value).toBe('');
    } finally {
      rejectPending(new Error('test cleanup'));
      await responsePromise;
    }
  });
});

async function issueSessionThroughRoute(
  routeName: SessionRouteName,
  origin: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const token = tokenWithExp(inOneHour());
  mockedPost.mockResolvedValue({
    status: 200,
    data: tokenEnvelope(routeName === 'login'
      ? { accessToken: token, role: 'ROLE_USER' }
      : { accessToken: token }),
    headers: {},
  });

  if (routeName === 'login') {
    return login(postRequest(
      '/api/auth/login',
      { userId: 'u', password: 'p' },
      headers,
      origin,
    ));
  }

  return reissue(postRequest(
    '/api/auth/reissue',
    undefined,
    { cookie: 'refreshToken=rt', ...headers },
    origin,
  ));
}

function expectSessionCookiePolicy(response: Response, expectedSecure: boolean): void {
  const accessToken = setCookie(response, 'accessToken');
  const sessionExpiry = setCookie(response, 'session_exp');

  expect(accessToken, 'accessToken 쿠키 미설정').not.toBeNull();
  expect(sessionExpiry, 'session_exp 쿠키 미설정').not.toBeNull();
  expect(accessToken?.attrs.has('httponly')).toBe(true);
  expect(sessionExpiry?.attrs.has('httponly')).toBe(false);

  for (const cookie of [accessToken, sessionExpiry]) {
    expect(cookie?.attrs.get('samesite')?.toLowerCase()).toBe('strict');
    expect(cookie?.attrs.get('path')).toBe('/');
    expect(cookie?.attrs.has('secure')).toBe(expectedSecure);
  }
}

function expectClearedAuthCookies(
  response: Response,
  expectedSecure: boolean,
  expectedRefreshPath: '/api/auth' | '/api/v1/auth' = '/api/auth',
): void {
  for (const [name, expectedPath, expectedHttpOnly] of [
    ['accessToken', '/', true],
    ['refreshToken', expectedRefreshPath, true],
    ['session_exp', '/', false],
    ['mfa_challenge', expectedRefreshPath, true],
    ['mfa_reauth', expectedRefreshPath, true],
  ] as const) {
    const cookie = setCookie(response, name);
    expect(cookie, `${name} 만료 쿠키 미설정`).not.toBeNull();
    expect(cookie?.value).toBe('');
    expect(new Date(cookie?.attrs.get('expires') ?? '').getTime()).toBe(0);
    expect(cookie?.attrs.get('samesite')?.toLowerCase()).toBe('strict');
    expect(cookie?.attrs.get('path')).toBe(expectedPath);
    expect(cookie?.attrs.has('httponly')).toBe(expectedHttpOnly);
    expect(cookie?.attrs.has('secure')).toBe(expectedSecure);
  }
}

beforeEach(() => {
  mockedPost.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe.each(['login', 'reissue'] as const)('%s Route Handler의 세션 쿠키 전송 정책', (routeName) => {
  it.each([
    {
      caseName: 'production은 HTTP loopback 요청이어도 Secure를 강제한다',
      nodeEnv: 'production',
      origin: 'http://localhost:3001',
      allowInsecureLoopback: true,
      headers: {},
      expectedSecure: true,
    },
    {
      caseName: 'development의 명시적 HTTP loopback에서만 Secure를 생략한다',
      nodeEnv: 'development',
      origin: 'http://localhost:3001',
      allowInsecureLoopback: true,
      headers: {},
      expectedSecure: false,
    },
    {
      caseName: 'development라도 opt-in이 없으면 Secure를 강제한다',
      nodeEnv: 'development',
      origin: 'http://localhost:3001',
      allowInsecureLoopback: false,
      headers: {},
      expectedSecure: true,
    },
    {
      caseName: 'Next 내부 URL이 localhost여도 원 요청 host가 외부면 Secure를 강제한다',
      nodeEnv: 'development',
      origin: 'http://localhost:3001',
      allowInsecureLoopback: true,
      headers: {
        host: '192.0.2.10:3001',
        'x-forwarded-host': '192.0.2.10:3001',
        'x-forwarded-for': '192.0.2.20',
      },
      expectedSecure: true,
    },
  ])('$caseName', async ({
    nodeEnv,
    origin,
    allowInsecureLoopback,
    headers,
    expectedSecure,
  }) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    vi.stubEnv(
      'ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE',
      allowInsecureLoopback ? 'true' : 'false',
    );

    const response = await issueSessionThroughRoute(
      routeName,
      origin,
      headers as Record<string, string>,
    );

    expectSessionCookiePolicy(response, expectedSecure);
  });
});

describe('POST /api/auth/login', () => {
  it('accessToken 을 HttpOnly·SameSite=strict 쿠키로 심고, 바디에는 토큰을 싣지 않는다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: 'ROLE_ADMIN' }),
      headers: {},
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'webmaster', password: '1' }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ success: true, data: { role: 'ROLE_ADMIN', ...authorization } });
    // ② 토큰이 바디로 새면 HttpOnly 가 무의미해진다.
    expect(JSON.stringify(body)).not.toContain(token);

    const cookie = setCookie(response, 'accessToken');
    expect(cookie?.value).toBe(token);
    expect(cookie?.attrs.has('httponly')).toBe(true);
    expect(cookie?.attrs.get('samesite')?.toLowerCase()).toBe('strict');
    expect(cookie?.attrs.get('path')).toBe('/');
  });

  it('그룹이 하나도 없는 사용자(role 없음)도 세션 쿠키를 받고, 응답에는 role 없이 빈 권한만 싣는다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: null, groups: [], permissions: [] }),
      headers: {},
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'nogroup', password: '1' }));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ success: true, data: { groups: [], permissions: [], authorizationVersion: 'v1' } });
    expect(JSON.stringify(body)).not.toContain(token);
    expect(setCookie(response, 'accessToken')?.value).toBe(token);
  });

  it('쿠키 수명을 토큰 exp 에서 유도한다 — 24시간 고정이 아니다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: 'ROLE_USER' }),
      headers: {},
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));

    const maxAge = Number(setCookie(response, 'accessToken')?.attrs.get('max-age'));
    // 1시간(3600) 언저리여야 한다. 실행 지연을 감안해 폭을 준다.
    expect(maxAge).toBeGreaterThan(3500);
    expect(maxAge).toBeLessThanOrEqual(3600);
    // 종전 결함의 회귀 방지: 24시간이 다시 박히면 여기서 잡힌다.
    expect(maxAge).not.toBe(86400);
  });

  it('session_exp 는 만료시각만 담고 HttpOnly 가 아니다 (클라이언트 경고용)', async () => {
    const exp = inOneHour();
    const token = tokenWithExp(exp);
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: 'ROLE_USER' }),
      headers: {},
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));

    const hint = setCookie(response, 'session_exp');
    expect(hint?.value).toBe(String(exp * 1000));
    // JS 가 읽어야 하므로 HttpOnly 가 없어야 한다. 값은 타임스탬프뿐이라 탈취 표면이 아니다.
    expect(hint?.attrs.has('httponly')).toBe(false);
  });

  it('백엔드가 준 Set-Cookie(refreshToken)를 BFF 경로(/api/auth)로 좁혀 포워딩한다', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: tokenWithExp(inOneHour()), role: 'ROLE_USER' }),
      headers: { 'set-cookie': ['refreshToken=rt-value; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Strict'] },
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));

    // ④ 이게 빠지면 재발급이 영영 불가능해진다.
    const refresh = setCookie(response, 'refreshToken');
    expect(refresh?.value).toBe('rt-value');
    expect(refresh?.attrs.get('path')).toBe('/api/auth');
  });

  it('자격증명이 틀리면 상태만 보존하고 backend 상세는 안전한 로그인 오류로 정규화한다', async () => {
    const backendBody = { success: false, code: 'A005', message: 'Login Failed' };
    mockedPost.mockRejectedValue(axiosError(401, backendBody));

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'wrong' }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      success: false,
      code: 'LOGIN_INVALID_CREDENTIALS',
      message: LOGIN_ERROR_COPY,
    });
    expect(setCookie(response, 'accessToken')).toBeNull();
  });

  it('upstream 오류의 내부 메시지와 payload를 응답이나 console에 노출하지 않는다', async () => {
    const privateMessage = 'jdbc:postgresql://internal-db/users/42?token=secret';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockedPost.mockRejectedValue(axiosError(503, {
      success: false,
      code: 'INTERNAL_AUTH_TRACE',
      message: privateMessage,
    }));

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body).toEqual({
      success: false,
      code: 'LOGIN_PROXY_ERROR',
      message: '로그인 서비스에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해주세요.',
    });
    expect(JSON.stringify(body)).not.toContain(privateMessage);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('본문이 상한을 넘으면 읽지 않고 413 으로 끝내며 백엔드를 부르지 않는다', async () => {
    const declared = postRequest('/api/auth/login', { userId: 'u', password: 'p' }, { 'content-length': String(48 * 1024 * 1024) });

    const response = await login(declared);

    expect(response.status).toBe(413);
    expect(declared.bodyUsed).toBe(false);
    expect(await response.json()).toEqual({ success: false, code: 'LOGIN_INVALID_REQUEST', message: LOGIN_ERROR_COPY });
    expect(response.headers.get('cache-control')).toBe('no-store');

    // 길이를 선언하지 않은 큰 본문은 읽다가 상한에서 끊는다.
    const undeclared = postRequest('/api/auth/login', { userId: 'u', password: 'p', padding: 'A'.repeat(64 * 1024) });
    expect((await login(undeclared)).status).toBe(413);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('상한 안의 잘못된 본문은 종전대로 400 이다', async () => {
    const response = await login(postRequest('/api/auth/login', { userId: 'u' }));

    expect(response.status).toBe(400);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('백엔드에 닿지 못하면 500 과 중개 오류 코드를 낸다', async () => {
    mockedPost.mockRejectedValue(new Error('connect ECONNREFUSED'));

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.code).toBe('LOGIN_PROXY_ERROR');
  });

  it('백엔드가 success=true 인데 토큰을 주지 않으면 쿠키를 심지 않는다', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ role: 'ROLE_USER' }),
      headers: {},
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));

    expect(setCookie(response, 'accessToken')).toBeNull();
    expect(response.status).toBe(502);
  });

  it('generated LoginRequest에 없는 필드를 upstream으로 전송하지 않는다', async () => {
    const response = await login(postRequest('/api/auth/login', {
      userId: 'u',
      password: 'p',
      accessToken: 'must-not-be-forwarded',
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      success: false,
      code: 'LOGIN_INVALID_REQUEST',
      message: LOGIN_ERROR_COPY,
    });
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('generated TokenResponse와 다른 200 upstream 응답은 fail-closed 하고 토큰을 쿠키로 심지 않는다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: 7 }),
      headers: {},
    });

    const response = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));

    expect(response.status).toBe(502);
    expect(setCookie(response, 'accessToken')).toBeNull();
    expect(JSON.stringify(await response.json())).not.toContain(token);
  });
});

describe('POST /api/auth/reissue', () => {
  it('새 토큰을 쿠키로만 재설정하고 바디로는 돌려주지 않는다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token }),
      headers: {},
    });

    const response = await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=rt' }));

    const body = await response.json();
    expect(body).toEqual({ success: true, data: authorization });
    expect(JSON.stringify(body)).not.toContain(token);
    expect(setCookie(response, 'accessToken')?.value).toBe(token);
  });

  it('백엔드 회전 refreshToken Set-Cookie 의 Path 를 BFF 경로(/api/auth)로 축소해 전달한다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token }),
      headers: {
        'set-cookie': ['refreshToken=rt-rotated; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Strict'],
      },
    });

    const response = await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=rt' }));

    expect(response.status).toBe(200);
    const refresh = setCookie(response, 'refreshToken');
    expect(refresh?.value).toBe('rt-rotated');
    expect(refresh?.attrs.get('path')).toBe('/api/auth');
  });

  it('재발급 쿠키 수명도 새 토큰 exp 를 따른다', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: tokenWithExp(inOneHour()) }),
      headers: {},
    });

    const response = await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=rt' }));

    const maxAge = Number(setCookie(response, 'accessToken')?.attrs.get('max-age'));
    expect(maxAge).toBeGreaterThan(3500);
    expect(maxAge).not.toBe(86400);
  });

  it('요청의 쿠키 헤더를 백엔드로 포워딩한다 (refreshToken 이 거기 있다)', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: tokenWithExp(inOneHour()) }),
      headers: {},
    });

    await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=rt-abc' }));

    const [, , config] = mockedPost.mock.calls[0]!;
    expect((config as { headers: Record<string, string> }).headers.Cookie).toContain('refreshToken=rt-abc');
    expect(mockedPost.mock.calls[0]![1]).toBeUndefined();
  });

  it('쿠키 자격과 함께 브라우저의 이중 제출 CSRF 헤더를 백엔드로 넘기고, 없으면 지어내지 않는다', async () => {
    mockedPost.mockResolvedValue({ status: 200, data: tokenEnvelope({ accessToken: tokenWithExp(inOneHour()) }), headers: {} });

    await reissue(postRequest('/api/auth/reissue', undefined,
      { cookie: 'refreshToken=rt-abc; XSRF-TOKEN=csrf-1', 'x-xsrf-token': 'csrf-1' }));
    await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=rt-abc' }));

    const headersOf = (call: number) => (mockedPost.mock.calls[call]![2] as { headers: Record<string, string> }).headers;
    expect(headersOf(0)['X-XSRF-TOKEN']).toBe('csrf-1');
    expect(headersOf(0).Cookie).toContain('XSRF-TOKEN=csrf-1');
    expect(headersOf(1)).not.toHaveProperty('X-XSRF-TOKEN');
  });

  it('리프레시 토큰이 만료되면 401은 보존하고 백엔드 원문은 숨긴다', async () => {
    const privateMessage = 'refresh token row 42 expired for private-user@example.test';
    mockedPost.mockRejectedValue(axiosError(401, {
      success: false,
      code: 'A003',
      message: privateMessage,
    }));

    const response = await reissue(postRequest('/api/auth/reissue'));
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toEqual({
      success: false,
      code: 'SESSION_EXPIRED',
      message: '세션이 종료되었습니다. 다시 로그인해 주세요.',
    });
    expect(JSON.stringify(body)).not.toContain(privateMessage);
    expect(setCookie(response, 'accessToken')).toBeNull();
  });

  it('다른 곳 로그인으로 대체된 경우(401 A010) SESSION_REPLACED 로 구분해 전달한다', async () => {
    const privateMessage = 'replaced by session for private-user@example.test';
    mockedPost.mockRejectedValue(axiosError(401, {
      success: false,
      code: 'A010',
      message: privateMessage,
    }));

    const response = await reissue(postRequest('/api/auth/reissue'));
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toEqual({
      success: false,
      code: 'SESSION_REPLACED',
      message: '다른 곳에서 로그인하여 현재 세션을 연장할 수 없습니다. 다시 로그인해 주세요.',
    });
    expect(JSON.stringify(body)).not.toContain(privateMessage);
    expect(setCookie(response, 'accessToken')).toBeNull();
  });

  it('403 응답이면 코드가 A010 이더라도 SESSION_EXPIRED 로 정규화한다', async () => {
    mockedPost.mockRejectedValue(axiosError(403, {
      success: false,
      code: 'A010',
      message: 'forbidden',
    }));

    const response = await reissue(postRequest('/api/auth/reissue'));
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('SESSION_EXPIRED');
  });

  it('백엔드 5xx의 원문과 응답 데이터를 클라이언트에 노출하지 않는다', async () => {
    const privateMessage = 'jdbc://internal-db/private-user failed';
    mockedPost.mockRejectedValue(axiosError(503, {
      success: false,
      code: 'INTERNAL-42',
      message: privateMessage,
    }));

    const response = await reissue(postRequest('/api/auth/reissue'));
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body).toEqual({
      success: false,
      code: 'REISSUE_PROXY_ERROR',
      message: '세션 연장 서비스에 일시적으로 연결할 수 없습니다.',
    });
    expect(JSON.stringify(body)).not.toContain(privateMessage);
  });

  it('200 응답이라도 새 accessToken이 없으면 실패를 정규화한다', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: { success: false, code: 'PRIVATE', message: 'internal session record missing' },
      headers: {},
    });

    const response = await reissue(postRequest('/api/auth/reissue'));

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      success: false,
      code: 'REISSUE_PROXY_ERROR',
      message: '세션 연장 서비스에 일시적으로 연결할 수 없습니다.',
    });
  });

  it('generated TokenResponse와 다른 재발급 응답은 fail-closed 하고 토큰을 노출하지 않는다', async () => {
    const token = tokenWithExp(inOneHour());
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: token, role: 7 }),
      headers: {},
    });

    const response = await reissue(postRequest('/api/auth/reissue'));

    expect(response.status).toBe(502);
    expect(setCookie(response, 'accessToken')).toBeNull();
    expect(JSON.stringify(await response.json())).not.toContain(token);
  });
});

describe('POST /api/auth/logout', () => {
  it('성공 시 accessToken·refreshToken·session_exp 및 MFA 쿠키를 모두 Secure·SameSite=Strict로 즉시 만료시킨다', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: successEnvelope('Logged out successfully'),
      headers: {},
    });

    const response = await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));

    expect(response.status).toBe(200);
    await expect(response.clone().json()).resolves.toEqual({ success: true, data: { cleared: true, serverLogout: 'confirmed' } });
    expectClearedAuthCookies(response, true);
  });

  it('쿠키의 accessToken 을 Bearer 헤더로 백엔드에 중개한다', async () => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: successEnvelope('Logged out successfully'),
      headers: {},
    });

    await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=tok-123' }));

    const [, , config] = mockedPost.mock.calls[0]!;
    expect((config as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer tok-123');
  });

  it('X-Logout-Scope: local 요청은 백엔드 로그아웃을 부르지 않고 현재 브라우저 쿠키만 만료한다', async () => {
    const response = await logout(postRequest('/api/auth/logout', undefined, {
      cookie: 'accessToken=tok-123; refreshToken=rt-123',
      'x-logout-scope': 'local',
    }));

    expect(mockedPost).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    // 서버에 요청하지 않았다는 것을 '확인됨'과 구분한다 — 대체된 세션의 정리는 새 로그인을 건드리지 않는다.
    await expect(response.clone().json()).resolves.toEqual({ success: true, data: { cleared: true, serverLogout: 'not-requested' } });
    expectClearedAuthCookies(response, true);
  });

  it('쿠키 자격과 함께 브라우저의 이중 제출 CSRF 헤더를 백엔드로 넘긴다', async () => {
    mockedPost.mockResolvedValue({ status: 200, data: successEnvelope('Logged out successfully'), headers: {} });

    await logout(postRequest('/api/auth/logout', undefined,
      { cookie: 'refreshToken=rt; XSRF-TOKEN=csrf-2', 'x-xsrf-token': 'csrf-2' }));

    const [, , config] = mockedPost.mock.calls[0]!;
    expect((config as { headers: Record<string, string> }).headers['X-XSRF-TOKEN']).toBe('csrf-2');
  });

  it('백엔드가 실패해도 accessToken·refreshToken·session_exp 및 MFA 쿠키를 Secure·SameSite=Strict로 즉시 만료시킨다 (fail-safe)', async () => {
    mockedPost.mockRejectedValue(axiosError(500, { success: false }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));

    // ⑤ 여기서 쿠키가 남으면 사용자는 로그아웃했다고 믿는데 세션이 살아 있다.
    expect(response.status).toBe(200);
    // 쿠키는 지웠지만 서버 쪽 처리는 모른다 — 성공과 같은 응답을 주면 호출한 쪽이 둘을 가를 길이 없다.
    await expect(response.clone().json()).resolves.toEqual({
      success: true,
      data: { cleared: true, serverLogout: 'unconfirmed' },
    });
    expectClearedAuthCookies(response, true);
    consoleError.mockRestore();
  });

  // 서버의 리프레시 토큰 폐기가 끝났는지 모르는 로그아웃은 기록에 남아야 한다 — 다만 자격과 upstream 본문은 싣지 않는다.
  it('백엔드 로그아웃 실패를 요약으로만 기록한다 — 토큰·쿠키·upstream 본문은 남기지 않는다', async () => {
    const privateMessage = 'jdbc:postgresql://internal-db/users/42?token=secret';
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockedPost.mockRejectedValue(axiosError(503, { success: false, code: 'INTERNAL_AUTH_TRACE', message: privateMessage }));

    await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=tok-private-1; refreshToken=rt-private-2' }));

    expect(consoleError).toHaveBeenCalledTimes(1);
    const [label, summary] = consoleError.mock.calls[0]!;
    expect(String(label)).toContain('[auth-logout]');
    expect(summary).toMatchObject({ status: 503 });
    const logged = JSON.stringify(consoleError.mock.calls[0]);
    for (const secret of ['tok-private-1', 'rt-private-2', privateMessage]) expect(logged).not.toContain(secret);
    consoleError.mockRestore();
  });

  it('백엔드 로그아웃이 성공하면 기록하지 않는다', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockedPost.mockResolvedValue({ status: 200, data: successEnvelope('Logged out successfully'), headers: {} });

    await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each([
    {
      caseName: 'development + 명시적 HTTP loopback opt-in 에서만 만료 쿠키의 Secure 를 생략한다',
      nodeEnv: 'development',
      expectedSecure: false,
    },
    {
      caseName: 'production 에서는 loopback opt-in 이 있어도 만료 쿠키에 Secure 를 강제한다',
      nodeEnv: 'production',
      expectedSecure: true,
    },
  ])('$caseName', async ({ nodeEnv, expectedSecure }) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    vi.stubEnv('ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE', 'true');
    mockedPost.mockResolvedValue({ status: 200, data: successEnvelope('Logged out successfully'), headers: {} });

    const response = await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));

    expect(response.status).toBe(200);
    expectClearedAuthCookies(response, expectedSecure);
  });

  it('upstream 로그아웃 payload를 로컬 응답으로 포워딩하지 않는다', async () => {
    const privateValue = 'internal-session-token';
    mockedPost.mockResolvedValue({
      status: 200,
      data: successEnvelope({ token: privateValue }),
      headers: {},
    });

    const response = await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));
    const body = await response.json();

    // 생성 계약과 다른 본문은 서버 처리의 확인으로 치지 않는다.
    expect(body).toEqual({ success: true, data: { cleared: true, serverLogout: 'unconfirmed' } });
    expect(JSON.stringify(body)).not.toContain(privateValue);
  });
});

describe('인증 BFF 응답 Cache-Control: no-store 계약', () => {
  it('login(실패), reissue(성공·실패), logout(성공·실패) 모두 no-store 헤더를 반환한다', async () => {
    mockedPost.mockRejectedValueOnce(axiosError(401, { message: 'denied' }));
    const loginFail = await login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }));
    expect(loginFail.headers.get('cache-control')).toBe('no-store');

    mockedPost.mockResolvedValueOnce({
      status: 200,
      data: tokenEnvelope({ accessToken: tokenWithExp(inOneHour()) }),
      headers: {},
    });
    const reissueOk = await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=r' }));
    expect(reissueOk.headers.get('cache-control')).toBe('no-store');

    mockedPost.mockRejectedValueOnce(axiosError(401, { message: 'expired' }));
    const reissueFail = await reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=r' }));
    expect(reissueFail.headers.get('cache-control')).toBe('no-store');

    mockedPost.mockResolvedValueOnce({ status: 200, data: { success: true }, headers: {} });
    const logoutOk = await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));
    expect(logoutOk.headers.get('cache-control')).toBe('no-store');

    mockedPost.mockRejectedValueOnce(axiosError(500, { message: 'err' }));
    const logoutFail = await logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t' }));
    expect(logoutFail.headers.get('cache-control')).toBe('no-store');
  });
});

/**
 * [2026-09-14 ADR-0019 · GAP-SEC-004] 인증 BFF 는 백엔드를 서버에서 부르므로 사용자 IP 를 싣지 않으면 로그인 IP
 * 제한 정책·로그인 IP 기록·요청 제한이 Next 주소 하나로 판정된다. 앞단 프록시가 헤더를 덮어쓰는 형상에서만 싣는다.
 */
describe.each([
  { name: 'login', call: () => login(postRequest('/api/auth/login', { userId: 'u', password: 'p' }, { 'x-forwarded-for': '203.0.113.9' })) },
  { name: 'reissue', call: () => reissue(postRequest('/api/auth/reissue', undefined, { cookie: 'refreshToken=r', 'x-forwarded-for': '203.0.113.9' })) },
  { name: 'logout', call: () => logout(postRequest('/api/auth/logout', undefined, { cookie: 'accessToken=t', 'x-forwarded-for': '203.0.113.9' })) },
])('$name Route Handler의 사용자 IP 전달', ({ call }) => {
  beforeEach(() => {
    mockedPost.mockResolvedValue({
      status: 200,
      data: tokenEnvelope({ accessToken: tokenWithExp(inOneHour()), role: 'ROLE_USER' }),
      headers: {},
    });
  });

  it('신뢰 앞단 프록시 형상이면 받은 사용자 IP 를 백엔드로 넘긴다', async () => {
    vi.stubEnv('TRUSTED_EDGE_PROXY', 'true');
    await call();

    const [, , config] = mockedPost.mock.calls[0]!;
    expect((config as { headers: Record<string, string> }).headers['X-Forwarded-For']).toBe('203.0.113.9');
  });

  it('신뢰 앞단 프록시가 없으면 넘기지 않는다 — 직접 공개된 Next 에서는 위조 값일 수 있다', async () => {
    await call();

    const [, , config] = mockedPost.mock.calls[0]!;
    expect((config as { headers: Record<string, string> }).headers['X-Forwarded-For']).toBeUndefined();
  });
});
