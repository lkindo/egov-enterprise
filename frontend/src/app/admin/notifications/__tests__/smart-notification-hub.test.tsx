import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SmartNotificationHub } from '../smart-notification-hub';
import { announceNotificationsChanged, subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import { advanceAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';

/**
 * 알림 센터 목록 계약 (DIP B4 P2).
 *
 * 종전 화면은 헤더 드로어가 불러온 첫 10건만 보여 주고 검색·탭도 그 안에서만 걸렀다. 이제 서버 페이지·검색어·읽음 조건으로
 * 조회하고, 행에서 이동·읽음·삭제를, 위에서 서버 일괄 읽음을 한다. 변경은 헤더에 알려 배지를 다시 읽게 한다.
 */
const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock('@/lib/api/generated-api-client', () => ({ executeGeneratedOperation: mocks.execute }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  usePathname: () => '/admin/notifications',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));

const UNREAD = { notiSn: 11, notiTtlNm: '결재 요청', notiCn: '검토해 주세요.', notiDt: '2026-09-26', readYn: 'N', linkUrl: '/approvals' };
const READ = { notiSn: 10, notiTtlNm: '공지 등록', notiCn: '새 공지가 있습니다.', notiDt: '2026-09-25', readYn: 'Y' };

type Descriptor = { id: string };
type Args = { query?: Record<string, unknown>; path?: Record<string, unknown> };

function serve(overrides: Partial<Record<string, (args: Args) => unknown>> = {}) {
  mocks.execute.mockImplementation(async (descriptor: Descriptor, args: Args) => {
    const override = overrides[descriptor.id];
    if (override) return override(args);
    switch (descriptor.id) {
      case 'getNotifications':
        return { list: [UNREAD, READ], total: 2, page: 0, size: 20, totalPage: 1 };
      case 'getUnreadCount':
        return 1;
      case 'getNotificationSettings':
        return [
          { category: 'APPROVAL', categoryNm: '결재', items: [] },
          { category: 'BOARD', categoryNm: '게시판', items: [] },
        ];
      default:
        return null;
    }
  });
}

function renderHub() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SmartNotificationHub />
    </QueryClientProvider>,
  );
}

function deferred() {
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((_, fail) => { reject = fail; });
  return { promise, reject };
}

function calls(id: string) {
  return mocks.execute.mock.calls.filter(([descriptor]) => (descriptor as Descriptor).id === id);
}

