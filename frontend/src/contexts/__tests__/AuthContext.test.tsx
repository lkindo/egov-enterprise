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
import { AUTHORIZATION_CHANGED_EVENT, isSignedOut, markSignedIn } from '@/lib/auth/authorization-state';
import {
  clearSignOutNotices,
  registerBeforeSignOut,
  registerOnSessionLost,
  rememberSignOutNotice,
  signOutNoticesSnapshot,
} from '@/lib/auth/before-sign-out';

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
      await act(async () => { finish(); await Promise.all([first, second]); });

      expect(task).toHaveBeenCalledTimes(1);
      expect(authService.logout).toHaveBeenCalledTimes(1);
      expect(isSignedOut()).toBe(true);
    } finally {
      release();
      markSignedIn();
    }
  });

  it('로그아웃 시 사용자 세션 정보가 비워져야 함', async () => {
    (authService.logout as any).mockResolvedValue({});
    localStorage.setItem('egov-board-draft:v2:user-1:BBS-1:create:new', 'draft');
    localStorage.setItem('egov-draft-board_insert_BBS-1', 'legacy');
    localStorage.setItem('autosave_bbs_write', 'legacy');
    localStorage.setItem('unrelated-preference', 'keep');
    // 목록 조건(도움말 센터 검색어 등)도 사용자 귀속이다 — 같은 탭의 다음 사용자가 이어받지 않는다.
    sessionStorage.setItem('egov.list-session.v1:help-center', JSON.stringify({ keyword: '급여 정정 문의' }));
    sessionStorage.setItem('unrelated-session-preference', 'keep');

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.logout();
    });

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

  // 서버가 세션을 끝냈는지 모르는 로그아웃은 로그인 화면이 알린다 — 응답이 성공과 같아 보이던 때에는 사용자가 알 길이 없었다.
  const signedInUser = { id: 'test', name: 'Test User', groups: [], permissions: [], authorizationVersion: 'v1' };

  it.each([
    { caseName: '서버 로그아웃을 확인하지 못했다는 응답', outcome: () => (authService.logout as any).mockResolvedValue('unconfirmed') },
    { caseName: '로그아웃 요청 자체의 실패', outcome: () => (authService.logout as any).mockRejectedValue(new Error('network')) },
  ])('$caseName 이면 다시 로그인할 때 볼 안내를 남기고, 같은 로그아웃이 먼저 남긴 안내를 밀어내지 않는다', async ({ outcome }) => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue(signedInUser);
    outcome();
    // 결재함의 대기 승인처럼, 로그아웃 직전 정리가 서버 응답보다 먼저 안내를 남긴다.
    const release = registerBeforeSignOut('auth-context-notice', () => {
      rememberSignOutNotice('signOut.unsentApprovals', { count: 2 });
    });
    const { result } = renderHook(() => useAuth(), { wrapper });
    try {
      await waitFor(() => expect(result.current.user?.id).toBe('test'));
      await act(async () => { await result.current.logout(); });

      expect(result.current.user).toBeNull();
      expect(signOutNoticesSnapshot()).toEqual([
        { key: 'signOut.unsentApprovals', values: { count: 2 } },
        { key: 'signOut.serverLogoutUnconfirmed' },
      ]);
    } finally {
      release();
      clearSignOutNotices();
      markSignedIn();
    }
  });

  it.each([
    { caseName: '서버 로그아웃이 확인된 응답', options: undefined, outcome: () => (authService.logout as any).mockResolvedValue('confirmed') },
    { caseName: '대체된 세션의 로컬 정리', options: { localOnly: true }, outcome: () => (authService.logout as any).mockResolvedValue('not-requested') },
    { caseName: '대체된 세션의 로컬 정리가 실패한 경우', options: { localOnly: true }, outcome: () => (authService.logout as any).mockRejectedValue(new Error('network')) },
  ])('$caseName 에는 안내를 남기지 않는다', async ({ options, outcome }) => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue(signedInUser);
    outcome();
    const { result } = renderHook(() => useAuth(), { wrapper });
    try {
      await waitFor(() => expect(result.current.user?.id).toBe('test'));
      await act(async () => { await result.current.logout(options); });

      expect(result.current.user).toBeNull();
      expect(signOutNoticesSnapshot()).toEqual([]);
    } finally {
      clearSignOutNotices();
      markSignedIn();
    }
  });

  it('일반 세션 없이 그만두는 정리(추가 인증 취소)는 서버 확인 안내를 남기지 않고, 앞서 남은 안내도 지우지 않는다', async () => {
    vi.mocked(authService.getCurrentUser).mockRejectedValue(new Error('signed out'));
    (authService.logout as any).mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useAuth(), { wrapper });
    try {
      await waitFor(() => expect(result.current.loading).toBe(false));
      rememberSignOutNotice('signOut.unsentApprovals', { count: 1 });
      act(() => result.current.enterMfaChallenge());

      await act(async () => { await result.current.logout(); });

      expect(authService.logout).toHaveBeenCalledTimes(1);
      expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.unsentApprovals', values: { count: 1 } }]);
    } finally {
      clearSignOutNotices();
      markSignedIn();
    }
  });

  it('로그아웃 응답을 기다리는 사이 이 탭에 다른 사람이 로그인했으면 늦은 실패의 안내를 남기지 않는다', async () => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue({ ...signedInUser, id: 'user-a' });
    let failLogout: (reason: Error) => void = () => {};
    (authService.logout as any).mockReturnValue(new Promise((_resolve, reject) => { failLogout = reject; }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    try {
      await waitFor(() => expect(result.current.user?.id).toBe('user-a'));
      let signingOut!: Promise<void>;
      act(() => { signingOut = result.current.logout(); });
      await waitFor(() => expect(authService.logout).toHaveBeenCalledTimes(1));

      (authService.login as any).mockResolvedValue({ accessToken: 'mock-token' });
      vi.mocked(authService.getCurrentUser).mockResolvedValue({ ...signedInUser, id: 'user-b' });
      await act(async () => { await result.current.login({ id: 'user-b', password: 'password' }); });
      expect(result.current.user?.id).toBe('user-b');

      await act(async () => { failLogout(new Error('network')); await signingOut; });

      expect(signOutNoticesSnapshot()).toEqual([]);
    } finally {
      clearSignOutNotices();
      markSignedIn();
    }
  });

  it('이 탭에 누군가 로그인하면 지난 로그아웃이 남긴 안내를 지운다', async () => {
    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
    vi.mocked(authService.getCurrentUser).mockResolvedValue(signedInUser);
    try {
      const { result } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('test'));

      expect(signOutNoticesSnapshot()).toEqual([]);
    } finally {
      clearSignOutNotices();
    }
  });

  it('서버 렌더가 넘긴 사용자로 시작한 화면은 첫 확인이 답을 받지 못해도 지난 안내를 지운다', async () => {
    rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
    vi.mocked(authService.getCurrentUser).mockRejectedValue({ response: { status: 503 } });
    const signedInWrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}><AuthProvider initialUser={signedInUser as never}>{children}</AuthProvider></QueryClientProvider>
    );
    try {
      const { result, unmount } = renderHook(() => useAuth(), { wrapper: signedInWrapper });
      await waitFor(() => expect(authService.getCurrentUser).toHaveBeenCalled());

      expect(result.current.user?.id).toBe('test');
      expect(signOutNoticesSnapshot()).toEqual([]);
      // 일시 장애 뒤의 재확인 타이머를 남기지 않는다.
      unmount();
    } finally {
      clearSignOutNotices();
    }
  });

  it('로그아웃 알림은 로그인 화면이 읽은 안내를 지우지 않는다 — 로그아웃한 탭은 자기가 보낸 알림도 받는다', async () => {
    vi.mocked(authService.getCurrentUser).mockResolvedValue(null as never);
    const { result } = renderHook(() => useAuth(), { wrapper });
    try {
      await waitFor(() => expect(result.current.loading).toBe(false));
      rememberSignOutNotice('signOut.serverLogoutUnconfirmed');
      expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.serverLogoutUnconfirmed' }]);

      act(() => sessionBroadcast.handler?.({ type: 'signed-out' }));

      expect(signOutNoticesSnapshot()).toEqual([{ key: 'signOut.serverLogoutUnconfirmed' }]);
    } finally {
      clearSignOutNotices();
    }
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
      await act(async () => { finish(); await Promise.all([first, second]); });
    } finally {
      release();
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
      expect(result.current.user?.id).toBe('u1');
      expect(queryClient.getQueryData(['private-records'])).toEqual(['draft-context']);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(authService.getCurrentUser).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('세션이 끝났다는 답(401)이면 지금처럼 사용자와 조회 캐시를 지운다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user?.id).toBe('u1'));
    queryClient.setQueryData(['private-records'], ['previous-account']);

    vi.mocked(authService.getCurrentUser).mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await result.current.checkAuth(); });

    expect(result.current.user).toBeNull();
    expect(queryClient.getQueryData(['private-records'])).toBeUndefined();
  });

  it('다른 탭 로그인·권한 변경 신호 뒤의 확인은 답을 받지 못해도 이전 사용자와 캐시를 남기지 않는다', async () => {
    const signedIn = { id: 'u1', name: 'User', groups: ['ADMIN'], permissions: ['EXAMPLE_UPDATE'], authorizationVersion: 'v1' };
    for (const signal of ['other-tab-signed-in', 'authorization-changed'] as const) {
      vi.mocked(authService.getCurrentUser).mockReset().mockResolvedValueOnce(signedIn);
      const { result, unmount } = renderHook(() => useAuth(), { wrapper });
      await waitFor(() => expect(result.current.user?.id).toBe('u1'));
      queryClient.setQueryData(['private-records'], ['previous-account']);

      vi.mocked(authService.getCurrentUser).mockRejectedValueOnce({ response: { status: 503 } });
      await act(async () => {
        if (signal === 'other-tab-signed-in') sessionBroadcast.handler?.({ type: 'signed-in' });
        else window.dispatchEvent(new Event(AUTHORIZATION_CHANGED_EVENT));
      });

      await waitFor(() => expect(result.current.user, signal).toBeNull());
      expect(queryClient.getQueryData(['private-records']), signal).toBeUndefined();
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
});
