vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { renderHook, act, waitFor } from '@testing-library/react';
import { AuthProvider, TRANSIENT_AUTH_RETRY_DELAYS_MS, useAuth } from '../AuthContext';
import { authService } from '@/services/foundation/auth/authService';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AUTHORIZATION_CHANGED_EVENT, getAuthorizationRequestEpoch, isSignedOut, markSignedIn } from '@/lib/auth/authorization-state';
import { pendingApprovalCommits, scheduleApprovalCommit } from '@/app/approvals/approval-undo-queue';
import { registerBeforeSignOut, registerOnSessionLost } from '@/lib/auth/before-sign-out';
import { boardDraftMemoryStorage as drafts, buildBoardDraftStorageKey } from '@/lib/drafts/board-draft-storage';

const draftKey = buildBoardDraftStorageKey({ ownerId: 'u1', boardId: 'BBS-1', action: 'create', recordId: 'new' });

const sessionBroadcast = vi.hoisted(() => ({
  handler: null as null | ((message: { type: 'signed-out' } | { type: 'signed-in' }) => void),
  announce: vi.fn(),
}));
vi.mock('@/lib/auth/session-broadcast', () => ({
  announceSession: sessionBroadcast.announce,
  listenSession: (handler: (message: { type: 'signed-out' } | { type: 'signed-in' }) => void) => {
    sessionBroadcast.handler = handler;
    return () => { sessionBroadcast.handler = null; };
  },
}));

// 다른 계정이 확정되면 문서를 다시 받는다 — 판정은 AuthContext.page-reload.test.tsx 가 본다. jsdom 은 다시 받기를 구현하지 않는다.
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: vi.fn(), reopenForAnotherAccount: vi.fn() }));

// Mock the authService
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: {
    login: vi.fn(),
    logout: vi.fn(),
    getCurrentUser: vi.fn(),
  },
}));

