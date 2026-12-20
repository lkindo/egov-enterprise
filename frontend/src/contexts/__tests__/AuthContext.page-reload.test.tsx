import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSignedOut, markSignedIn } from '@/lib/auth/authorization-state';
import type { UserInfo } from '@/services/foundation/auth/authService';

/**
 * 화면이 떠 있는 채 다른 계정이 확정되거나 같은 사람이 지금 화면에 들어갈 권한을 잃으면 문서를 다시 받는다.
 *
 * 조회 캐시를 비워도 페이지 접근 판정(proxy.ts)·서버 첫 자료·서버 props·화면의 로컬 상태·라우터 캐시는 처음 그린 계정·권한의
 * 것으로 남는다. 다시 받으면 모두 새 계정·권한으로 다시 정해진다. 이 탭이 직접 고른 로그인과, 지금 화면에 계속 들어갈 수 있는
 * 권한 변경은 작성 중 입력을 지키려고 다시 받지 않는다.
 */
const mocks = vi.hoisted(() => ({
  reload: vi.fn(),
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
}));
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: mocks.reload }));
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: { login: mocks.login, logout: mocks.logout, getCurrentUser: mocks.getCurrentUser },
}));
vi.mock('@/lib/auth/session-broadcast', () => ({
  announceSession: vi.fn(),
  listenSession: (handler: (message: { type: 'signed-in' } | { type: 'signed-out' }) => void) => {
    mocks.sessionHandler = handler;
    return () => { mocks.sessionHandler = null; };
  },
}));

import { AuthProvider, useAuth } from '../AuthContext';

const userOf = (id: string, permissions: string[] = [], authorizationVersion = 'v1') => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions, authorizationVersion,
}) as UserInfo;
const alice = userOf('alice', ['AUTHRT_READ']);
const bob = userOf('bob', ['AUTHRT_READ']);

/** 응답을 시험이 정할 때까지 붙잡아 둔다 — 다른 탭의 로그인을 확인하는 중인 상태를 만든다. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('AuthContext — 화면이 떠 있는 채 확정된 사용자가 바뀌면 문서를 다시 받는다', () => {
  let queryClient: QueryClient;
  const replace = vi.fn();
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockReset();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    window.history.replaceState(null, '', '/');
    markSignedIn();
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  function renderAuth(initialUser: UserInfo | null) {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}><AuthProvider initialUser={initialUser}>{children}</AuthProvider></QueryClientProvider>
    );
    return renderHook(() => useAuth(), { wrapper });
  }

  async function settledAs(initialUser: UserInfo) {
    mocks.getCurrentUser.mockResolvedValueOnce(initialUser);
    const rendered = renderAuth(initialUser);
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1));
    await act(async () => {});
    return rendered;
  }

  it('다른 탭의 로그인으로 다른 계정이 확정되면 다시 받고, 같은 계정이 다시 로그인했으면 다시 받지 않는다', async () => {
    const { result } = await settledAs(alice);

    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice });
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('alice'));
    expect(mocks.reload).not.toHaveBeenCalled();

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('탭 사이 알림이 없어도 창 복귀 확인에서 다른 계정이 확정되면 다시 받는다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('세션이 끊겨 사용자가 빈 뒤에 다른 계정이 확정돼도 다시 받는다 — 화면은 아직 이전 계정으로 그린 것이다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
    expect(result.current.user).toBeNull();

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { await result.current.checkAuth(); });
    expect(result.current.user?.id).toBe('bob');
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('이 탭에서 직접 로그인한 계정은 다시 받지 않는다 — 로그인 화면이 스스로 이동한다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });

    mocks.login.mockResolvedValueOnce({ authenticationStage: 'AUTHENTICATED' });
    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { await result.current.login({ id: 'bob', password: 'example' }); });
    expect(result.current.user?.id).toBe('bob');

    mocks.logout.mockResolvedValueOnce('confirmed');
    await act(async () => { await result.current.logout(); });
    mocks.login.mockResolvedValueOnce({ authenticationStage: 'AUTHENTICATED' });
    mocks.getCurrentUser.mockResolvedValueOnce(alice);
    await act(async () => { await result.current.login({ id: 'alice', password: 'example' }); });
    expect(result.current.user?.id).toBe('alice');
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('같은 사람의 권한이 바뀌면 지금 경로에 더는 들어갈 수 없을 때만 다시 받는다', async () => {
    window.history.replaceState(null, '', '/admin/security/authority?tab=users');
    const { result } = await settledAs(alice);

    // 들어갈 수 있는 권한 변경 — 작성 중 입력을 두고 조회만 다시 한다.
    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice, permissions: ['AUTHRT_READ', 'AUTHRT_UPDATE'], authorizationVersion: 'v2' });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
    expect(result.current.user?.authorizationVersion).toBe('v2');
    expect(mocks.reload).not.toHaveBeenCalled();

    // 이 화면의 권한을 잃었다 — 다시 받으면 라우트 게이트가 들여보내지 않는다.
    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice, permissions: [], authorizationVersion: 'v3' });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
    expect(result.current.user?.authorizationVersion).toBe('v3');
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it('게이트 밖 화면은 권한을 잃어도 다시 받지 않는다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice, permissions: [], authorizationVersion: 'v2' });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
    expect(result.current.user?.authorizationVersion).toBe('v2');
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('다른 탭의 로그인을 확인하는 중에 그 탭이 로그아웃하면 로그인 화면으로 가고 그 사이 받은 자료를 버린다', async () => {
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, replace } });
    const { result } = await settledAs(alice);
    const pending = deferred<UserInfo>();
    mocks.getCurrentUser.mockReturnValueOnce(pending.promise);
    act(() => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    expect(result.current.user).toBeNull();
    // 확인 전에 화면의 조회가 그 탭이 받은 쿠키로 나가 캐시에 들어왔다.
    queryClient.setQueryData(['private-records'], ['bob-record']);

    act(() => { mocks.sessionHandler?.({ type: 'signed-out' }); });

    expect(queryClient.getQueryData(['private-records'])).toBeUndefined();
    expect(isSignedOut()).toBe(true);
    expect(replace).toHaveBeenCalledWith('/login');
    await act(async () => { pending.resolve(bob); await pending.promise; });
    expect(result.current.user).toBeNull();
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('익명 화면은 그 사이 받은 자료만 버리고 공개 조회를 막지 않는다', async () => {
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, replace } });
    mocks.getCurrentUser.mockResolvedValueOnce(null);
    const { result } = renderAuth(null);
    await waitFor(() => expect(result.current.loading).toBe(false));
    const pending = deferred<UserInfo>();
    mocks.getCurrentUser.mockReturnValueOnce(pending.promise);
    act(() => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    queryClient.setQueryData(['public-board'], ['bob-like-flags']);

    act(() => { mocks.sessionHandler?.({ type: 'signed-out' }); });

    expect(queryClient.getQueryData(['public-board'])).toBeUndefined();
    expect(isSignedOut()).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });
});
