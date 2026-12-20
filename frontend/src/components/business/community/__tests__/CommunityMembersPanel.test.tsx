import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommunityMembersPanel } from '../CommunityMembersPanel';

/**
 * 🏘 커뮤니티 회원 관리 패널 계약 (GAP-CMTY-001).
 *
 * 가입 신청(REQUESTED)만 승인·반려 버튼을 갖고, 회원(APPROVED)에는 탈퇴 처리만 있다(2026-09-25 — 수정 대행 권한이
 * 있을 때만). 승인은 확인 없이 한 번, 반려·탈퇴 처리는 destructive 확인 뒤 한 번 부르며, 처리 중에는 모든 행의 버튼이
 * disabled 이고 처리 중인 버튼만 aria-busy 다. 실패는 토스트로 드러나고 목록은 남는다. 이름이 없으면 esntlId 를 보여 준다.
 */
const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  getMembers: vi.fn(),
  approveMember: vi.fn(),
  rejectMember: vi.fn(),
  withdrawMember: vi.fn(),
  designate: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));

vi.mock('@/services/foundation/system/CommunityAdminService', () => ({
  communityAdminService: {
    getMembers: mocks.getMembers,
    approveMember: mocks.approveMember,
    rejectMember: mocks.rejectMember,
    withdrawMember: mocks.withdrawMember,
  },
}));
vi.mock('@/services/business/community/communityOperatorService', () => ({
  communityOperatorService: {
    designate: mocks.designate,
  },
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const community = { cmntySn: 11, cmntyNm: '독서 모임', cmntyIntrcn: '책', useYn: 'Y' as const };

const requested = { cmntySn: 11, userId: 'esntl-1', userNm: '홍길동', status: 'REQUESTED' as const, mbrSttsCd: 'A', mngrYn: 'N', joinYmd: '20260906', useYn: 'Y' };
const orphan = { cmntySn: 11, userId: 'esntl-gone', userNm: null, status: 'REQUESTED' as const, mbrSttsCd: 'A', mngrYn: 'N', joinYmd: null, useYn: 'Y' };
const member = { cmntySn: 11, userId: 'esntl-2', userNm: '김회원', status: 'APPROVED' as const, mbrSttsCd: 'P', mngrYn: 'N', joinYmd: '20260801', useYn: 'Y' };
const withdrawn = { cmntySn: 11, userId: 'esntl-3', userNm: '이탈퇴', status: 'WITHDRAWN' as const, mbrSttsCd: 'W', mngrYn: 'N', joinYmd: '20260701', useYn: 'N' };

function page(list: unknown[]) {
  return { list, total: list.length, page: 0, size: 20, totalPage: 1 };
}

function renderPanel(onBack = vi.fn(), target: { cmntySn: number; cmntyNm: string; cmntyIntrcn: string; useYn: 'Y' | 'N' } = community) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CommunityMembersPanel community={target} onBack={onBack} />
    </QueryClientProvider>,
  );
  return { client, onBack };
}

describe('CommunityMembersPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['COMMUNITY_APPROVE', 'COMMUNITY_REJECT'];
    mocks.getMembers.mockImplementation((_sn: number, params: { status?: string }) => {
      if (params.status === 'REQUESTED') return Promise.resolve(page([requested, orphan]));
      if (params.status === 'APPROVED') return Promise.resolve(page([member]));
      if (params.status === 'WITHDRAWN') return Promise.resolve(page([withdrawn]));
      return Promise.resolve(page([requested, orphan, member, withdrawn]));
    });
    mocks.approveMember.mockResolvedValue(undefined);
    mocks.rejectMember.mockResolvedValue(undefined);
    mocks.withdrawMember.mockResolvedValue(undefined);
    mocks.designate.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('마지막 쪽의 가입 신청을 승인하면 남은 신청이 있는 쪽을 다시 읽는다', async () => {
    const applicant = { ...requested, userNm: '마지막신청' };
    mocks.getMembers
      .mockResolvedValueOnce({ list: [requested], total: 21 })
      .mockResolvedValueOnce({ list: [applicant], total: 21 })
      .mockResolvedValueOnce({ list: [], total: 20 })
      .mockResolvedValue({ list: [{ ...requested, userNm: '남은신청' }], total: 20 });
    const { client } = renderPanel();
    const adminPage = ['admin-communities', 'manage', 2];
    client.setQueryData(adminPage, {});
    fireEvent.click(await screen.findByRole('button', { name: '2' }));
    fireEvent.click(await screen.findByRole('button', { name: '마지막신청 가입 승인' }));
    expect(await screen.findByRole('button', { name: '남은신청 가입 승인' })).toBeInTheDocument();
    expect(client.getQueryState(adminPage)?.isInvalidated).toBe(true);
    expect(mocks.getMembers.mock.calls.map(([, params]) => params.page)).toEqual([1, 2, 2, 1]);
    expect(screen.queryByRole('button', { name: '2' })).not.toBeInTheDocument();
  });

  it('조회만 가능한 사용자에게 승인·반려 버튼을 표시하지 않는다', async () => {
    mocks.permissions = ['COMMUNITY_READ_ALL'];
    renderPanel();
    await screen.findByRole('list', { name: '회원 목록' });
    expect(screen.queryByRole('button', { name: /가입 승인/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /가입 반려/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /탈퇴 처리/ })).not.toBeInTheDocument();
    expect(mocks.approveMember).not.toHaveBeenCalled();
    expect(mocks.rejectMember).not.toHaveBeenCalled();
  });

  it('기본 필터는 가입 신청이고, 이름 없는 신청자는 esntlId 로 보여 주며, 수정 대행 권한이 없으면 회원 행에 전이 버튼이 없다', async () => {
    const user = userEvent.setup();
    renderPanel();
    const list = await screen.findByRole('list', { name: '회원 목록' });
    expect(mocks.getMembers).toHaveBeenCalledWith(11, { status: 'REQUESTED', page: 1, size: 20 });
    expect(within(list).getByText('홍길동')).toBeInTheDocument();
    expect(within(list).getByText('esntl-gone')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '홍길동 가입 승인' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'esntl-gone 가입 반려' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '회원' }));
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledWith(11, { status: 'APPROVED', page: 1, size: 20 }));
    const memberList = await screen.findByRole('list', { name: '회원 목록' });
    await within(memberList).findByText('김회원');
    expect(within(memberList).queryByRole('button', { name: /가입 승인/ })).not.toBeInTheDocument();
    expect(within(memberList).queryByRole('button', { name: /가입 반려/ })).not.toBeInTheDocument();
    expect(within(memberList).queryByRole('button', { name: /탈퇴 처리/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체' }));
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledWith(11, { page: 1, size: 20 }));
  });

  it('승인은 확인 없이 한 번만 부르고 pending 동안 disabled·aria-busy 이며(다른 행도 disabled), 실패는 토스트로 드러내고 행을 남긴다', async () => {
    let rejectApprove: (reason?: unknown) => void = () => undefined;
    mocks.approveMember.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectApprove = reject; }));
    renderPanel();
    const list = await screen.findByRole('list', { name: '회원 목록' });
    const approveButton = within(list).getByRole('button', { name: '홍길동 가입 승인' });
    fireEvent.dblClick(approveButton);
    fireEvent.click(approveButton);

    expect(mocks.approveMember).toHaveBeenCalledTimes(1);
    expect(mocks.approveMember).toHaveBeenCalledWith(11, 'esntl-1');
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(approveButton).toBeDisabled();
    expect(approveButton).toHaveAttribute('aria-busy', 'true');
    expect(within(list).getByRole('button', { name: 'esntl-gone 가입 승인' })).toBeDisabled();
    expect(within(list).getByRole('button', { name: '홍길동 가입 반려' })).toBeDisabled();
    expect(within(list).getByRole('button', { name: '홍길동 가입 반려' })).not.toHaveAttribute('aria-busy', 'true');

    rejectApprove(new Error('가입 신청 상태가 아니어서 승인할 수 없습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('가입 신청 상태가 아니어서 승인할 수 없습니다.', 'error'));
    expect(within(list).getByText('홍길동')).toBeInTheDocument();
    await waitFor(() => expect(approveButton).not.toBeDisabled());
    expect(approveButton).not.toHaveAttribute('aria-busy', 'true');
  });

  it('반려는 destructive 확인 뒤 한 번만 부르고 pending 동안 disabled·aria-busy 이며, 실패는 토스트로 드러내고 행을 남긴다', async () => {
    let rejectReject: (reason?: unknown) => void = () => undefined;
    mocks.rejectMember.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectReject = reject; }));
    renderPanel();
    const list = await screen.findByRole('list', { name: '회원 목록' });
    const rejectButton = within(list).getByRole('button', { name: '홍길동 가입 반려' });
    fireEvent.dblClick(rejectButton);
    fireEvent.click(rejectButton);

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm.mock.calls[0]![0]).toMatchObject({ variant: 'destructive', confirmText: '반려' });
    expect(String(mocks.confirm.mock.calls[0]![0].message)).toMatch(/다시 신청할 수 있습니다/);
    await waitFor(() => expect(mocks.rejectMember).toHaveBeenCalledTimes(1));
    expect(mocks.rejectMember).toHaveBeenCalledWith(11, 'esntl-1');
    expect(rejectButton).toBeDisabled();
    expect(rejectButton).toHaveAttribute('aria-busy', 'true');
    expect(within(list).getByRole('button', { name: '홍길동 가입 승인' })).toBeDisabled();

    rejectReject(new Error('반려 서버 오류'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('반려 서버 오류', 'error'));
    expect(within(list).getByText('홍길동')).toBeInTheDocument();
    await waitFor(() => expect(rejectButton).not.toBeDisabled());
    expect(rejectButton).not.toHaveAttribute('aria-busy', 'true');
  });

  it('반려 확인을 취소하면 서버를 부르지 않고 버튼이 다시 열린다', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    renderPanel();
    const list = await screen.findByRole('list', { name: '회원 목록' });
    fireEvent.click(within(list).getByRole('button', { name: '홍길동 가입 반려' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(list).getByRole('button', { name: '홍길동 가입 반려' })).not.toBeDisabled());
    expect(mocks.rejectMember).not.toHaveBeenCalled();
  });

  it('성공하면 안내하고 목록을 다시 읽는다', async () => {
    renderPanel();
    const list = await screen.findByRole('list', { name: '회원 목록' });
    fireEvent.click(within(list).getByRole('button', { name: '홍길동 가입 승인' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('홍길동 님의 가입을 승인했습니다.', 'success'));
    await waitFor(() => expect(mocks.getMembers.mock.calls.length).toBeGreaterThanOrEqual(2));

    fireEvent.click(within(list).getByRole('button', { name: 'esntl-gone 가입 반려' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('esntl-gone 님의 가입 신청을 반려했습니다.', 'success'));
  });

  it('탈퇴 처리는 회원 행에만 있고 destructive 확인 뒤 한 번만 부르며, pending 동안 disabled·aria-busy 이고 실패는 토스트로 드러낸다', async () => {
    mocks.permissions = ['COMMUNITY_APPROVE', 'COMMUNITY_REJECT', 'COMMUNITY_UPDATE_ALL'];
    let rejectWithdraw: (reason?: unknown) => void = () => undefined;
    mocks.withdrawMember.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectWithdraw = reject; }));
    const user = userEvent.setup();
    renderPanel();
    const requestList = await screen.findByRole('list', { name: '회원 목록' });
    // 신청 행에는 탈퇴 처리가 없다 — 신청은 반려로 끝낸다.
    expect(within(requestList).queryByRole('button', { name: /탈퇴 처리/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '회원' }));
    const memberList = await screen.findByRole('list', { name: '회원 목록' });
    const withdrawButton = await within(memberList).findByRole('button', { name: '김회원 탈퇴 처리' });
    fireEvent.dblClick(withdrawButton);
    fireEvent.click(withdrawButton);

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm.mock.calls[0]![0]).toMatchObject({ variant: 'destructive', confirmText: '탈퇴 처리' });
    expect(String(mocks.confirm.mock.calls[0]![0].message)).toMatch(/회원 전용 게시판을 더 이상 볼 수 없/);
    await waitFor(() => expect(mocks.withdrawMember).toHaveBeenCalledTimes(1));
    expect(mocks.withdrawMember).toHaveBeenCalledWith(11, 'esntl-2');
    expect(withdrawButton).toBeDisabled();
    expect(withdrawButton).toHaveAttribute('aria-busy', 'true');

    rejectWithdraw(new Error('승인된 회원만 탈퇴할 수 있습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('승인된 회원만 탈퇴할 수 있습니다.', 'error'));
    expect(within(memberList).getByText('김회원')).toBeInTheDocument();
    await waitFor(() => expect(withdrawButton).not.toBeDisabled());
    expect(withdrawButton).not.toHaveAttribute('aria-busy', 'true');
  });

  it('탈퇴 처리 확인을 취소하면 서버를 부르지 않고, 성공하면 안내하고 목록을 다시 읽는다', async () => {
    mocks.permissions = ['COMMUNITY_UPDATE_ALL'];
    mocks.confirm.mockResolvedValueOnce(false);
    const user = userEvent.setup();
    renderPanel();
    await screen.findByRole('list', { name: '회원 목록' });
    await user.click(screen.getByRole('button', { name: '회원' }));
    const memberList = await screen.findByRole('list', { name: '회원 목록' });
    const withdrawButton = await within(memberList).findByRole('button', { name: '김회원 탈퇴 처리' });

    fireEvent.click(withdrawButton);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(withdrawButton).not.toBeDisabled());
    expect(mocks.withdrawMember).not.toHaveBeenCalled();

    const callsBefore = mocks.getMembers.mock.calls.length;
    fireEvent.click(withdrawButton);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('김회원 님을 탈퇴 처리했습니다.', 'success'));
    await waitFor(() => expect(mocks.getMembers.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it('탈퇴 필터는 탈퇴 행을 탈퇴로 표시하고 어떤 전이 버튼도 두지 않는다', async () => {
    mocks.permissions = ['COMMUNITY_APPROVE', 'COMMUNITY_REJECT', 'COMMUNITY_UPDATE_ALL'];
    const user = userEvent.setup();
    renderPanel();
    await screen.findByRole('list', { name: '회원 목록' });
    await user.click(screen.getByRole('button', { name: '탈퇴' }));
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledWith(11, { status: 'WITHDRAWN', page: 1, size: 20 }));
    const list = await screen.findByRole('list', { name: '회원 목록' });
    await within(list).findByText('이탈퇴');
    expect(within(list).getByText('탈퇴')).toBeInTheDocument();
    expect(within(list).queryByRole('button')).not.toBeInTheDocument();
  });

  it('처리할 신청이 없으면 빈 상태를 말하고, 돌아가기는 상위에 맡긴다', async () => {
    mocks.getMembers.mockResolvedValue(page([]));
    const { onBack } = renderPanel();
    expect(await screen.findByText('처리할 가입 신청이 없습니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '커뮤니티 목록' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('사용 안 함(폐쇄) 커뮤니티는 승인 권한이 있어도 승인 단추를 그리지 않고 이유를 알리며, 반려는 남긴다', async () => {
    renderPanel(vi.fn(), { ...community, useYn: 'N' });
    const list = await screen.findByRole('list', { name: '회원 목록' });
    expect(screen.getByRole('note')).toHaveTextContent('사용 안 함(폐쇄) 커뮤니티라 가입 신청을 승인할 수 없습니다.');
    expect(within(list).queryByRole('button', { name: /가입 승인/ })).not.toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '홍길동 가입 반려' })).toBeInTheDocument();
    expect(mocks.approveMember).not.toHaveBeenCalled();
  });

  it('사용 중인 커뮤니티에는 폐쇄 안내를 그리지 않는다', async () => {
    renderPanel();
    await screen.findByRole('list', { name: '회원 목록' });
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('H3 이중 권한: COMMUNITY_UPDATE_ALL 또는 COMMUNITY_OPERATE 중 하나만 있으면 운영자 지정/해제 단추를 숨기고, 둘 다 있으면 호출한다', async () => {
    const user = userEvent.setup();
    const manager = { ...member, userId: 'esntl-mgr', userNm: '박운영', mngrYn: 'Y' };
    mocks.getMembers.mockImplementation((_sn: number, params: { status?: string }) =>
      Promise.resolve(params.status === 'APPROVED' ? page([member, manager]) : page([requested])));

    for (const single of [['COMMUNITY_UPDATE_ALL'], ['COMMUNITY_OPERATE']]) {
      mocks.permissions = single;
      const view = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <CommunityMembersPanel community={community} onBack={vi.fn()} />
        </QueryClientProvider>,
      );
      await user.click(screen.getByRole('button', { name: '회원' }));
      const list = await screen.findByRole('list', { name: '회원 목록' });
      await within(list).findByText('박운영');
      expect(within(list).getByText('운영자')).toBeInTheDocument();
      expect(within(list).queryByRole('button', { name: /운영자 지정|운영자 해제/ })).not.toBeInTheDocument();
      view.unmount();
    }

    mocks.permissions = ['COMMUNITY_UPDATE_ALL', 'COMMUNITY_OPERATE'];
    renderPanel();
    await user.click(screen.getByRole('button', { name: '회원' }));
    const list = await screen.findByRole('list', { name: '회원 목록' });
    await within(list).findByText('김회원');
    await user.click(within(list).getByRole('button', { name: '김회원 운영자 지정' }));
    await waitFor(() => expect(mocks.designate).toHaveBeenCalledWith(11, 'esntl-2', true));
    await user.click(within(list).getByRole('button', { name: '박운영 운영자 해제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.designate).toHaveBeenCalledWith(11, 'esntl-mgr', false));
  });
});
