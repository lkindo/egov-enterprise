import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalCommandCenter } from '../global-command-center';
import { GlobalShortcutProvider } from '../global-shortcut-provider';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { pageInProjection } from '@/test-utils/projection';
import ko from '../../../../../messages/ko.json';
import en from '../../../../../messages/en.json';

// 고정 메뉴의 경로 — 원본에서는 로그인만 요구하는 관리 화면이 게이트를 통과하는지를 함께 본다. 그 화면이 투영으로 빠진
//   생성물에는 그런 관리 화면이 없으므로 관리 밖 core 경로로 본다(page 파일이 원장에 있고 실제로 없을 때다).
const WORK_HUB_ROUTE = pageInProjection('/admin/work-hub') ? '/admin/work-hub' : '/smart-toolkit/dept-job';
const COLLABORATION_ROUTE = pageInProjection('/admin/collaboration') ? '/admin/collaboration' : '/search';
const HELP_ROUTE = pageInProjection('/admin/help') ? '/admin/help' : '/search';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  logout: vi.fn(),
  getHeadMenus: vi.fn(),
  getLeftMenus: vi.fn(),
  getMyBookmarks: vi.fn(),
  user: undefined as { id: string; esntlId?: string; authorizationVersion?: string } | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ logout: mocks.logout, user: mocks.user }),
}));

vi.mock('@/services/business/user/MenuService', () => ({
  menuService: {
    getHeadMenus: (...args: unknown[]) => mocks.getHeadMenus(...args),
    getLeftMenus: (...args: unknown[]) => mocks.getLeftMenus(...args),
    getMyBookmarks: (...args: unknown[]) => mocks.getMyBookmarks(...args),
  },
}));

function CommandCenterHarness({
  isMounted = true,
  onBackgroundClick,
  queryClient: providedQueryClient,
}: {
  isMounted?: boolean;
  onBackgroundClick?: () => void;
  queryClient?: QueryClient;
}) {
  const [queryClient] = useState(() => providedQueryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queryClient}>
    <GlobalShortcutProvider>
      <button type="button" onClick={onBackgroundClick}>커맨드 센터 호출 위치</button>
      <div data-testid="preconfigured-background">기존 속성 보존 대상</div>
      {isMounted && <GlobalCommandCenter />}
    </GlobalShortcutProvider>
    </QueryClientProvider>
  );
}

function renderCommandCenter(onBackgroundClick?: () => void) {
  return render(<CommandCenterHarness onBackgroundClick={onBackgroundClick} />);
}

async function openFromTrigger(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByRole('button', { name: '커맨드 센터 호출 위치' });
  trigger.focus();
  await user.keyboard('{Control>}k{/Control}');
  await screen.findByRole('dialog', { name: '빠른 이동' });
  return trigger;
}

