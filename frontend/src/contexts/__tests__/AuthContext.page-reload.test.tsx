import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSignedOut, markSignedIn } from '@/lib/auth/authorization-state';
import { registerBeforeSignOut } from '@/lib/auth/before-sign-out';
import { handOffMenuFocus, handOffScreen, handOffTarget, useTargetHandoff } from '@/lib/navigation/target-handoff';
import type { UserInfo } from '@/services/foundation/auth/authService';

/**
 * 화면이 떠 있는 채 다른 계정이 확정되거나 같은 사람이 지금 화면에 들어갈 권한을 잃으면 문서를 다시 받는다.
 *
 * 조회 캐시를 비워도 페이지 접근 판정(proxy.ts)·서버 첫 자료·서버 props·화면의 로컬 상태·라우터 캐시는 처음 그린 계정·권한의
 * 것으로 남는다. 다시 받으면 모두 새 계정·권한으로 다시 정해진다. 이 탭이 직접 고른 로그인과, 지금 화면에 계속 들어갈 수 있는
 * 권한 변경은 작성 중 입력을 지키려고 다시 받지 않는다.
 */
const mocks = vi.hoisted(() => ({
  /** 같은 사람이 지금 자리를 다시 받는다(권한 회수). */
  reload: vi.fn(),
  /** 다른 계정으로 지금 자리를 다시 연다. */
  reopen: vi.fn(),
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
}));
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: mocks.reload, reopenForAnotherAccount: mocks.reopen }));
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
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { AuthProvider, useAuth } from '../AuthContext';
import { UnsavedChangesProvider, useUnsavedChanges } from '../UnsavedChangesContext';

