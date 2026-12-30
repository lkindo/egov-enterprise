import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageInProjection } from '@/test-utils/projection';

// These cases exercise the actual confirmation dialog and cancellation/focus behavior.
vi.unmock('@/app/components/ui/confirm-modal');
vi.unmock('@/components/ui/dialog');

// 고정 메뉴의 경로 — 원본에서는 로그인만 요구하는 관리 화면이 게이트를 통과하는지를 함께 본다. 그 화면이 투영으로 빠진
//   생성물에는 그런 관리 화면이 없으므로 관리 밖 core 경로로 본다(page 파일이 원장에 있고 실제로 없을 때다).
const WORK_HUB_ROUTE = pageInProjection('/admin/work-hub') ? '/admin/work-hub' : '/smart-toolkit/dept-job';

/**
 * [2026-10-01] 사이드바는 메뉴 조회 실패와 '배정된 메뉴 없음' 을 같은 문구로 말하지 않는다.
 * 실패면 다시 시도를 두고, 배정이 정말 없으면 그 사실을 말한다.
 */
const menu = vi.hoisted(() => ({ getHeadMenus: vi.fn(), getLeftMenus: vi.fn(), getMyBookmarkStatus: vi.fn(), cleanupUnavailableBookmarks: vi.fn() }));
const auth = vi.hoisted(() => ({ user: { id: 'u', groups: ['USER'], permissions: [] as string[], authorizationVersion: 'v1' }, checkAuth: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/services/business/user/MenuService', () => ({ menuService: menu }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast }) }));
// [2026-11-26 ADR-0063] 좁은 화면 서랍의 언어 선택기가 서버 렌더를 다시 받으려고 라우터를 쓴다.
vi.mock('next/navigation', () => ({ usePathname: () => '/', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }) }));

import { Sidebar } from '../sidebar';
import { LayoutProvider, useLayout } from '@/contexts/LayoutContext';
import { ConfirmProvider } from '@/app/components/ui/confirm-modal';
import { COLLAPSED_NAV_GROUPS_KEY } from '@/lib/navigation/nav-group-collapse';

function OpenSidebar() {
  const { setSidebarOpen, isSidebarOpen } = useLayout();
  return <button onClick={() => setSidebarOpen(true)} aria-expanded={isSidebarOpen}>메뉴 열기</button>;
}

function renderSidebar() {
  // Even a retrying application default must not retry an explicit cleanup.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, throwOnError: true }, mutations: { retry: 2, retryDelay: 0 } } });
  const tree = () => <QueryClientProvider client={client}><ConfirmProvider><LayoutProvider><OpenSidebar /><Sidebar /></LayoutProvider></ConfirmProvider></QueryClientProvider>;
  const rendered = render(tree());
  return { ...rendered, client, refresh: () => rendered.rerender(tree()) };
}

const cleanupButton = () => screen.getByRole('button', { name: '사용할 수 없는 즐겨찾기 삭제' });
const confirmDialog = () => screen.findByRole('dialog', { name: '사용할 수 없는 즐겨찾기 삭제' });

describe('사이드바 메뉴 조회 상태', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.user = { id: 'u', groups: ['USER'], permissions: [], authorizationVersion: 'v1' };
    auth.checkAuth.mockResolvedValue(undefined);
    menu.getHeadMenus.mockResolvedValue([]);
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 0 });
    menu.cleanupUnavailableBookmarks.mockResolvedValue({ removedCount: 1 });
  });

  it('나의 업무의 묶음은 펼친 채로 시작하고, 접은 묶음은 다음에 열어도 접혀 있다', async () => {
    auth.user.authorizationVersion = '';
    menu.getHeadMenus.mockResolvedValue([
      { menuNo: 1000000, menuNm: '나의 업무', children: [
        { menuNo: 1070000, menuNm: '업무·일정', children: [{ menuNo: 13, menuNm: '일정', modernRoute: '/smart-toolkit/schedule' }] },
        { menuNo: 1080000, menuNm: '결재·보고', children: [{ menuNo: 18, menuNm: '보고함', modernRoute: '/reports' }] },
      ] },
    ]);
    const first = renderSidebar();
    const group = (name: RegExp) => screen.findByRole('button', { name });
    expect(await group(/^업무·일정/)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: '일정' })).toHaveAttribute('href', '/smart-toolkit/schedule');

    await userEvent.click(await group(/^결재·보고/));
    expect(screen.queryByRole('link', { name: '보고함' })).not.toBeInTheDocument();
    first.unmount();

    renderSidebar();
    expect(await group(/^결재·보고/)).toHaveAttribute('aria-expanded', 'false');
    expect(await group(/^업무·일정/)).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(await group(/^결재·보고/));
    expect(screen.getByRole('link', { name: '보고함' })).toBeInTheDocument();
    expect(window.localStorage.getItem(COLLAPSED_NAV_GROUPS_KEY)).toBe('[]');
  });

  it('다른 영역의 묶음은 접힌 채로 시작한다', async () => {
    auth.user.authorizationVersion = '';
    menu.getHeadMenus.mockResolvedValue([{ menuNo: 9000000, menuNm: '관리 센터', children: [
      { menuNo: 9020000, menuNm: '사용자·조직', children: [{ menuNo: 3, menuNm: '부서 및 조직 관리', modernRoute: '/admin/user/departments' }] },
    ] }]);
    renderSidebar();
    expect(await screen.findByRole('button', { name: /^사용자·조직/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('로그는 권한으로 비는 구역을 건너뛰고 첫 항목 앞에는 구분선을 두지 않는다', async () => {
    auth.user.authorizationVersion = '';
    menu.getHeadMenus.mockResolvedValue([{ menuNo: 1, menuNm: '관리 센터', children: [
      { menuNo: 2, menuNm: '로그·모니터링', children: [
        { menuNo: 3, menuNm: '로그 통합 대시보드', menuOrdr: 1, modernRoute: '/admin/system/logs' },
        { menuNo: 4, menuNm: '웹 로그', menuOrdr: 8, modernRoute: '/admin/system/logs/web' },
        { menuNo: 5, menuNm: '시스템 로그', menuOrdr: 9, modernRoute: '/admin/system/logs/system' },
      ] },
    ] }]);
    renderSidebar();
    await userEvent.click(await screen.findByRole('button', { name: /로그·모니터링/ }));
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    expect(screen.getByRole('link', { name: '웹 로그' })).toHaveAttribute('href', '/admin/system/logs/web');
  });

  it('조회에 실패하면 실패를 말하고 다시 시도하면 메뉴를 다시 읽는다', async () => {
    menu.getHeadMenus.mockRejectedValueOnce(new Error('network')).mockResolvedValue([
      { menuNo: 1, menuNm: '업무', useYn: 'Y', children: [{ menuNo: 2, menuNm: '업무 홈', useYn: 'Y', modernRoute: WORK_HUB_ROUTE }] },
    ]);
    renderSidebar();

    expect(await screen.findByText('메뉴를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('이 계정에 배정된 메뉴가 없습니다.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(menu.getHeadMenus).toHaveBeenCalledTimes(2));
  });

  it('배정된 메뉴가 정말 없으면 실패가 아니라 배정 없음으로 말한다', async () => {
    menu.getHeadMenus.mockResolvedValue([]);
    renderSidebar();

    expect(await screen.findByText('이 계정에 배정된 메뉴가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('즐겨찾기를 사이드바 위쪽 묶음으로 보이고, 지금 열 수 없는 메뉴의 즐겨찾기는 뺀다 (2026-10-01)', async () => {
    menu.getHeadMenus.mockResolvedValue([
      { menuNo: 1, menuNm: '업무', useYn: 'Y', children: [{ menuNo: 2, menuNm: '업무 홈', useYn: 'Y', modernRoute: WORK_HUB_ROUTE }] },
    ]);
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [{ menuNo: 2, menuNm: '업무 홈' }, { menuNo: 99, menuNm: '회수된 메뉴' }], unavailableCount: 0 });
    renderSidebar();

    const group = await screen.findByRole('group', { name: '즐겨찾기' });
    expect(await within(group).findByRole('link', { name: '업무 홈' })).toHaveAttribute('href', WORK_HUB_ROUTE);
    expect(within(group).queryByText('회수된 메뉴')).not.toBeInTheDocument();
  });

  it('열 수 있는 즐겨찾기가 없어도 보관 개수만 알리고 취소하면 쓰지 않는다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 2 });
    renderSidebar();
    expect(await screen.findByText('사용할 수 없는 즐겨찾기 2개가 보관되어 있습니다.')).toBeInTheDocument();
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
    await userEvent.click(cleanupButton());
    const dialog = await confirmDialog();
    expect(within(dialog).getByRole('button', { name: '취소' })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(cleanupButton()).toHaveFocus());
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
    expect(menu.getHeadMenus).toHaveBeenCalledTimes(2);
    expect(menu.getMyBookmarkStatus).toHaveBeenCalledTimes(2);
  });

  it('메뉴 조회 실패를 빈 트리로 간주해 모든 즐겨찾기를 정리하지 않는다', async () => {
    menu.getHeadMenus.mockRejectedValue(new Error('head unavailable'));
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [{ menuNo: 99, menuNm: '보존할 메뉴' }], unavailableCount: 1 });
    renderSidebar();
    expect(await screen.findByText('즐겨찾기의 현재 상태를 확인하지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/사용할 수 없는 즐겨찾기 \d+개/)).not.toBeInTheDocument();
    expect(cleanupButton()).toBeDisabled();
    await userEvent.click(cleanupButton());
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('즐겨찾기 조회 실패는 0건이 아니며 재시도 뒤에만 정리할 수 있다', async () => {
    menu.getMyBookmarkStatus.mockRejectedValueOnce(new Error('status unavailable')).mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    renderSidebar();
    expect(await screen.findByText('즐겨찾기의 현재 상태를 확인하지 못했습니다.')).toBeInTheDocument();
    expect(cleanupButton()).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '즐겨찾기 상태 다시 확인' }));
    expect(await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.')).toBeInTheDocument();
    expect(cleanupButton()).not.toBeDisabled();
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('전체 메뉴를 아직 읽는 중이면 숨김 개수를 확정하거나 정리하지 않는다', async () => {
    let finish: (value: []) => void = () => undefined;
    menu.getHeadMenus.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 2 });
    renderSidebar();
    expect(await screen.findByText('즐겨찾기의 현재 상태를 확인하는 중입니다.')).toBeInTheDocument();
    expect(cleanupButton()).toBeDisabled();
    expect(screen.queryByText(/사용할 수 없는 즐겨찾기 \d+개/)).not.toBeInTheDocument();
    await act(async () => { finish([]); });
    expect(await screen.findByText('사용할 수 없는 즐겨찾기 2개가 보관되어 있습니다.')).toBeInTheDocument();
  });

  it('확인 전 재조회가 실패하면 이전 개수로 확인창을 열거나 삭제하지 않는다', async () => {
    menu.getHeadMenus.mockResolvedValueOnce([]).mockRejectedValue(new Error('fresh read failed'));
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await userEvent.click(cleanupButton());
    await screen.findByText('즐겨찾기의 현재 상태를 확인하지 못했습니다.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('성공한 빈 전체 트리에서는 기존 서버 목록을 UI 불가 후보로 확인한다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [{ menuNo: 99, menuNm: '화면에서 열 수 없는 이름' }], unavailableCount: 1 });
    const { client } = renderSidebar();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await screen.findByText('사용할 수 없는 즐겨찾기 2개가 보관되어 있습니다.');
    expect(screen.queryByText('화면에서 열 수 없는 이름')).not.toBeInTheDocument();
    await userEvent.click(cleanupButton());
    const dialog = await confirmDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(menu.cleanupUnavailableBookmarks).toHaveBeenCalledWith({
      expectedAuthorizationVersion: 'v1', expectedServerUnavailableCount: 1, uiUnavailableMenuNos: [99],
    }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['menus', 'bookmarks'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['menus', 'command-center', 'bookmarks'] });
  });

  it('확인 직전에 새로 읽은 개수와 전체 트리로 후보를 고정한다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValueOnce({ bookmarks: [], unavailableCount: 1 })
      .mockResolvedValue({ bookmarks: [{ menuNo: 99, menuNm: '새 후보' }], unavailableCount: 2 });
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await userEvent.click(cleanupButton());
    const dialog = await confirmDialog();
    expect(within(dialog).getByText('3개를 즐겨찾기에서 삭제할까요? 권한이 복구되어도 자동으로 돌아오지 않습니다.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(menu.cleanupUnavailableBookmarks).toHaveBeenCalledWith({
      expectedAuthorizationVersion: 'v1', expectedServerUnavailableCount: 2, uiUnavailableMenuNos: [99],
    }));
  });

  it.each(['account', 'authorization'])('확인 중 %s가 바뀌면 새 scope로 바꿔 보내지 않고 취소한다', async (change) => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    const { refresh } = renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await userEvent.click(cleanupButton());
    const dialog = await confirmDialog();
    auth.user = { ...auth.user, ...(change === 'account' ? { id: 'other' } : { authorizationVersion: 'v2' }) };
    refresh();
    await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('즐겨찾기 상태가 변경되었습니다. 다시 확인해 주세요.', 'info'));
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('확인 중 즐겨찾기 변경이 알려지면 기존 후보를 폐기한다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    const { client } = renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await userEvent.click(cleanupButton());
    const dialog = await confirmDialog();
    await act(() => client.invalidateQueries({ queryKey: ['menus', 'bookmarks'], refetchType: 'none' }));
    await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('즐겨찾기 상태가 변경되었습니다. 다시 확인해 주세요.', 'info'));
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('409 뒤에는 인증·목록을 갱신하고 자동 재시도 없이 다시 확인받는다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    menu.cleanupUnavailableBookmarks.mockRejectedValueOnce({ response: { status: 409 } }).mockResolvedValue({ removedCount: 1 });
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await userEvent.click(cleanupButton());
    await userEvent.click(within(await confirmDialog()).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(auth.checkAuth).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(cleanupButton()).not.toHaveAttribute('aria-busy', 'true'));
    expect(menu.cleanupUnavailableBookmarks).toHaveBeenCalledTimes(1);
    await userEvent.click(cleanupButton());
    await userEvent.click(within(await confirmDialog()).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(menu.cleanupUnavailableBookmarks).toHaveBeenCalledTimes(2));
  });

  it('정리 대상을 다시 읽는 동안 단추를 잠그고 대상이 없어지면 삭제하지 않는다', async () => {
    let finish!: (value: { bookmarks: never[]; unavailableCount: number }) => void;
    menu.getMyBookmarkStatus.mockResolvedValueOnce({ bookmarks: [], unavailableCount: 1 })
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    const cleanup = cleanupButton();
    await userEvent.click(cleanup);
    try {
      expect(cleanup).toHaveAttribute('aria-busy', 'true');
      expect(cleanup).toBeDisabled();
    } finally {
      await act(async () => { finish({ bookmarks: [], unavailableCount: 0 }); });
    }
    await waitFor(() => expect(cleanup).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('같은 틱의 연타에도 확인과 정리 요청은 각각 하나다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    let finish: (value: { removedCount: number }) => void = () => undefined;
    menu.cleanupUnavailableBookmarks.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    act(() => { cleanupButton().click(); cleanupButton().click(); });
    const dialog = await confirmDialog();
    expect(menu.getMyBookmarkStatus).toHaveBeenCalledTimes(2);
    const submit = within(dialog).getByRole('button', { name: '삭제' });
    act(() => { submit.click(); submit.click(); });
    await waitFor(() => expect(menu.cleanupUnavailableBookmarks).toHaveBeenCalledTimes(1));
    try {
      await userEvent.click(cleanupButton());
      expect(menu.getMyBookmarkStatus).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(menu.cleanupUnavailableBookmarks).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { finish({ removedCount: 1 }); });
    }
  });

  it('정리 중인 단추는 대기·사용 불가로 표시되고 다시 눌러도 요청은 하나이며, 실패하면 알리고 대기를 푼다', async () => {
    // 폼 검증 census 의 쓰기 지점(정리 훅의 mutation.mutateAsync)이 부르는 서비스다 — 이 이름으로 그 경계와 잇는다.
    const mutation = menu.cleanupUnavailableBookmarks;
    let finishHead: (value: []) => void = () => undefined;
    let rejectCleanup: (reason: unknown) => void = () => undefined;
    menu.getHeadMenus.mockImplementationOnce(() => new Promise(resolve => { finishHead = resolve; }));
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    mutation.mockImplementationOnce(() => new Promise((_, reject) => { rejectCleanup = reject; }));
    renderSidebar();
    const cleanup = await screen.findByRole('button', { name: '사용할 수 없는 즐겨찾기 삭제' });
    // 상태를 확정하기 전에는 정리할 수 없다.
    expect(cleanup).toBeDisabled();
    await act(async () => { finishHead([]); });
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await waitFor(() => expect(cleanup).not.toBeDisabled());
    await userEvent.click(cleanup);
    const submit = within(await confirmDialog()).getByRole('button', { name: '삭제' });
    act(() => { submit.click(); submit.click(); });
    // 확인창을 닫을 때까진 초점을 돌려받고 삭제 요청이 시작되면 네이티브 단추도 잠근다.
    await waitFor(() => expect(cleanup).toHaveAttribute('aria-busy', 'true'));
    expect(cleanup).toHaveAttribute('aria-disabled', 'true');
    await waitFor(() => expect(cleanup).toBeDisabled());
    await userEvent.click(cleanup);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mutation).toHaveBeenCalledTimes(1);
    await act(async () => { rejectCleanup({ response: { status: 500 } }); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('즐겨찾기 상태를 확인하거나 삭제하지 못했습니다. 다시 시도해 주세요.', 'error'));
    expect(cleanup).not.toHaveAttribute('aria-busy', 'true');
    expect(mutation).toHaveBeenCalledTimes(1);
  });

  it('재조회 중 비활성화로 초점을 잃은 단추에도 확인을 취소하면 초점이 돌아온다', async () => {
    let finish!: (value: []) => void;
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    menu.getHeadMenus.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const cleanup = cleanupButton();
    await userEvent.click(cleanup);
    // jsdom은 브라우저와 달리 비활성화만으로 초점을 잃지 않는다.
    const temporary = document.body.appendChild(document.createElement('button'));
    temporary.focus();
    temporary.remove();
    expect(document.body).toHaveFocus();
    await act(async () => { finish([]); });
    await confirmDialog();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(cleanup).toHaveFocus());
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });

  it('열린 서랍 위 확인창의 Escape는 정리만 취소하고 서랍·초점을 보존한다', async () => {
    menu.getMyBookmarkStatus.mockResolvedValue({ bookmarks: [], unavailableCount: 1 });
    renderSidebar();
    await screen.findByText('사용할 수 없는 즐겨찾기 1개가 보관되어 있습니다.');
    await userEvent.click(screen.getByRole('button', { name: '메뉴 열기' }));
    await userEvent.click(cleanupButton());
    await confirmDialog();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '메뉴 열기' })).toHaveAttribute('aria-expanded', 'true');
    expect(cleanupButton()).toHaveFocus();
    expect(menu.cleanupUnavailableBookmarks).not.toHaveBeenCalled();
  });
});
