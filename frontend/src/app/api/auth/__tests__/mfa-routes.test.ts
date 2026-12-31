// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import axios from 'axios';
import { POST, GET } from '../mfa/[...path]/route';
import { authenticationResponse } from '@/lib/auth/auth-session-response';

vi.mock('axios', () => ({ default: { post: vi.fn(), get: vi.fn(), isAxiosError: (value: unknown) => !!value && typeof value === 'object' && 'response' in value } }));
const challenge = 'c'.repeat(43);
const replacement = 'r'.repeat(43);
const csrfToken = 'csrf-fixture-token';
const csrfCookie = `XSRF-TOKEN=${csrfToken}`;
const expiry = () => new Date(Date.now() + 240_000).toISOString();
const envelope = (data: unknown) => ({ success: true, status: 200, code: 'SUCCESS', message: 'ok', data, timestamp: '2026-09-28T00:00:00' });
const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split('/') }) });
const request = (path: string, body: unknown, cookie = `mfa_challenge=${challenge}; accessToken=stale-access`) => new NextRequest(`https://example.test/api/auth/mfa/${path}`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Origin: 'https://example.test',
    'X-XSRF-TOKEN': csrfToken,
    cookie: cookie ? `${cookie}; ${csrfCookie}` : csrfCookie,
  },
  body: JSON.stringify(body),
});

