// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import axios from 'axios';
import { safeLoginFailure } from '@/lib/auth/login-error';
import { POST } from '../login/sso/[...path]/route';
import { POST as aliasPost } from '../../v1/auth/login/sso/[...path]/route';

vi.mock('axios', () => ({ default: { post: vi.fn(), isAxiosError: (value: unknown) => !!value && typeof value === 'object' && 'response' in value } }));
const post = vi.mocked(axios.post);
const TICKET = 'sealed-ticket-fixture';
const answer = { code: 'code-fixture', state: 'state-fixture' };
const envelope = (data: unknown) => ({ success: true, status: 200, code: 'SUCCESS', message: 'ok', data, timestamp: '2026-12-28T00:00:00' });
const started = () => ({ data: envelope({ authorizationUrl: 'https://idp.example.test/authorize?state=s', ticket: TICKET, expiresAt: new Date(Date.now() + 600_000).toISOString() }), headers: {} });
const token = () => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'ES256' })}.${part({ exp: Math.floor(Date.now() / 1000) + 3600 })}.signature`;
};
const rejectedWith = (status: number, data: unknown = { message: 'internal-detail' }) => Object.assign(new Error('upstream'), { response: { status, data } });
const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split('/') }) });
const request = (path: string, body: unknown, cookie = '', headers: Record<string, string> = {}) => new NextRequest(`https://example.test/api/auth/login/sso/${path}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'https://example.test', 'X-XSRF-TOKEN': 'csrf', cookie: `XSRF-TOKEN=csrf; ${cookie}`, ...headers },
  body: JSON.stringify(body),
});
const send = (path: string, body: unknown, cookie?: string, headers?: Record<string, string>) => POST(request(path, body, cookie, headers), ctx(path));
const setCookie = (response: Response, name: string) => response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
const expectTicketCleared = (response: Response) => {
  const cookie = setCookie(response, 'sso_ticket');
  for (const part of ['sso_ticket=;', 'Expires=Thu, 01 Jan 1970', 'Path=/api/auth', 'HttpOnly', 'Secure']) expect(cookie).toContain(part);
};

