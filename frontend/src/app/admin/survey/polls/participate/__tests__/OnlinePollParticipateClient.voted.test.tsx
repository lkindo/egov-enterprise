import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

const render = (ui: React.ReactElement) => rtlRender(ui, {
  wrapper: ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  ),
});

/**
 * [2026-09-26 DIP V7] 투표 참여 화면이 참여 여부(hasVoted)를 쓰는지.
 *
 * 서버는 목록에 hasVoted 를 싣는데 화면이 읽지 않아, 이미 참여한 투표를 다시 열면 투표 화면이 나오고
 * 제출해야 비로소 "이미 참여" 로 거부됐다. 참여한 투표는 결과로 연다.
 */
const mocks = vi.hoisted(() => ({
  auth: { permissions: ['POLL_READ', 'POLL_VOTE'], authorizationVersion: '1' },
  getPollList: vi.fn(),
  getPollItemList: vi.fn(),
  participatePoll: vi.fn(),
  // 공용 확인 대화상자(useConfirm). 기본은 '투표 제출' 을 누른 것으로 답한다 — 아래 확인 시험이 취소를 따로 본다.
  confirm: vi.fn(async (_options: { title?: string; message?: string; confirmText?: string }) => true),
  // 실제 useToast 처럼 렌더 사이에 같은 객체를 돌려준다 — 새 객체면 목록 조회 effect 가 렌더마다 다시 돈다.
  toastApi: { toast: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/services/business/user/poll/PollUserService', () => ({
  pollUserService: {
    getPollList: mocks.getPollList,
    getPollItemList: mocks.getPollItemList,
    participatePoll: mocks.participatePoll,
  },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: mocks.auth, loading: false }) }));
beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-26T12:00:00+09:00'));
});
afterEach(() => { vi.useRealTimers(); });
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => mocks.toastApi }));
vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title, breadcrumbs }: { title: string; breadcrumbs?: { label: string }[] }) => (
    <header>
      <nav aria-label="현재 위치">{breadcrumbs?.map((b) => b.label).join(' / ')}</nav>
      <h1>{title}</h1>
    </header>
  ),
}));

import OnlinePollParticipateClient from '../OnlinePollParticipateClient';

const activePoll = { version: 7, pollBgngYmd: '20260901', pollEndYmd: '20261031', pollDsuseYn: 'N', pollKndCd: '001' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => { resolve = nextResolve; });
  return { promise, resolve };
}