describe('MFA BFF restricted session boundary', () => {
  beforeEach(() => vi.clearAllMocks());

  it('bounds authenticated status lookups and forwards request cancellation', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(new Error('synthetic-private-timeout'));
    const incoming = new NextRequest('https://example.test/api/auth/mfa/status', { headers: { cookie: 'accessToken=fixture' } });
    const response = await GET(incoming, ctx('status'));
    expect(axios.get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ timeout: 15_000, signal: expect.any(AbortSignal) }));
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain('synthetic-private-timeout');
  });

  it('bounds challenge verification and forwards request cancellation', async () => {
    vi.mocked(axios.post).mockRejectedValueOnce(new Error('synthetic-private-timeout'));
    const incoming = request('verify', { code: '012345' });
    const response = await POST(incoming, ctx('verify'));
    expect(axios.post).toHaveBeenCalledWith(expect.any(String), expect.anything(), expect.objectContaining({ timeout: 15_000, signal: expect.any(AbortSignal) }));
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain('synthetic-private-timeout');
  });

  it('binds only an expiring restricted cookie and omits every token from challenge JSON', async () => {
    const response = authenticationResponse(request('verify', {}), {
      authenticationStage: 'MFA_REQUIRED', mfaChallenge: challenge, mfaChallengeExpiresAt: expiry(),
      groups: [], permissions: [], authorizationVersion: 'v1', role: null, accessToken: null,
    });
    const json = JSON.stringify(await response.json());
    expect(json).not.toContain(challenge);
    expect(json).not.toContain('accessToken');
    const cookie = response.headers.getSetCookie().find(value => value.startsWith(`mfa_challenge=${challenge}`))!;
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('Secure'); expect(cookie).toContain('SameSite=strict'); expect(cookie).toContain('Path=/api/auth');
    for (const [name, expectedPath] of [
      ['accessToken', '/'],
      ['refreshToken', '/api/auth'],
      ['session_exp', '/'],
    ] as const) {
      const raw = response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))!;
      expect(raw).toContain('Secure');
      expect(raw).toContain('SameSite=strict');
      expect(raw).toContain(`Path=${expectedPath}`);
      expect(raw).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      if (name === 'session_exp') expect(raw).not.toContain('HttpOnly');
      else expect(raw).toContain('HttpOnly');
    }
    expect(response.cookies.get('accessToken')?.value).toBe('');
    expect(response.cookies.get('refreshToken')?.value).toBe('');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('enrollment/start 와 disable 에서도 만료된 세션·MFA 쿠키에 Secure 와 SameSite=strict 를 유지한다', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({ data: envelope({
      secret: 'LOCALKEY', otpauthUri: 'otpauth://totp/fixture', challengeToken: replacement, expiresAt: expiry(),
    }), headers: {} });
    const startResponse = await POST(
      request('enrollment/start', { password: 'synthetic-password-fixture' }, 'accessToken=session'),
      ctx('enrollment/start'),
    );
    expect(startResponse.status).toBe(200);
    for (const [name, expectedPath, expectedHttpOnly] of [
      ['accessToken', '/', true],
      ['refreshToken', '/api/auth', true],
      ['session_exp', '/', false],
      ['mfa_reauth', '/api/auth', true],
    ] as const) {
      const raw = startResponse.headers.getSetCookie().find(value => value.startsWith(`${name}=`));
      expect(raw, `${name} 만료 쿠키 미설정`).toBeDefined();
      expect(raw).toContain('Secure');
      expect(raw).toContain('SameSite=strict');
      expect(raw).toContain(`Path=${expectedPath}`);
      expect(raw).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      if (expectedHttpOnly) expect(raw).toContain('HttpOnly');
      else expect(raw).not.toContain('HttpOnly');
    }

    vi.mocked(axios.post).mockResolvedValueOnce({ data: envelope(null), headers: {} });
    const disableResponse = await POST(
      request('disable', {}, `accessToken=session; mfa_reauth=${'p'.repeat(43)}`),
      ctx('disable'),
    );
    expect(disableResponse.status).toBe(200);
    for (const [name, expectedPath, expectedHttpOnly] of [
      ['accessToken', '/', true],
      ['refreshToken', '/api/auth', true],
      ['session_exp', '/', false],
      ['mfa_challenge', '/api/auth', true],
      ['mfa_reauth', '/api/auth', true],
    ] as const) {
      const raw = disableResponse.headers.getSetCookie().find(value => value.startsWith(`${name}=`));
      expect(raw, `${name} 만료 쿠키 미설정`).toBeDefined();
      expect(raw).toContain('Secure');
      expect(raw).toContain('SameSite=strict');
      expect(raw).toContain(`Path=${expectedPath}`);
      expect(raw).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
      if (expectedHttpOnly) expect(raw).toContain('HttpOnly');
      else expect(raw).not.toContain('HttpOnly');
    }
  });

  it.each(['enrollment/prepare', 'enrollment/confirm', 'verify'])('injects cookie proof for %s without forwarding a stale access JWT', async path => {
    const data = path === 'enrollment/prepare'
      ? { secret: 'LOCALKEY', otpauthUri: 'otpauth://totp/fixture', challengeToken: replacement, expiresAt: expiry() }
      : { authenticationStage: 'ENROLLMENT_REQUIRED', mfaChallenge: replacement, mfaChallengeExpiresAt: expiry(), groups: [], permissions: [], authorizationVersion: 'v1', role: null, accessToken: null };
    vi.mocked(axios.post).mockResolvedValue({ data: envelope(data), headers: {} });
    const result = await POST(request(path, path === 'enrollment/prepare' ? {} : { code: '012345' }), ctx(path));
    expect(result.status).toBe(200);
    expect(axios.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ challengeToken: challenge }), expect.objectContaining({ headers: expect.not.objectContaining({ Authorization: expect.anything() }) }));
    expect(JSON.stringify(await result.json())).not.toContain(replacement);
  });

  // 사이트 전체 2단계 인증: 조회는 변경 이력이 없으면 null 로 고정하고, 변경은 요청자의 세션·제한 쿠키를 건드리지 않는다.
  it('reads and changes the site-wide policy without touching the caller session or restricted cookies', async () => {
    const policy = { enabled: true, protectedRequired: true, available: true, enrolledAccounts: 3, requiredAccounts: 2, requiredNotEnrolled: 1 };
    vi.mocked(axios.get).mockResolvedValueOnce({ data: envelope(policy), headers: {} });
    const read = await GET(new NextRequest('https://example.test/api/auth/mfa/site-policy', { headers: { cookie: 'accessToken=fixture' } }), ctx('site-policy'));
    expect(read.status).toBe(200);
    expect(vi.mocked(axios.get).mock.calls[0]![0]).toSatisfy((url: string) => url.endsWith('/auth/mfa/site-policy'));
    expect(await read.json()).toEqual({ success: true, data: { ...policy, changedAt: null, changedBy: null } });
    expect(read.headers.get('Cache-Control')).toBe('no-store');

    const changed = { ...policy, enabled: false, changedAt: '2026-12-04T06:10:00Z', changedBy: 'policy.admin' };
    vi.mocked(axios.post).mockResolvedValueOnce({ data: envelope(changed), headers: {} });
    const off = await POST(request('site-policy', { enabled: false, password: 'synthetic-password-fixture', code: '012345' }, 'accessToken=session'), ctx('site-policy'));
    expect(off.status).toBe(200);
    expect(vi.mocked(axios.post).mock.calls[0]![0]).toSatisfy((url: string) => url.endsWith('/auth/mfa/site-policy'));
    expect(vi.mocked(axios.post).mock.calls[0]![1]).toEqual({ enabled: false, password: 'synthetic-password-fixture', code: '012345' });
    expect(await off.json()).toEqual({ success: true, data: changed });
    expect(off.headers.getSetCookie()).toEqual([]);

    // 끄는 요청은 인증앱 코드 없이 보낼 수 없고, 켜는 요청은 코드를 받지 않는다 — 형식이 어긋나면 서버로 보내지 않는다.
    vi.mocked(axios.post).mockClear();
    for (const body of [{ enabled: false, password: 'p' }, { enabled: true, password: 'p', code: '012345' }, { enabled: true }, { password: 'p' }]) {
      expect((await POST(request('site-policy', body, 'accessToken=session'), ctx('site-policy'))).status).toBe(400);
    }
    expect((await POST(request('site-policy', { enabled: true, password: 'p' }, ''), ctx('site-policy'))).status).toBe(401);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('passes a site-policy conflict through as 409 and a rejected confirmation as 401 without upstream detail', async () => {
    for (const [status, expected] of [[409, '현재 2단계 인증 설정에서는 이 요청을 처리할 수 없습니다'], [401, '추가 인증을 완료하지 못했습니다']] as const) {
      vi.mocked(axios.post).mockRejectedValueOnce({ response: { status, data: { message: 'upstream-private-detail' } } });
      const response = await POST(request('site-policy', { enabled: true, password: 'synthetic-password-fixture' }, 'accessToken=session'), ctx('site-policy'));
      expect(response.status).toBe(status);
      const text = JSON.stringify(await response.json());
      expect(text).toContain(expected);
      expect(text).not.toContain('upstream-private-detail');
    }
  });

  it('passes a 409 through only when the site-wide setting caused it, so a lock conflict is not reported as a setting change', async () => {
    vi.mocked(axios.post).mockRejectedValueOnce({ response: { status: 409, data: { code: 'MFA409' } } });
    expect((await POST(request('verify', { recoveryCode: 'r'.repeat(22) }), ctx('verify'))).status).toBe(409);
    vi.mocked(axios.post).mockRejectedValueOnce({ response: { status: 409, data: { code: 'C013' } } });
    const conflict = await POST(request('verify', { code: '012345' }), ctx('verify'));
    expect(conflict.status).toBe(502);
    expect(JSON.stringify(await conflict.json())).toContain('일시적으로 연결할 수 없습니다');
  });

  it('rejects caller-controlled challenge tokens, unknown fields, and expired cookies before transport', async () => {
    expect((await POST(request('verify', { code: '012345', challengeToken: 'attacker' }), ctx('verify'))).status).toBe(400);
    expect((await POST(request('verify', { code: '012345' }, ''), ctx('verify'))).status).toBe(401);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('rejects an oversized body without reading it and before transport', async () => {
    const declared = new NextRequest('https://example.test/api/auth/mfa/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Origin: 'https://example.test', 'X-XSRF-TOKEN': csrfToken,
        cookie: `mfa_challenge=${challenge}; ${csrfCookie}`, 'content-length': String(48 * 1024 * 1024),
      },
      body: JSON.stringify({ code: '012345' }),
    });
    const response = await POST(declared, ctx('verify'));
    expect(response.status).toBe(413);
    expect(declared.bodyUsed).toBe(false);
    expect(response.headers.get('cache-control')).toBe('no-store');

    // 길이를 선언하지 않은 큰 본문은 읽다가 상한에서 끊는다.
    expect((await POST(request('verify', { code: '012345', padding: 'A'.repeat(64 * 1024) }), ctx('verify'))).status).toBe(413);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('requires recent proof for recovery approval and keeps references bounded', async () => {
    expect((await POST(request('recovery/admin', { esntlId: 'target', verificationReference: 'TICKET-123' }, 'accessToken=session'), ctx('recovery/admin'))).status).toBe(401);
    expect((await POST(request('recovery/admin', { esntlId: 'target', verificationReference: 'name@example.test' }, 'accessToken=session; mfa_reauth=proof'), ctx('recovery/admin'))).status).toBe(400);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('rejects cross-origin, missing Origin, and missing/mismatched CSRF requests and unauthenticated status requests', async () => {
    const cross = new NextRequest('https://example.test/api/auth/mfa/verify', {
      method: 'POST',
      headers: { Origin: 'https://elsewhere.test', 'X-XSRF-TOKEN': csrfToken, cookie: csrfCookie },
      body: '{}',
    });
    const noOrigin = new NextRequest('https://example.test/api/auth/mfa/verify', {
      method: 'POST',
      headers: { 'X-XSRF-TOKEN': csrfToken, cookie: csrfCookie },
      body: '{}',
    });
    const noHeader = new NextRequest('https://example.test/api/auth/mfa/verify', {
      method: 'POST',
      headers: { Origin: 'https://example.test', cookie: csrfCookie },
      body: '{}',
    });
    const noCookie = new NextRequest('https://example.test/api/auth/mfa/verify', {
      method: 'POST',
      headers: { Origin: 'https://example.test', 'X-XSRF-TOKEN': csrfToken },
      body: '{}',
    });
    const mismatched = new NextRequest('https://example.test/api/auth/mfa/verify', {
      method: 'POST',
      headers: { Origin: 'https://example.test', 'X-XSRF-TOKEN': 'other-token', cookie: csrfCookie },
      body: '{}',
    });
    expect((await POST(cross, ctx('verify'))).status).toBe(403);
    expect((await POST(noOrigin, ctx('verify'))).status).toBe(403);
    expect((await POST(noHeader, ctx('verify'))).status).toBe(403);
    expect((await POST(noCookie, ctx('verify'))).status).toBe(403);
    expect((await POST(mismatched, ctx('verify'))).status).toBe(403);
    expect((await GET(new NextRequest('https://example.test/api/auth/mfa/status'), ctx('status'))).status).toBe(401);
    expect(axios.post).not.toHaveBeenCalled(); expect(axios.get).not.toHaveBeenCalled();
  });

  it.each(['http://127.0.0.1:3001', 'http://[::1]:3001'])('accepts the actual same origin when Next normalizes %s', async origin => {
    const local = new NextRequest(`${origin}/api/auth/mfa/enrollment/start`, {
      method: 'POST', headers: { Origin: origin, Host: new URL(origin).host, 'X-XSRF-TOKEN': csrfToken, cookie: `accessToken=fixture-session; ${csrfCookie}` },
      body: JSON.stringify({ password: 'synthetic-password-fixture' }),
    });
    expect(local.nextUrl.hostname).toBe('localhost');
    expect(local.nextUrl.origin).not.toBe(origin);
    vi.mocked(axios.post).mockResolvedValue({ data: envelope({
      secret: 'LOCALKEY', otpauthUri: 'otpauth://totp/fixture', challengeToken: replacement, expiresAt: expiry(),
    }), headers: {} });
    expect((await POST(local, ctx('enrollment/start'))).status).toBe(200);
    expect(axios.post).toHaveBeenCalledOnce();
  });

  it.each([
    ['https://example.test', 'elsewhere.test', 'https://elsewhere.test', {}],
    ['https://example.test', 'example.test:444', 'https://example.test:444', {}],
    ['http://127.0.0.1:3001', '127.0.0.1:3001', 'http://localhost:3001', {}],
    ['http://127.0.0.1:3001', '127.0.0.1:3001', 'http://127.0.0.1:3002', {}],
    ['https://example.test', 'example.test,elsewhere.test', 'https://example.test', {}],
    ['https://example.test', 'example.test:0', 'https://example.test:0', {}],
    ['https://example.test', 'example.test:65536', 'https://example.test', {}],
    ['https://example.test', 'example.test/path', 'https://example.test', {}],
    ['https://example.test', 'attacker@example.test', 'https://example.test', {}],
    ['https://example.test', 'example.test', 'https://elsewhere.test', { 'x-forwarded-host': 'elsewhere.test' }],
    ['http://example.test', 'example.test', 'https://example.test', { 'x-forwarded-proto': 'https' }],
  ] as const)('rejects inconsistent request origin/host/port and untrusted forwarded overrides (%s, %s, %s)', async (url, host, origin, forwarded) => {
    const denied = new NextRequest(`${url}/api/auth/mfa/enrollment/start`, {
      method: 'POST', headers: { Host: host, Origin: origin, 'X-XSRF-TOKEN': csrfToken, cookie: `accessToken=fixture-session; ${csrfCookie}`, ...forwarded },
      body: JSON.stringify({ password: 'synthetic-password-fixture' }),
    });
    expect((await POST(denied, ctx('enrollment/start'))).status).toBe(403);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('uses the established HTTPS request scheme for a TLS-terminated request and keeps cookies Secure', async () => {
    const secured = new NextRequest('https://example.test/api/auth/mfa/enrollment/start', {
      method: 'POST', headers: { Origin: 'https://example.test', Host: 'example.test', 'X-XSRF-TOKEN': csrfToken,
        'x-forwarded-host': 'example.test', 'x-forwarded-proto': 'https', cookie: `accessToken=fixture-session; ${csrfCookie}` },
      body: JSON.stringify({ password: 'synthetic-password-fixture' }),
    });
    vi.mocked(axios.post).mockResolvedValue({ data: envelope({
      secret: 'LOCALKEY', otpauthUri: 'otpauth://totp/fixture', challengeToken: replacement, expiresAt: expiry(),
    }), headers: {} });
    const response = await POST(secured, ctx('enrollment/start'));
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().find(value => value.startsWith('mfa_challenge='))).toContain('Secure');
  });

  // The standalone server (Docker HOSTNAME=0.0.0.0) gives route handlers its bind address as the request URL;
  // with x-forwarded-proto https from the TLS proxy it becomes https://0.0.0.0:3000.
  const wildcardRequest = (url: string, headers: Record<string, string>) => new NextRequest(`${url}/api/auth/mfa/enrollment/prepare`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}',
  });

  it.each(['https://0.0.0.0:3000', 'https://[::]:3000'])('accepts the browser origin behind a TLS proxy when the server binds the wildcard %s', async url => {
    vi.mocked(axios.post).mockResolvedValue({ data: envelope({
      secret: 'LOCALKEY', otpauthUri: 'otpauth://totp/fixture', challengeToken: replacement, expiresAt: expiry(),
    }), headers: {} });
    const response = await POST(wildcardRequest(url, {
      Origin: 'https://www.example.test', Host: 'www.example.test', 'x-forwarded-proto': 'https',
      'X-XSRF-TOKEN': csrfToken, cookie: `mfa_challenge=${challenge}; ${csrfCookie}`,
    }), ctx('enrollment/prepare'));
    expect(response.status).toBe(200);
    expect(axios.post).toHaveBeenCalledOnce();
  });

  it.each([
    ['https://0.0.0.0:3000', 'www.example.test', 'https://elsewhere.test', true],
    ['https://0.0.0.0:3000', 'www.example.test', 'https://www.example.test:444', true],
    ['http://0.0.0.0:3000', 'www.example.test', 'https://www.example.test', true],
    ['https://0.0.0.0:3000', 'www.example.test', 'http://www.example.test', true],
    ['https://0.0.0.0:3000', 'www.example.test,elsewhere.test', 'https://www.example.test', true],
    ['https://0.0.0.0:3000', 'www.example.test', 'https://www.example.test', false],
  ] as const)('keeps rejecting mismatched origin, scheme, host, or CSRF behind a wildcard bind (%s, %s, %s, csrf=%s)', async (url, host, origin, csrf) => {
    const denied = wildcardRequest(url, {
      Origin: origin, Host: host, ...(csrf ? { 'X-XSRF-TOKEN': csrfToken } : {}), cookie: `mfa_challenge=${challenge}; ${csrfCookie}`,
    });
    expect((await POST(denied, ctx('enrollment/prepare'))).status).toBe(403);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('rejects an already expired challenge returned by upstream', () => {
    expect(() => authenticationResponse(request('verify', {}), { authenticationStage: 'MFA_REQUIRED', mfaChallenge: 'opaque', mfaChallengeExpiresAt: '2000-01-01T00:00:00Z', groups: [], permissions: [], authorizationVersion: 'v1', role: null, accessToken: null })).toThrow();
  });

  it('uses /api/v1/auth cookie path for MFA restricted cookies on the alias route', async () => {
    const aliasRequest = (path: string, body: unknown, cookie = `mfa_challenge=${challenge}; accessToken=stale-access`) =>
      new NextRequest(`https://example.test/api/v1/auth/mfa/${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://example.test',
          'X-XSRF-TOKEN': csrfToken,
          cookie: cookie ? `${cookie}; ${csrfCookie}` : csrfCookie,
        },
        body: JSON.stringify(body),
      });

    const challengeResponse = authenticationResponse(aliasRequest('verify', {}), {
      authenticationStage: 'MFA_REQUIRED', mfaChallenge: challenge, mfaChallengeExpiresAt: expiry(),
      groups: [], permissions: [], authorizationVersion: 'v1', role: null, accessToken: null,
    });
    const issuedChallenge = challengeResponse.headers.getSetCookie().find(value => value.startsWith(`mfa_challenge=${challenge}`))!;
    expect(issuedChallenge).toContain('Path=/api/v1/auth');
    expect(challengeResponse.headers.getSetCookie().find(value => value.startsWith('refreshToken='))).toContain('Path=/api/v1/auth');

    vi.mocked(axios.post).mockResolvedValueOnce({ data: envelope({
      secret: 'LOCALKEY', otpauthUri: 'otpauth://totp/fixture', challengeToken: replacement, expiresAt: expiry(),
    }), headers: {} });
    const startResponse = await POST(
      aliasRequest('enrollment/start', { password: 'synthetic-password-fixture' }, 'accessToken=session'),
      ctx('enrollment/start'),
    );
    expect(startResponse.status).toBe(200);
    expect(startResponse.headers.getSetCookie().find(value => value.startsWith(`mfa_challenge=${replacement}`))).toContain('Path=/api/v1/auth');
    expect(startResponse.headers.getSetCookie().find(value => value.startsWith('mfa_reauth='))).toContain('Path=/api/v1/auth');

    vi.mocked(axios.post).mockResolvedValueOnce({ data: envelope(null), headers: {} });
    const disableResponse = await POST(
      aliasRequest('disable', {}, `accessToken=session; mfa_reauth=${'p'.repeat(43)}`),
      ctx('disable'),
    );
    expect(disableResponse.status).toBe(200);
    expect(disableResponse.headers.getSetCookie().find(value => value.startsWith('mfa_challenge='))).toContain('Path=/api/v1/auth');
    expect(disableResponse.headers.getSetCookie().find(value => value.startsWith('mfa_reauth='))).toContain('Path=/api/v1/auth');
  });
});
