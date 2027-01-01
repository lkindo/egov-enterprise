/**
 * 온라인 투표 관리 — 수정·폐기·삭제 경로.
 *
 * 이 화면은 조회와 등록만 있었다. 잘못 만든 투표의 이름·기간을 고치거나, 진행 중인 투표를 멈추거나(폐기), 지울 길이 없었다 —
 * 여론조사 상세(`/admin/survey/manage/[id]`)에는 같은 동작이 있지만 그 화면은 다른 조회 권한으로 열리고 유형 선택지(001·002)에
 * 온라인 투표의 유형이 없다. 그래서 이 화면 안에서 같은 수정 모달을 유형을 묻지 않는 모드로 연다.
 *
 * 수정은 전체 치환이라, 묻지 않은 값(유형·버전)이 받은 그대로 실려 가는지를 전송된 payload 로 본다.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OnlinePollAdminClient from '../OnlinePollAdminClient';

type Row = Record<string, unknown> & { pollSn: number };
type TableColumn = { header: string; accessor: unknown };

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  updatePoll: vi.fn(),
  deletePoll: vi.fn(),
  confirm: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'poll-manage-test-v1' } }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/admin/survey/polls',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/services/business/user/poll/PollUserService', () => ({
  createPoll: vi.fn(),
  pollUserService: {
    getPollList: mocks.list,
    createPoll: vi.fn(),
    updatePoll: mocks.updatePoll,
    deletePoll: mocks.deletePoll,
  },
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children, filter }: { children: React.ReactNode; filter: React.ReactNode }) => <main>{filter}{children}</main>,
}));
// 표의 계약은 표의 시험이 본다. 여기서는 이 화면이 넘긴 열을 행마다 그대로 그려 단추에 닿는다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data }: { columns: TableColumn[]; data: Row[] }) => (
    <table>
      <thead>
        <tr>{columns.map((column) => <th key={column.header}>{column.header}</th>)}</tr>
      </thead>
      <tbody>
        {data.map((row) => (
          <tr key={row.pollSn}>
            {columns.map((column) => (
              <td key={column.header}>
                {typeof column.accessor === 'function' ? (column.accessor as (item: Row) => React.ReactNode)(row) : null}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
}));
/* Radix Select 는 jsdom 에서 포인터 이벤트를 요구한다 — 렌더 형태만 남긴다. */
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectTrigger: ({ children, ...props }: React.ComponentProps<'button'>) => (
    <button type="button" {...props}>{children}</button>
  ),
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

const LUNCH = {
  pollSn: 7,
  pollNm: '점심 메뉴 투표',
  pollBgngYmd: '20260801',
  pollEndYmd: '20260831',
  pollKndCd: 'POLL01',
  pollDsuseYn: 'Y',
  version: 3,
  pollArticles: [
    { pollArtclSn: 71, pollArtclNm: '한식', pollIemCo: 4 },
    { pollArtclSn: 72, pollArtclNm: '분식', pollIemCo: 1 },
  ],
};
const WORKSHOP = { ...LUNCH, pollSn: 8, pollNm: '워크숍 장소 투표', pollDsuseYn: 'N', version: 0 };

const ALL = ['POLL_READ', 'POLL_READ_ALL', 'POLL_UPDATE', 'POLL_DELETE'];

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={client}>
      <OnlinePollAdminClient />
    </QueryClientProvider>,
  );
  return { ...view, invalidate };
}

function invalidatedKeys(invalidate: ReturnType<typeof renderClient>['invalidate']) {
  return invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
}

