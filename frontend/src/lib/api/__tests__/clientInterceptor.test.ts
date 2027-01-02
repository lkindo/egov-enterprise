/**
 * API 클라이언트 **인터셉터 로직** 테스트.
 *
 * [2026-08-09 신설] 기존 `client.test.ts` 는 axios 를 통째로 목킹하고
 * "create 가 불렸는가 / interceptors.use 가 불렸는가" 만 확인했다.
 * **핸들러 안쪽 로직에는 한 번도 닿지 않았다** — 그래서 이 파일 커버리지가 23% 였다.
 *
 * 이 자리는 저장소의 모든 API 호출이 지나가는 목이다. 여기서 조용히 틀어질 수 있는 것:
 *
 *   ① 계정이 바뀐 뒤 도착한 이전 요청의 응답이나 로그아웃 뒤 남은 조회를 막지 않으면
 *      → 이전 사용자의 결과가 화면에 섞이거나 401·재발급으로 번진다.
 *      (`success:false` envelope 의 예외 변환은 생성 API 경계가 소유한다 — generated-operation.test.ts.)
 *   ② 로그인 화면의 401 에 재발급을 걸면 → **401 → 재발급 → 401 무한 루프**.
 *   ③ 재발급 요청의 `baseURL:''` 이 빠지면 → `/api/v1/api/auth/reissue` 로 나가 404/401,
 *      **세션 재발급 자체가 죽는다**(소스 주석이 명시한 함정이다).
 *   ④ 동시 401 을 큐잉하지 않으면 → N개의 재발급이 동시에 나간다.
 *   ⑤ 서버(SSR)에서 재발급을 시도하면 → 리다이렉트할 window 가 없어 무의미하고,
 *      서버 렌더링이 지연된다.
 *
 * 전부 예외가 나지 않고 조용히 어긋나는 종류라 타입검사·빌드로는 잡히지 않는다.
 *
 * 검증 방식: axios 를 스텁으로 바꾸고 **인터셉터에 등록된 핸들러 자체를 붙잡아** 직접 호출한다.
 * HTTP 를 태우지 않으므로 분기 판정이 결정적이다.
 */

vi.mock('next/config', () => ({
  default: () => ({ publicRuntimeConfig: {}, serverRuntimeConfig: {} }),
}));

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';

