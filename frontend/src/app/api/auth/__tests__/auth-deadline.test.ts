// @vitest-environment node
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { http, passthrough } from 'msw';
import { server as mockServer } from '@/mocks/server';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it('ends a continuously trickling logout response and expires local cookies', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{');
    const timer = setInterval(() => response.write(' '), 100);
    response.on('close', () => clearInterval(timer));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  vi.stubEnv('BACKEND_API_URL', `http://127.0.0.1:${address.port}/api/v1`);
  mockServer.use(http.post(`http://127.0.0.1:${address.port}/api/v1/auth/logout`, () => passthrough()));
  vi.resetModules();
  try {
    const { POST } = await import('../logout/route');
    const started = performance.now();
    const response = await POST(new NextRequest('https://example.test/api/auth/logout', { method: 'POST' }));
    expect(performance.now() - started).toBeLessThan(19_000);
    expect(response.status).toBe(200);
    // 기한을 넘긴 요청은 서버에서 처리됐을 수도 있다 — '실패'가 아니라 '확인하지 못함'이다.
    expect(await response.json()).toEqual({ success: true, data: { cleared: true, serverLogout: 'unconfirmed' } });
    for (const name of ['accessToken', 'refreshToken', 'session_exp', 'mfa_challenge', 'mfa_reauth']) {
      expect(response.headers.getSetCookie()).toContainEqual(expect.stringMatching(new RegExp(`^${name}=;.*Expires=Thu, 01 Jan 1970`, 'i')));
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
// 기한은 위에서 모듈을 가져온 뒤부터 잰다. 전체 시험과 함께 돌면 가져오는 데만 몇 초가 걸려, 바깥 제한에는 그만큼 여유를 둔다.
}, 45_000);