const userOf = (id: string, permissions: string[] = [], authorizationVersion = 'v1') => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions, authorizationVersion,
}) as UserInfo;
const alice = userOf('alice', ['AUTHRT_READ']);
const bob = userOf('bob', ['AUTHRT_READ']);
/** 권한 관리 화면 — `AUTHRT_READ` 가 있어야 라우트 게이트를 지난다. */
const GATED_PATH = '/admin/security/authority';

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

  it('다른 탭의 로그인으로 다른 계정이 확정되면 다시 열고, 같은 계정이 다시 로그인했으면 다시 열지 않는다', async () => {
    const { result } = await settledAs(alice);

    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice });
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('alice'));
    expect(mocks.reopen).not.toHaveBeenCalled();

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('다른 계정으로 다시 열기 전에 앱 화면을 내린다 — 화면이 등록한 이탈 확인이 이전 계정의 화면을 붙잡지 못한다', async () => {
    function EditingScreen() {
      React.useEffect(() => {
        const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
      }, []);
      return <p>작성 중인 화면</p>;
    }
    /** 나가기 확인 공급자는 앱 화면 바깥에 남고(providers.tsx), 저장하지 않은 입력은 화면이 그 공급자에 등록한다. */
    function DirtyForm() {
      useUnsavedChanges({ dirty: true });
      return <p>저장하지 않은 입력</p>;
    }
    const leaveBlocked = () => {
      const leaving = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    };
    let leaveBlockedAtReopen: boolean | null = null;
    let screenShownAtReopen: boolean | null = null;
    // 실제 다시 열기처럼 받은 함수로 앱 화면을 내린 뒤 옮긴다 — 옮기는 순간의 이탈 확인을 본다.
    mocks.reopen.mockImplementationOnce((takeDownApp: () => void) => {
      takeDownApp();
      leaveBlockedAtReopen = leaveBlocked();
      screenShownAtReopen = screen.queryByText('작성 중인 화면') !== null || screen.queryByText('저장하지 않은 입력') !== null;
    });
    mocks.getCurrentUser.mockResolvedValueOnce(alice);
    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <UnsavedChangesProvider>
          <AuthProvider initialUser={alice}><EditingScreen /><DirtyForm /></AuthProvider>
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(1));

    // 같은 계정이 다시 로그인했으면 화면을 그대로 둔다 — 이탈 확인도 그대로 걸려 있다.
    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice });
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));
    expect(screen.getByText('작성 중인 화면')).toBeInTheDocument();
    expect(leaveBlocked()).toBe(true);

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));

    expect(leaveBlockedAtReopen).toBe(false);
    expect(screenShownAtReopen).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent('다른 계정으로 로그인되어 화면을 다시 여는 중입니다.');
    // 앱 전체를 대신하므로 최상위 로딩 화면처럼 문서 제목을 둔다.
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    unmount();
  });

  it('탭 사이 알림이 없어도 창 복귀 확인에서 다른 계정이 확정되면 다시 연다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
  });

  it('세션이 끊겨 사용자가 빈 뒤에 다른 계정이 확정돼도 다시 연다 — 화면은 아직 이전 계정으로 그린 것이다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
    expect(result.current.user).toBeNull();

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { await result.current.checkAuth(); });
    expect(result.current.user?.id).toBe('bob');
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
  });

  it('이 탭에서 로그아웃한 뒤에도 다른 탭에서 다른 계정이 확정되면 다시 연다 — 문서는 이전 계정의 라우터 캐시를 들고 있다', async () => {
    const { result } = await settledAs(alice);
    mocks.logout.mockResolvedValueOnce(undefined);
    await act(async () => { await result.current.logout(); });
    expect(result.current.user).toBeNull();

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
  });

  it('이 탭에서 직접 로그인한 계정은 다시 열지 않는다 — 로그인 화면이 스스로 이동한다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });

    mocks.login.mockResolvedValueOnce({ authenticationStage: 'AUTHENTICATED' });
    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { await result.current.login({ id: 'bob', password: 'example' }); });
    expect(result.current.user?.id).toBe('bob');

    mocks.logout.mockResolvedValueOnce(undefined);
    await act(async () => { await result.current.logout(); });
    mocks.login.mockResolvedValueOnce({ authenticationStage: 'AUTHENTICATED' });
    mocks.getCurrentUser.mockResolvedValueOnce(alice);
    await act(async () => { await result.current.login({ id: 'alice', password: 'example' }); });
    expect(result.current.user?.id).toBe('alice');
    expect(mocks.reopen).not.toHaveBeenCalled();
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('이 탭의 로그인 시도가 실패하면 문서는 이전 계정의 것으로 남는다 — 뒤에 다른 탭에서 다른 계정이 확정되면 다시 연다', async () => {
    const { result } = await settledAs(alice);
    mocks.logout.mockResolvedValueOnce(undefined);
    await act(async () => { await result.current.logout(); });
    mocks.login.mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => { await expect(result.current.login({ id: 'alice', password: 'wrong' })).rejects.toThrow(); });

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
  });

  it('추가 인증을 취소해 로그인 시도가 사용자를 확정하지 못해도 이전 계정의 문서로 본다', async () => {
    const { result } = await settledAs(alice);
    mocks.logout.mockResolvedValue(undefined);
    await act(async () => { await result.current.logout(); });
    mocks.login.mockResolvedValueOnce({ authenticationStage: 'MFA_REQUIRED' });
    await act(async () => { await result.current.login({ id: 'carol', password: 'example' }); });
    expect(result.current.mfaPending).toBe(true);
    await act(async () => { await result.current.logout(); });

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
  });

  it('이 탭의 로그인 시도 중에 다른 탭의 계정이 먼저 확정되면 이전 계정과 비교해 다시 연다', async () => {
    const { result } = await settledAs(alice);
    mocks.logout.mockResolvedValueOnce(undefined);
    await act(async () => { await result.current.logout(); });
    const attempt = deferred<{ authenticationStage: string }>();
    mocks.login.mockReturnValueOnce(attempt.promise);
    let loggingIn!: Promise<unknown>;
    act(() => { loggingIn = result.current.login({ id: 'carol', password: 'example' }); });

    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(result.current.user?.id).toBe('bob'));
    expect(mocks.reopen).toHaveBeenCalledTimes(1);
    await act(async () => { attempt.resolve({ authenticationStage: 'AUTHENTICATED' }); await loggingIn.catch(() => undefined); });
  });

  it('겹친 로그인 시도 가운데 먼저 실패한 시도가 뒤 시도의 직접 로그인을 다른 계정 전환으로 만들지 않는다', async () => {
    const { result } = await settledAs(alice);
    mocks.logout.mockResolvedValueOnce(undefined);
    await act(async () => { await result.current.logout(); });
    const first = deferred<{ authenticationStage: string }>();
    const second = deferred<{ authenticationStage: string }>();
    mocks.login.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    let firstAttempt!: Promise<unknown>;
    let secondAttempt!: Promise<unknown>;
    act(() => { firstAttempt = result.current.login({ id: 'carol', password: 'wrong' }); });
    act(() => { secondAttempt = result.current.login({ id: 'bob', password: 'example' }); });

    await act(async () => { first.resolve({ authenticationStage: 'AUTHENTICATED' }); await firstAttempt.catch(() => undefined); });
    mocks.getCurrentUser.mockResolvedValueOnce(bob);
    await act(async () => { second.resolve({ authenticationStage: 'AUTHENTICATED' }); await secondAttempt; });
    expect(result.current.user?.id).toBe('bob');
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('다른 계정으로 바뀌면 이전 계정이 남긴 화면 사이 인계를 지운다 — 다시 연 화면이 그 대상으로 조회하지 않는다', async () => {
    const { result } = await settledAs(alice);
    const storedKeys = () => Array.from({ length: window.sessionStorage.length }, (_, index) => window.sessionStorage.key(index) ?? '');
    handOffTarget('authority-user', { id: 'E-target', loginId: 'target', name: '대상' });
    expect(handOffScreen({ route: '/admin/system/programs', label: '프로그램' })).toBe(true);
    expect(handOffMenuFocus({ menuSn: 7 })).toBe(true);
    window.sessionStorage.setItem('unrelated-session-preference', 'keep');
    expect(storedKeys().filter((key) => key.includes('handoff'))).toHaveLength(3);
    try {
      mocks.getCurrentUser.mockResolvedValueOnce(bob);
      await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
      await waitFor(() => expect(result.current.user?.id).toBe('bob'));

      expect(storedKeys().filter((key) => key.includes('handoff'))).toEqual([]);
      expect(storedKeys()).toContain('unrelated-session-preference');
    } finally {
      window.sessionStorage.clear();
    }
  });

  it('계정 전환을 지켜보지 못한 문서는 다른 계정이 남긴 화면 사이 인계를 받지 않고 지운다 — 같은 계정의 인계는 받는다', async () => {
    function TargetProbe() {
      const target = useTargetHandoff('authority-user');
      return <p>{target ? `대상:${target.loginId}` : '대상 없음'}</p>;
    }
    const openDocumentAs = (user: UserInfo) => {
      mocks.getCurrentUser.mockResolvedValueOnce(user);
      return render(
        <QueryClientProvider client={queryClient}><AuthProvider initialUser={user}><TargetProbe /></AuthProvider></QueryClientProvider>,
      );
    };
    try {
      const aliceDocument = openDocumentAs(alice);
      await act(async () => {});
      handOffTarget('authority-user', { id: 'E-target', loginId: 'target', name: '대상' });
      expect(await screen.findByText('대상:target')).toBeInTheDocument();
      aliceDocument.unmount();

      // 같은 계정으로 새로 연 문서는 그 인계를 받는다.
      const sameAccountDocument = openDocumentAs(alice);
      expect(await screen.findByText('대상:target')).toBeInTheDocument();
      sameAccountDocument.unmount();

      // 앱을 벗어난 사이 다른 탭에서 bob 으로 바뀌었다 — 이 탭 저장소에는 alice 가 고른 대상이 1분 동안 남아 있었다.
      openDocumentAs(bob);
      await act(async () => {});
      expect(screen.getByText('대상 없음')).toBeInTheDocument();
      expect(window.sessionStorage.getItem('egov.target-handoff.v1:authority-user')).toBeNull();
      expect(mocks.reopen).not.toHaveBeenCalled();
    } finally {
      window.sessionStorage.clear();
    }
  });

  it('첫 사용자 없이 연 문서는 계정을 확정할 때까지 인계를 받지 않고, 같은 계정이면 그 인계를 지우지 않고 받는다', async () => {
    function TargetProbe() {
      const target = useTargetHandoff('authority-user');
      return <p>{target ? `대상:${target.loginId}` : '대상 없음'}</p>;
    }
    const openUnconfirmedDocument = () => {
      const check = deferred<UserInfo>();
      mocks.getCurrentUser.mockReturnValueOnce(check.promise);
      const rendered = render(
        <QueryClientProvider client={queryClient}><AuthProvider initialUser={null}><TargetProbe /></AuthProvider></QueryClientProvider>,
      );
      return { ...rendered, confirm: (user: UserInfo) => act(async () => { check.resolve(user); await check.promise; }) };
    };
    try {
      mocks.getCurrentUser.mockResolvedValueOnce(alice);
      const aliceDocument = render(
        <QueryClientProvider client={queryClient}><AuthProvider initialUser={alice}><TargetProbe /></AuthProvider></QueryClientProvider>,
      );
      await act(async () => {});
      handOffTarget('authority-user', { id: 'E-target', loginId: 'target', name: '대상' });
      aliceDocument.unmount();

      // 서버가 사용자를 주지 못한 새 문서 — 계정 확인이 끝나기 전에는 받지 않는다.
      const sameAccount = openUnconfirmedDocument();
      await act(async () => {});
      expect(screen.getByText('대상 없음')).toBeInTheDocument();
      await sameAccount.confirm(alice);
      expect(await screen.findByText('대상:target')).toBeInTheDocument();
      sameAccount.unmount();

      const otherAccount = openUnconfirmedDocument();
      await act(async () => {});
      await otherAccount.confirm(bob);
      expect(screen.getByText('대상 없음')).toBeInTheDocument();
      expect(window.sessionStorage.getItem('egov.target-handoff.v1:authority-user')).toBeNull();
    } finally {
      window.sessionStorage.clear();
    }
  });

  it('같은 사람의 권한이 바뀌면 지금 경로에 더는 들어갈 수 없을 때만 다시 받는다', async () => {
    window.history.replaceState(null, '', `${GATED_PATH}?tab=users`);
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
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('게이트 밖 화면은 권한을 잃어도 다시 받지 않는다', async () => {
    const { result } = await settledAs(alice);
    mocks.getCurrentUser.mockResolvedValueOnce({ ...alice, permissions: [], authorizationVersion: 'v2' });
    await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
    expect(result.current.user?.authorizationVersion).toBe('v2');
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  describe('로그아웃을 마무리하는 동안', () => {
    let finishBeforeSignOut!: () => void;
    let release: () => void = () => {};
    beforeEach(() => {
      const gate = new Promise<void>((resolve) => { finishBeforeSignOut = resolve; });
      release = registerBeforeSignOut('page-reload-test', () => gate);
    });
    afterEach(() => release());

    it('같은 사람의 권한 회수가 확인돼도 다시 받지 않고 로그아웃 요청을 보낸다', async () => {
      window.history.replaceState(null, '', GATED_PATH);
      const { result } = await settledAs(alice);
      mocks.logout.mockResolvedValueOnce(undefined);
      let loggingOut!: Promise<void>;
      act(() => { loggingOut = result.current.logout(); });

      mocks.getCurrentUser.mockResolvedValueOnce({ ...alice, permissions: [], authorizationVersion: 'v2' });
      await act(async () => { await result.current.checkAuth({ afterAuthorizationChange: true }); });
      expect(result.current.user?.authorizationVersion).toBe('v2');
      expect(mocks.reload).not.toHaveBeenCalled();

      await act(async () => { finishBeforeSignOut(); await loggingOut; });
      expect(mocks.logout).toHaveBeenCalledTimes(1);
      expect(result.current.user).toBeNull();
    });

    it('다른 탭의 로그인을 확인하느라 사용자가 빈 동안 시작한 로그아웃도 권한 회수로 끊지 않는다', async () => {
      window.history.replaceState(null, '', GATED_PATH);
      const { result } = await settledAs(alice);
      const pending = deferred<UserInfo>();
      mocks.getCurrentUser.mockReturnValueOnce(pending.promise);
      act(() => { mocks.sessionHandler?.({ type: 'signed-in' }); });
      expect(result.current.user).toBeNull();
      // 빠른 실행 메뉴는 사용자가 빈 동안에도 로그아웃을 내준다 — 누구의 로그아웃인지 모른 채 시작한다.
      mocks.logout.mockResolvedValueOnce(undefined);
      let loggingOut!: Promise<void>;
      act(() => { loggingOut = result.current.logout(); });

      await act(async () => { pending.resolve({ ...alice, permissions: [], authorizationVersion: 'v2' }); await pending.promise; });
      await waitFor(() => expect(result.current.user?.authorizationVersion).toBe('v2'));
      expect(mocks.reload).not.toHaveBeenCalled();

      await act(async () => { finishBeforeSignOut(); await loggingOut; });
      expect(mocks.logout).toHaveBeenCalledTimes(1);
      expect(result.current.user).toBeNull();
    });

    it('다른 탭에서 다른 계정이 확정되면 다시 연다', async () => {
      const { result } = await settledAs(alice);
      mocks.logout.mockResolvedValue(undefined);
      act(() => { void result.current.logout(); });

      mocks.getCurrentUser.mockResolvedValueOnce(bob);
      await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
      await waitFor(() => expect(result.current.user?.id).toBe('bob'));
      expect(mocks.reopen).toHaveBeenCalledTimes(1);
      await act(async () => { finishBeforeSignOut(); });
    });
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
    expect(mocks.reopen).not.toHaveBeenCalled();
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
