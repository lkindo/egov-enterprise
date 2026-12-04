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
    for (const name of ['accessToken', 'refreshToken', 'session_exp']) {
      const raw = response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))!;
      expect(raw).toContain('Secure');
      expect(raw).toContain('SameSite=strict');
      expect(raw).toContain('Path=/');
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
      ['refreshToken', '/', true],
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
      ['refreshToken', '/', true],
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

  it('rejects caller-controlled challenge tokens, unknown fields, and expired cookies before transport', async () => {
    expect((await POST(request('verify', { code: '012345', challengeToken: 'attacker' }), ctx('verify'))).status).toBe(400);
    expect((await POST(request('verify', { code: '012345' }, ''), ctx('verify'))).status).toBe(401);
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
});