describe('GlobalCommandCenter accessibility contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getHeadMenus.mockResolvedValue([]);
    mocks.getLeftMenus.mockResolvedValue([]);
    mocks.getMyBookmarks.mockResolvedValue([]);
    mocks.user = { id: 'staff01', esntlId: 'internal-1', authorizationVersion: 'v1' };
    window.localStorage.clear();
  });

  it('헤더의 빠른 이동 버튼이 보낸 요청으로도 열린다 — 단축키를 몰라도 즐겨찾기에 닿는다 (2026-10-01)', async () => {
    renderCommandCenter();
    const { requestCommandCenter } = await import('@/lib/navigation/command-center-bridge');
    act(() => requestCommandCenter());
    expect(await screen.findByRole('dialog', { name: '빠른 이동' })).toBeInTheDocument();
    // 머리글 입구와 열린 대화상자가 같은 이름이어야 다른 기능을 연 것으로 들리지 않는다.
    expect(ko.shell.commandCenterDialogLabel).toBe(ko.shell.quickNav);
    expect(en.shell.commandCenterDialogLabel).toBe(en.shell.quickNav);
  });

  it('띄어쓰기를 보정해 정확한 메뉴부터 보이고 허용된 메뉴의 별칭과 묶음만 찾는다', async () => {
    mocks.user = { id: 'staff01' };
    mocks.getHeadMenus.mockResolvedValue([
      { menuNo: 1, menuNm: '나의 업무', children: [
        { menuNo: 7, menuNm: '업무·일정', children: [
          { menuNo: 2, menuNm: '업무 요청', modernRoute: '/requests', menuOrdr: 2 },
          { menuNo: 3, menuNm: '회의실·차량 예약', modernRoute: '/reservations', menuOrdr: 4 },
        ] },
        { menuNo: 8, menuNm: '결재·보고', children: [
          { menuNo: 4, menuNm: '메모보고 관리', modernRoute: '/admin/operation/memo-reports', menuOrdr: 3 },
        ] },
      ] },
      { menuNo: 5, menuNm: '메일 발송 이력', modernRoute: '/admin/collaboration/mail-history' },
      { menuNo: 6, menuNm: '메일발송', modernRoute: '/admin/collaboration/mail-send' },
    ]);
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    await screen.findByRole('option', { name: '메일발송' });
    const input = screen.getByRole('combobox');
    const searchMenus = (value: string) => {
      fireEvent.change(input, { target: { value } });
      return screen.getAllByRole('option').slice(0, -1).map(option => option.getAttribute('aria-label'));
    };
    expect(searchMenus('메일 발송')).toEqual(['메일발송', '메일 발송 이력']);
    expect(searchMenus('업무요청')).toEqual(['나의 업무 > 업무·일정 > 업무 요청']);
    expect(searchMenus('메모 보고')).toEqual(['나의 업무 > 결재·보고 > 메모보고 관리']);
    expect(searchMenus('회의실 예약')).toEqual(['나의 업무 > 업무·일정 > 회의실·차량 예약']);
    expect(searchMenus('업무·일정')).toEqual(['나의 업무 > 업무·일정 > 업무 요청', '나의 업무 > 업무·일정 > 회의실·차량 예약']);
    expect(searchMenus('받은 보고')).toEqual([]);
    expect(searchMenus('·')).toEqual([]);
    searchMenus('메일 발송');
    await user.keyboard('{Enter}');
    expect(mocks.push).toHaveBeenCalledWith('/admin/collaboration/mail-send');
  });

  it('열린 명령센터도 메뉴 무효화 시 과거 항목을 감추고 회수된 응답을 반영한다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.getHeadMenus.mockResolvedValueOnce([{ menuNo: 88, menuNm: '회수될 메뉴', modernRoute: '/old-menu' }]);
    const user = userEvent.setup();
    render(<CommandCenterHarness queryClient={queryClient} />);
    await openFromTrigger(user);
    expect(await screen.findByRole('option', { name: '회수될 메뉴' })).toBeInTheDocument();

    let finishRefresh!: (menus: never[]) => void;
    mocks.getHeadMenus.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    await act(async () => { void queryClient.invalidateQueries({ queryKey: ['menus'] }); });
    await waitFor(() => expect(screen.queryByRole('option', { name: '회수될 메뉴' })).not.toBeInTheDocument());
    await act(async () => { finishRefresh([]); });
    expect(screen.queryByRole('option', { name: '회수될 메뉴' })).not.toBeInTheDocument();
    expect(mocks.getHeadMenus).toHaveBeenCalledTimes(2);
  });

  it('🚨 검색어가 비면 즐겨찾기와 최근 방문을 먼저 보이고, 지금 볼 수 없는 메뉴는 뺀다 (DIP B5 F2)', async () => {
    const user = userEvent.setup();
    mocks.user = { id: 'staff01' };
    mocks.getHeadMenus.mockResolvedValue([
      { menuNo: 1, menuNm: '업무', modernRoute: WORK_HUB_ROUTE, children: [
        { menuNo: 11, menuNm: '결재함', modernRoute: '/approvals' },
        { menuNo: 12, menuNm: '공지', modernRoute: HELP_ROUTE },
      ] },
    ]);
    mocks.getMyBookmarks.mockResolvedValue([{ menuNo: 11, menuNm: '결재함' }]);
    // 99 는 배정이 회수된 메뉴다 — 기록에 있어도 보이지 않아야 한다. 11 은 이미 즐겨찾기라 최근 방문에서 뺀다.
    window.localStorage.setItem('egov.recent-menus.v1:staff01', JSON.stringify([99, 11, 12]));

    renderCommandCenter();
    await openFromTrigger(user);

    const favorites = await screen.findByRole('group', { name: '즐겨찾기' });
    expect(within(favorites).getAllByRole('option').map((option) => option.getAttribute('aria-label'))).toEqual(['업무 > 결재함']);
    const recents = screen.getByRole('group', { name: '최근 방문' });
    expect(within(recents).getAllByRole('option').map((option) => option.getAttribute('aria-label'))).toEqual(['업무 > 공지']);

    await user.click(within(favorites).getByRole('option', { name: '업무 > 결재함' }));
    expect(mocks.push).toHaveBeenCalledWith('/approvals');
  });

  it('즐겨찾기를 못 읽어도 메뉴 검색은 그대로 쓴다 (DIP B5 F2)', async () => {
    const user = userEvent.setup();
    mocks.getMyBookmarks.mockRejectedValue(new Error('down'));
    renderCommandCenter();
    await openFromTrigger(user);
    expect(await screen.findByRole('option', { name: '로그아웃' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '즐겨찾기' })).toBeNull();
  });

  it('3·4단계 메뉴를 검색하고 즐겨찾기·최근 방문에서 같은 목적지로 이동한다', async () => {
    const user = userEvent.setup();
    mocks.user = { id: 'staff01' };
    mocks.getHeadMenus.mockResolvedValue([
      { menuNo: 1, menuNm: '업무', modernRoute: WORK_HUB_ROUTE, children: [
        { menuNo: 11, menuNm: '팀 업무', children: [
          { menuNo: 111, menuNm: '결재함', modernRoute: '/approvals?tab=received#list', children: [
            { menuNo: 1111, menuNm: '결재 이력', modernRoute: '/approvals?tab=archive#list' },
          ] },
        ] },
        { menuNo: 88, menuNm: '중지 분류', useYn: 'N', children: [
          { menuNo: 89, menuNm: '중지 결재 이력', modernRoute: '/approvals?tab=archive#list' },
        ] },
      ] },
    ]);
    mocks.getMyBookmarks.mockResolvedValue([{ menuNo: 111 }, { menuNo: 89 }, { menuNo: 99 }]);
    window.localStorage.setItem('egov.recent-menus.v1:staff01', JSON.stringify([99, 111, 1111, 89]));
    renderCommandCenter();
    await openFromTrigger(user);

    const favorites = await screen.findByRole('group', { name: '즐겨찾기' });
    expect(within(favorites).getAllByRole('option').map(option => option.getAttribute('aria-label')))
      .toEqual(['업무 > 팀 업무 > 결재함']);
    const recents = screen.getByRole('group', { name: '최근 방문' });
    expect(within(recents).getAllByRole('option').map(option => option.getAttribute('aria-label')))
      .toEqual(['업무 > 팀 업무 > 결재함 > 결재 이력']);
    expect(screen.getByRole('option', { name: '업무' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /중지/ })).toBeNull();

    await user.click(within(favorites).getByRole('option', { name: '업무 > 팀 업무 > 결재함' }));
    expect(mocks.push).toHaveBeenLastCalledWith('/approvals?tab=received#list');
    await openFromTrigger(user);
    await user.click(within(await screen.findByRole('group', { name: '최근 방문' }))
      .getByRole('option', { name: '업무 > 팀 업무 > 결재함 > 결재 이력' }));
    expect(mocks.push).toHaveBeenLastCalledWith('/approvals?tab=archive#list');
    await openFromTrigger(user);
    fireEvent.change(screen.getByRole('combobox', { name: '빠른 이동 검색어' }), { target: { value: '결재 이력' } });
    await user.click(await screen.findByRole('option', { name: '업무 > 팀 업무 > 결재함 > 결재 이력' }));
    expect(mocks.push).toHaveBeenLastCalledWith('/approvals?tab=archive#list');
    expect(mocks.getHeadMenus).toHaveBeenCalledTimes(3);
    expect(mocks.getLeftMenus).not.toHaveBeenCalled();
  });

  it('권한 버전이 바뀌면 이전 메뉴를 즉시 숨기고 새 허용 목록을 읽는다', async () => {
    const user = userEvent.setup();
    mocks.getHeadMenus.mockResolvedValueOnce([{ menuNo: 1, menuNm: '회수할 메뉴', modernRoute: HELP_ROUTE }]);
    const { rerender } = renderCommandCenter();
    await openFromTrigger(user);
    expect(await screen.findByRole('option', { name: '회수할 메뉴' })).toBeInTheDocument();
    mocks.user = { ...mocks.user!, authorizationVersion: 'v2' };
    mocks.getHeadMenus.mockResolvedValueOnce([]);
    rerender(<CommandCenterHarness />);
    expect(screen.queryByRole('option', { name: '회수할 메뉴' })).toBeNull();
    await waitFor(() => expect(mocks.getHeadMenus).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('option', { name: '회수할 메뉴' })).toBeNull();
  });

  it('계정 전환 뒤 도착한 이전 메뉴·즐겨찾기 응답을 다시 표시하지 않는다', async () => {
    const user = userEvent.setup();
    let resolveOldMenu!: (value: unknown) => void;
    let resolveOldBookmarks!: (value: unknown) => void;
    mocks.getHeadMenus.mockReturnValueOnce(new Promise(resolve => { resolveOldMenu = resolve; }));
    mocks.getMyBookmarks.mockReturnValueOnce(new Promise(resolve => { resolveOldBookmarks = resolve; }));
    const { rerender } = renderCommandCenter();
    await openFromTrigger(user);
    mocks.user = { id: 'staff02', esntlId: 'internal-2', authorizationVersion: 'v1' };
    mocks.getHeadMenus.mockResolvedValueOnce([{ menuNo: 2, menuNm: '새 계정 메뉴', modernRoute: WORK_HUB_ROUTE }]);
    rerender(<CommandCenterHarness />);
    expect(await screen.findByRole('option', { name: '새 계정 메뉴' })).toBeInTheDocument();
    await act(async () => {
      resolveOldMenu([{ menuNo: 1, menuNm: '이전 계정 메뉴', modernRoute: HELP_ROUTE }]);
      resolveOldBookmarks([{ menuNo: 1 }]);
    });
    expect(screen.queryByRole('option', { name: '이전 계정 메뉴' })).toBeNull();
    expect(screen.queryByRole('group', { name: '즐겨찾기' })).toBeNull();
    expect(screen.getByRole('option', { name: '새 계정 메뉴' })).toBeInTheDocument();
  });

  it('같은 계정에서 다시 열어도 메뉴 변경과 빈 응답을 반영한다', async () => {
    const user = userEvent.setup();
    mocks.getHeadMenus.mockResolvedValueOnce([{ menuNo: 1, menuNm: '삭제할 메뉴', modernRoute: HELP_ROUTE }]);
    renderCommandCenter();
    await openFromTrigger(user);
    expect(await screen.findByRole('option', { name: '삭제할 메뉴' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    mocks.getHeadMenus.mockResolvedValueOnce([]);
    await openFromTrigger(user);
    await waitFor(() => expect(mocks.getHeadMenus).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('option', { name: '삭제할 메뉴' })).toBeNull();
  });

  it('광역 검색 제안은 선언된 q만 인코딩하여 기존 검색 주소로 이동한다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    const query = '홍 길동 + & #';
    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    fireEvent.change(input, { target: { value: query } });
    expect(input).toHaveAttribute('maxlength', '200');
    await user.click(await screen.findByRole('option', { name: `"${query}" 통합 검색 — 게시글 제목·임직원·메뉴` }));
    expect(mocks.push).toHaveBeenCalledWith('/search' + '?q=' + encodeURIComponent(query));
  });

  it('🚨 일치하는 항목이 있어도 통합 검색 제안을 마지막에 둔다 (DIP V9)', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);

    fireEvent.change(screen.getByRole('combobox', { name: '빠른 이동 검색어' }), { target: { value: '로그' } });

    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.getAttribute('aria-label'))).toEqual([
      '로그아웃',
      '"로그" 통합 검색 — 게시글 제목·임직원·메뉴',
    ]);
  });

  it('🚨 방향키로 고른 항목을 aria-activedescendant 와 aria-selected 로 알린다 (DIP V9)', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    // 모든 생성물에 있는 두 항목(로그아웃·통합 검색 제안) 사이를 오간다 — 협업 허브 바로가기는 쪽지 기능의 shell-links 기여라
    // 구성마다 있거나 없다(렌더 경로는 global-command-center.shell-links.test.tsx 가 가짜 레지스트리로 본다).
    fireEvent.change(input, { target: { value: '로그' } });
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(2);

    expect(input).toHaveAttribute('aria-controls', 'command-center-results');
    expect(input).toHaveAttribute('aria-activedescendant', options[0]!.id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowDown}');

    expect(input).toHaveAttribute('aria-activedescendant', options[1]!.id);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('aria-selected', 'false');
  });

  it('고른 항목은 크기·위치를 바꾸지 않고 면과 aria-selected 로만 말한다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    fireEvent.change(screen.getByRole('combobox', { name: '빠른 이동 검색어' }), { target: { value: '로그' } });
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    // 마우스를 올린 항목이 골라진다 — 고른 항목·고르지 않은 항목과 그 안의 아이콘·화살표가 커지거나 밀려 들어오면 목록이 출렁인다.
    const motionTokens = (element: Element) =>
      (element.getAttribute('class') ?? '').split(/\s+/).filter((name) => /(^|:)-?(scale|translate-[xy])-/.test(name));
    const motionInOptions = () =>
      options.flatMap((option) => [option, ...Array.from(option.querySelectorAll('*'))].flatMap(motionTokens));
    expect(motionInOptions()).toEqual([]);

    // 선택을 옮겨 두 행의 선택·미선택 분기가 뒤바뀐 뒤에도 같다.
    await user.keyboard('{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('aria-selected', 'false');
    expect(motionInOptions()).toEqual([]);
  });

  /*
   * [2026-10-10] 방향키가 고르는 순서는 화면에 보이는 순서다. 결과는 분류(메뉴·시스템…)별로 묶어 그리는데, 종전에는
   *   고르는 순서가 [빠른 이동…, 메뉴…] 그대로라 메뉴가 있으면 '협업 통합 허브' 에서 한 번 내릴 때 바로 아래 메뉴가 아니라
   *   맨 아래 '로그아웃' 이 골라졌다 — 그 상태로 Enter 를 누르면 로그아웃됐다.
   */
  it('메뉴가 있어도 방향키는 화면에 보이는 순서대로 고르고, Enter 는 보이는 선택 항목을 연다', async () => {
    mocks.getHeadMenus.mockResolvedValue([{ menuNo: 7, menuNm: '통합 검색 바로가기', modernRoute: '/search' }]);
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    await screen.findByRole('option', { name: '통합 검색 바로가기' });
    const options = screen.getAllByRole('option');
    expect(options.at(-1)).toHaveAccessibleName('로그아웃');

    for (const option of options) {
      expect(input).toHaveAttribute('aria-activedescendant', option.id);
      expect(option).toHaveAttribute('aria-selected', 'true');
      await user.keyboard('{ArrowDown}');
    }
    // 마지막에서 한 번 더 내리면 처음으로 돈다.
    expect(input).toHaveAttribute('aria-activedescendant', options[0]!.id);

    // 보이는 순서로 메뉴 항목까지 내려가 Enter 를 누르면 그 메뉴를 연다 — 로그아웃하지 않는다.
    while (input.getAttribute('aria-activedescendant') !== screen.getByRole('option', { name: '통합 검색 바로가기' }).id) {
      await user.keyboard('{ArrowDown}');
    }
    await user.keyboard('{Enter}');
    expect(mocks.push).toHaveBeenCalledWith('/search');
    expect(mocks.logout).not.toHaveBeenCalled();
  });

  it('방향키로 고른 항목을 결과 상자 안으로 끌어온다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    fireEvent.change(screen.getByRole('combobox', { name: '빠른 이동 검색어' }), { target: { value: '로그' } });
    const options = await screen.findAllByRole('option');
    const scrollIntoView = vi.fn();
    options[1]!.scrollIntoView = scrollIntoView;

    await user.keyboard('{ArrowDown}');

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('한글 조합을 끝내는 Enter 는 선택 항목을 실행하지 않는다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    fireEvent.change(input, { target: { value: '로그' } });
    expect(await screen.findByRole('option', { name: '로그아웃' })).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '빠른 이동' })).toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
  });

  it('결과가 0건이면 방향키가 선택 위치를 망가뜨리지 않는다 — 항목이 다시 생기면 첫 항목이 골라져 있다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tooLong = '한'.repeat(201);
    mocks.getHeadMenus.mockResolvedValueOnce([]);
    const user = userEvent.setup();
    render(<CommandCenterHarness queryClient={queryClient} />);
    await openFromTrigger(user);
    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    fireEvent.change(input, { target: { value: tooLong } });
    await waitFor(() => expect(mocks.getHeadMenus).toHaveBeenCalledOnce());
    expect(screen.queryAllByRole('option')).toHaveLength(0);

    await user.keyboard('{ArrowDown}');
    await user.keyboard('{ArrowUp}');

    // 검색어를 바꾸지 않은 채 메뉴가 다시 읽혀 일치 항목이 생긴다(검색어를 바꾸면 선택 위치가 0 으로 돌아가 결함이 가려진다).
    mocks.getHeadMenus.mockResolvedValue([{ menuNo: 5, menuNm: tooLong, modernRoute: HELP_ROUTE }]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['menus'] }); });
    const option = await screen.findByRole('option', { name: tooLong });
    expect(option).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', option.id);
  });

  it.each([
    ['Radix 대화상자(data-state=open)', { role: 'dialog', 'data-state': 'open' }],
    ['확인 창(alertdialog)', { role: 'alertdialog', 'data-state': 'open' }],
    ['aria-modal 대화상자', { role: 'dialog', 'aria-modal': 'true' }],
  ])('%s 가 열려 있으면 Ctrl+K 로 열지 않고 키의 기본 동작도 막지 않는다', async (_label, attributes) => {
    renderCommandCenter();
    const modal = document.createElement('div');
    for (const [name, value] of Object.entries(attributes)) modal.setAttribute(name, value);
    document.body.appendChild(modal);
    try {
      const notPrevented = fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
      expect(notPrevented).toBe(true);
      expect(screen.queryByRole('dialog', { name: '빠른 이동' })).toBeNull();
    } finally {
      modal.remove();
    }

    // 모달이 닫히면 다시 열린다(처리한 키라 기본 동작을 막는다).
    let prevented = false;
    act(() => { prevented = !fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
    expect(prevented).toBe(true);
    expect(await screen.findByRole('dialog', { name: '빠른 이동' })).toBeInTheDocument();
  });

  it('비모달 Popover(머리글 계정 메뉴)가 열려 있어도 Ctrl+K 로 연다', async () => {
    render(
      <>
        <CommandCenterHarness />
        <Popover defaultOpen>
          <PopoverTrigger>계정</PopoverTrigger>
          <PopoverContent aria-label="계정 메뉴">계정 메뉴 내용</PopoverContent>
        </Popover>
      </>,
    );
    // 실제 Popover 도 role="dialog"·data-state="open" 을 낸다 — 모달 판정이 이것을 잡으면 단축키가 막힌다.
    expect(await screen.findByRole('dialog', { name: '계정 메뉴' })).toHaveAttribute('data-state', 'open');

    act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });

    expect(await screen.findByRole('dialog', { name: '빠른 이동' })).toBeInTheDocument();
  });

  it('실제 모달 Dialog 가 열려 있으면 Ctrl+K 로 열지 않는다', async () => {
    // 전역 setup 의 Dialog 대역은 aria-modal 만 낸다 — 실제 Radix 모달이 내는 표지(data-state)로 판정되는지 실물로 본다.
    const { Dialog, DialogContent, DialogDescription, DialogTitle } =
      await vi.importActual<typeof import('@/components/ui/dialog')>('@/components/ui/dialog');
    render(
      <>
        <CommandCenterHarness />
        <Dialog defaultOpen>
          <DialogContent>
            <DialogTitle>편집 창</DialogTitle>
            <DialogDescription>편집 중인 내용</DialogDescription>
          </DialogContent>
        </Dialog>
      </>,
    );
    expect(await screen.findByRole('dialog', { name: '편집 창' })).toBeInTheDocument();

    const notPrevented = fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    expect(notPrevented).toBe(true);
    expect(screen.queryByRole('dialog', { name: '빠른 이동' })).toBeNull();
  });

  it('결과 상자의 높이 상한은 낮은 화면에서도 10rem 아래로 내려가지 않는다(넘치는 몫은 바깥 스크롤이 받는다)', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);

    const results = screen.getByRole('listbox', { name: '빠른 이동 결과' }).parentElement;
    expect(results).toHaveClass('max-h-[min(460px,max(10rem,calc(100dvh-16rem)))]', 'overflow-y-auto');
  });

  it('닫힌 Radix 대화상자(data-state=closed)는 열기를 막지 않는다', async () => {
    renderCommandCenter();
    const closed = document.createElement('div');
    closed.setAttribute('role', 'dialog');
    closed.setAttribute('data-state', 'closed');
    document.body.appendChild(closed);
    try {
      act(() => { fireEvent.keyDown(window, { key: 'k', ctrlKey: true }); });
      expect(await screen.findByRole('dialog', { name: '빠른 이동' })).toBeInTheDocument();
    } finally {
      closed.remove();
    }
  });

  it('프로그램으로 주입된 길이 초과 검색어도 이동 제안으로 만들지 않는다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    await openFromTrigger(user);
    fireEvent.change(screen.getByRole('combobox', { name: '빠른 이동 검색어' }), { target: { value: '한'.repeat(201) } });
    expect(screen.getByRole('alert')).toHaveTextContent('200자 이내');
    expect(screen.queryByRole('option', { name: /통합 검색/ })).not.toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('배경은 포커스 대상이 아니며 배경으로 닫아도 단축키 호출 위치로 포커스를 돌린다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    const trigger = await openFromTrigger(user);

    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    expect(input).toHaveFocus();

    const backdrop = screen.getByTestId('global-command-backdrop');
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    expect(backdrop).not.toHaveAttribute('role');
    expect(backdrop).not.toHaveAttribute('tabindex');

    fireEvent.click(backdrop);

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '빠른 이동' })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it('Tab과 Shift+Tab을 대화상자 안에서 순환시키고 Escape로 닫은 뒤 포커스를 복귀시킨다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();
    const trigger = await openFromTrigger(user);

    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    // [DIP V9] combobox 패턴 — 결과 항목은 Tab 순서가 아니라 방향키와 aria-activedescendant 로 고른다.
    //   그래서 대화상자 안의 Tab 순환은 입력칸 하나에 머문다(밖으로 새지 않는 것이 이 테스트의 요지다).
    expect(screen.getByRole('option', { name: /로그아웃/ })).toHaveAttribute('tabindex', '-1');
    expect(input).toHaveFocus();

    await user.tab({ shift: true });
    expect(input).toHaveFocus();

    await user.tab();
    expect(input).toHaveFocus();

    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '빠른 이동' })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it('열린 동안 AppShell sibling의 클릭과 포커스를 막고 닫을 때 기존 속성을 정확히 복원한다', async () => {
    const onBackgroundClick = vi.fn();
    const user = userEvent.setup();
    renderCommandCenter(onBackgroundClick);
    const trigger = screen.getByRole('button', { name: '커맨드 센터 호출 위치' });
    const preconfiguredBackground = screen.getByTestId('preconfigured-background');
    preconfiguredBackground.setAttribute('aria-hidden', 'false');
    preconfiguredBackground.setAttribute('inert', 'preserve-this-value');

    await openFromTrigger(user);
    const input = screen.getByRole('combobox', { name: '빠른 이동 검색어' });

    expect(trigger).toHaveAttribute('aria-hidden', 'true');
    expect(trigger).toHaveAttribute('inert', '');
    expect(preconfiguredBackground).toHaveAttribute('aria-hidden', 'true');
    expect(preconfiguredBackground).toHaveAttribute('inert', '');

    fireEvent.click(trigger);
    expect(onBackgroundClick).not.toHaveBeenCalled();
    trigger.focus();
    expect(input).toHaveFocus();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '빠른 이동' })).not.toBeInTheDocument();
    });

    expect(trigger).not.toHaveAttribute('aria-hidden');
    expect(trigger).not.toHaveAttribute('inert');
    expect(preconfiguredBackground).toHaveAttribute('aria-hidden', 'false');
    expect(preconfiguredBackground).toHaveAttribute('inert', 'preserve-this-value');

    fireEvent.click(trigger);
    expect(onBackgroundClick).toHaveBeenCalledOnce();
  });

  it('열린 상태에서 컴포넌트가 언마운트되어도 sibling의 기존 속성과 상호작용을 복원한다', async () => {
    const onBackgroundClick = vi.fn();
    const user = userEvent.setup();
    const { rerender } = renderCommandCenter(onBackgroundClick);
    const trigger = screen.getByRole('button', { name: '커맨드 센터 호출 위치' });
    const preconfiguredBackground = screen.getByTestId('preconfigured-background');
    preconfiguredBackground.setAttribute('aria-hidden', 'false');
    preconfiguredBackground.setAttribute('inert', 'preexisting');

    await openFromTrigger(user);
    expect(trigger).toHaveAttribute('aria-hidden', 'true');
    expect(preconfiguredBackground).toHaveAttribute('aria-hidden', 'true');

    rerender(
      <CommandCenterHarness
        isMounted={false}
        onBackgroundClick={onBackgroundClick}
      />
    );

    expect(trigger).not.toHaveAttribute('aria-hidden');
    expect(trigger).not.toHaveAttribute('inert');
    expect(preconfiguredBackground).toHaveAttribute('aria-hidden', 'false');
    expect(preconfiguredBackground).toHaveAttribute('inert', 'preexisting');

    fireEvent.click(trigger);
    expect(onBackgroundClick).toHaveBeenCalledOnce();
  });

  it('메뉴 조회 실패 시 오류 객체를 콘솔에 전달하지 않는다', async () => {
    const rawError = { response: { status: 500 }, request: { authorization: 'sensitive' } };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.getHeadMenus.mockRejectedValue(rawError);
    const user = userEvent.setup();
    renderCommandCenter();

    await openFromTrigger(user);

    await waitFor(() => expect(mocks.getHeadMenus).toHaveBeenCalledOnce());
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleError.mock.calls.flat()).not.toContain(rawError);
    consoleError.mockRestore();
  });

  it('검증된 modernRoute(레거시 .do 경로 포함)만 명령 항목으로 렌더하고 이동한다 — chkURL 은 목적지가 아니다', async () => {
    const user = userEvent.setup();
    mocks.getHeadMenus.mockResolvedValue([
      {
        menuNo: 1,
        menuNm: '안전 modern 메뉴',
        modernRoute: `${WORK_HUB_ROUTE}?tab=job#calendar`,
        chkURL: '//ignored.example',
        // [DIP B5 F10] 하위 메뉴는 상위 메뉴 응답의 children 으로 온다 — 상위마다 다시 요청하지 않는다.
        children: [
          {
            menuNo: 10,
            menuNm: '인코딩 우회 메뉴',
            modernRoute: '/%2e%2e//evil.example',
            chkURL: '/must-not-render',
          },
          {
            menuNo: 11,
            menuNm: '안전 하위',
            // 등록된 화면이어야 한다 — 라우트 게이트가 거부할 메뉴는 제안하지 않는다(openableMenus).
            modernRoute: `${COLLABORATION_ROUTE}?view=summary#result`,
          },
        ],
      },
      {
        menuNo: 2,
        menuNm: '위험 modern 메뉴',
        modernRoute: '//evil.example/phish',
        chkURL: '/must-not-silently-fallback',
      },
      {
        menuNo: 3,
        menuNm: '레거시 메뉴',
        modernRoute: 'legacy/selectMenu.do?menuNo=3#result',
      },
      {
        // [2026-10-05] 경로가 없으면 chkURL 이 레거시 .do 여도 제안하지 않는다(서버는 '#' 만 보낸다).
        menuNo: 4,
        menuNm: '경로 없는 메뉴',
        modernRoute: '',
        chkURL: 'legacy/selectMenu.do?menuNo=4',
      },
    ]);
    renderCommandCenter();

    await openFromTrigger(user);

    const safeModern = await screen.findByRole('option', { name: '안전 modern 메뉴' });
    expect(screen.getByRole('option', { name: '레거시 메뉴' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: '안전 modern 메뉴 > 안전 하위' })).toBeInTheDocument();
    expect(mocks.getHeadMenus).toHaveBeenCalledOnce();
    expect(mocks.getLeftMenus).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '위험 modern 메뉴' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /인코딩 우회 메뉴/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '경로 없는 메뉴' })).not.toBeInTheDocument();

    await user.click(safeModern);
    expect(mocks.push).toHaveBeenCalledWith(`${WORK_HUB_ROUTE}?tab=job#calendar`);
    expect(mocks.push).not.toHaveBeenCalledWith('//evil.example/phish');
    expect(mocks.push).not.toHaveBeenCalledWith('/must-not-silently-fallback');
  });

  it('로그아웃 완료 후 현재 화면을 history에 남기지 않고 로그인으로 이동한다', async () => {
    const user = userEvent.setup();
    mocks.logout.mockResolvedValue(undefined);
    renderCommandCenter();

    await openFromTrigger(user);
    await user.click(screen.getByRole('option', { name: /로그아웃/ }));

    await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
    expect(mocks.replace).toHaveBeenCalledWith('/login');
    expect(mocks.push).not.toHaveBeenCalledWith('/login');
  });

  it('로그아웃 요청이 실패해도 민감 화면에서 로그인으로 이탈한다', async () => {
    const user = userEvent.setup();
    mocks.logout.mockRejectedValue(new Error('logout failed'));
    renderCommandCenter();

    await openFromTrigger(user);
    await user.click(screen.getByRole('option', { name: /로그아웃/ }));

    await waitFor(() => expect(mocks.logout).toHaveBeenCalledOnce());
    expect(mocks.replace).toHaveBeenCalledWith('/login');
  });

  it('통합 검색어에 " > " 가 포함돼도 경로 분리를 하지 않고 긴 토큰 줄바꿈 클래스를 유지한다', async () => {
    const user = userEvent.setup();
    renderCommandCenter();

    await openFromTrigger(user);
    const combobox = screen.getByRole('combobox', { name: '빠른 이동 검색어' });
    await user.type(combobox, 'A > B');

    const searchOption = screen.getByRole('option', { name: /"A > B"/ });
    const textSpans = Array.from(searchOption.querySelectorAll('span')).filter((el) => !el.hasAttribute('data-testid'));
    expect(textSpans).toHaveLength(1);
    expect(textSpans[0]).toHaveTextContent('"A > B"');
    expect(textSpans[0]).toHaveClass('min-w-0', '[overflow-wrap:anywhere]');
  });
});