describe('통합로그인 BFF', () => {
  beforeEach(() => vi.clearAllMocks());

  it('표는 스크립트가 읽을 수 없는 쿠키에만 두고 화면에는 옮겨 갈 주소만 준다', async () => {
    post.mockResolvedValue(started());
    const response = await send('start', {}, 'accessToken=old');
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ success: true, data: { authorizationUrl: 'https://idp.example.test/authorize?state=s' } });
    expect(body).not.toContain(TICKET);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    for (const part of [`sso_ticket=${TICKET}`, 'HttpOnly', 'Secure', 'SameSite=strict', 'Path=/api/auth']) expect(setCookie(response, 'sso_ticket')).toContain(part);
    expect(post.mock.calls[0]?.[2]?.headers).not.toHaveProperty('Authorization');
  });

  it('완료하면 비밀번호 로그인과 같은 세션 쿠키를 주고 표와 토큰을 본문에 싣지 않는다', async () => {
    const accessToken = token();
    const refresh = 'refreshToken=fixture; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Strict';
    post.mockResolvedValue({ data: envelope({ accessToken, role: 'ROLE_USER', groups: ['ROLE_USER'], permissions: [], authorizationVersion: 'v1' }), headers: { 'set-cookie': [refresh] } });
    const response = await send('complete', answer, `sso_ticket=${TICKET}`);
    expect(response.status).toBe(200);
    expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/auth\/login\/sso\/complete$/), { ...answer, ticket: TICKET }, expect.anything());
    expect(await response.text()).not.toContain(accessToken);
    expect(setCookie(response, 'accessToken')).toContain('HttpOnly');
    expect(setCookie(response, 'refreshToken')).toContain('refreshToken=fixture');
    expectTicketCleared(response);
  });

  it.each([401, 404, 500])('완료의 거절(%i)은 백엔드의 문구를 싣지 않고 비밀번호 로그인의 실패와 같은 모양으로 답하며, 나중에 시작한 탭의 표를 지우지 않는다', async (status) => {
    post.mockRejectedValue(rejectedWith(status));
    const response = await send('complete', answer, `sso_ticket=${TICKET}`);
    const body = await response.text();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(JSON.parse(body)).toEqual(safeLoginFailure(status === 500 ? 502 : status).body);
    expect(body).not.toContain('internal-detail');
    expect(setCookie(response, 'sso_ticket')).toBeUndefined();
  });

  it('쿠키가 없으면 인증 서버의 답을 백엔드로 보내지 않는다', async () => {
    expect((await send('complete', answer)).status).toBe(401);
    expect((await send('link/complete', answer, 'accessToken=a')).status).toBe(401);
    expect(post).not.toHaveBeenCalled();
  });

  it('잇기와 끊기는 로그인한 사람의 요청만 받고, 끊으면 세션 쿠키도 지운다', async () => {
    expect((await send('link/start', { password: 'p' })).status).toBe(401);
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce({ data: envelope(null), headers: {} });
    const response = await send('link/remove', { password: 'p', code: '012345' }, 'accessToken=session');
    expect(await response.json()).toEqual({ success: true, data: { completed: true } });
    expect(post.mock.calls[0]?.[1]).toEqual({ password: 'p', code: '012345' });
    expect(post.mock.calls[0]?.[2]?.headers).toMatchObject({ Authorization: 'Bearer session' });
    expect(setCookie(response, 'accessToken')).toContain('Expires=Thu, 01 Jan 1970');
  });

  it('잇기를 마치면 외부 신원을 싣지 않고 표를 지운다', async () => {
    post.mockResolvedValueOnce({ data: envelope({ linked: true, linkedAt: '2026-12-28T10:00:00', codeRequired: false }), headers: {} });
    const response = await send('link/complete', answer, `accessToken=session; sso_ticket=${TICKET}`);
    expect(await response.json()).toEqual({ success: true, data: { completed: true } });
    expectTicketCleared(response);
  });

  it('다른 출처·CSRF 값이 다른 요청·모르는 경로·정하지 않은 칸은 백엔드에 닿지 않는다', async () => {
    expect((await send('start', {}, '', { Origin: 'https://evil.example.test' })).status).toBe(403);
    expect((await send('start', {}, '', { 'X-XSRF-TOKEN': 'other' })).status).toBe(403);
    for (const path of ['other', 'link', 'constructor', 'toString']) expect((await send(path, {})).status).toBe(404);
    expect((await send('start', { returnUrl: 'https://evil.example.test' })).status).toBe(400);
    expect(post).not.toHaveBeenCalled();
  });

  it('계약과 다른 답과 https 가 아닌 스크립트 주소는 넘기지 않는다', async () => {
    post.mockResolvedValueOnce({ data: envelope({ ...started().data.data as object, authorizationUrl: 'javascript:alert(1)' }), headers: {} });
    const response = await send('start', {});
    expect(response.status).toBe(502);
    expect(setCookie(response, 'sso_ticket')).toBeUndefined();
  });

  it('별칭 경로에서 시작하면 표의 쿠키도 그 경로의 완료 요청에 실리고, 끝나면 같은 경로에서 지워진다', async () => {
    const alias = (path: string, body: unknown, cookie = '') => aliasPost(new NextRequest(`https://example.test/api/v1/auth/login/sso/${path}`, request(path, body, cookie)), ctx(path));
    post.mockResolvedValue(started());
    expect(setCookie(await alias('start', {}), 'sso_ticket')).toContain('Path=/api/v1/auth');
    expect(setCookie(await alias('link/start', { password: 'p' }, 'accessToken=session'), 'sso_ticket')).toContain('Path=/api/v1/auth');
    post.mockResolvedValueOnce({ data: envelope({ accessToken: token(), role: 'ROLE_USER', groups: ['ROLE_USER'], permissions: [], authorizationVersion: 'v1' }), headers: {} });
    expect(setCookie(await alias('complete', answer, `sso_ticket=${TICKET}`), 'sso_ticket')).toContain('Path=/api/v1/auth');
    post.mockResolvedValueOnce({ data: envelope({ linked: true, linkedAt: '2026-12-28T10:00:00', codeRequired: false }), headers: {} });
    expect(setCookie(await alias('link/complete', answer, `accessToken=session; sso_ticket=${TICKET}`), 'sso_ticket')).toContain('Path=/api/v1/auth');
  });

  it('새 비밀번호의 상한보다 긴 지금 비밀번호로도 본인을 확인한다', async () => {
    post.mockResolvedValueOnce(started());
    expect((await send('link/start', { password: 'p'.repeat(128) }, 'accessToken=session')).status).toBe(200);
    expect((await send('link/start', { password: 'p'.repeat(129) }, 'accessToken=session')).status).toBe(400);
  });
});