describe('투표 참여 화면의 참여 여부 (DIP V7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPollItemList.mockResolvedValue([
      { pollSn: 1, pollArtclSn: 11, pollArtclNm: '찬성', pollIemCo: 3 },
      { pollSn: 1, pollArtclSn: 12, pollArtclNm: '반대', pollIemCo: 1 },
    ]);
  });

  it('🚨 이미 참여한 진행 중 투표는 결과로 열고 참여 완료를 표시한다', async () => {
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: true }], total: 1 });
    render(<OnlinePollParticipateClient />);

    expect(await screen.findByText('참여 완료 · 결과 보기')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /점심 메뉴/ }));

    expect(await screen.findByText('집계 결과')).toBeInTheDocument();
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    const results = screen.getByRole('list', { name: '집계 결과' });
    expect(within(results).getAllByRole('listitem').map((item) => item.tabIndex)).toEqual([-1, -1]);
    expect(within(results).getByText('3표')).toBeVisible();
    expect(within(results).queryByRole('button')).toBeNull();
  });

  it('조회 권한만 있으면 진행 중인 투표의 선택지와 비공개 표시를 읽되 제출할 수 없다', async () => {
    mocks.auth.permissions = ['POLL_READ'];
    try {
      mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
      mocks.getPollItemList.mockResolvedValue([{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '찬성', pollIemCo: null }]);
      render(<OnlinePollParticipateClient />);

      fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
      expect(await screen.findByText('찬성')).toBeVisible();
      expect(screen.getByText(/투표 참여 권한이 없/)).toBeVisible();
      expect(screen.getByText('집계 비공개')).toBeVisible();
      expect(screen.queryByRole('radio')).toBeNull();
      expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
      expect(mocks.participatePoll).not.toHaveBeenCalled();
    } finally {
      mocks.auth.permissions = ['POLL_READ', 'POLL_VOTE'];
    }
  });

  it('대조군: 참여하지 않은 진행 중 투표는 투표 화면으로 연다', async () => {
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
    render(<OnlinePollParticipateClient />);

    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));

    expect(await screen.findByText('항목을 선택하세요')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /투표 제출하기/ })).toBeInTheDocument();
    expect(screen.queryByText('참여 완료 · 결과 보기')).toBeNull();
    const choices = within(screen.getByRole('group', { name: '항목을 선택하세요' }));
    const agree = choices.getByRole('radio', { name: '찬성' });
    const disagree = choices.getByRole('radio', { name: '반대' });
    expect(agree).not.toBeChecked();
    expect(disagree).not.toBeChecked();
    fireEvent.click(agree);
    expect(agree).toBeChecked();
    fireEvent.click(disagree);
    expect(disagree).toBeChecked();
    expect(agree).not.toBeChecked();
  });

  it('누적 투표가 5001건이어도 선택한 쪽만 읽고 그 쪽의 투표에 참여할 수 있다', async () => {
    mocks.getPollList.mockImplementation(async ({ page, size }: { page: number; size: number }) => ({
      list: Array.from({ length: size }, (_, i) => ({
        ...activePoll, pollSn: (page - 1) * size + i + 1, pollNm: `안건 ${page}-${i}`, hasVoted: false,
      })),
      total: 5001, page, size, totalPage: Math.ceil(5001 / size),
    }));
    render(<OnlinePollParticipateClient />);
    expect(await screen.findByText('안건 1-0')).toBeInTheDocument();
    expect(mocks.getPollList).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('2'));
    fireEvent.click(await screen.findByText('안건 2-0'));
    expect(await screen.findByRole('radio', { name: '찬성' })).toBeInTheDocument();
    expect(mocks.getPollList).toHaveBeenCalledTimes(2);
    expect(mocks.getPollList).toHaveBeenLastCalledWith({ page: 2, size: 20 });
    expect(mocks.getPollItemList).toHaveBeenCalledWith(21);
  });

  it('조회 실패와 빈 목록·로딩·브레드크럼을 투표 참여라는 이름으로 말한다', async () => {
    mocks.getPollList.mockRejectedValueOnce(new Error('down'));
    render(<OnlinePollParticipateClient />);

    expect(screen.getByRole('heading', { level: 1, name: '투표 참여' })).toBeInTheDocument();
    expect(screen.getByText('투표를 불러오는 중입니다…')).toBeInTheDocument();
    expect(await screen.findByText('투표 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '현재 위치' })).toHaveTextContent('커뮤니티 / 투표 참여');
  });

  it('한국 자정 뒤 탭에 돌아오면 진행중 목록을 새 날짜로 조회한다', async () => {
    vi.setSystemTime(new Date('2026-09-26T14:59:59Z'));
    const before = { ...activePoll, pollSn: 1, pollNm: '전날 투표', pollEndYmd: '20260926' };
    const after = { ...activePoll, pollSn: 2, pollNm: '새날 투표', pollBgngYmd: '20260927' };
    mocks.getPollList.mockResolvedValueOnce({ list: [], total: 0 })
      .mockResolvedValueOnce({ list: [before], total: 1 })
      .mockResolvedValue({ list: [after], total: 1 });
    render(<OnlinePollParticipateClient />);
    await screen.findByText('등록된 투표가 없습니다');
    fireEvent.click(screen.getByRole('button', { name: '진행중' }));
    expect(await screen.findByText('전날 투표')).toBeVisible();
    vi.setSystemTime(new Date('2026-09-26T15:00:01Z'));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(await screen.findByText('새날 투표')).toBeVisible();
    expect(screen.queryByText('전날 투표')).toBeNull();
    expect(mocks.getPollList).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ACTIVE' }));
  });

  it('상태 칩으로 재조회하는 동안에도 조회 바와 미적용 검색어 초안을 유지한다', async () => {
    const user = userEvent.setup();
    const pending = deferred<{ list: []; total: number }>();
    mocks.getPollList
      .mockResolvedValueOnce({ list: [], total: 0 })
      .mockReturnValueOnce(pending.promise);
    render(<OnlinePollParticipateClient />);

    expect(await screen.findByText('등록된 투표가 없습니다')).toBeInTheDocument();
    const input = screen.getByLabelText('투표명');
    await user.type(input, '점심');
    await user.click(screen.getByRole('button', { name: '진행중' }));

    expect(screen.getByText('투표를 불러오는 중입니다…')).toBeInTheDocument();
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeVisible();
    expect(screen.getByRole('button', { name: '진행중' })).toHaveFocus();
    expect(screen.getByLabelText('투표명')).toHaveValue('점심');

    await act(async () => pending.resolve({ list: [], total: 0 }));
    expect(await screen.findByText('선택한 상태의 투표가 없습니다.')).toBeInTheDocument();
  });

  it('투표 후 늦은 항목 재조회가 새로 연 다른 투표의 항목과 모드를 덮어쓰지 않는다', async () => {
    const firstItems = [{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '점심 첫 항목', pollIemCo: 3 }];
    const nextItems = [{ pollSn: 2, pollArtclSn: 21, pollArtclNm: '회의 두 번째 항목', pollIemCo: 0 }];
    const voteRefresh = deferred<typeof firstItems>();
    mocks.getPollList.mockResolvedValue({ list: [
      { ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false },
      { ...activePoll, pollSn: 2, pollNm: '회의 시간', hasVoted: false },
    ], total: 2 });
    mocks.getPollItemList.mockResolvedValueOnce(firstItems)
      .mockReturnValueOnce(voteRefresh.promise)
      .mockResolvedValueOnce(nextItems);
    mocks.participatePoll.mockResolvedValue(undefined);
    render(<OnlinePollParticipateClient />);

    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '점심 첫 항목' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
    expect(mocks.participatePoll).toHaveBeenCalledWith({ version: 7, pollSn: 1, pollArtclSn: 11 });

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    fireEvent.click(await screen.findByRole('button', { name: /회의 시간/ }));
    expect(await screen.findByRole('radio', { name: '회의 두 번째 항목' })).toBeVisible();

    await act(async () => { voteRefresh.resolve(firstItems); });

    expect(screen.getByRole('heading', { level: 2, name: '회의 시간' })).toBeVisible();
    expect(screen.getByRole('radio', { name: '회의 두 번째 항목' })).toBeVisible();
    expect(screen.queryByRole('radio', { name: '점심 첫 항목' })).toBeNull();
    expect(screen.getByRole('button', { name: /투표 제출하기/ })).toBeInTheDocument();
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
  });

  it('투표 후 목록으로 돌아가면 늦은 항목 재조회가 상세 화면을 다시 열지 않는다', async () => {
    const items = [{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '점심 첫 항목', pollIemCo: 3 }];
    const voteRefresh = deferred<typeof items>();
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
    mocks.getPollItemList.mockResolvedValueOnce(items).mockReturnValueOnce(voteRefresh.promise);
    mocks.participatePoll.mockResolvedValue(undefined);
    render(<OnlinePollParticipateClient />);
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '점심 첫 항목' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    expect(await screen.findByText('참여 완료 · 결과 보기')).toBeInTheDocument();
    await act(async () => { voteRefresh.resolve(items); });

    expect(screen.getByRole('button', { name: /점심 메뉴/ })).toBeVisible();
    expect(screen.getByText('참여 완료 · 결과 보기')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: '점심 메뉴' })).toBeNull();
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
  });

  it('같은 투표를 다시 여는 동안 제출이 완료되면 참여 사실과 결과 모드를 유지한다', async () => {
    const items = [{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '점심 첫 항목', pollIemCo: 3 }];
    const submission = deferred<void>();
    const reselectedItems = deferred<typeof items>();
    const voteRefresh = deferred<typeof items>();
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
    mocks.getPollItemList.mockResolvedValueOnce(items)
      .mockReturnValueOnce(reselectedItems.promise)
      .mockReturnValueOnce(voteRefresh.promise);
    mocks.participatePoll.mockReturnValueOnce(submission.promise);
    render(<OnlinePollParticipateClient />);
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '점심 첫 항목' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
    await act(async () => { submission.resolve(undefined); });
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(3));
    await act(async () => { reselectedItems.resolve(items); });
    await act(async () => { voteRefresh.resolve(items); });

    expect(screen.getByRole('heading', { level: 2, name: '점심 메뉴' })).toBeVisible();
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.getByText('집계 결과')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
  });

  it('같은 투표 재선택 조회가 먼저 끝나도 늦은 제출 완료 후 결과 화면으로 전환한다', async () => {
    const items = [{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '점심 첫 항목', pollIemCo: 3 }];
    const submission = deferred<void>();
    const reselectedItems = deferred<typeof items>();
    const voteRefresh = deferred<typeof items>();
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
    mocks.getPollItemList.mockResolvedValueOnce(items)
      .mockReturnValueOnce(reselectedItems.promise)
      .mockReturnValueOnce(voteRefresh.promise);
    mocks.participatePoll.mockReturnValueOnce(submission.promise);
    render(<OnlinePollParticipateClient />);
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '점심 첫 항목' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
    await act(async () => { reselectedItems.resolve(items); });
    expect(screen.getByText('항목을 선택하세요')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: '점심 첫 항목' }));
    expect(screen.getByRole('button', { name: /투표 제출하기/ })).toBeDisabled();

    await act(async () => { submission.resolve(undefined); });
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(3));
    await act(async () => { voteRefresh.resolve(items); });

    expect(screen.getByRole('heading', { level: 2, name: '점심 메뉴' })).toBeVisible();
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    expect(screen.getByText('집계 결과')).toBeInTheDocument();
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
  });

  it('같은 투표 재선택과 제출 완료 순서에 관계없이 최신 공개 집계를 표시한다', async () => {
    const hiddenItems = [{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '점심 첫 항목', pollIemCo: null }];
    const revealedItems = [{ ...hiddenItems[0], pollIemCo: 4 }];
    const laterItems = [{ ...hiddenItems[0], pollIemCo: 5 }];

    for (const refreshFirst of [false, true]) {
      vi.clearAllMocks();
      const submission = deferred<void>();
      const reselectedItems = deferred<typeof hiddenItems>();
      const voteRefresh = deferred<typeof revealedItems>();
      mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
      mocks.getPollItemList.mockResolvedValueOnce(hiddenItems)
        .mockReturnValueOnce(reselectedItems.promise)
        .mockReturnValueOnce(voteRefresh.promise)
        .mockResolvedValueOnce(laterItems);
      mocks.participatePoll.mockReturnValueOnce(submission.promise);
      const view = render(<OnlinePollParticipateClient />);
      fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
      fireEvent.click(await screen.findByRole('radio', { name: '점심 첫 항목' }));
      fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
      await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
      fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
      await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
      if (!refreshFirst) await act(async () => { reselectedItems.resolve(hiddenItems); });
      await act(async () => { submission.resolve(undefined); });
      await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(3));
      await act(async () => { voteRefresh.resolve(revealedItems); });
      if (refreshFirst) await act(async () => { reselectedItems.resolve(hiddenItems); });

      expect(screen.getByText('참여 완료')).toBeInTheDocument();
      expect(screen.getByText('집계 결과')).toBeInTheDocument();
      expect(screen.getByText('4표')).toBeInTheDocument();
      expect(screen.queryByText('집계 비공개')).toBeNull();
      expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
      fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
      expect(await screen.findByText('5표')).toBeInTheDocument();
      expect(screen.queryByText('4표')).toBeNull();
      expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });
});

