import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSignedOut, markSignedIn } from '@/lib/auth/authorization-state';
import type { UserInfo } from '@/services/foundation/auth/authService';

/**
 * 실제 탭 사이 알림(session-broadcast)을 쓰는 로그인. 로그인한 탭은 현재 사용자를 확인하기 전에 다른 탭에 알린다 — 그 알림이 이 탭의
 * 수신기에도 닿으면 다른 탭의 로그인으로 알고 확인을 새로 시작해, 진행 중인 로그인이 밀려난 시도로 실패한다(로그인 화면은 오류를 보이고
 * 전체 문서를 다시 받는 대신 소프트 전환으로 넘어간다).
 */
const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: vi.fn(), reopenForAnotherAccount: vi.fn() }));
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: { login: mocks.login, logout: mocks.logout, getCurrentUser: mocks.getCurrentUser },
}));

import { AuthProvider, useAuth } from '../AuthContext';

const userOf = (id: string) => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions: [], authorizationVersion: 'v1',
}) as UserInfo;
const alice = userOf('alice');
const bob = userOf('bob');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** 같은 이름의 채널을 하나 더 열어 알림이 실제로 나갔는지 본다 — 이 탭의 수신기도 같은 때 받을 수 있었다. */
function observeBroadcast() {
  const channel = new BroadcastChannel('egov-auth-session');
  const seen: unknown[] = [];
  channel.onmessage = (event: MessageEvent) => { seen.push(event.data); };
  return { seen, close: () => channel.close() };
}

/** 이 탭의 수신기에 알림이 닿을 시간을 준다 — Node 의 BroadcastChannel 도 다음 이벤트 차례에 전한다. */
const letBroadcastArrive = () => act(async () => { await new Promise((done) => setTimeout(done, 50)); });

function renderAuth(initialUser: UserInfo | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}><AuthProvider initialUser={initialUser}>{children}</AuthProvider></QueryClientProvider>
  );
  return renderHook(() => useAuth(), { wrapper });
}