const authorization = { groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
const expiredReissue = { success: false, code: 'SESSION_EXPIRED', message: 'refresh rejected' };

type Handler = (arg: unknown) => Promise<unknown>;

/** axios.create() 가 돌려줄 스텁. 인터셉터 핸들러를 캡처한다. */
function makeInstanceStub() {
  const captured: { requestOk?: Handler; responseOk?: Handler; responseErr?: Handler } = {};
  const instance = Object.assign(
    // 인스턴스 자체가 함수다 — 인터셉터가 `axiosInstance(originalRequest)` 로 재시도한다.
    vi.fn(async (config: unknown) => ({ __retriedWith: config })),
    {
      interceptors: {
        request: { use: vi.fn((ok: Handler) => { captured.requestOk = ok; }), eject: vi.fn() },
        response: {
          use: vi.fn((ok: Handler, err: Handler) => { captured.responseOk = ok; captured.responseErr = err; }),
          eject: vi.fn(),
        },
      },
      defaults: { headers: { common: {} } },
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(),
    }
  );
  return { instance, captured };
}

vi.mock('axios', () => ({
  default: { create: vi.fn() },
}));

/** 모듈을 새로 적재해 인터셉터를 다시 등록시킨다(모듈 수준 isRetrying 상태도 초기화된다). */
async function loadClient() {
  const { instance, captured } = makeInstanceStub();
  vi.mocked(axios.create).mockReturnValue(instance as never);
  vi.resetModules();
  const mod = await import('../client');
  return { client: mod.default, instance, captured };
}

describe('API 클라이언트 인터셉터', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow, configurable: true, writable: true,
      });
    }
  });

  describe('응답 본문 처리', () => {
    it('계정 변경 전 요청의 늦은 성공 응답과 재시도는 차단한다', async () => {
      const { captured, instance } = await loadClient();
      const { advanceAuthorizationRequestEpoch } = await import('@/lib/auth/authorization-state');
      const config = await captured.requestOk!({ url: '/private-mutation', headers: {} });
      advanceAuthorizationRequestEpoch();
      expect(() => captured.responseOk!({ config, data: { previousAccount: true } })).toThrow('이전 요청 결과');
      await expect(captured.requestOk!(config)).rejects.toThrow('이전 요청 결과');
      await expect(captured.responseErr!({ config, response: { status: 401 } })).rejects.toThrow('이전 요청 결과');
      expect(instance.post).not.toHaveBeenCalled();
      expect(instance).not.toHaveBeenCalled();
    });

    it('🚨 로그아웃 뒤 화면에 남은 조회는 네트워크에 보내지 않는다 — 401·재발급으로 번지지 않는다 (DIP B4)', async () => {
      const { captured, instance } = await loadClient();
      const { markSignedIn, markSignedOut } = await import('@/lib/auth/authorization-state');
      markSignedOut();
      try {
        await expect(captured.requestOk!({ url: '/admin/system/users', headers: {} }))
          .rejects.toMatchObject({ name: 'CanceledError' });
        // 다시 로그인하는 길(인증 경로)은 열려 있다
        await expect(captured.requestOk!({ url: '/auth/me', headers: {} })).resolves.toMatchObject({ url: '/auth/me' });
        expect(instance.post).not.toHaveBeenCalled();
        expect(instance).not.toHaveBeenCalled();
      } finally {
        markSignedIn();
      }
      await expect(captured.requestOk!({ url: '/admin/system/users', headers: {} })).resolves.toMatchObject({ url: '/admin/system/users' });
    });

    it('[ADR-0063] Accept-Language 는 지금 화면의 로케일이고, 호출부가 대소문자와 무관하게 이미 실었으면 덮지 않는다', async () => {
      vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', undefined);
      const { captured } = await loadClient();
      document.cookie = 'NEXT_LOCALE=en; path=/';
      try {
        Object.defineProperty(globalThis, 'window', { value: { location: { pathname: '/login', href: '' } }, configurable: true, writable: true });
        expect(await captured.requestOk!({ url: '/auth/me', headers: {} })).toMatchObject({ headers: { 'Accept-Language': 'ko' } });
        vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', 'true');
        expect(await captured.requestOk!({ url: '/auth/me', headers: {} })).toMatchObject({ headers: { 'Accept-Language': 'en' } });
        // 번역을 마치지 않은 화면은 영어를 골랐어도 한국어로 그린다 — 서버 문구도 한국어다.
        Object.defineProperty(globalThis, 'window', { value: { location: { pathname: '/admin', href: '' } }, configurable: true, writable: true });
        expect(await captured.requestOk!({ url: '/admin/system/users', headers: {} })).toMatchObject({ headers: { 'Accept-Language': 'ko' } });
        const lower = await captured.requestOk!({ url: '/admin/system/users', headers: { 'accept-language': 'en' } }) as { headers: Record<string, string> };
        expect(lower.headers).toEqual({ 'accept-language': 'en' });
      } finally {
        vi.unstubAllEnvs();
        document.cookie = 'NEXT_LOCALE=; path=/; max-age=0';
      }
    });

    it('generated 경계용 raw 요청은 envelope를 벗기지 않는다', async () => {
      const { client, instance } = await loadClient();
      const envelope = { success: true, code: 'S001', message: 'ok', data: { id: 7 } };
      instance.request.mockResolvedValueOnce({ data: envelope });

      await expect(client.requestRaw({ url: '/x', method: 'get' })).resolves.toEqual(envelope);
    });

    /*
      success:false envelope 의 예외 변환과 래퍼 해제는 구형 client.get/post 의 extractData 가
      맡았으나, 그 메서드들은 운영 호출자가 0이 되어 걷었다. 지금 그 계약은 생성 API 경계
      (generated-operation.ts 의 성공 envelope 검증)가 소유하고 generated-operation.test.ts 가 검증한다.
    */
  });

  describe('401 재발급 흐름', () => {
    it('로그인 화면에서의 401 은 재발급하지 않는다 — 무한 루프 차단', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/login', href: '' } },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();
      const error = { response: { status: 401 }, config: { url: '/whatever' } };

      await expect(captured.responseErr!(error)).rejects.toBe(error);

      // 재발급 요청이 나가면 401 → 재발급 → 401 이 끝없이 돈다.
      expect(instance.post).not.toHaveBeenCalled();
    });

    it('경로에 /login 이 든 관리 화면의 401 은 로그인 화면이 아니므로 재발급한다', async () => {
      for (const pathname of ['/admin/security/login-policy', '/admin/system/logs/login', '/admin/user/login-policy']) {
        Object.defineProperty(globalThis, 'window', {
          value: { location: { pathname, href: '' }, dispatchEvent: vi.fn() },
          configurable: true, writable: true,
        });
        const { instance, captured } = await loadClient();
        instance.post.mockResolvedValueOnce({ data: { success: true, data: authorization } });

        await captured.responseErr!({ response: { status: 401 }, config: { url: '/x' } });

        expect(instance.post, pathname).toHaveBeenCalledWith('/api/auth/reissue', {}, expect.anything());
      }
    });

    it('로그인 화면 판정은 /login 과 그 아래 경로만이다', async () => {
      await loadClient();
      const { isLoginScreen } = await import('../client');
      expect(isLoginScreen('/login')).toBe(true);
      expect(isLoginScreen('/login/mfa')).toBe(true);
      expect(isLoginScreen('/admin/security/login-policy')).toBe(false);
      expect(isLoginScreen('/admin/system/logs/login')).toBe(false);
      expect(isLoginScreen('/loginx')).toBe(false);
    });

    it('재발급 엔드포인트 자신의 401 도 재발급하지 않는다', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' } },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();
      const error = { response: { status: 401 }, config: { url: '/api/auth/reissue' } };

      await expect(captured.responseErr!(error)).rejects.toBe(error);
      expect(instance.post).not.toHaveBeenCalled();
    });

    it('서버(SSR)에서는 재발급하지 않고 그대로 거절한다', async () => {
      // window 가 없으면 리다이렉트할 대상도 없고, 서버 렌더링만 지연된다.
      Object.defineProperty(globalThis, 'window', {
        value: undefined, configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();
      const error = { response: { status: 401 }, config: { url: '/x' } };

      await expect(captured.responseErr!(error)).rejects.toBe(error);
      expect(instance.post).not.toHaveBeenCalled();
    });

    it('이미 재시도한 요청(_retry)은 다시 재발급하지 않는다', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();
      const error = { response: { status: 401 }, config: { url: '/x', _retry: true }, message: 'unauthorized' };

      await expect(captured.responseErr!(error)).rejects.toBeDefined();
      expect(instance.post).not.toHaveBeenCalled();
    });

    it('재발급은 Route Handler 로 직결해야 한다 — baseURL 이 빠지면 재발급이 죽는다', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();
      instance.post.mockResolvedValueOnce({ data: { success: true, data: authorization } });

      await captured.responseErr!({ response: { status: 401 }, config: { url: '/x' } });

      expect(instance.post).toHaveBeenCalledTimes(1);
      const [url, body, config] = instance.post.mock.calls[0]!;
      expect(url).toBe('/api/auth/reissue');
      expect(body).toEqual({});
      // baseURL 을 비우지 않으면 '/api/v1' 이 전치돼 '/api/v1/api/auth/reissue' 로 나간다
      //   → 백엔드가 401 을 내고 **재발급 자체가 파손된다**(소스 주석이 명시한 함정).
      expect((config as { baseURL?: string }).baseURL).toBe('');
      // 만료된 Authorization 을 그대로 실어 보내면 재발급이 거절된다.
      expect((config as { headers?: Record<string, string> }).headers?.Authorization).toBe('');
      // 재발급 요청 자신이 401 을 받아도 다시 재발급을 타지 않도록 표시한다.
      expect((config as { _retry?: boolean })._retry).toBe(true);
    });

    it('재발급에 성공하면 원요청을 재시도한다', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();
      instance.post.mockResolvedValueOnce({ data: { success: true, data: authorization } });
      const original = { url: '/x' };

      const result = await captured.responseErr!({ response: { status: 401 }, config: original });

      // 재시도가 없으면 사용자는 만료 직후 한 번의 실패를 그대로 본다.
      expect(result).toEqual({ __retriedWith: expect.objectContaining({ url: '/x', _retry: true }) });
    });

    it('재발급 응답이 success:false 면 실패로 취급하고 로그인으로 보낸다', async () => {
      const win = { location: { pathname: '/admin/users', href: '' }, dispatchEvent: vi.fn() };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      // HTTP 200 이지만 본문이 실패 — 상태코드만 보면 성공으로 오독한다.
      instance.post.mockResolvedValueOnce({
        data: {
          success: false,
          code: 'SESSION_EXPIRED',
          message: '세션이 만료되었습니다.',
        },
      });

      await expect(
        captured.responseErr!({ response: { status: 401 }, config: { url: '/x' } })
      ).rejects.toThrow('Token reissue failed');

      expect(win.location.href).toContain('/login?expired=true');
      // 돌아올 곳을 실어 보내야 사용자가 하던 화면으로 복귀한다.
      expect(win.location.href).toContain(encodeURIComponent('/admin/users'));
    });

    it('truthy success와 토큰 필드가 섞인 malformed 응답은 성공으로 오독하지 않는다', async () => {
      const win = { location: { pathname: '/admin/users', href: '' }, dispatchEvent: vi.fn() };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      instance.post.mockResolvedValueOnce({
        data: { success: 'yes', data: { accessToken: 'must-not-cross-bff-boundary' } },
      });

      await expect(
        captured.responseErr!({ response: { status: 401 }, config: { url: '/x' } }),
      ).rejects.toThrow('Token reissue failed');

      expect(instance).not.toHaveBeenCalled();
      expect(win.location.href).toContain('/login?expired=true');
    });

    // [2026-10-24] 추가 인증 등록 시작은 일반 세션을 폐기한다. 그 전에 나간 조회의 401 이 재발급 실패로 이어져도, 기다리는 사이
    //   로그아웃·등록으로 넘어갔으면 세션 만료가 아니므로 등록 화면을 지킨다(run 40054825686 의 MFA flaky).
    it('재발급을 기다리는 사이 로그아웃·추가 인증 등록으로 넘어가면 만료 화면으로 보내지 않는다', async () => {
      // 'pending' 은 등록 응답보다 재발급 실패가 먼저 끝나는 순서다 — 아직 서명 해제도 세대 변경도 없고 진행 중 표지만 있다.
      for (const transition of ['signed-out', 'epoch', 'pending'] as const) {
        const win = { location: { pathname: '/', href: '' }, dispatchEvent: vi.fn() };
        Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
        const { instance, captured } = await loadClient();
        const state = await import('@/lib/auth/authorization-state');
        let rejectReissue!: (error: Error) => void;
        instance.post.mockReturnValueOnce(new Promise((_, reject) => { rejectReissue = reject; }));
        const pending = captured.responseErr!({ response: { status: 401 }, config: { url: '/x', _authorizationEpoch: state.getAuthorizationRequestEpoch() } });
        await Promise.resolve();
        let endTransition = () => {};
        if (transition === 'signed-out') state.markSignedOut();
        else if (transition === 'epoch') state.advanceAuthorizationRequestEpoch();
        else endTransition = state.beginSessionTransition();
        rejectReissue(Object.assign(new Error('reissue 401'), { response: { status: 401, data: expiredReissue } }));
        try {
          await expect(pending).rejects.toMatchObject({ name: 'CanceledError' });
          expect(win.location.href, transition).toBe('');
          expect(state.isSignedOut(), transition).toBe(transition === 'signed-out');
        } finally {
          state.markSignedIn();
          endTransition();
        }
      }
    });

    // 위 판정의 대조: 브라우저 요청은 늘 세대를 싣는다. 전이가 없으면 진짜 만료라 그대로 로그인으로 보낸다 — 판정이 넓어지면 붉다.
    it('세대를 실은 요청이라도 전이 없이 재발급이 실패하면 만료 화면으로 보낸다', async () => {
      const win = { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      const config = await captured.requestOk!({ url: '/x', headers: {} }) as { _authorizationEpoch?: number };
      expect(config._authorizationEpoch).toEqual(expect.any(Number));
      instance.post.mockRejectedValueOnce(new Error('reissue 401'));
      const error = await captured.responseErr!({ response: { status: 401 }, config }).catch((reason: unknown) => reason);
      expect((error as Error).name).not.toBe('CanceledError');
      expect(win.location.href).toContain('/login?expired=true');
    });

    it.each([401, 403])('재발급이 %i로 거절되면 이동 중 늦은 401 이 재발급을 다시 시작하지 않는다', async (status) => {
      const win = { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      const initial = await captured.requestOk!({ url: '/notifications', headers: {} });
      const inFlight = await captured.requestOk!({ url: '/auth/me', headers: {} });
      const denied = Object.assign(new Error('refresh rejected'), { response: { status, data: expiredReissue } });
      instance.post.mockRejectedValue(denied);

      await expect(captured.responseErr!({ config: initial, response: { status: 401 } })).rejects.toBe(denied);
      expect(win.location.href).toContain('/login?expired=true');
      // 이전 문서에서 뒤늦게 처리한 401 과 이동 중 새로 허용된 인증 조회의 401 을 모두 재현한다.
      expect(win.location.pathname).toBe('/admin');
      const lateResult = await captured.responseErr!({ config: inFlight, response: { status: 401 } }).catch((error: unknown) => error);
      const authCheck = await captured.requestOk!({ url: '/auth/me', headers: {} });
      const authCheckError = { config: authCheck, response: { status: 401 } };
      const authCheckResult = await captured.responseErr!(authCheckError).catch((error: unknown) => error);

      expect(instance.post).toHaveBeenCalledTimes(1);
      expect(lateResult).toMatchObject({ name: 'CanceledError' });
      expect(authCheckResult).toBe(authCheckError);
    });

    it('재발급이 SESSION_REPLACED(401)로 거절되면 로그아웃 상태로 전환하고 로그인 이동 중 추가 재발급을 막는다', async () => {
      const win = { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      const initial = await captured.requestOk!({ url: '/notifications', headers: {} });
      const inFlight = await captured.requestOk!({ url: '/auth/me', headers: {} });
      const replaced = Object.assign(new Error('session replaced'), {
        response: { status: 401, data: { success: false, code: 'SESSION_REPLACED', message: 'replaced' } },
      });
      instance.post.mockRejectedValue(replaced);

      await expect(captured.responseErr!({ config: initial, response: { status: 401 } })).rejects.toBe(replaced);
      expect(win.location.href).toContain('/login?expired=replaced');
      const { signedOutLoginPath } = await import('@/lib/auth/sign-out-state');
      expect(signedOutLoginPath()).toBe('/login?expired=replaced');
      const lateResult = await captured.responseErr!({ config: inFlight, response: { status: 401 } }).catch((error: unknown) => error);
      const authCheck = await captured.requestOk!({ url: '/auth/me', headers: {} });
      const authCheckError = { config: authCheck, response: { status: 401 } };
      const authCheckResult = await captured.responseErr!(authCheckError).catch((error: unknown) => error);

      expect(instance.post).toHaveBeenCalledTimes(1);
      expect(lateResult).toMatchObject({ name: 'CanceledError' });
      expect(authCheckResult).toBe(authCheckError);
    });

    it('SESSION_REPLACED 로 세션이 끝나면 epoch 구독보다 먼저 대기 승인 건수를 세어 미전송 안내를 남긴다', async () => {
      const store = new Map<string, string>();
      const sessionStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => { store.delete(key); },
      };
      const win = { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn(), sessionStorage };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      const { pendingApprovalCommits, scheduleApprovalCommit } = await import('@/app/approvals/approval-undo-queue');
      const { takeSignOutNotices } = await import('@/lib/auth/before-sign-out');
      const { markSignedIn } = await import('@/lib/auth/authorization-state');
      markSignedIn();
      expect(scheduleApprovalCommit(777, vi.fn().mockResolvedValue(undefined))).toBe(true);
      const initial = await captured.requestOk!({ url: '/notifications', headers: {} });
      const replaced = Object.assign(new Error('session replaced'), {
        response: { status: 401, data: { success: false, code: 'SESSION_REPLACED', message: 'replaced' } },
      });
      instance.post.mockRejectedValue(replaced);

      await expect(captured.responseErr!({ config: initial, response: { status: 401 } })).rejects.toBe(replaced);
      expect(pendingApprovalCommits()).toEqual([]);
      expect(takeSignOutNotices()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 1 } }]);
      markSignedIn();
    });

    it.each([
      { name: '네트워크 단절', response: undefined },
      { name: '일시적 서비스 장애', response: { status: 502, data: { success: false, code: 'REISSUE_PROXY_ERROR', message: 'proxy down' } } },
      { name: 'Origin 검사 거절', response: { status: 403, data: { success: false, code: 'INVALID_ORIGIN', message: 'untrusted origin' } } },
    ])('$name 뒤 로그인 이동을 시도해도 이전 화면에 남으면 다시 재발급할 수 있다', async ({ response }) => {
      const win = { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() };
      Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
      const { instance, captured } = await loadClient();
      const initial = await captured.requestOk!({ url: '/x', headers: {} });
      const reissueError = Object.assign(new Error('reissue failed'), { response });
      instance.post.mockRejectedValueOnce(reissueError);

      await expect(
        captured.responseErr!({ response: { status: 401 }, config: initial })
      ).rejects.toBe(reissueError);

      expect(win.location.href).toContain('/login?expired=true');
      expect(win.location.pathname).toBe('/admin');
      const next = await captured.requestOk!({ url: '/y', headers: {} });
      instance.post.mockResolvedValueOnce({ data: { success: true, data: authorization } });

      await expect(captured.responseErr!({ response: { status: 401 }, config: next })).resolves.toEqual({ __retriedWith: next });
      expect(instance.post).toHaveBeenCalledTimes(2);
    });
  });

  describe('오류 정규화', () => {
    it('백엔드 message 를 최종 오류 메시지로 쓴다', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();
      const error = Object.assign(new Error('Request failed with status code 400'), {
        response: { status: 400, data: { message: '제목을 입력해주세요.' } },
      });

      // axios 기본 문구를 그대로 보여주면 사용자는 무엇이 잘못됐는지 알 수 없다.
      await expect(captured.responseErr!(error)).rejects.toThrow('제목을 입력해주세요.');
    });

    it('오류를 전역 이벤트로 알린다 — 토스트가 이 이벤트에 붙어 있다', async () => {
      const dispatchEvent = vi.fn();
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();

      await expect(
        captured.responseErr!(Object.assign(new Error('boom'), {
          response: { status: 500, data: { message: '서버 오류' } },
        }))
      ).rejects.toBeDefined();

      expect(dispatchEvent).toHaveBeenCalledTimes(1);
      const event = dispatchEvent.mock.calls[0]![0] as CustomEvent;
      expect(event.type).toBe('api-error');
      expect(event.detail).toEqual({ message: '서버 오류', status: 500 });
    });

    it('서버 문구가 없는 실패는 axios 원문 대신 한국어 안내로 알리고, 원문은 오류 객체에 남긴다', async () => {
      // 연결 실패·시간 초과·상태 코드만 있는 실패의 axios 원문은 사용자 문장이 아니다.
      //   원문을 지우면 admin/error.tsx 의 401·403·404 판정이 죽으므로 오류 객체에는 그대로 둔다.
      const dispatchEvent = vi.fn();
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();
      const cases = [
        { error: Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }),
          expected: '서버에 연결하지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.', transport: 'offline' },
        { error: Object.assign(new Error('timeout of 15000ms exceeded'), { code: 'ECONNABORTED' }),
          expected: '서버 응답이 늦어 요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.', transport: 'timeout' },
        { error: Object.assign(new Error('Request failed with status code 500'), { response: { status: 500, data: {} } }),
          expected: '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', transport: 'generic' },
      ];
      for (const { error, expected, transport } of cases) {
        dispatchEvent.mockClear();
        const raw = error.message;
        await expect(captured.responseErr!(error)).rejects.toThrow(raw);
        const event = dispatchEvent.mock.calls.map((call) => call[0] as CustomEvent)
          .find((candidate) => candidate.type === 'api-error');
        expect(event?.detail.message).toBe(expected);
        expect(event?.detail.message).not.toMatch(/Network Error|timeout of|status code/);
        // [2026-11-26 ADR-0063] 전역 알림이 지금 화면의 로케일로 다시 쓰도록 실패 종류를 함께 싣는다.
        expect(event?.detail.transport).toBe(transport);
      }
    });

    it('호출부가 취소한 요청은 실패 토스트를 띄우지 않는다', async () => {
      const dispatchEvent = vi.fn();
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();

      await expect(
        captured.responseErr!(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' })),
      ).rejects.toBeDefined();

      expect(dispatchEvent).not.toHaveBeenCalled();
    });

    it('Error 가 아닌 거절 값도 영어 기본 문구 대신 한국어 안내를 담아 다시 던진다', async () => {
      // 종전 기본값은 'Unknown Network/System Error' 였다.
      const dispatchEvent = vi.fn();
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();

      await expect(captured.responseErr!({ code: 'ERR_NETWORK' }))
        .rejects.toThrow('서버에 연결하지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.');
    });

    it('suppressErrorToast 를 선언한 요청의 실패는 전역 토스트를 띄우지 않는다', async () => {
      /*
       * [왜 필요한가 — 2026-08-26 실측]
       * 모든 실패를 전역 토스트로 올리면 **호출부가 이미 처리한 실패까지 화면을 가린다**.
       * 대시보드 배너의 첨부 이미지가 404 일 때 `AttachmentImage` 는 조용히 대체 표시로 넘어가는데,
       * 인터셉터가 5초마다 `Request failed with status code 404` 토스트를 띄우고 있었다 —
       * 사용자가 할 수 있는 일이 없는 실패를 반복해 알린 셈이다.
       */
      const dispatchEvent = vi.fn();
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();

      await expect(
        captured.responseErr!(Object.assign(new Error('Request failed with status code 404'), {
          config: { suppressErrorToast: true },
          response: { status: 404, data: {} },
        }))
      ).rejects.toBeDefined();

      expect(dispatchEvent).not.toHaveBeenCalled();
    });

    it('선언하지 않은 요청은 종전대로 토스트를 띄운다 — 기본값이 조용해지면 실패가 숨는다', async () => {
      const dispatchEvent = vi.fn();
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent },
        configurable: true, writable: true,
      });
      const { captured } = await loadClient();

      await expect(
        captured.responseErr!(Object.assign(new Error('Request failed with status code 404'), {
          config: {},
          response: { status: 404, data: {} },
        }))
      ).rejects.toBeDefined();

      expect(dispatchEvent).toHaveBeenCalledTimes(1);
    });

    it('401 이 아닌 오류는 재발급을 타지 않는다', async () => {
      Object.defineProperty(globalThis, 'window', {
        value: { location: { pathname: '/admin', href: '' }, dispatchEvent: vi.fn() },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();

      await expect(
        captured.responseErr!(Object.assign(new Error('nope'), { response: { status: 403 } }))
      ).rejects.toBeDefined();

      expect(instance.post).not.toHaveBeenCalled();
    });

    it('현재 비밀번호 오답(400/U003)은 재발급도, 원요청 재시도도, 로그인 이동도 하지 않는다', async () => {
      // 오답이 401 이면 재발급 뒤 같은 오답을 다시 보내 실패 횟수가 두 번 쌓인다.
      const location = { pathname: '/mypage/password', href: '/mypage/password' };
      Object.defineProperty(globalThis, 'window', {
        value: { location, dispatchEvent: vi.fn() },
        configurable: true, writable: true,
      });
      const { instance, captured } = await loadClient();

      await expect(captured.responseErr!(Object.assign(new Error('Invalid Password'), {
        response: { status: 400, data: { success: false, code: 'U003', message: 'Invalid Password' } },
        config: { url: 'users/me/password', method: 'put' },
      }))).rejects.toBeDefined();

      expect(instance.post).not.toHaveBeenCalled();
      expect(instance).not.toHaveBeenCalled();
      expect(location.href).toBe('/mypage/password');
    });
  });
  it('일시적인 인증 저장소 503은 토큰 재발급이나 로그인 이동을 유발하지 않는다', async () => {
    const location = { pathname: '/admin', href: '/admin' };
    const dispatchEvent = vi.fn();
    Object.defineProperty(globalThis, 'window', { value: { location, dispatchEvent }, configurable: true, writable: true });
    const { instance, captured } = await loadClient();
    const unavailable = Object.assign(new Error('Service unavailable'), {
      config: { url: '/admin/system/users' },
      response: { status: 503, data: { success: false, code: 'S002' } },
    });
    await expect(captured.responseErr!(unavailable)).rejects.toBe(unavailable);
    expect(instance.post).not.toHaveBeenCalled();
    expect(instance).not.toHaveBeenCalled();
    expect(location.href).toBe('/admin');
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'api-error' }));
  });

  it('403 signals an authorization recheck without refreshing tokens or replaying the mutation', async () => {
    const dispatchEvent = vi.fn();
    Object.defineProperty(globalThis, 'window', {
      value: { location: { pathname: '/admin', href: '/admin' }, dispatchEvent },
      configurable: true, writable: true,
    });
    const { instance, captured } = await loadClient();
    const denied = Object.assign(new Error('Forbidden'), {
      config: { url: '/boards/1', method: 'delete', suppressErrorToast: true },
      response: { status: 403 },
    });
    await expect(captured.responseErr!(denied)).rejects.toBe(denied);
    expect(dispatchEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'authorization-changed' }));
    expect(instance.post).not.toHaveBeenCalled();
    expect(instance).not.toHaveBeenCalled();
  });

  it.each(['/auth/me', '/api/v1/auth/me', '/users/me', '/api/auth/reissue'])('a rejected %s recheck cannot schedule itself', async (url) => {
    const dispatchEvent = vi.fn();
    Object.defineProperty(globalThis, 'window', {
      value: { location: { pathname: '/admin', href: '/admin' }, dispatchEvent },
      configurable: true, writable: true,
    });
    const { captured } = await loadClient();
    await expect(captured.responseErr!(Object.assign(new Error('Forbidden'), {
      config: { url, suppressErrorToast: true }, response: { status: 403 },
    }))).rejects.toThrow('Forbidden');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  /**
   * [2026-09-14 ADR-0019] 서버 컴포넌트·서버 액션의 백엔드 호출은 피어가 Next 라서, 사용자 IP 를 싣지 않으면
   * 모든 사용자의 서버 측 조회가 요청 제한 버킷 하나를 같이 쓴다. 신뢰 앞단 프록시 형상에서만 싣는다.
   */
  describe('서버 측 사용자 IP 전달', () => {
    const originalFlag = process.env.TRUSTED_EDGE_PROXY;

    function serverRequestScope(options: { forwardedFor?: string; headersThrow?: boolean }) {
      const headersMock = vi.fn(async () => {
        if (options.headersThrow) throw new Error('outside request scope');
        return new Headers(options.forwardedFor ? { 'x-forwarded-for': options.forwardedFor } : {});
      });
      Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true });
      vi.doMock('next/headers', () => ({
        cookies: async () => ({ get: (name: string) => (name === 'accessToken' ? { value: 'server-token' } : undefined) }),
        headers: headersMock,
      }));
      return { headersMock };
    }

    afterEach(() => {
      vi.doUnmock('next/headers');
      if (originalFlag === undefined) delete process.env.TRUSTED_EDGE_PROXY;
      else process.env.TRUSTED_EDGE_PROXY = originalFlag;
    });

    it('신뢰 앞단 프록시 형상이면 받은 사용자 IP 를 백엔드 호출에 싣고 headers() 를 한 번만 호출한다', async () => {
      process.env.TRUSTED_EDGE_PROXY = 'true';
      const { headersMock } = serverRequestScope({ forwardedFor: '203.0.113.9' });
      const { captured } = await loadClient();

      const config = await captured.requestOk!({ url: '/boards', headers: {} }) as { headers: Record<string, string> };

      expect(headersMock).toHaveBeenCalledTimes(1);
      expect(config.headers['X-Forwarded-For']).toBe('203.0.113.9');
      expect(config.headers['Authorization']).toBe('Bearer server-token');
    });

    it('이미 소문자 x-forwarded-for·authorization 헤더가 있으면 덮어쓰거나 중복 주입하지 않는다', async () => {
      process.env.TRUSTED_EDGE_PROXY = 'true';
      const { headersMock } = serverRequestScope({ forwardedFor: '203.0.113.9' });
      const { captured } = await loadClient();

      const config = await captured.requestOk!({
        url: '/boards',
        headers: {
          'x-forwarded-for': '198.51.100.7',
          authorization: 'Bearer custom-token',
        },
      }) as { headers: Record<string, string> };

      expect(headersMock).toHaveBeenCalledTimes(1);
      expect(config.headers['x-forwarded-for']).toBe('198.51.100.7');
      expect(config.headers['X-Forwarded-For']).toBeUndefined();
      expect(config.headers['authorization']).toBe('Bearer custom-token');
      expect(config.headers['Authorization']).toBeUndefined();
    });

    it('신뢰 앞단 프록시가 없으면 싣지 않는다 — 직접 공개된 Next 에서는 위조 값일 수 있다', async () => {
      delete process.env.TRUSTED_EDGE_PROXY;
      serverRequestScope({ forwardedFor: '203.0.113.9' });
      const { captured } = await loadClient();

      const config = await captured.requestOk!({ url: '/boards', headers: {} }) as { headers: Record<string, string> };

      expect(config.headers['X-Forwarded-For']).toBeUndefined();
      expect(config.headers['Authorization']).toBe('Bearer server-token');
    });

    it('헤더를 읽을 수 없어도 이미 읽은 토큰은 버리지 않는다', async () => {
      process.env.TRUSTED_EDGE_PROXY = 'true';
      serverRequestScope({ headersThrow: true });
      const { captured } = await loadClient();

      const config = await captured.requestOk!({ url: '/boards', headers: {} }) as { headers: Record<string, string> };

      expect(config.headers['Authorization']).toBe('Bearer server-token');
      expect(config.headers['X-Forwarded-For']).toBeUndefined();
    });
  });

});