describe('온라인 투표 관리 — 수정·폐기·삭제', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ALL;
    mocks.list.mockResolvedValue({ list: [LUNCH, WORKSHOP], total: 2 });
    mocks.updatePoll.mockResolvedValue(undefined);
    mocks.deletePoll.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('한국 자정이 지나면 관리 화면의 진행중 필터도 새 날짜로 다시 읽는다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-08-31T14:59:59Z'));
      mocks.list.mockResolvedValueOnce({ list: [LUNCH], total: 1 })
        .mockResolvedValueOnce({ list: [WORKSHOP], total: 1 })
        .mockResolvedValue({ list: [], total: 0 });
      renderClient();
      await screen.findByRole('button', { name: '점심 메뉴 투표 수정' });
      fireEvent.click(screen.getByRole('button', { name: '진행중' }));
      await screen.findByRole('button', { name: '워크숍 장소 투표 수정' });
      vi.setSystemTime(new Date('2026-08-31T15:00:01Z'));
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(3));
      expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ACTIVE' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: '워크숍 장소 투표 수정' })).toBeNull());
    } finally {
      vi.useRealTimers();
      window.sessionStorage.clear();
    }
  });

  it('수정을 누르면 그 투표의 값으로 모달이 열리고, 진행 상태(폐기) 컨트롤에 닿는다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 수정' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('poll-name-input')).toHaveValue('점심 메뉴 투표');
    expect(within(dialog).getByLabelText('진행 상태')).toBeInTheDocument();
    // 유형 선택지(001·002)에는 온라인 투표의 유형이 없다 — 보이면 고치다 여론조사로 바뀐다.
    expect(within(dialog).queryByLabelText('설문 유형')).not.toBeInTheDocument();
  });

  it('이름만 고쳐 저장해도 유형·폐기 상태·기간·버전이 받은 그대로 실려 가고, 관리 목록과 참여 목록을 다시 읽는다', async () => {
    const { invalidate } = renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 수정' }));
    fireEvent.change(await screen.findByTestId('poll-name-input'), { target: { value: '점심 메뉴 투표(재공지)' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    const payload = mocks.updatePoll.mock.calls[0]![0];
    expect(payload).toMatchObject({
      pollSn: 7,
      pollNm: '점심 메뉴 투표(재공지)',
      pollKndCd: 'POLL01',
      pollDsuseYn: 'Y',
      pollBgngYmd: '20260801',
      pollEndYmd: '20260831',
      version: 3,
    });
    // 선택 항목은 싣지 않는다 — 실으면 서버가 항목을 맞춰 고치고, 응답이 모인 항목이 있으면 저장이 거절된다.
    expect(payload).not.toHaveProperty('pollArticles');

    await waitFor(() => {
      const keys = invalidatedKeys(invalidate);
      expect(keys).toContain(JSON.stringify(['admin-online-polls']));
      expect(keys).toContain(JSON.stringify(['polls', 'participate']));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('다른 투표를 이어서 열면 그 투표의 값이 뜬다 — 먼저 연 투표의 값이 남지 않는다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 수정' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '워크숍 장소 투표 수정' }));
    expect(await screen.findByTestId('poll-name-input')).toHaveValue('워크숍 장소 투표');
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.updatePoll.mock.calls[0]![0]).toMatchObject({ pollSn: 8, pollDsuseYn: 'N', version: 0 });
  });

  // 유형은 이 화면이 묻지 않는 값이다 — 묻지 않은 칸이 저장을 막아도, 저장하며 값이 바뀌어 다른 관리 목록으로 넘어가도 안 된다.
  it.each([
    ['비어 있는 옛 투표는 비운 채로', null, undefined],
    ['공백뿐이면 공백 그대로', '   ', '   '],
    ['앞뒤에 공백이 있으면 글자 그대로', ' 001', ' 001'],
  ])('묻지 않은 유형은 저장을 막지도 바뀌지도 않는다 — %s', async (_name, stored, sent) => {
    mocks.list.mockResolvedValue({ list: [{ ...LUNCH, pollKndCd: stored }], total: 1 });
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 수정' }));
    fireEvent.click(await screen.findByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.updatePoll.mock.calls[0]![0].pollKndCd).toBe(sent);
  });

  it('수정이 409 로 거절되면 서버가 말한 이유를 보이고 목록을 다시 읽는다 — 창은 입력을 쥔 채 남는다', async () => {
    const reason = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    mocks.updatePoll.mockRejectedValueOnce({ response: { status: 409, data: { message: reason } } });
    const { invalidate } = renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 수정' }));
    fireEvent.change(await screen.findByTestId('poll-name-input'), { target: { value: '점심 메뉴 투표(재공지)' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(reason));
    await waitFor(() => expect(invalidatedKeys(invalidate)).toContain(JSON.stringify(['admin-online-polls'])));
    expect(screen.getByTestId('poll-name-input')).toHaveValue('점심 메뉴 투표(재공지)');
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('수정 권한이 없으면 삭제 확인이 쓸 수 없는 폐기를 권하지 않는다', async () => {
    mocks.permissions = ['POLL_READ', 'POLL_READ_ALL', 'POLL_DELETE'];
    mocks.confirm.mockResolvedValue(false);
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    const message = String(mocks.confirm.mock.calls[0]![0].message);
    expect(message).toContain('투표 결과도 함께 삭제');
    expect(message).not.toContain('폐기');
  });

  it('삭제 확인은 결과가 함께 사라진다는 것과 폐기라는 대안을 말하고, 취소하면 지우지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    const options = mocks.confirm.mock.calls[0]![0];
    expect(options.variant).toBe('destructive');
    expect(String(options.message)).toContain('점심 메뉴 투표');
    expect(String(options.message)).toContain('투표 결과도 함께 삭제');
    expect(String(options.message)).toContain('폐기');
    await waitFor(() => expect(screen.getByRole('button', { name: '점심 메뉴 투표 삭제' })).toBeEnabled());
    expect(mocks.deletePoll).not.toHaveBeenCalled();
  });

  /*
   * 삭제 동작의 성질을 한 시험에서 함께 본다 — 나눠 놓으면 각각은 통과하는데, 진행 중 재클릭이 두 번째 삭제를 보내면서
   * 실패 안내는 정상으로 보이는 조합이 가능하다.
   */
  it('삭제 중에는 한 번만 보내고 그 행의 진행을 드러내며, 실패하면 사유를 화면에 남기고 다시 시도할 수 있다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocks.deletePoll.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 삭제' }));

    const pending = await screen.findByRole('button', { name: '점심 메뉴 투표 삭제 중' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    // 한 번에 하나만 — 다른 행의 수정·삭제도 잠긴다.
    expect(screen.getByRole('button', { name: '워크숍 장소 투표 삭제' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '워크숍 장소 투표 수정' })).toBeDisabled();
    fireEvent.click(pending);
    expect(mocks.deletePoll).toHaveBeenCalledTimes(1);
    expect(mocks.deletePoll).toHaveBeenCalledWith(7, 3);

    rejectDelete(new Error('삭제 권한이 없습니다.'));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('삭제 권한이 없습니다.'));
    // 토스트는 사라진다 — 어느 투표가 왜 안 지워졌는지는 화면에 남는다.
    expect(await screen.findByRole('alert')).toHaveTextContent("'점심 메뉴 투표' 투표를 삭제하지 못했습니다. 삭제 권한이 없습니다.");
    expect(mocks.success).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: '점심 메뉴 투표 삭제' })).toBeEnabled());
  });

  it('읽은 뒤 다른 사람이 고쳐 삭제가 거절되면(409) 목록을 다시 읽는다', async () => {
    mocks.deletePoll.mockRejectedValueOnce({ response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 삭제' }));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.'));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
  });

  it('삭제에 성공하면 알리고 관리 목록과 참여 목록을 다시 읽는다 — 앞선 실패 안내는 걷힌다', async () => {
    mocks.deletePoll.mockRejectedValueOnce(new Error('잠시 후 다시 시도해 주세요.'));
    const { invalidate } = renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '점심 메뉴 투표 삭제' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '점심 메뉴 투표 삭제' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: '점심 메뉴 투표 삭제' }));

    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('투표를 삭제했습니다.'));
    expect(mocks.deletePoll).toHaveBeenLastCalledWith(7, 3);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => {
      const keys = invalidatedKeys(invalidate);
      expect(keys).toContain(JSON.stringify(['admin-online-polls']));
      expect(keys).toContain(JSON.stringify(['polls', 'participate']));
    });
  });

  it.each([
    ['수정 권한만', ['POLL_READ', 'POLL_READ_ALL', 'POLL_UPDATE'], true, false],
    ['삭제 권한만', ['POLL_READ', 'POLL_READ_ALL', 'POLL_DELETE'], false, true],
    // 서버는 관리 조회 권한 둘을 함께 요구한다 — 하나가 빠지면 눌러도 403 이라 단추를 보이지 않는다.
    ['관리 조회 권한 하나가 빠짐', ['POLL_READ', 'POLL_UPDATE', 'POLL_DELETE'], false, false],
  ])('단추는 동작마다 그 권한으로 보인다 — %s', async (_name, permissions, edit, remove) => {
    mocks.permissions = permissions;
    renderClient();

    await screen.findByText('점심 메뉴 투표');
    expect(screen.queryByRole('button', { name: '점심 메뉴 투표 수정' }) !== null).toBe(edit);
    expect(screen.queryByRole('button', { name: '점심 메뉴 투표 삭제' }) !== null).toBe(remove);
  });

  it('할 수 있는 동작이 없으면 관리 열을 그리지 않는다', async () => {
    mocks.permissions = ['POLL_READ', 'POLL_READ_ALL'];
    renderClient();

    await screen.findByText('점심 메뉴 투표');
    expect(screen.getByRole('columnheader', { name: '상태' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '관리' })).not.toBeInTheDocument();
  });
});