describe('AuthContext — 실제 탭 사이 알림으로 로그인·로그아웃', () => {
  const originalLocation = window.location;
  const replace = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockReset();
    markSignedIn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, replace } });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('대체 세션의 로컬 정리는 다른 탭에도 확인된 사유를 알린다', async () => {
    mocks.getCurrentUser.mockResolvedValue(alice);
    const { result, unmount } = renderAuth(alice);
    const observer = observeBroadcast();
    try {
      await waitFor(() => expect(result.current.loading).toBe(false));
      await act(async () => { await result.current.logout({ localOnly: true, reason: 'replaced' }); });
      await waitFor(() => expect(observer.seen).toEqual([expect.objectContaining({ type: 'signed-out', reason: 'replaced' })]));
    } finally {
      observer.close();
      unmount();
    }
  });

  it('다른 탭에서 세션 대체를 확인한 경우에만 로그인 화면으로 종료 사유를 전달한다', async () => {
    mocks.getCurrentUser.mockResolvedValue(alice);
    const { result, unmount } = renderAuth(alice);
    const channel = new BroadcastChannel('egov-auth-session');
    try {
      await waitFor(() => expect(result.current.loading).toBe(false));
      channel.postMessage({ type: 'signed-out', reason: 'replaced' });
      await waitFor(() => expect(result.current.user).toBeNull());
      expect(replace).toHaveBeenCalledWith('/login?expired=replaced');
      expect(mocks.logout).not.toHaveBeenCalled();
    } finally {
      channel.close();
      unmount();
    }
  });

  it('이 탭이 보낸 로그인 알림에 밀리지 않고 로그인을 마친다 — 현재 사용자 확인도 로그인의 것 한 번이다', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null);
    const { result, unmount } = renderAuth(null);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1);

    const observer = observeBroadcast();
    try {
      mocks.login.mockResolvedValueOnce({ authenticationStage: 'AUTHENTICATED' });
      const confirming = deferred<UserInfo>();
      mocks.getCurrentUser.mockReturnValueOnce(confirming.promise);
      // 자기 알림에 반응했다면 새로 시작했을 확인의 답 — 오면 로그인보다 먼저 사용자를 확정한다.
      mocks.getCurrentUser.mockResolvedValue(bob);
      let loggingIn!: Promise<unknown>;
      act(() => { loggingIn = result.current.login({ id: 'bob', password: 'example' }); });
      await waitFor(() => expect(observer.seen).toEqual([expect.objectContaining({ type: 'signed-in' })]));
      await letBroadcastArrive();

      await act(async () => { confirming.resolve(bob); await loggingIn.catch(() => undefined); });
      await expect(loggingIn).resolves.toMatchObject({ authenticationStage: 'AUTHENTICATED' });
      expect(result.current.user?.id).toBe('bob');
      expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2);
    } finally {
      observer.close();
      unmount();
    }
  });

  /**
   * 로그아웃 요청을 보내는 동안 창 복귀 같은 일상 확인이 시작되면, 서버는 아직 끝나지 않은 세션으로 이전 사용자를 돌려준다. 로그아웃이
   * 끝날 때 그 확인을 무효화하고, 이미 이전 사용자를 확정했으면 다시 비운다 — 로그아웃한 계정이 화면에 되살아나지 않는다.
   */
  describe('로그아웃 요청 중에 시작된 확인', () => {
    async function signOutWhileCheckIsPending() {
      mocks.getCurrentUser.mockResolvedValueOnce(alice);
      const rendered = renderAuth(alice);
      await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1));
      await act(async () => {});
      const logoutRequest = deferred<void>();
      mocks.logout.mockReturnValueOnce(logoutRequest.promise);
      const lateCheck = deferred<UserInfo>();
      mocks.getCurrentUser.mockReturnValueOnce(lateCheck.promise);
      let loggingOut!: Promise<void>;
      act(() => { loggingOut = rendered.result.current.logout(); });
      await waitFor(() => expect(mocks.logout).toHaveBeenCalledTimes(1));
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2);
      return { ...rendered, finishLogout: async () => { await act(async () => { logoutRequest.resolve(); await loggingOut; }); }, lateCheck };
    }

    it('로그아웃이 끝난 뒤 늦게 온 답은 이전 사용자를 되살리지 않는다', async () => {
      const { result, unmount, finishLogout, lateCheck } = await signOutWhileCheckIsPending();
      try {
        await finishLogout();
        await letBroadcastArrive();
        await act(async () => { lateCheck.resolve(alice); await lateCheck.promise; });

        expect(result.current.user).toBeNull();
        expect(isSignedOut()).toBe(true);
      } finally {
        unmount();
      }
    });

    it('로그아웃이 끝나기 전에 온 답이 이전 사용자를 확정했으면 로그아웃이 끝날 때 다시 비우고 로그인 화면으로 보낸다', async () => {
      const { result, unmount, finishLogout, lateCheck } = await signOutWhileCheckIsPending();
      try {
        await act(async () => { lateCheck.resolve(alice); await lateCheck.promise; });
        expect(result.current.user?.id).toBe('alice');
        await finishLogout();
        await letBroadcastArrive();

        expect(result.current.user).toBeNull();
        expect(isSignedOut()).toBe(true);
        expect(replace).toHaveBeenCalledWith('/login');
      } finally {
        unmount();
      }
    });
  });

  it('로그아웃 응답 뒤 알림이 닿기 전에 시작된 확인은 알림이 거둔다', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(alice);
    const { result, unmount } = renderAuth(alice);
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1));
    await act(async () => {});
    try {
      mocks.logout.mockResolvedValueOnce('confirmed');
      const lateCheck = deferred<UserInfo>();
      mocks.getCurrentUser.mockReturnValueOnce(lateCheck.promise);
      // 로그아웃이 끝난 바로 그 차례의 창 복귀 — 이 탭의 로그아웃 알림은 다음 이벤트 차례에야 닿는다.
      await act(async () => {
        await result.current.logout();
        window.dispatchEvent(new Event('focus'));
      });
      expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2);
      await letBroadcastArrive();
      await act(async () => { lateCheck.resolve(alice); await lateCheck.promise; });

      expect(result.current.user).toBeNull();
      expect(isSignedOut()).toBe(true);
    } finally {
      unmount();
    }
  });

  it('로그아웃 응답을 잃으면 자기 알림 전후 모두 창 복귀로 이전 사용자를 조회하지 않는다', async () => {
    mocks.getCurrentUser.mockResolvedValue(alice);
    const { result, unmount } = renderAuth(alice);
    try {
      await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1));
      mocks.logout.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await act(async () => {
        await result.current.logout();
        window.dispatchEvent(new Event('focus'));
      });
      await letBroadcastArrive();
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1);
      expect(result.current.user).toBeNull();
      expect(isSignedOut()).toBe(true);
    } finally {
      unmount();
    }
  });

  it('로그아웃이 끝나자마자 시작한 로그인은 늦게 닿은 이 탭의 로그아웃 알림에 밀리지 않는다', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(alice);
    const { result, unmount } = renderAuth(alice);
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1));
    await act(async () => {});

    const observer = observeBroadcast();
    try {
      mocks.logout.mockResolvedValueOnce(undefined);
      const loginRequest = deferred<{ authenticationStage: string }>();
      mocks.login.mockReturnValueOnce(loginRequest.promise);
      mocks.getCurrentUser.mockResolvedValue(bob);
      let loggingIn!: Promise<unknown>;
      // 로그아웃이 끝난 바로 그 차례에 로그인을 시작한다 — 이 탭의 로그아웃 알림은 다음 이벤트 차례에야 닿는다.
      await act(async () => {
        await result.current.logout();
        loggingIn = result.current.login({ id: 'bob', password: 'example' });
      });
      await waitFor(() => expect(observer.seen).toEqual([expect.objectContaining({ type: 'signed-out' })]));
      await letBroadcastArrive();

      await act(async () => { loginRequest.resolve({ authenticationStage: 'AUTHENTICATED' }); await loggingIn.catch(() => undefined); });
      await expect(loggingIn).resolves.toMatchObject({ authenticationStage: 'AUTHENTICATED' });
      expect(result.current.user?.id).toBe('bob');
      expect(replace).not.toHaveBeenCalled();
    } finally {
      observer.close();
      unmount();
    }
  });
});
