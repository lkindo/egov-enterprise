import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CommunityDetailHubClient from '../CommunityDetailHubClient';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  getMyMembership: vi.fn(),
  getCommunityBoards: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', esntlId: 'E1', permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));

vi.mock('@/services/business/user/community/CommunityUserService', () => ({
  communityUserService: {
    getMyMembership: mocks.getMyMembership,
    getCommunityBoards: mocks.getCommunityBoards,
    joinCommunity: vi.fn(),
    leaveCommunity: vi.fn(),
  },
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/components/business/community/CommunityOperatorPanel', () => ({ CommunityOperatorPanel: () => null }));
vi.mock('@/app/components/navigation/BackToListButton', () => ({ BackToListButton: () => null }));
vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CommunityDetailHubClient
        cmntySn={10}
        initialData={{ cmntySn: 10, cmntyNm: '독서 모임', cmntyIntroCn: '소개', useYn: 'Y' }}
      />
    </QueryClientProvider>,
  );
}

describe('CommunityDetailHubClient 게시판 열람 권한', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMyMembership.mockResolvedValue({ status: 'NONE', operator: false });
    mocks.getCommunityBoards.mockResolvedValue([{ bbsId: 'BBS_1', bbsTtl: '독서 자유게시판', bbsTyCode: 'BBST01', pstCnt: 3 }]);
  });

  it('비회원이라도 COMMUNITY_READ 와 BBS_MST_READ_ALL 이 있으면 게시판 목록을 조회하되 링크 대신 회원 전용 안내를 표시한다', async () => {
    mocks.permissions = ['COMMUNITY_READ', 'BBS_MST_READ_ALL'];
    renderDetail();

    expect(await screen.findByText('독서 자유게시판')).toBeInTheDocument();
    expect(mocks.getCommunityBoards).toHaveBeenCalledWith(10);
    expect(screen.queryByRole('link', { name: /독서 자유게시판/ })).not.toBeInTheDocument();
    expect(screen.getByText('회원만 열 수 있습니다')).toBeInTheDocument();
  });

  it('비회원이라도 COMMUNITY_READ 와 BOARD_READ_ALL 및 BOARD_READ 가 모두 있으면 게시판 링크를 표시한다', async () => {
    mocks.permissions = ['COMMUNITY_READ', 'BOARD_READ_ALL', 'BOARD_READ'];
    renderDetail();

    expect(await screen.findByRole('link', { name: /독서 자유게시판/ })).toHaveAttribute(
      'href',
      '/admin/community/boards/select-board-list?bbsId=BBS_1',
    );
  });

  it('COMMUNITY_READ 와 BOARD_READ_ALL 만 있고 BOARD_READ 가 없으면 링크 대신 권한 안내를 표시한다', async () => {
    mocks.permissions = ['COMMUNITY_READ', 'BOARD_READ_ALL'];
    renderDetail();

    expect(await screen.findByText('독서 자유게시판')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /독서 자유게시판/ })).not.toBeInTheDocument();
    expect(screen.getByText('게시판 조회 권한이 없습니다')).toBeInTheDocument();
  });

  it('COMMUNITY_READ 가 없으면 BBS_MST_READ_ALL 이 있어도 게시판 API 를 호출하지 않는다', async () => {
    mocks.permissions = ['BBS_MST_READ_ALL'];
    renderDetail();

    await waitFor(() => expect(mocks.getMyMembership).toHaveBeenCalledWith(10));
    expect(mocks.getCommunityBoards).not.toHaveBeenCalled();
  });

  it('비회원이면서 BOARD_READ_ALL·BBS_MST_READ_ALL 이 없으면 게시판 API 를 호출하지 않는다', async () => {
    mocks.permissions = [];
    renderDetail();

    await waitFor(() => expect(mocks.getMyMembership).toHaveBeenCalledWith(10));
    expect(mocks.getCommunityBoards).not.toHaveBeenCalled();
    expect(screen.queryByText('독서 자유게시판')).not.toBeInTheDocument();
  });
});