/**
 * 참여는 반영됐는데 집계를 다시 읽는 GET 이 늦거나 실패하면, 참여 전에 읽은 항목(득표 null)이 '집계 비공개'로 보였고
 * 실패는 투표 오류처럼 알렸다. 참여 완료·집계 조회 중·조회 실패·실제 비공개를 따로 말하고, 다시 불러오기는 GET 만 부른다.
 */
describe('참여 뒤 집계 다시 읽기', () => {
  const hidden = [{ pollSn: 1, pollArtclSn: 11, pollArtclNm: '찬성', pollIemCo: null }];
  const revealed = [{ ...hidden[0], pollIemCo: 4 }];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockImplementation(async () => true);
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
  });
  // 중간에 실패한 시험이 남긴 한 번용 응답은 clearAllMocks 로 지워지지 않아 뒤 시험을 연쇄로 깨뜨린다.
  afterEach(() => {
    mocks.getPollItemList.mockReset();
    mocks.participatePoll.mockReset();
  });

  async function voteForAgreement() {
    render(<OnlinePollParticipateClient />);
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '찬성' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
  }

  it('다시 읽는 동안에는 비공개가 아니라 불러오는 중이라고 말한다', async () => {
    const refresh = deferred<typeof revealed>();
    mocks.getPollItemList.mockResolvedValueOnce(hidden).mockReturnValueOnce(refresh.promise);
    mocks.participatePoll.mockResolvedValue(undefined);
    await voteForAgreement();

    expect(await screen.findByRole('status')).toHaveTextContent('집계를 불러오는 중입니다…');
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.getByText('집계 불러오는 중')).toBeInTheDocument();
    expect(screen.queryByText('집계 비공개')).toBeNull();

    await act(async () => { refresh.resolve(revealed); });
    expect(screen.getByText('4표')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('다시 읽지 못하면 투표 오류가 아니라 집계 조회 실패로 알리고, 다시 불러오기는 투표를 다시 보내지 않는다', async () => {
    mocks.getPollItemList.mockResolvedValueOnce(hidden)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(revealed);
    mocks.participatePoll.mockResolvedValue(undefined);
    await voteForAgreement();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('참여는 반영되어 있습니다. 집계를 불러오지 못했습니다.');
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.getByText('집계 확인 못 함')).toBeInTheDocument();
    expect(screen.queryByText('집계 비공개')).toBeNull();
    expect(mocks.toastApi.success).toHaveBeenCalledWith('투표가 성공적으로 반영되었습니다.');
    expect(mocks.toastApi.error).not.toHaveBeenCalled();
    // 집계 조회 실패를 전역 오류 알림으로 겹쳐 띄우지 않는다.
    expect(mocks.getPollItemList).toHaveBeenNthCalledWith(2, 1, expect.objectContaining({ suppressErrorToast: true }));

    fireEvent.click(within(alert).getByRole('button', { name: '집계 다시 불러오기' }));
    expect(await screen.findByText('4표')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
    expect(mocks.getPollItemList).toHaveBeenCalledTimes(3);
  });

  it('다른 창에서 이미 참여했으면 결과로 바꾸고 참여 전에 읽은 항목 대신 집계를 다시 읽는다', async () => {
    mocks.getPollItemList.mockResolvedValueOnce(hidden).mockResolvedValueOnce(revealed);
    // 판정은 문구가 아니라 코드로 한다 — 문구를 바꿔도 결과 보기로 넘어간다.
    mocks.participatePoll.mockRejectedValue({ response: { status: 400, data: { code: 'PL001', message: '한 번만 투표할 수 있습니다.' } } });
    await voteForAgreement();

    expect(await screen.findByText('4표')).toBeInTheDocument();
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.queryByText('집계 비공개')).toBeNull();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    expect(mocks.toastApi.error).toHaveBeenCalledWith('한 번만 투표할 수 있습니다.');
    expect(mocks.getPollItemList).toHaveBeenCalledTimes(2);
  });

  it('다시 읽은 집계가 실제로 비공개면 그대로 비공개라고 말한다', async () => {
    mocks.getPollItemList.mockResolvedValue(hidden);
    mocks.participatePoll.mockResolvedValue(undefined);
    await voteForAgreement();

    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('집계 비공개')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('참여 전에 다시 연 같은 투표의 늦은 응답이 집계 조회 중·실패를 지우지 않는다', async () => {
    for (const refreshFails of [true, false]) {
      vi.clearAllMocks();
      mocks.confirm.mockImplementation(async () => true);
      mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
      const submission = deferred<void>();
      const reselected = deferred<typeof hidden>();
      const refresh = deferred<typeof revealed>();
      mocks.getPollItemList.mockResolvedValueOnce(hidden)
        .mockReturnValueOnce(reselected.promise)
        .mockImplementationOnce(() => (refreshFails ? Promise.reject(new Error('network down')) : refresh.promise));
      // 다시 불러오기 응답은 실패한 회차에만 쓴다 — 남은 한 번용 응답은 clearAllMocks 로 지워지지 않아 다음 시험으로 넘어간다.
      if (refreshFails) mocks.getPollItemList.mockResolvedValueOnce(revealed);
      mocks.participatePoll.mockReturnValueOnce(submission.promise);
      const view = render(<OnlinePollParticipateClient />);
      fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
      fireEvent.click(await screen.findByRole('radio', { name: '찬성' }));
      fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
      await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledTimes(1));

      // 제출이 끝나기 전에 같은 투표를 다시 연다 — 이 조회는 참여 전 집계(득표 null)를 읽는다.
      fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
      fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
      await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
      await act(async () => { submission.resolve(undefined); });
      await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(3));
      await act(async () => { reselected.resolve(hidden); });

      expect(screen.getByText('참여 완료')).toBeInTheDocument();
      expect(screen.queryByText('집계 비공개')).toBeNull();
      if (refreshFails) {
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('참여는 반영되어 있습니다. 집계를 불러오지 못했습니다.');
        expect(screen.getByText('집계 확인 못 함')).toBeInTheDocument();
        fireEvent.click(within(alert).getByRole('button', { name: '집계 다시 불러오기' }));
      } else {
        expect(screen.getByRole('status')).toHaveTextContent('집계를 불러오는 중입니다…');
        expect(screen.getByText('집계 불러오는 중')).toBeInTheDocument();
        await act(async () => { refresh.resolve(revealed); });
      }
      expect(await screen.findByText('4표')).toBeInTheDocument();
      expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it('제출이 거부되기 전에 같은 투표를 다시 열었어도 이미 참여했으면 집계를 다시 읽는다', async () => {
    const rejection = deferred<void>();
    mocks.getPollItemList.mockResolvedValueOnce(hidden).mockResolvedValueOnce(hidden).mockResolvedValueOnce(revealed);
    mocks.participatePoll.mockReturnValueOnce(rejection.promise.then(() => {
      throw { response: { status: 400, data: { code: 'PL001', message: '이미 참여한 투표입니다.' } } };
    }));
    await voteForAgreement();
    await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));
    await act(async () => { rejection.resolve(undefined); });

    expect(await screen.findByText('4표')).toBeInTheDocument();
    expect(screen.getByText('참여 완료')).toBeInTheDocument();
    expect(screen.queryByText('집계 비공개')).toBeNull();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    expect(mocks.getPollItemList).toHaveBeenNthCalledWith(3, 1, expect.objectContaining({ suppressErrorToast: true }));
  });

  it('한 투표의 집계를 다시 읽는 동안 연 다른 투표는 바로 제출 확인을 연다', async () => {
    const refresh = deferred<typeof revealed>();
    mocks.getPollList.mockResolvedValue({ list: [
      { ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false },
      { ...activePoll, pollSn: 2, pollNm: '회의 시간', hasVoted: false },
    ], total: 2 });
    mocks.getPollItemList.mockResolvedValueOnce(hidden)
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce([{ pollSn: 2, pollArtclSn: 21, pollArtclNm: '오전', pollIemCo: null }])
      .mockResolvedValueOnce([{ pollSn: 2, pollArtclSn: 21, pollArtclNm: '오전', pollIemCo: 7 }]);
    mocks.participatePoll.mockResolvedValue(undefined);
    await voteForAgreement();
    await waitFor(() => expect(mocks.getPollItemList).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    fireEvent.click(await screen.findByRole('button', { name: /회의 시간/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '오전' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledWith({ version: 7, pollSn: 2, pollArtclSn: 21 }));
    expect(await screen.findByText('7표')).toBeInTheDocument();
    // 늦게 끝난 첫 투표의 집계는 지금 연 투표 화면에 쓰지 않는다.
    await act(async () => { refresh.resolve(revealed); });
    expect(screen.getByRole('heading', { level: 2, name: '회의 시간' })).toBeVisible();
    expect(screen.queryByText('4표')).toBeNull();
  });
});

/**
 * [2026-10-19] 투표는 한 사람당 한 번이고 바꾸거나 취소하는 경로가 없다. 제출 전에 공용 확인 대화상자로 고른 항목을 밝히고
 * 되돌릴 수 없다는 사실을 말한다. 취소하면 아무것도 보내지 않고 선택을 그대로 둔다.
 */
describe('투표 제출 확인', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockImplementation(async () => true);
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: false }], total: 1 });
    mocks.getPollItemList.mockResolvedValue([
      { pollSn: 1, pollArtclSn: 11, pollArtclNm: '찬성', pollIemCo: null },
      { pollSn: 1, pollArtclSn: 12, pollArtclNm: '반대', pollIemCo: null },
    ]);
    mocks.participatePoll.mockResolvedValue(undefined);
  });

  async function chooseOpposition() {
    render(<OnlinePollParticipateClient />);
    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '반대' }));
  }

  it('열어 둔 투표가 한국 자정에 끝나면 결과만 보여 준다', async () => {
    vi.setSystemTime(new Date('2026-10-31T23:59:59+09:00'));
    await chooseOpposition();
    expect(screen.getByRole('button', { name: /투표 제출하기/ })).toBeEnabled();
    vi.setSystemTime(new Date('2026-11-01T00:00:01+09:00'));
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('종료')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('최종 확인 중 기한이 지나면 화면 타이머가 늦어도 제출하지 않는다', async () => {
    const answer = deferred<boolean>();
    mocks.confirm.mockImplementation(() => answer.promise);
    await chooseOpposition();
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    vi.setSystemTime(new Date('2026-11-01T00:00:01+09:00'));
    await act(async () => { answer.resolve(true); });
    expect(mocks.participatePoll).not.toHaveBeenCalled();
    expect(mocks.toastApi.error).toHaveBeenCalledWith('투표 참여 기간이 아닙니다.');
  });

  it('409이면 투표를 자동 재제출하지 않고 최신 목록에서 다시 선택하게 한다', async () => {
    mocks.participatePoll.mockRejectedValueOnce({ response: { status: 409 } });
    await chooseOpposition();
    mocks.getPollList.mockResolvedValue({ list: [{ ...activePoll, version: 8, pollSn: 1, pollNm: '수정된 투표' }], total: 1 });
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    fireEvent.click(await screen.findByRole('button', { name: /수정된 투표/ }));
    expect(await screen.findByRole('radio', { name: '반대' })).not.toBeChecked();
    expect(mocks.participatePoll).toHaveBeenCalledTimes(1);
  });

  it('고른 항목과 되돌릴 수 없다는 사실을 묻고, 취소하면 보내지 않고 선택을 그대로 둔다', async () => {
    mocks.confirm.mockImplementation(async () => false);
    await chooseOpposition();

    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledWith({
      title: '투표 제출',
      message: "'반대'에 투표합니다. 제출한 투표는 바꾸거나 취소할 수 없습니다. 제출하시겠습니까?",
      confirmText: '투표 제출',
    });
    expect(mocks.participatePoll).not.toHaveBeenCalled();
    expect(screen.getByText('항목을 선택하세요')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /투표 제출하기/ })).toBeEnabled();
  });

  it('확인하면 고른 항목으로 한 번만 제출한다 — 확인 전 연속 클릭도 확인을 한 번만 연다', async () => {
    const answer = deferred<boolean>();
    mocks.confirm.mockImplementation(() => answer.promise);
    await chooseOpposition();

    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.participatePoll).not.toHaveBeenCalled();

    await act(async () => { answer.resolve(true); });

    await waitFor(() => expect(mocks.participatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.participatePoll).toHaveBeenCalledWith({ version: 7, pollSn: 1, pollArtclSn: 12 });
    expect(await screen.findByText('집계 결과')).toBeInTheDocument();
  });

  it('운영 QueryClient(staleTime 60s)에서 투표 후 언마운트·재마운트해도 참여 완료 캐시를 유지해 결과로 연다', async () => {
    let votedOnServer = false;
    mocks.getPollList.mockImplementation(async () => ({
      list: [{ ...activePoll, pollSn: 1, pollNm: '점심 메뉴', hasVoted: votedOnServer }],
      total: 1,
    }));
    mocks.participatePoll.mockImplementationOnce(async () => { votedOnServer = true; });
    mocks.getPollItemList.mockResolvedValue([
      { pollSn: 1, pollArtclSn: 11, pollArtclNm: '찬성', pollIemCo: null },
      { pollSn: 1, pollArtclSn: 12, pollArtclNm: '반대', pollIemCo: null },
    ]);
    const appClient = createAppQueryClient();
    const keys = [['admin-online-polls', 1], ['admin-polls', 1], ['admin-survey-stats', 1], ['poll-detail', 1]];
    for (const key of keys) appClient.setQueryData(key, {});
    const firstView = rtlRender(
      <QueryClientProvider client={appClient}>
        <OnlinePollParticipateClient />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /점심 메뉴/ }));
    fireEvent.click(await screen.findByRole('radio', { name: '찬성' }));
    fireEvent.click(screen.getByRole('button', { name: /투표 제출하기/ }));
    expect(await screen.findByText('집계 결과')).toBeInTheDocument();

    for (const key of keys) expect(appClient.getQueryState(key)?.isInvalidated).toBe(true);
    firstView.unmount();

    const remountView = rtlRender(
      <QueryClientProvider client={appClient}>
        <OnlinePollParticipateClient />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('참여 완료 · 결과 보기')).toBeInTheDocument();
    expect(mocks.getPollList).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: /점심 메뉴/ }));
    expect(await screen.findByText('집계 결과')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /투표 제출하기/ })).toBeNull();
    remountView.unmount();
  });
});