describe('SmartNotificationHub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.confirm.mockResolvedValue(true);
    serve();
  });

  it('알림 날짜는 표준 시각으로 표시하고 생성 시각 폴백과 미상을 구분한다', async () => {
    serve({ getNotifications: () => ({
      list: [
        { ...UNREAD, notiDt: '2026-09-27T09:10:11.123456' },
        { ...READ, notiDt: null, crtDt: '2026-09-26T08:07:06' },
        { ...READ, notiSn: 9, notiTtlNm: '날짜 없음', notiDt: null },
        { ...READ, notiSn: 8, notiTtlNm: '손상 날짜', notiDt: 'broken' },
      ], total: 4, page: 0, size: 20, totalPage: 1,
    }) });
    renderHub();

    expect(await screen.findByText('2026-09-27 09:10:11')).toBeInTheDocument();
    expect(screen.getByText('2026-09-26 08:07:06')).toBeInTheDocument();
    for (const title of ['날짜 없음', '손상 날짜']) {
      expect(within(screen.getByText(title).closest('tr')!).getByText('-')).toBeInTheDocument();
    }
  });

  it('서버 페이지로 조회하고, 읽음 조건·검색어를 서버 조건으로 보낸다', async () => {
    const user = userEvent.setup();
    renderHub();
    await screen.findByText('결재 요청');
    expect(calls('getNotifications')[0]?.[1]).toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } });

    const readGroup = screen.getByRole('group', { name: '읽음 조건' });
    await user.click(within(readGroup).getByRole('button', { name: /^읽지 않은 알림/ }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1]).toEqual({ query: { readYn: 'N', page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(within(readGroup).getByRole('button', { name: /^읽지 않은 알림/ })).toHaveAttribute('aria-pressed', 'true');

    // 검색어는 입력만으로 조회하지 않고 조회(Enter)로 적용한다(G2).
    const input = screen.getByRole('textbox', { name: '알림 검색어' });
    await user.type(input, '결재');
    expect(calls('getNotifications').at(-1)?.[1]).toEqual({ query: { readYn: 'N', page: 1, size: 20 }, config: { suppressErrorToast: true } });
    await user.type(input, '{Enter}');
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { searchWrd: '결재', readYn: 'N', page: 1, size: 20 }, config: { suppressErrorToast: true } }));
  });

  it('분류는 서버 조건으로 거르고 첫 쪽부터 다시 읽으며, 없으면 그 분류에 없다고 말한다', async () => {
    const user = userEvent.setup();
    serve({ getNotifications: ({ query }) => (query?.category
      ? { list: [], total: 0, page: 0, size: 20, totalPage: 0 }
      : { list: [UNREAD, READ], total: 45, page: 0, size: 20, totalPage: 3 }) });
    renderHub();
    await user.click(await screen.findByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1]).toEqual({ query: { page: 2, size: 20 }, config: { suppressErrorToast: true } }));

    await user.click(screen.getByRole('combobox', { name: '알림 분류' }));
    await user.click(await screen.findByRole('option', { name: '게시판' }));

    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1]).toEqual({ query: { category: 'BOARD', page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(await screen.findByText('이 분류에 알림이 없습니다.')).toBeInTheDocument();
    // 앞 목록의 쪽 번호로 새 분류를 묻지 않는다. 표가 빈 쪽을 첫 쪽으로 되돌려도 그 전에 없는 쪽을 한 번 묻는다.
    expect(calls('getNotifications').map(([, args]) => (args as Args).query).filter(query => query?.category && query.page !== 1)).toEqual([]);

    // 읽은 알림은 있을 수 있으므로 그 분류에 알림이 없다고 말하지 않는다.
    await user.click(screen.getByRole('button', { name: /읽지 않은 알림/ }));
    expect(await screen.findByText('이 분류에 읽지 않은 알림이 없습니다.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '전체 알림' }));

    await user.click(screen.getByRole('combobox', { name: '알림 분류' }));
    await user.click(await screen.findByRole('option', { name: '모든 분류' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1]).toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
  });

  it('저장된 분류와 종류를 보이고, 종류가 없던 때의 알림은 제목에 무엇이 들었든 분류 없음이다', async () => {
    serve({ getNotifications: () => ({
      list: [{ ...UNREAD, categoryNm: '결재', notiSeNm: '내가 처리할 결재' }, { ...READ, notiTtlNm: '보안 점검' }],
      total: 2, page: 0, size: 20, totalPage: 1,
    }) });
    renderHub();

    const kept = within((await screen.findByText('결재 요청')).closest('tr')!);
    expect(kept.getByText('결재')).toBeInTheDocument();
    expect(kept.getByText('내가 처리할 결재')).toBeInTheDocument();
    expect(within(screen.getByText('보안 점검').closest('tr')!).getByText('분류 없음')).toBeInTheDocument();
  });

  it('분류를 불러오지 못하면 고를 수 없게 두고 목록은 그대로 보인다', async () => {
    serve({ getNotificationSettings: () => { throw new Error('서버 오류'); } });
    renderHub();

    expect(await screen.findByText('결재 요청')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('combobox', { name: '알림 분류' })).toHaveTextContent('분류를 불러오지 못함'));
    expect(screen.getByRole('combobox', { name: '알림 분류' })).toBeDisabled();
  });

  it('읽지 않은 알림 수를 서버 수치로 말한다', async () => {
    renderHub();
    expect(await screen.findByRole('button', { name: '읽지 않은 알림 1건' })).toBeInTheDocument();
  });

  it('행의 읽음 처리는 한 번만 보내고, 헤더에 알린 뒤 목록을 다시 읽는다', async () => {
    const headerListener = vi.fn();
    const unsubscribe = subscribeNotificationsChanged('header', headerListener);
    renderHub();
    const button = await screen.findByRole('button', { name: '결재 요청 읽음 처리' });
    const before = calls('getNotifications').length;

    // 같은 틱의 두 번 클릭 — 다시 그리기 전이라 disabled 가 아직 걸리지 않았다. 동기 잠금만 두 번째를 막는다.
    act(() => { button.click(); button.click(); });

    await waitFor(() => expect(headerListener).toHaveBeenCalledTimes(1));
    expect(calls('markAsRead')).toHaveLength(1);
    expect(calls('markAsRead')[0]?.[1]).toEqual({ path: { notiSn: 11 } });
    await waitFor(() => expect(calls('getNotifications').length).toBeGreaterThan(before));
    unsubscribe();
  });

  it('2쪽의 마지막 알림을 삭제하면 검색 조건을 유지하고 1쪽을 다시 읽는다', async () => {
    const user = userEvent.setup();
    let removed = false;
    serve({
      getNotifications: ({ query }) => ({
        list: query?.page === 2 ? (removed ? [] : [READ]) : [UNREAD],
        total: removed ? 20 : 21,
      }),
      deleteNotification: () => { removed = true; },
    });
    renderHub();
    const input = await screen.findByRole('textbox', { name: '알림 검색어' });
    await user.type(input, '요청{Enter}');
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1].query?.searchWrd).toBe('요청'));
    await user.click(await screen.findByRole('button', { name: '다음 페이지' }));
    await user.click(await screen.findByRole('button', { name: '공지 등록 삭제' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1].query).toEqual({ page: 1, size: 20, searchWrd: '요청' }));
    expect(await screen.findByText('결재 요청')).toBeVisible();
  });

  it('삭제는 대상을 밝혀 확인을 받고, 거절하면 보내지 않는다', async () => {
    renderHub();
    const button = await screen.findByRole('button', { name: '공지 등록 삭제' });

    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ variant: 'destructive', message: expect.stringContaining('공지 등록') }));
    expect(calls('deleteNotification')).toHaveLength(0);

    fireEvent.click(button);
    await waitFor(() => expect(calls('deleteNotification')).toHaveLength(1));
    expect(calls('deleteNotification')[0]?.[1]).toEqual({ path: { notiSn: 10 } });
    expect(mocks.toast).toHaveBeenCalledWith('알림을 삭제했습니다.', 'success');
  });

  it('삭제가 실패하면 알리고, 잠금을 풀어 다시 시도할 수 있다', async () => {
    serve({ deleteNotification: () => { throw new Error('서버 오류'); } });
    renderHub();
    const button = await screen.findByRole('button', { name: '공지 등록 삭제' });

    fireEvent.click(button);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(calls('deleteNotification')).toHaveLength(2));
  });

  it('모두 읽음은 서버 일괄 읽음을 한 번 부르고 옮긴 건수를 말한다', async () => {
    serve({ markAllAsRead: () => 5 });
    renderHub();
    await screen.findByText('결재 요청');
    const button = screen.getByRole('button', { name: '받은 알림 모두 읽음' });
    await waitFor(() => expect(button).toBeEnabled());

    act(() => { button.click(); button.click(); });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('알림 5건을 읽음 처리했습니다.', 'success'));
    expect(calls('markAllAsRead')).toHaveLength(1);
  });

  it('읽지 않은 알림이 없으면 모두 읽음을 누를 수 없다', async () => {
    serve({ getUnreadCount: () => 0 });
    renderHub();
    await screen.findByRole('button', { name: '읽지 않은 알림 0건' });
    expect(screen.getByRole('button', { name: '받은 알림 모두 읽음' })).toBeDisabled();
  });

  it('행 읽음 연타를 막고 읽기 목록을 유지하며 실패를 알린다', async () => {
    const pending = deferred();
    const markAsReadOperation = vi.fn();
    markAsReadOperation.mockReturnValueOnce(pending.promise);
    serve({ markAsRead: markAsReadOperation });
    renderHub();
    const button = await screen.findByRole('button', { name: '결재 요청 읽음 처리' });
    await waitFor(() => expect(button).toBeEnabled());
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(markAsReadOperation).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await act(async () => { pending.reject(new Error('알림 처리 실패')); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(button).toBeEnabled();
  });

  it('모두 읽음 연타를 막고 읽기 목록을 유지하며 실패를 알린다', async () => {
    const pending = deferred();
    const markAllAsReadOperation = vi.fn();
    markAllAsReadOperation.mockReturnValueOnce(pending.promise);
    serve({ markAllAsRead: markAllAsReadOperation });
    renderHub();
    const button = await screen.findByRole('button', { name: '받은 알림 모두 읽음' });
    await waitFor(() => expect(button).toBeEnabled());
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(markAllAsReadOperation).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await act(async () => { pending.reject(new Error('알림 처리 실패')); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(button).toBeEnabled();
  });

  it('알림 삭제 연타를 막고 읽기 목록을 유지하며 실패를 알린다', async () => {
    const pending = deferred();
    const deleteNotificationOperation = vi.fn();
    deleteNotificationOperation.mockReturnValueOnce(pending.promise);
    serve({ deleteNotification: deleteNotificationOperation });
    renderHub();
    const button = await screen.findByRole('button', { name: '공지 등록 삭제' });
    await waitFor(() => expect(button).toBeEnabled());
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(deleteNotificationOperation).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    await act(async () => { pending.reject(new Error('알림 처리 실패')); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(button).toBeEnabled();
  });

  it('알림 열기 연타를 막고 읽기 목록을 유지하며 실패를 알린다 — 목적지에는 한 번 이동한다', async () => {
    const pending = deferred();
    const markAsReadOperation = vi.fn();
    markAsReadOperation.mockReturnValueOnce(pending.promise);
    serve({ markAsRead: markAsReadOperation });
    renderHub();
    const button = await screen.findByRole('button', { name: '결재 요청 열기' });
    await waitFor(() => expect(button).toBeEnabled());
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(markAsReadOperation).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(mocks.push).not.toHaveBeenCalled();
    await act(async () => { pending.reject(new Error('알림 처리 실패')); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(button).toBeEnabled();
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith('/approvals');
  });

  it('읽음 처리를 기다리는 사이 계정이나 권한이 바뀌면(인증 세대) 이전 사용자가 고른 목적지로 옮기지 않는다', async () => {
    const pending = deferred();
    const markAsReadOperation = vi.fn();
    markAsReadOperation.mockReturnValueOnce(pending.promise);
    serve({ markAsRead: markAsReadOperation });
    renderHub();
    const button = await screen.findByRole('button', { name: '결재 요청 열기' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(markAsReadOperation).toHaveBeenCalledTimes(1));

    // 인증 세대가 넘어가면 API 클라이언트는 이전 세대의 응답을 취소 오류로 바꾼다.
    act(() => { advanceAuthorizationRequestEpoch(); });
    const canceled = new Error('인증 상태가 변경되어 이전 요청 결과를 취소했습니다.');
    canceled.name = 'CanceledError';
    await act(async () => { pending.reject(canceled); });

    await waitFor(() => expect(button).toBeEnabled());
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('목적지가 있는 알림만 열 수 있고, 열면 읽음 처리 뒤 이동한다', async () => {
    renderHub();
    await screen.findByText('결재 요청');
    const table = screen.getByRole('table', { name: '받은 알림 목록' });
    expect(within(table).queryByRole('button', { name: '공지 등록 열기' })).not.toBeInTheDocument();

    fireEvent.click(within(table).getByRole('button', { name: '결재 요청 열기' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/approvals'));
    expect(calls('markAsRead')[0]?.[1]).toEqual({ path: { notiSn: 11 } });
    expect(calls('getNotifications')).toHaveLength(1);
  });

  it('헤더가 알린 변경(새 알림·읽음)은 목록을 다시 읽는다', async () => {
    renderHub();
    await screen.findByText('결재 요청');
    const before = calls('getNotifications').length;

    await act(async () => { announceNotificationsChanged('header'); });

    await waitFor(() => expect(calls('getNotifications').length).toBeGreaterThan(before));
  });

  it('검색 결과가 없으면 검색어를 밝혀 말한다(G15)', async () => {
    const user = userEvent.setup();
    serve({ getNotifications: () => ({ list: [], total: 0, page: 0, size: 20, totalPage: 0 }) });
    renderHub();
    const input = await screen.findByRole('textbox', { name: '알림 검색어' });
    await user.type(input, '없는 알림{Enter}');
    expect(await screen.findByText('"없는 알림"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
  });

  it('읽은 알림 필터는 readYn=Y 로 조회하고 0건 문구를 구분한다', async () => {
    const user = userEvent.setup();
    serve({
      getNotifications: ({ query }) => (query?.readYn === 'Y'
        ? { list: [], total: 0, page: 0, size: 20, totalPage: 0 }
        : { list: [UNREAD, READ], total: 2, page: 0, size: 20, totalPage: 1 }),
    });
    renderHub();
    await screen.findByText('결재 요청');

    await user.click(screen.getByRole('button', { name: '읽은 알림' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { readYn: 'Y', page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(await screen.findByText('읽은 알림이 없습니다.')).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: '알림 분류' }));
    await user.click(await screen.findByRole('option', { name: '게시판' }));
    expect(await screen.findByText('이 분류에 읽은 알림이 없습니다.')).toBeInTheDocument();
  });

  it('정렬 기준 오래된순 선택 시 crtDt asc 로 조회하고 최신순 복귀 시 생략한다', async () => {
    const user = userEvent.setup();
    renderHub();
    await screen.findByText('결재 요청');

    const sort = within(screen.getByRole('group', { name: '정렬 기준' }));
    await user.click(sort.getByRole('button', { name: '오래된순', pressed: false }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { sortBy: 'crtDt', sortDir: 'asc', page: 1, size: 20 }, config: { suppressErrorToast: true } }));

    expect(sort.getByRole('button', { name: '오래된순', pressed: true })).toBeInTheDocument();
    await user.click(sort.getByRole('button', { name: '최신순', pressed: false }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
  });

  it('레거시 번호 열을 제거하고 링크가 있는 제목 버튼 클릭 시 읽음 처리 후 이동한다', async () => {
    const user = userEvent.setup();
    renderHub();
    const table = await screen.findByRole('table', { name: '받은 알림 목록' });
    const openButtons = await within(table).findAllByRole('button', { name: '결재 요청 열기' });
    expect(openButtons).toHaveLength(1);
    const titleButton = openButtons[0]!;
    const firstRowCells = within(titleButton.closest('tr')!).getAllByRole('cell');
    expect(firstRowCells[0]).toContainElement(titleButton);
    expect(within(table).queryByRole('columnheader', { name: '번호' })).not.toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '알림' })).toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: '공지 등록 열기' })).not.toBeInTheDocument();

    await user.click(titleButton);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/approvals'));
    expect(calls('markAsRead')[0]?.[1]).toEqual({ path: { notiSn: 11 } });
  });

  it('필터 적용 0건 시 원클릭 복구 막대를 노출하고 조회 중·오류 시 숨긴다', async () => {
    const user = userEvent.setup();
    let fail = false;
    serve({
      getNotifications: ({ query }) => {
        if (fail) throw new Error('서버 오류');
        if (query?.searchWrd || query?.readYn === 'N' || query?.category) {
          return { list: [], total: 0, page: 0, size: 20, totalPage: 0 };
        }
        return { list: [UNREAD, READ], total: 2, page: 0, size: 20, totalPage: 1 };
      },
    });
    renderHub();
    await screen.findByText('결재 요청');
    expect(screen.queryByTestId('empty-recovery-bar')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '읽지 않은 알림 1건' }));
    await user.click(screen.getByRole('combobox', { name: '알림 분류' }));
    await user.click(await screen.findByRole('option', { name: '게시판' }));
    const input = screen.getByRole('textbox', { name: '알림 검색어' });
    await user.type(input, '없음{Enter}');

    const bar = await screen.findByTestId('empty-recovery-bar');
    expect(within(bar).getByRole('button', { name: '전체 알림에서 찾기' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: '모든 분류에서 찾기' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: '검색어 없이 찾기' })).toBeInTheDocument();

    await user.click(within(bar).getByRole('button', { name: '전체 알림에서 찾기' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { searchWrd: '없음', category: 'BOARD', page: 1, size: 20 }, config: { suppressErrorToast: true } }));

    await user.click(within(screen.getByTestId('empty-recovery-bar')).getByRole('button', { name: '모든 분류에서 찾기' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { searchWrd: '없음', page: 1, size: 20 }, config: { suppressErrorToast: true } }));

    await user.click(within(screen.getByTestId('empty-recovery-bar')).getByRole('button', { name: '검색어 없이 찾기' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(screen.queryByTestId('empty-recovery-bar')).not.toBeInTheDocument();

    // 조건 모두 지우기
    await user.type(input, '또없음{Enter}');
    const bar2 = await screen.findByTestId('empty-recovery-bar');
    await user.click(within(bar2).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));

    // 오류 상태가 실제로 그려진 뒤 복구 막대가 없음을 확인한다.
    fail = true;
    await user.type(input, '오류{Enter}');
    await screen.findByRole('button', { name: /^다시 시도/ });
    expect(screen.queryByTestId('empty-recovery-bar')).not.toBeInTheDocument();
  });

  it('미제출 초안 배너·X 지우기·IME 안전 Esc 초기화를 지원한다', async () => {
    const user = userEvent.setup();
    renderHub();
    const input = await screen.findByRole('textbox', { name: '알림 검색어' });

    await user.type(input, '초안');
    expect(screen.getByRole('status')).toHaveTextContent('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.');

    // IME 조합 중 Esc 는 초기화하지 않는다.
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(input).toHaveValue('초안');

    // X 지우기 버튼
    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(input).toHaveValue('');

    // 적용 후 일반 Esc 는 조건을 초기화한다.
    await user.type(input, '검색{Enter}');
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { searchWrd: '검색', page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(input).toHaveValue('');
  });

  it('세션 필터를 복원한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:notifications-center',
      JSON.stringify({ readFilter: 'read', category: 'BOARD', keyword: '결재', sortDir: 'asc', page: 2, pageUnit: 50 }),
    );
    renderHub();
    await waitFor(() => expect(calls('getNotifications')[0]?.[1]).toEqual({
      query: { searchWrd: '결재', readYn: 'Y', category: 'BOARD', sortBy: 'crtDt', sortDir: 'asc', page: 2, size: 50 },
      config: { suppressErrorToast: true },
    }));
  });

  it('서버가 저장된 분류를 400 으로 거부하면 자동 해제하고 안내한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:notifications-center',
      JSON.stringify({ readFilter: 'all', category: 'BOARD', keyword: '', sortDir: 'desc', page: 1, pageUnit: 20 }),
    );
    serve({
      getNotifications: ({ query }) => {
        if (query?.category === 'BOARD') {
          const err = new Error('모르는 알림 분류입니다.');
          Object.assign(err, { response: { status: 400 } });
          throw err;
        }
        return { list: [UNREAD, READ], total: 2, page: 0, size: 20, totalPage: 1 };
      },
    });
    renderHub();
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(mocks.toast).toHaveBeenCalledWith('선택한 알림 분류를 찾을 수 없어 조건을 해제했습니다.', 'info');
  });

  it('수신 설정 목록에 없는 저장 분류는 자동 해제하고 안내한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:notifications-center',
      JSON.stringify({ readFilter: 'all', category: 'REMOVED', keyword: '', sortDir: 'desc', page: 1, pageUnit: 20 }),
    );
    renderHub();
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(mocks.toast).toHaveBeenCalledWith('선택한 알림 분류를 찾을 수 없어 조건을 해제했습니다.', 'info');
  });

  it('2페이지가 비어 총 1페이지로 줄면 1페이지로 복귀하고, 읽지 않은 필터에서 모두 읽음 처리해도 1페이지로 이동한다', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(
      'egov.list-session.v1:notifications-center',
      JSON.stringify({ readFilter: 'all', category: 'all', keyword: '', sortDir: 'desc', page: 2, pageUnit: 20 }),
    );
    serve({
      getNotifications: ({ query }) => (query?.page === 2
        ? { list: [], total: 2, page: 1, size: 20, totalPage: 1 }
        : { list: [UNREAD, READ], total: 2, page: 0, size: 20, totalPage: 1 }),
    });
    const { unmount } = renderHub();
    await waitFor(() => expect(calls('getNotifications').some((call) => (
      call[1]?.query?.page === 2 && call[1]?.query?.size === 20
    ))).toBe(true));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(await screen.findByText('결재 요청')).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith('선택한 알림 분류를 찾을 수 없어 조건을 해제했습니다.', 'info');
    unmount();

    window.sessionStorage.setItem(
      'egov.list-session.v1:notifications-center',
      JSON.stringify({ readFilter: 'unread', category: 'all', keyword: '', sortDir: 'desc', page: 2, pageUnit: 20 }),
    );
    serve({
      getNotifications: ({ query }) => ({ list: query?.page === 2 ? [UNREAD] : [], total: query?.page === 2 ? 21 : 0, page: query?.page === 2 ? 1 : 0, size: 20, totalPage: query?.page === 2 ? 2 : 1 }),
      markAllAsRead: () => 21,
    });
    renderHub();
    await screen.findByText('결재 요청');
    expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { readYn: 'N', page: 2, size: 20 }, config: { suppressErrorToast: true } });
    await user.click(screen.getByRole('button', { name: '받은 알림 모두 읽음' }));
    await waitFor(() => expect(calls('getNotifications').at(-1)?.[1])
      .toEqual({ query: { readYn: 'N', page: 1, size: 20 }, config: { suppressErrorToast: true } }));
    expect(mocks.toast).not.toHaveBeenCalledWith('선택한 알림 분류를 찾을 수 없어 조건을 해제했습니다.', 'info');
  });
});