describe('AuthContext', () => {
  let queryClient: QueryClient;
  beforeEach(() => {
    vi.clearAllMocks();
    drafts.clear();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (typeof window !== 'undefined') {
      window.localStorage.clear();
      document.cookie.split(";").forEach((c) => {
        document.cookie = c.replace(/^ +/, "").replace(/=.*/, "=;expires=" + new Date().toUTCString() + ";path=/");
      });
    }
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}><AuthProvider>{children}</AuthProvider></QueryClientProvider>
  );

  it('로그인 성공 시 사용자 정보를 조회하여 세션을 설정해야 함', async () => {
    const mockUser = { id: 'test', name: 'Test User', role: 'USER' };
    const mockLoginResponse = { accessToken: 'mock-token', role: 'USER' };

    (authService.login as any).mockResolvedValue(mockLoginResponse);
    (authService.getCurrentUser as any).mockResolvedValue(mockUser);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.login({ id: 'test', password: 'password' });
    });

    expect(authService.login).toHaveBeenCalled();
    await waitFor(() => {
      expect(result.current.user).toEqual(mockUser);
    });
  });

  it('MFA 도전에서는 현재 사용자 조회나 일반 세션 승격을 하지 않는다', async () => {
    vi.mocked(authService.getCurrentUser).mockRejectedValue(new Error('signed out'));
    vi.mocked(authService.login).mockResolvedValue({ authenticationStage: 'MFA_REQUIRED', mfaChallengeExpiresAt: '2026-12-31T00:00:00Z' });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    vi.mocked(authService.getCurrentUser).mockClear();
    await act(async () => {
      expect(await result.current.login({ id: 'test', password: 'password' })).toMatchObject({ authenticationStage: 'MFA_REQUIRED' });
    });
    expect(authService.getCurrentUser).not.toHaveBeenCalled();
    expect(result.current.user).toBeNull();
  });

  it('MFA 등록 진입은 사용자 캐시를 폐기하고 늦은 세션 조회와 focus 재조회를 막는다', async () => {
    const user = { id: 'fixture', esntlId: 'opaque', name: 'Fixture', role: 'USER', groups: ['ROLE_USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockResolvedValueOnce(user);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('fixture'));
    queryClient.setQueryData(['private-data'], { fixture: true });
    let resolve!: (value: typeof user) => void;
    vi.mocked(authService.getCurrentUser).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    let pending!: Promise<void>;
    act(() => { pending = result.current.checkAuth(); });
    act(() => result.current.enterMfaChallenge());
    expect(result.current.user).toBeNull();
    expect(result.current.mfaPending).toBe(true);
    expect(queryClient.getQueryData(['private-data'])).toBeUndefined();
    expect(isSignedOut()).toBe(true);
    await act(async () => { resolve(user); await pending; });
    vi.mocked(authService.getCurrentUser).mockClear();
    await act(async () => { window.dispatchEvent(new Event('focus')); await result.current.checkAuth(); });
    expect(authService.getCurrentUser).not.toHaveBeenCalled();
    expect(result.current.user).toBeNull();
    expect(result.current.mfaPending).toBe(true);
    await act(async () => { await result.current.logout(); });
    expect(result.current.mfaPending).toBe(false);
    expect(result.current.user).toBeNull();
  });

  it('이전 로그인 성공이 추가 인증 대기를 해제하지 않으며 새 로그인만 일반 세션을 복구한다', async () => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue(null as never);
    let resolve!: (value: Awaited<ReturnType<typeof authService.login>>) => void;
    vi.mocked(authService.login).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    let previousLogin!: Promise<unknown>;
    act(() => { previousLogin = result.current.login({ id: 'fixture', password: 'fixture-password' }); });
    act(() => result.current.enterMfaChallenge());
    const authenticated = { authenticationStage: 'AUTHENTICATED' as const, role: 'ROLE_USER', groups: ['ROLE_USER'], permissions: [], authorizationVersion: 'v2' };
    await act(async () => { resolve(authenticated); await expect(previousLogin).rejects.toThrow(); });
    expect(result.current.mfaPending).toBe(true);
    expect(result.current.user).toBeNull();

    const user = { id: 'fixture', name: 'Fixture', ...authenticated };
    vi.mocked(authService.login).mockResolvedValueOnce(authenticated);
    vi.mocked(authService.getCurrentUser).mockResolvedValueOnce(user);
    await act(async () => { await result.current.login({ id: 'fixture', password: 'fixture-password' }); });
    expect(result.current.mfaPending).toBe(false);
    expect(result.current.user?.id).toBe('fixture');
  });

  it.each([
    ['MFA_REQUIRED', 'logout'], ['ENROLLMENT_REQUIRED', 'logout'],
    ['MFA_REQUIRED', 'login'], ['ENROLLMENT_REQUIRED', 'login'],
  ] as const)('늦은 %s 응답은 더 최근 %s 결과를 지우거나 대기를 복구하지 않는다', async (stage, latest) => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue(null as never);
    let resolve!: (value: Awaited<ReturnType<typeof authService.login>>) => void;
    vi.mocked(authService.login).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    let previousLogin!: Promise<unknown>;
    act(() => { previousLogin = result.current.login({ id: 'previous', password: 'fixture-password' }); });
    if (latest === 'logout') await act(async () => { await result.current.logout(); });
    else {
      vi.mocked(authService.login).mockResolvedValueOnce({ authenticationStage: 'AUTHENTICATED', role: 'ROLE_USER', groups: [], permissions: [], authorizationVersion: 'new' });
      vi.mocked(authService.getCurrentUser).mockResolvedValueOnce({ id: 'current', name: 'Current', groups: [], permissions: [], authorizationVersion: 'new' });
      await act(async () => { await result.current.login({ id: 'current', password: 'fixture-password' }); });
    }
    await act(async () => {
      resolve({ authenticationStage: stage, mfaChallengeExpiresAt: '2026-12-31T00:00:00Z' });
      await expect(previousLogin).rejects.toThrow();
    });
    expect(result.current.mfaPending).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.user?.id ?? null).toBe(latest === 'login' ? 'current' : null);
  });

  it('[2026-11-25] 로그아웃은 등록된 정리(대기 중 승인 전송)를 요청 차단 표지보다 먼저 끝낸다', async () => {
    (authService.logout as any).mockResolvedValue({});
    const signedOutWhileRunning: boolean[] = [];
    const release = registerBeforeSignOut('auth-context-test', async () => {
      await Promise.resolve();
      signedOutWhileRunning.push(isSignedOut());
    });
    try {
      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => { await result.current.logout(); });

      expect(signedOutWhileRunning).toEqual([false]);
      expect(isSignedOut()).toBe(true);
    } finally {
      release();
      markSignedIn();
    }
  });

  it('[Codex 검토] 겹친 로그아웃은 같은 정리를 기다린다 — 둘째가 첫째의 정리를 추월해 세션을 먼저 닫지 않는다', async () => {
    (authService.logout as any).mockResolvedValue({});
    // 두 호출이 같은 관문을 기다린다 — 중복 방지가 빠지면 관문을 풀기 전에 정리 호출이 둘이 된다(시험이 멈추지 않고 바로 붉다).
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const task = vi.fn(() => gate);
    const release = registerBeforeSignOut('auth-context-concurrent', task);
    try {
      const { result } = renderHook(() => useAuth(), { wrapper });
      let first!: Promise<void>;
      let second!: Promise<void>;
      await act(async () => {
        first = result.current.logout();
        second = result.current.logout();
        await Promise.resolve();
      });
      expect(isSignedOut()).toBe(false);
      expect(task).toHaveBeenCalledTimes(1);
      await expect(result.current.login({ id: 'pending', password: 'fixture' })).rejects.toThrow();
      expect(authService.login).not.toHaveBeenCalled();
      await act(async () => { finish(); await Promise.all([first, second]); });

      expect(task).toHaveBeenCalledTimes(1);
      expect(authService.logout).toHaveBeenCalledTimes(1);
      expect(isSignedOut()).toBe(true);
    } finally {
      release();
      markSignedIn();
    }
  });

  it('로그아웃 응답 대기 중에는 로그인을 보내지 않고 종료 후 새 시도만 허용한다', async () => {
    const user = { id: 'next', name: 'Next', groups: [], permissions: [], authorizationVersion: 'v2' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(user);
    vi.mocked(authService.login).mockResolvedValue({ role: 'USER', groups: [], permissions: [], authorizationVersion: 'v2' });
    let finish!: () => void;
    vi.mocked(authService.logout).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve('confirmed'); }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toEqual(user));
    const attempt = () => result.current.login({ id: 'next', password: 'fixture' });
    let leaving!: Promise<void>;
    act(() => { leaving = result.current.logout(); });
    await waitFor(() => expect(authService.logout).toHaveBeenCalledOnce());
    await act(async () => { await expect(attempt()).rejects.toThrow(); });
    expect(result.current.signingOut).toBe(true);
    expect(authService.login).not.toHaveBeenCalled();
    await act(async () => { finish(); await leaving; });
    expect(result.current.signingOut).toBe(false);
    await act(async () => { await attempt(); });
    expect(authService.login).toHaveBeenCalledOnce();
    expect(result.current.user).toEqual(user);
  });

  it('로그아웃 응답을 잃으면 재접속으로 이전 계정을 복원하지 않고 다른 탭의 새 로그인은 확인한다', async () => {
    const user = { id: 'before', name: 'Before', groups: [], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(user);
    vi.mocked(authService.logout).mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toEqual(user));
    await act(async () => { await result.current.logout(); });
    vi.mocked(authService.getCurrentUser).mockClear();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await result.current.checkAuth();
    });
    expect(result.current.user).toBeNull();
    expect(authService.getCurrentUser).not.toHaveBeenCalled();
    act(() => sessionBroadcast.handler?.({ type: 'signed-in' }));
    await waitFor(() => expect(result.current.user).toEqual(user));
    expect(authService.getCurrentUser).toHaveBeenCalledOnce();
  });

  it('로그아웃 요청 중 다른 탭의 로그인 신호가 오면 통신 실패 후에도 창 복귀로 새 계정을 확인한다', async () => {
    const before = { id: 'first', name: 'First', groups: [], permissions: [], authorizationVersion: 'v1' };
    const next = { ...before, id: 'next' };
    vi.mocked(authService.getCurrentUser).mockResolvedValueOnce(before);
    let fail!: () => void;
    vi.mocked(authService.logout).mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error('offline')); }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toEqual(before));
    let leaving!: Promise<void>;
    act(() => { leaving = result.current.logout(); });
    await waitFor(() => expect(authService.logout).toHaveBeenCalledOnce());
    let finish!: () => void;
    vi.mocked(authService.getCurrentUser).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(next); }))
      .mockResolvedValue(next);
    act(() => sessionBroadcast.handler?.({ type: 'signed-in' }));
    await act(async () => { fail(); await leaving; finish(); });
    expect(result.current.user).toBeNull();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(result.current.user).toEqual(next);
  });

  it('로그아웃 시 사용자 세션 정보가 비워져야 함', async () => {
    (authService.logout as any).mockResolvedValue({});
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce({ id: 'u1', name: 'User', groups: [], permissions: [], authorizationVersion: 'v1' });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('u1'));
    drafts.setItem(draftKey, 'draft');
    localStorage.setItem('egov-board-draft:v2:user-1:BBS-1:create:new', 'draft');
    localStorage.setItem('egov-draft-board_insert_BBS-1', 'legacy');
    localStorage.setItem('autosave_bbs_write', 'legacy');
    localStorage.setItem('unrelated-preference', 'keep');
    // 목록 조건(도움말 센터 검색어 등)도 사용자 귀속이다 — 같은 탭의 다음 사용자가 이어받지 않는다.
    sessionStorage.setItem('egov.list-session.v1:help-center', JSON.stringify({ keyword: '급여 정정 문의' }));
    sessionStorage.setItem('unrelated-session-preference', 'keep');

    await act(async () => {
      await result.current.logout();
    });

    expect(drafts.getItem(draftKey)).toBeNull();
    expect(sessionStorage.getItem('egov.list-session.v1:help-center')).toBeNull();
    expect(sessionStorage.getItem('unrelated-session-preference')).toBe('keep');
    sessionStorage.removeItem('unrelated-session-preference');
    expect(authService.logout).toHaveBeenCalled();
    expect(result.current.user).toBeNull();
    expect(localStorage.getItem('egov-board-draft:v2:user-1:BBS-1:create:new')).toBeNull();
    expect(localStorage.getItem('egov-draft-board_insert_BBS-1')).toBeNull();
    expect(localStorage.getItem('autosave_bbs_write')).toBeNull();
    expect(localStorage.getItem('unrelated-preference')).toBe('keep');
  });

  it('대체된 세션 정리(localOnly)는 로컬 전용 로그아웃 옵션을 authService.logout 으로 전달한다', async () => {
    markSignedIn();
    const mockUser = { id: 'test', name: 'Test User', role: 'USER' };
    (authService.getCurrentUser as any).mockResolvedValue(mockUser);
    (authService.logout as any).mockResolvedValue({});

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toEqual(mockUser));

    await act(async () => {
      await result.current.logout({ localOnly: true });
    });

    expect(authService.logout).toHaveBeenCalledWith({ localOnly: true });
    expect(result.current.user).toBeNull();
    expect(isSignedOut()).toBe(true);
  });

  it('🚨 로그아웃은 캐시를 비우기 전에 요청을 막고, 다시 로그인하면 푼다 (DIP B4)', async () => {
    markSignedIn();
    const mockUser = { id: 'test', name: 'Test User', role: 'USER' };
    (authService.getCurrentUser as any).mockResolvedValue(mockUser);
    (authService.login as any).mockResolvedValue({});
    let signedOutWhenCleared: boolean | undefined;
    const clear = queryClient.clear.bind(queryClient);
    vi.spyOn(queryClient, 'clear').mockImplementation(() => { signedOutWhenCleared ??= isSignedOut(); clear(); });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).toEqual(mockUser));
    signedOutWhenCleared = undefined;

    await act(async () => { await result.current.logout(); });
    expect(signedOutWhenCleared).toBe(true);
    expect(isSignedOut()).toBe(true);

    await act(async () => { await result.current.login({ id: 'test', password: 'password' }); });
    expect(isSignedOut()).toBe(false);
  });

  it('[결정 17] 로그인·로그아웃을 다른 탭에 알린다', async () => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue({ id: 'test', name: 'Test', groups: [], permissions: [], authorizationVersion: 'v1' });
    vi.mocked(authService.login).mockResolvedValue({ role: 'USER' } as never);
    vi.mocked(authService.logout).mockResolvedValue('confirmed');
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => { await result.current.login({ id: 'test', password: 'password' }); });
    expect(sessionBroadcast.announce).toHaveBeenCalledWith({ type: 'signed-in' });
    await act(async () => { await result.current.logout(); });
    expect(sessionBroadcast.announce).toHaveBeenLastCalledWith({ type: 'signed-out' });
  });

  it('[결정 17] 다른 탭이 로그아웃하면 만료 안내 없이 로그인 화면으로 가고, 다시 로그인하면 현재 사용자를 다시 묻는다', async () => {
    const replace = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, replace } });
    vi.mocked(authService.getCurrentUser).mockResolvedValue({ id: 'test', name: 'Test', groups: [], permissions: [], authorizationVersion: 'v1' });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('test'));

    vi.mocked(authService.getCurrentUser).mockClear();
    act(() => sessionBroadcast.handler?.({ type: 'signed-in' }));
    await waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalled());

    act(() => sessionBroadcast.handler?.({ type: 'signed-out' }));
    expect(result.current.user).toBeNull();
    expect(isSignedOut()).toBe(true);
    expect(replace).toHaveBeenCalledWith('/login');
  });

  it('[Codex 2차 검토] 로그아웃 대기 중 다른 탭의 로그인으로 사용자가 바뀌면 새 사용자의 로그아웃은 따로 한다', async () => {
    (authService.logout as any).mockResolvedValue({});
    vi.mocked(authService.getCurrentUser).mockResolvedValue({ id: 'user-a', name: 'A', groups: [], permissions: [], authorizationVersion: 'v1' });
    let finish: () => void = () => {};
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const task = vi.fn(() => gate);
    const release = registerBeforeSignOut('auth-context-switch', task);
    try {
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('user-a'));
      let first!: Promise<void>;
      act(() => { first = result.current.logout(); });

      vi.mocked(authService.getCurrentUser).mockResolvedValue({ id: 'user-b', name: 'B', groups: [], permissions: [], authorizationVersion: 'v1' });
      act(() => sessionBroadcast.handler?.({ type: 'signed-in' }));
      await waitFor(() => expect(result.current.user?.id).toBe('user-b'));
      let second!: Promise<void>;
      act(() => { second = result.current.logout(); });
      await act(async () => { await Promise.resolve(); });

      expect(task).toHaveBeenCalledTimes(2);
      let finishFirst!: () => void;
      vi.mocked(authService.logout).mockReturnValueOnce(new Promise(resolve => { finishFirst = () => resolve('confirmed'); }));
      await act(async () => { finish(); await second; });
      expect(result.current.signingOut).toBe(true);
      await act(async () => { finishFirst(); await first; });
      expect(result.current.signingOut).toBe(false);
    } finally {
      release();
      markSignedIn();
    }
  });

  it('로그아웃 알림이 닿지 않아도(알림이 없는 브라우저) 로그아웃이 끝날 때 그 요청 중에 시작된 확인이 되살린 이전 사용자를 비운다', async () => {
    const originalLocation = window.location;
    const replace = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, replace } });
    const alice = { id: 'alice', name: 'A', groups: [], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(alice);
    try {
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('alice'));
      let finishLogout!: () => void;
      vi.mocked(authService.logout).mockReturnValueOnce(new Promise((resolve) => { finishLogout = () => resolve(undefined as never); }));
      let loggingOut!: Promise<void>;
      act(() => { loggingOut = result.current.logout(); });
      await waitFor(() => expect(authService.logout).toHaveBeenCalledTimes(1));
      expect(result.current.user).toBeNull();
      // 로그아웃 요청 중의 창 복귀 — 서버는 아직 끝나지 않은 세션으로 이전 사용자를 돌려준다.
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(result.current.user?.id).toBe('alice'));

      await act(async () => { finishLogout(); await loggingOut; });
      expect(result.current.user).toBeNull();
      expect(isSignedOut()).toBe(true);
      expect(replace).toHaveBeenCalledWith('/login');
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
      markSignedIn();
    }
  });

  it('[Codex 2차 검토] 사용자 재확인이 먼저 비웠어도 다른 탭의 로그아웃이면 세션 상실 정리를 한다 — 익명 화면의 요청은 막지 않는다', async () => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue(null as never);
    const lost = vi.fn();
    const release = registerOnSessionLost('auth-context-lost', lost);
    try {
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.user).toBeNull();
      markSignedIn(); // 앞 시험이 남긴 전역 표지와 무관하게 기준선을 세운다.

      act(() => sessionBroadcast.handler?.({ type: 'signed-out' }));

      expect(lost).toHaveBeenCalledTimes(1);
      expect(isSignedOut()).toBe(false);
    } finally {
      release();
    }
  });

  it('초기화 시 사용자 정보를 조회하여 세션 유지를 확인해야 함', async () => {
    const mockUser = { id: 'test', name: 'Test User' };
    (authService.getCurrentUser as any).mockResolvedValue(mockUser);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await waitFor(() => {
      expect(authService.getCurrentUser).toHaveBeenCalled();
      expect(result.current.user).toEqual(mockUser);
    });
  });

  it('첫 화면 직후 같은 사용자를 다시 받으면 context 값을 바꾸지 않고, 바뀐 사용자는 그대로 반영한다', async () => {
    // 같은 내용을 새 객체로 넣으면 스트리밍 공개를 기다리는 셸 경계를 React 가 브라우저에서 다시 그린다(2026-10-21).
    const initialUser = { id: 'test', name: 'Test User', groups: ['USER'], permissions: ['EXAMPLE_READ'], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue({ ...initialUser });
    const seen = new Set<unknown>();
    const initialWrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}><AuthProvider initialUser={initialUser}>{children}</AuthProvider></QueryClientProvider>
    );
    const { result } = renderHook(() => { const value = useAuth(); seen.add(value); return value; }, { wrapper: initialWrapper });
    await waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current.user).toBe(initialUser);
    expect(seen.size, '같은 사용자 재조회가 context 값을 바꿨다').toBe(1);

    const renamed = { ...initialUser, name: 'Renamed User' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(renamed);
    await act(async () => { window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT)); });
    await waitFor(() => expect(result.current.user).toEqual(renamed));
  });

  it('로그인 실패 시 에러를 던져야 함', async () => {
    (authService.login as any).mockRejectedValue(new Error('Login Failed'));

    const { result } = renderHook(() => useAuth(), { wrapper });

    await expect(async () => {
      await act(async () => {
        await result.current.login({ id: 'bad', password: 'bad' });
      });
    }).rejects.toThrow('로그인에 실패했습니다. 아이디 또는 비밀번호를 확인해주세요.');
  });

  it('AuthProvider 외부에서 useAuth 사용 시 에러를 던져야 함', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    
    expect(() => renderHook(() => useAuth())).toThrow('useAuth must be used within an AuthProvider');
    
    consoleSpy.mockRestore();
  });

  it('clears account-specific cached data when a different account is authenticated', async () => {
    const first = { id: 'first', name: 'First', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    const second = { id: 'second', name: 'Second', groups: ['USER'], permissions: [], authorizationVersion: 'v2' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(first);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('first'));
    queryClient.setQueryData(['menus', 'head'], ['first-account-menu']);
    queryClient.setQueryData(['private-records'], ['first-account-record']);
    vi.mocked(authService.login).mockResolvedValue({ role: 'USER', groups: ['USER'], permissions: [], authorizationVersion: 'v2' });
    vi.mocked(authService.getCurrentUser).mockResolvedValue(second);
    await act(async () => result.current.login({ id: 'second', password: 'example' }));
    expect(result.current.user?.id).toBe('second');
    expect(queryClient.getQueryData(['menus', 'head'])).toBeUndefined();
    expect(queryClient.getQueryData(['private-records'])).toBeUndefined();
  });

  it('re-fetches revoked grants on the authorization signal and clears protected cache', async () => {
    const granted = { id: 'same', name: 'Same', groups: ['EDITOR'], permissions: ['EXAMPLE_UPDATE'], authorizationVersion: 'v1' };
    const revoked = { ...granted, groups: [], permissions: [], authorizationVersion: 'v2' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(granted);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.authorizationVersion).toBe('v1'));
    queryClient.setQueryData(['menus', 'head'], ['privileged-menu']);
    vi.mocked(authService.getCurrentUser).mockResolvedValue(revoked);
    await act(async () => { window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT)); });
    await waitFor(() => expect(result.current.user?.permissions).toEqual([]));
    expect(queryClient.getQueryData(['menus', 'head'])).toBeUndefined();
  });

  it('does not restore a logged-out account from a delayed identity response', async () => {
    let finish!: (value: Awaited<ReturnType<typeof authService.getCurrentUser>>) => void;
    vi.mocked(authService.getCurrentUser).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(authService.logout).mockResolvedValue('confirmed');
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => result.current.logout());
    await act(async () => finish({ id: 'previous', name: 'Previous', groups: ['ADMIN'], permissions: ['EXAMPLE_UPDATE'], authorizationVersion: 'old' }));
    expect(result.current.user).toBeNull();
  });

  it('discards a pre-revocation check that resolves after the fresh authorization response', async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof authService.getCurrentUser>>) => void;
    vi.mocked(authService.getCurrentUser).mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    const revoked = { id: 'same', name: 'Same', groups: [], permissions: [], authorizationVersion: 'new' };
    vi.mocked(authService.getCurrentUser).mockResolvedValue(revoked);
    await act(async () => { window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT)); });
    await act(async () => finishOld({ ...revoked, permissions: ['EXAMPLE_UPDATE'], authorizationVersion: 'old' }));
    expect(result.current.user).toEqual(revoked);
  });

  it('일시 장애(503·연결 끊김)로 현재 사용자 확인이 실패하면 사용자·조회 캐시를 지우지 않고 다시 물어 회복한다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('u1'));
    queryClient.setQueryData(['private-records'], ['draft-context']);
    drafts.setItem(draftKey, 'draft');

    vi.useFakeTimers();
    try {
      vi.mocked(authService.getCurrentUser)
        .mockRejectedValueOnce({ response: { status: 503 } })
        .mockRejectedValueOnce(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }))
        .mockResolvedValueOnce(signedIn);
      await act(async () => { await result.current.checkAuth(); });

      expect(result.current.user?.id).toBe('u1');
      expect(queryClient.getQueryData(['private-records'])).toEqual(['draft-context']);

      await act(async () => { await vi.advanceTimersByTimeAsync(TRANSIENT_AUTH_RETRY_DELAYS_MS[0]); });
      expect(result.current.user?.id).toBe('u1');
      await act(async () => { await vi.advanceTimersByTimeAsync(TRANSIENT_AUTH_RETRY_DELAYS_MS[1]); });

      expect(authService.getCurrentUser).toHaveBeenCalledTimes(4);
      expect(drafts.getItem(draftKey)).toBe('draft');
      expect(result.current.user?.id).toBe('u1');
      expect(queryClient.getQueryData(['private-records'])).toEqual(['draft-context']);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(authService.getCurrentUser).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['같은 계정', '다른 계정', '다른 내부 ID', '권한 변경', '401', '다른 탭 로그아웃', '다른 탭 로그인', '권한 확인 도중 재발급'])(
    '재발급 후 일시 장애 때 권한과 초안을 숨기고 재확인 결과에 따라 처리한다 — %s', async (outcome) => {
      const user = { id: 'u1', esntlId: 'A', name: 'User', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
      const key = buildBoardDraftStorageKey({ ownerId: 'A', boardId: 'BBS-1', action: 'create', recordId: 'new' });
      const file = new File(['test'], 'test.png');
      const me = vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(user);
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('u1'));
      drafts.setItem(key, 'draft');
      drafts.setFiles(key, [file]);
      queryClient.setQueryData(['private-records'], ['previous-account']);

      if (outcome === '권한 확인 도중 재발급') {
        me.mockReturnValueOnce(new Promise(() => {}));
        act(() => { window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT)); });
      }
      me.mockRejectedValueOnce({ response: { status: 503 } });
      await act(async () => { window.dispatchEvent(new CustomEvent(AUTHORIZATION_CHANGED_EVENT, { detail: 'session-reissued' })); });
      expect(result.current.user).toBeNull();
      expect(queryClient.getQueryData(['private-records'])).toBeUndefined();
      expect(drafts.getItem(key)).toBeNull();
      expect(drafts.getFiles(key)).toHaveLength(0);

      if (outcome === '다른 탭 로그아웃') {
        act(() => { sessionBroadcast.handler?.({ type: 'signed-out' }); });
      } else if (outcome === '401') {
        me.mockRejectedValueOnce({ response: { status: 401 } });
        await act(async () => { await result.current.checkAuth(); });
      }
      const next = { ...user };
      if (outcome === '다른 계정') next.id = 'u2';
      if (outcome === '다른 내부 ID') next.esntlId = 'B';
      if (outcome === '권한 변경') next.authorizationVersion = 'v2';
      me.mockResolvedValueOnce(next);
      await act(async () => {
        if (outcome === '다른 탭 로그인') sessionBroadcast.handler?.({ type: 'signed-in' });
        else await result.current.checkAuth();
      });
      expect(result.current.user?.id).toBe(next.id);
      expect(drafts.getItem(key)).toBe(outcome === '같은 계정' ? 'draft' : null);
      expect(drafts.getFiles(key)).toEqual(outcome === '같은 계정' ? [file] : []);
    },
  );

  it('세션이 끝났다는 답(401)이면 사용자·조회 캐시와 게시글 초안을 지운다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('u1'));
    queryClient.setQueryData(['private-records'], ['previous-account']);
    drafts.setItem(draftKey, 'draft');

    vi.mocked(authService.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await result.current.checkAuth(); });

    expect(result.current.user).toBeNull();
    expect(queryClient.getQueryData(['private-records'])).toBeUndefined();
    expect(drafts.getItem(draftKey)).toBeNull();
  });

  it('다른 탭 로그인·권한 변경 신호 뒤의 확인은 답을 받지 못해도 이전 사용자와 캐시를 남기지 않는다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['ADMIN'], permissions: ['EXAMPLE_UPDATE'], authorizationVersion: 'v1' };
    for (const signal of ['other-tab-signed-in', 'authorization-changed'] as const) {
      vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
      const { result, unmount } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('u1'));
      queryClient.setQueryData(['private-records'], ['previous-account']);
      drafts.setItem(draftKey, 'draft');

      vi.mocked(authService.getCurrentUser).mockRejectedValueOnce({ response: { status: 503 } });
      await act(async () => {
        if (signal === 'other-tab-signed-in') sessionBroadcast.handler?.({ type: 'signed-in' });
        else window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT));
      });

      await waitFor(() => expect(result.current.user, signal).toBeNull());
      expect(queryClient.getQueryData(['private-records']), signal).toBeUndefined();
      expect(drafts.getItem(draftKey), signal).toBeNull();
      unmount();
    }
  });

  it('받은 답이 계약에 맞지 않으면(상태 코드 없는 검증 오류) 일시 장애로 보지 않고 정리한다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('u1'));
    queryClient.setQueryData(['private-records'], ['previous-account']);

    vi.mocked(authService.getCurrentUser).mockRejectedValueOnce(new Error('생성 API 응답이 OpenAPI 계약과 일치하지 않습니다.'));
    await act(async () => { await result.current.checkAuth(); });

    expect(result.current.user).toBeNull();
    expect(queryClient.getQueryData(['private-records'])).toBeUndefined();
  });

  it('로그인 응답으로 공유 세션이 바뀌면 현재 사용자 확인이 실패해도 다른 탭에 먼저 알린다', async () => {
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(undefined as never);
    vi.mocked(authService.login).mockResolvedValue({ role: 'USER' } as never);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    sessionBroadcast.announce.mockClear();

    vi.mocked(authService.getCurrentUser).mockRejectedValueOnce({ response: { status: 503 } });
    await act(async () => {
      await expect(result.current.login({ id: 'next', password: 'password' })).rejects.toThrow();
    });

    expect(sessionBroadcast.announce).toHaveBeenCalledWith({ type: 'signed-in' });
  });

  it('서버가 권한 변경을 알린 뒤의 재확인은 답을 받지 못하면 이전 권한을 남기지 않는다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['ADMIN'], permissions: ['MENU_BOOKMARK'], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('u1'));

    vi.mocked(authService.getCurrentUser).mockRejectedValueOnce({ response: { status: 503 } });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });

    expect(result.current.user).toBeNull();
  });

  it('신호 뒤의 확인이 일시 장애로 실패하면 이전 사용자를 비운 채 다시 물어, 회복되면 그때의 사용자를 확정한다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['ADMIN'], permissions: ['EXAMPLE_UPDATE'], authorizationVersion: 'v1' };
    for (const signal of ['other-tab-signed-in', 'authorization-changed'] as const) {
      vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
      const { result, unmount } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('u1'));

      vi.useFakeTimers();
      try {
        vi.mocked(authService.getCurrentUser)
          .mockRejectedValueOnce({ response: { status: 503 } })
          .mockResolvedValueOnce(signedIn);
        await act(async () => {
          if (signal === 'other-tab-signed-in') sessionBroadcast.handler?.({ type: 'signed-in' });
          else window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT));
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(result.current.user, signal).toBeNull();

        await act(async () => { await vi.advanceTimersByTimeAsync(TRANSIENT_AUTH_RETRY_DELAYS_MS[0]); });
        expect(authService.getCurrentUser, signal).toHaveBeenCalledTimes(3);
        expect(result.current.user?.id, signal).toBe('u1');
        expect(result.current.loading, signal).toBe(false);
      } finally {
        vi.useRealTimers();
      }
      unmount();
    }
  });

  it.each(['로그인 응답 전', '사용자 확인 중'] as const)('직접 로그인 중(%s) 창 복귀·화면 표시·온라인 확인은 로그인을 밀어내지 않고 그 결과를 기다린다', async (phase) => {
    const next = { id: 'next', name: 'Next', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(undefined as never);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    let answerLogin: (value: unknown) => void = () => {};
    let answerMe: (value: unknown) => void = () => {};
    vi.mocked(authService.login).mockImplementationOnce(() => new Promise((resolve) => { answerLogin = resolve; }) as never);
    vi.mocked(authService.getCurrentUser).mockImplementationOnce(() => new Promise((resolve) => { answerMe = resolve; }) as never);

    let attempt: Promise<unknown> = Promise.resolve();
    act(() => { attempt = result.current.login({ id: 'next', password: 'password' }); });
    if (phase === '사용자 확인 중') {
      await act(async () => { answerLogin({ role: 'USER' }); });
      await waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalledTimes(2));
    }
    let joined: Promise<void> = Promise.resolve();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
      joined = result.current.checkAuth();
    });
    // 로그인이 끝나기 전에는 기다리던 확인도 끝나지 않는다.
    let joinedSettled = false;
    void joined.then(() => { joinedSettled = true; });
    await act(async () => {});
    expect(joinedSettled).toBe(false);
    if (phase === '로그인 응답 전') await act(async () => { answerLogin({ role: 'USER' }); });
    await waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalledTimes(2));
    await act(async () => { answerMe(next); });

    await expect(attempt).resolves.toEqual({ role: 'USER' });
    // 기다리던 확인도 로그인이 끝나면 함께 끝난다.
    await act(async () => { await joined; });
    expect(authService.getCurrentUser).toHaveBeenCalledTimes(2);
    expect(result.current.user?.id).toBe('next');

    // 로그인이 끝난 뒤의 창 복귀는 다시 평소처럼 묻는다.
    vi.mocked(authService.getCurrentUser).mockResolvedValueOnce(next);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalledTimes(3));
  });

  it('밀려난 직접 로그인은 기다리지 않는다 — 다른 탭 로그인 뒤 일시 실패한 확인의 재시도가 그 로그인의 응답 전에 새 계정을 확정한다', async () => {
    const other = { id: 'other', name: 'Other', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(undefined as never);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    let answerLogin: (value: unknown) => void = () => {};
    vi.mocked(authService.login).mockImplementationOnce(() => new Promise((resolve) => { answerLogin = resolve; }) as never);
    vi.useFakeTimers();
    try {
      let attempt: Promise<unknown> = Promise.resolve();
      act(() => { attempt = result.current.login({ id: 'next', password: 'password' }); });
      const outcome = attempt.then(() => 'resolved', () => 'rejected');

      vi.mocked(authService.getCurrentUser)
        .mockRejectedValueOnce({ response: { status: 503 } })
        .mockResolvedValueOnce(other);
      await act(async () => {
        sessionBroadcast.handler?.({ type: 'signed-in' });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.user).toBeNull();

      await act(async () => { await vi.advanceTimersByTimeAsync(TRANSIENT_AUTH_RETRY_DELAYS_MS[0]); });
      expect(authService.getCurrentUser).toHaveBeenCalledTimes(3);
      expect(result.current.user?.id).toBe('other');

      // 밀려난 로그인의 늦은 응답은 버린다.
      await act(async () => { answerLogin({ role: 'USER' }); await vi.advanceTimersByTimeAsync(0); });
      await expect(outcome).resolves.toBe('rejected');
      expect(result.current.user?.id).toBe('other');
    } finally {
      vi.useRealTimers();
    }
  });

  it('일시 장애가 이어지면 마지막 간격으로 계속 묻다가 회복되면 멈춘다 — 사용자가 없던 첫 화면도 같다', async () => {
    vi.useFakeTimers();
    try {
      const transient = { response: { status: 503 } };
      vi.mocked(authService.getCurrentUser).mockReset()
        .mockRejectedValueOnce({ response: { status: 502 } })
        .mockRejectedValueOnce(transient).mockRejectedValueOnce(transient).mockRejectedValueOnce(transient)
        .mockRejectedValueOnce(transient).mockRejectedValueOnce(transient)
        .mockResolvedValueOnce({ id: 'u1', name: 'User', groups: [], permissions: [], authorizationVersion: 'v1' });
      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(result.current.loading).toBe(false);
      expect(result.current.user).toBeNull();
      const delays = [...TRANSIENT_AUTH_RETRY_DELAYS_MS, TRANSIENT_AUTH_RETRY_DELAYS_MS.at(-1)!, TRANSIENT_AUTH_RETRY_DELAYS_MS.at(-1)!];
      for (const delay of delays) {
        await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
      }

      expect(authService.getCurrentUser).toHaveBeenCalledTimes(7);
      expect(result.current.user?.id).toBe('u1');
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(authService.getCurrentUser).toHaveBeenCalledTimes(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it('지금 사용자가 없을 때 다른 탭이 로그아웃해도 진행 중인 확인이 이전 사용자를 되살리지 않는다', async () => {
    let finish!: (value: Awaited<ReturnType<typeof authService.getCurrentUser>>) => void;
    vi.mocked(authService.getCurrentUser).mockReset().mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => sessionBroadcast.handler?.({ type: 'signed-out' }));
    await act(async () => finish({ id: 'previous', name: 'Previous', groups: ['ADMIN'], permissions: [], authorizationVersion: 'v1' }));

    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('다른 탭의 signed-in 신호를 받으면 /auth/me 응답 전에도 epoch 를 전진시키고 기존 사용자·캐시·대기 승인을 즉시 비운다', async () => {
    vi.mocked(authService.getCurrentUser).mockReset()
      .mockResolvedValueOnce({ id: 'user-a', esntlId: 'A', name: 'A', groups: [], permissions: [], authorizationVersion: 'v1' });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('user-a'));
    queryClient.setQueryData(['private-key'], ['a-data']);
    const previousDraft = buildBoardDraftStorageKey({ ownerId: 'A', boardId: 'BBS-1', action: 'create', recordId: 'new' });
    drafts.setItem(previousDraft, 'draft');
    const onCancel = vi.fn();
    expect(scheduleApprovalCommit(888, vi.fn().mockResolvedValue(undefined), { onCancel })).toBe(true);
    const epochBefore = getAuthorizationRequestEpoch() ?? 0;

    let finishB!: (value: Awaited<ReturnType<typeof authService.getCurrentUser>>) => void;
    vi.mocked(authService.getCurrentUser).mockReturnValueOnce(new Promise((resolve) => { finishB = resolve; }));

    act(() => { sessionBroadcast.handler?.({ type: 'signed-in' }); });

    expect((getAuthorizationRequestEpoch() ?? 0) > epochBefore).toBe(true);
    expect(result.current.user).toBeNull();
    expect(queryClient.getQueryData(['private-key'])).toBeUndefined();
    expect(drafts.getItem(previousDraft)).toBeNull();
    expect(pendingApprovalCommits()).toEqual([]);
    expect(onCancel).toHaveBeenCalledTimes(1);

    await act(async () => finishB({ id: 'user-b', esntlId: 'B', name: 'B', groups: [], permissions: [], authorizationVersion: 'v2' }));
    expect(result.current.user?.id).toBe('user-b');
  });

  it('MFA 진행 중 다른 탭의 signed-in 을 받아도 epoch 는 전진하되 loading 이 true 로 고착되지 않는다', async () => {
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(null as never);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => { result.current.enterMfaChallenge(); });
    expect(result.current.mfaPending).toBe(true);
    expect(result.current.loading).toBe(false);
    vi.mocked(authService.getCurrentUser).mockClear();
    const epochBefore = getAuthorizationRequestEpoch() ?? 0;

    act(() => { sessionBroadcast.handler?.({ type: 'signed-in' }); });

    expect((getAuthorizationRequestEpoch() ?? 0) > epochBefore).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.mfaPending).toBe(true);
    expect(authService.getCurrentUser).not.toHaveBeenCalled();
  });
});
