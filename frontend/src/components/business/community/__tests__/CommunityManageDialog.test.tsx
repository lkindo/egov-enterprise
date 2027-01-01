import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommunityManageDialog } from '../CommunityManageDialog';

/**
 * 🏘 커뮤니티 관리 다이얼로그 계약 (감사 D07-01).
 *
 * 서버 DELETE 는 useYn='N' 논리 삭제라 화면 동사는 '폐쇄' 이고, 폐쇄된 커뮤니티는 '사용 안 함' 으로 남아
 * 다시 폐쇄할 수 없다(버튼 disabled). 등록은 useYn='Y' 를 싣고, 수정은 cmntySn 경로로 사용 여부까지 보낸다.
 * 폐쇄는 확인 후 한 번만 부르고 pending 동안 disabled·aria-busy 이며 실패는 토스트로 드러난다.
 */
const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  getCommunityList: vi.fn(),
  createCommunity: vi.fn(),
  updateCommunity: vi.fn(),
  deleteCommunity: vi.fn(),
  getTemplateOptions: vi.fn(),
  getMembers: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));

vi.mock('next/dynamic', () => ({
  default: () => function TestModal({
    children, footer, isOpen, onClose, title,
  }: { children: ReactNode; footer?: ReactNode; isOpen: boolean; onClose?: () => void; title: string }) {
    return isOpen ? (
      <section aria-label={title}>
        <button type="button" onClick={onClose}>모달 닫기 요청</button>
        {children}{footer}
      </section>
    ) : null;
  },
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value?: string; onValueChange: (value: string) => void; children: ReactNode }) => (
    <select data-testid="mock-select" value={value ?? ''} onChange={(event) => onValueChange(event.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));
vi.mock('@/services/foundation/system/CommunityAdminService', () => ({
  communityAdminService: {
    getCommunityList: mocks.getCommunityList,
    createCommunity: mocks.createCommunity,
    updateCommunity: mocks.updateCommunity,
    deleteCommunity: mocks.deleteCommunity,
    getMembers: mocks.getMembers,
    getTemplateOptions: mocks.getTemplateOptions,
    approveMember: vi.fn(),
    rejectMember: vi.fn(),
  },
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
// 쪽 이동은 부품의 생김새와 무관하게 누른다.
vi.mock('@/components/common/PagePagination', () => ({
  PagePagination: ({ onPageChange }: { onPageChange: (page: number) => void }) => (
    <nav aria-label="쪽 이동">
      <button type="button" onClick={() => onPageChange(1)}>1쪽으로</button>
      <button type="button" onClick={() => onPageChange(2)}>2쪽으로</button>
    </nav>
  ),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const communities = [
  { cmntySn: 11, cmntyNm: '독서 모임', cmntyIntrcn: '책을 읽습니다', useYn: 'Y', tmpltId: 'TMPL01', editable: true, deletable: true, version: 0 },
  { cmntySn: 12, cmntyNm: '폐쇄된 모임', cmntyIntrcn: '', useYn: 'N', editable: true, deletable: true, version: 0 },
];

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CommunityManageDialog isOpen onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe('CommunityManageDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['COMMUNITY_READ_ALL', 'COMMUNITY_CREATE_ALL', 'COMMUNITY_UPDATE_ALL', 'COMMUNITY_DELETE_ALL'];
    mocks.getCommunityList.mockResolvedValue({ list: communities, total: 2, page: 0, size: 10, totalPage: 1 });
    mocks.getTemplateOptions.mockResolvedValue({ available: true, templates: [{ tmpltId: 'TMPL01', tmpltNm: '기본 템플릿' }] });
    mocks.createCommunity.mockResolvedValue({ cmntySn: 13 });
    mocks.updateCommunity.mockResolvedValue(undefined);
    mocks.deleteCommunity.mockResolvedValue(undefined);
    mocks.getMembers.mockResolvedValue({ list: [], total: 0, page: 0, size: 20, totalPage: 1 });
    mocks.confirm.mockResolvedValue(true);
  });

  it('조회 권한만 있으면 등록·수정·폐쇄를 표시하지 않는다', async () => {
    mocks.permissions = ['COMMUNITY_READ_ALL'];
    renderDialog();
    await screen.findByRole('list', { name: '커뮤니티 목록' });
    expect(screen.queryByRole('form', { name: '커뮤니티 등록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '독서 모임 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '독서 모임 폐쇄' })).not.toBeInTheDocument();
    expect(mocks.createCommunity).not.toHaveBeenCalled();
    expect(mocks.updateCommunity).not.toHaveBeenCalled();
    expect(mocks.deleteCommunity).not.toHaveBeenCalled();
  });

  // 후보는 서버가 사용 중인 항목만 준다(TmplatInfoServiceTest). 화면은 후보와 편집 대상의 기존 값만 보인다.
  it('새 선택은 활성 원장만 보이고 기존 비활성 선택은 정정할 때 유지할 수 있다', async () => {
    mocks.getTemplateOptions.mockResolvedValue({ available: true, templates: [{ tmpltId: 'ACTIVE', tmpltNm: '새 활성 템플릿' }] });
    renderDialog();
    expect(await screen.findByRole('option', { name: '새 활성 템플릿' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /기존 선택 유지/ })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '독서 모임 수정' }));
    expect(screen.getByRole('option', { name: /TMPL01.*기존 선택 유지/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateCommunity).toHaveBeenCalledWith(11, expect.objectContaining({ tmpltId: 'TMPL01' })));
  });

  // 템플릿 기능이 없는 구성: 칸을 그리지 않고, 정정은 기존 값을 그대로 보낸다(서버는 같은 값이면 검증하지 않는다).
  it('템플릿 기능이 없으면 템플릿 칸이 없고 정정은 기존 값을 그대로 보낸다', async () => {
    mocks.getTemplateOptions.mockResolvedValue({ available: false, templates: [] });
    renderDialog();
    await screen.findByRole('form', { name: '커뮤니티 등록' });
    await waitFor(() => expect(mocks.getTemplateOptions).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('템플릿', { selector: 'label' })).not.toBeInTheDocument());
    expect(screen.queryByRole('option', { name: '템플릿 없음' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '독서 모임 수정' }));
    expect(screen.queryByRole('option', { name: /기존 선택 유지/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateCommunity).toHaveBeenCalledWith(11, expect.objectContaining({ tmpltId: 'TMPL01' })));
  });

  it('템플릿 조회 권한이 없으면(403) 템플릿 없음과 기존 선택만 남는다', async () => {
    mocks.getTemplateOptions.mockRejectedValue(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));
    renderDialog();
    fireEvent.click(await screen.findByRole('button', { name: '독서 모임 수정' }));
    await waitFor(() => expect(mocks.getTemplateOptions).toHaveBeenCalled());
    expect(screen.getByRole('option', { name: '템플릿 없음' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /TMPL01.*기존 선택 유지/ })).toBeInTheDocument();
    expect(await screen.findByText('템플릿 조회 권한이 없어 새 템플릿 목록을 불러올 수 없습니다. 기존 선택만 유지할 수 있습니다.')).toHaveAttribute('role', 'status');
  });

  it('[결정 20] 승인을 기다리는 가입 신청 수를 행과 회원 관리 버튼 이름에 보인다', async () => {
    mocks.getCommunityList.mockResolvedValue({
      list: [{ ...communities[0], pendingMemberCount: 2 }, communities[1]], total: 2, page: 0, size: 10, totalPage: 1,
    });
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    expect(within(list).getByText('가입 신청 2')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '독서 모임 회원 관리 (가입 신청 2건)' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '폐쇄된 모임 회원 관리' })).toBeInTheDocument();
  });

  // 행의 '회원 관리' 가 같은 다이얼로그 안에서 회원 패널로 바꿔 끼우고, 돌아오면 목록·폼이 복원된다.
  it('회원 관리 버튼은 그 커뮤니티의 회원 패널을 열고, 돌아오면 목록으로 복원된다', async () => {
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '독서 모임 회원 관리' }));

    expect(await screen.findByRole('heading', { name: '독서 모임 회원 관리' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledWith(11, { status: 'REQUESTED', page: 1, size: 20 }));
    expect(screen.queryByRole('list', { name: '커뮤니티 목록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: '커뮤니티 등록' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '커뮤니티 목록으로' }));
    expect(await screen.findByRole('list', { name: '커뮤니티 목록' })).toBeInTheDocument();
    expect(screen.getByRole('form', { name: '커뮤니티 등록' })).toBeInTheDocument();
  });

  it('사용 여부를 드러내고, 이미 폐쇄된 커뮤니티는 다시 폐쇄할 수 없다', async () => {
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    expect(within(list).getByText('사용')).toBeInTheDocument();
    expect(within(list).getByText('사용 안 함')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '폐쇄된 모임 폐쇄' })).toBeDisabled();
    expect(within(list).getByRole('button', { name: '독서 모임 폐쇄' })).not.toBeDisabled();
    expect(mocks.getCommunityList).toHaveBeenCalledWith({ page: 1, size: 10 });
  });

  it('등록은 useYn=Y 를 싣고 빈 소개는 빈 문자열로 보낸다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.type(screen.getByRole('textbox', { name: /커뮤니티 이름/ }), '등산 모임');
    await user.click(screen.getByRole('button', { name: '커뮤니티 등록' }));

    await waitFor(() => expect(mocks.createCommunity).toHaveBeenCalledTimes(1));
    expect(mocks.createCommunity).toHaveBeenCalledWith({ cmntyNm: '등산 모임', cmntyIntroCn: '', tmpltId: undefined, useYn: 'Y' });
    expect(mocks.toast).toHaveBeenCalledWith('커뮤니티를 등록했습니다.', 'success');
  });

  it('빈 이름은 서버를 부르지 않는다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(screen.getByRole('button', { name: '커뮤니티 등록' }));
    expect(await screen.findAllByText('커뮤니티 이름을 입력하세요.')).not.toHaveLength(0);
    expect(mocks.createCommunity).not.toHaveBeenCalled();
  });

  it('수정은 cmntySn 경로로 사용 여부까지 보낸다 — 폐쇄된 커뮤니티를 다시 열 수 있다', async () => {
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '폐쇄된 모임 수정' }));
    expect(screen.getByRole('form', { name: '커뮤니티 수정' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('mock-select');
    // 첫 select 는 템플릿, 둘째는 사용 여부(수정 모드에서만 나타난다)
    await user.selectOptions(selects[1]!, 'Y');
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateCommunity).toHaveBeenCalledTimes(1));
    expect(mocks.updateCommunity).toHaveBeenCalledWith(12, { cmntyNm: '폐쇄된 모임', cmntyIntroCn: '', tmpltId: undefined, useYn: 'Y', version: 0 });
    expect(mocks.createCommunity).not.toHaveBeenCalled();
  });

  it('다른 운영자가 먼저 고쳐 거절되면(409 C013) 편집을 끝내고 목록을 다시 읽어, 다시 고르면 지금 버전을 보낸다', async () => {
    const user = userEvent.setup();
    mocks.updateCommunity.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 409'), {
      response: { status: 409, data: { code: 'C013', message: '다른 사용자가 먼저 수정했습니다.' } },
    }));
    mocks.getCommunityList
      .mockResolvedValueOnce({ list: communities, total: 2, page: 0, size: 10, totalPage: 1 })
      .mockResolvedValue({ list: [{ ...communities[0]!, cmntyNm: '독서 모임(개편)', version: 1 }, communities[1]!], total: 2, page: 0, size: 10, totalPage: 1 });
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '독서 모임 수정' }));
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    // 옛 버전을 쥔 폼을 남기지 않는다 — 남기면 다시 저장해도 같은 거절이 반복된다.
    expect(screen.queryByRole('form', { name: '커뮤니티 수정' })).not.toBeInTheDocument();
    expect(screen.getByRole('form', { name: '커뮤니티 등록' })).toBeInTheDocument();

    await user.click(await within(list).findByRole('button', { name: '독서 모임(개편) 수정' }));
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateCommunity).toHaveBeenCalledTimes(2));
    expect(mocks.updateCommunity).toHaveBeenLastCalledWith(11, expect.objectContaining({ cmntyNm: '독서 모임(개편)', version: 1 }));
  });

  it('거절(409 C013) 뒤 목록을 다시 읽는 동안에는 행을 수정 대상으로 고를 수 없다 — 옛 버전으로 다시 저장해 또 거절당하지 않는다', async () => {
    const user = userEvent.setup();
    mocks.updateCommunity.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 409'), {
      response: { status: 409, data: { code: 'C013', message: '다른 사용자가 먼저 수정했습니다.' } },
    }));
    let finishReread!: (value: unknown) => void;
    mocks.getCommunityList
      .mockResolvedValueOnce({ list: communities, total: 2, page: 0, size: 10, totalPage: 1 })
      .mockReturnValueOnce(new Promise((resolve) => { finishReread = resolve; }));
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '독서 모임 수정' }));
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));

    // 다시 읽는 중 — 보이는 행은 거절당한 그 버전(0)이다.
    await waitFor(() => expect(mocks.getCommunityList).toHaveBeenCalledTimes(2));
    const staleEdit = within(list).getByRole('button', { name: '독서 모임 수정' });
    expect(staleEdit).toBeDisabled();
    await user.click(staleEdit);
    expect(screen.queryByRole('form', { name: '커뮤니티 수정' })).not.toBeInTheDocument();

    await act(async () => {
      finishReread({ list: [{ ...communities[0]!, cmntyNm: '독서 모임(개편)', version: 1 }, communities[1]!], total: 2, page: 0, size: 10, totalPage: 1 });
    });
    const freshEdit = await within(list).findByRole('button', { name: '독서 모임(개편) 수정' });
    await waitFor(() => expect(freshEdit).toBeEnabled());
    await user.click(freshEdit);
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateCommunity).toHaveBeenCalledTimes(2));
    expect(mocks.updateCommunity).toHaveBeenLastCalledWith(11, expect.objectContaining({ version: 1 }));
  });

  // 수정 단추의 잠금은 '읽는 중'만 본다. 거절보다 먼저 떠난 다른 쪽의 조회가 거절 뒤에 도착하면 읽기는 끝났는데 내용은 옛것이다.
  it('거절(409 C013)보다 먼저 떠난 다른 쪽의 조회가 늦게 와도 그 옛 행을 고를 수 없다 — 거절 뒤에 떠난 조회가 끝나야 고른다', async () => {
    const user = userEvent.setup();
    const other = { cmntySn: 21, cmntyNm: '등산 모임', cmntyIntrcn: '', useYn: 'Y', editable: true, deletable: true, version: 0 };
    const writing = { cmntySn: 13, cmntyNm: '글쓰기 모임', cmntyIntrcn: '', useYn: 'Y', editable: true, deletable: true, version: 0 };
    const firstPage = (reading: typeof communities[number]) => ({ list: [reading, writing], total: 12, page: 0, size: 10, totalPage: 2 });
    const secondPage = { list: [other], total: 12, page: 1, size: 10, totalPage: 2 };
    const revised = { ...communities[0]!, cmntyNm: '독서 모임(개편)', version: 1 };
    let finishLateFirstPage!: (value: unknown) => void;
    let finishFreshFirstPage!: (value: unknown) => void;
    let firstPageReads = 0;
    mocks.getCommunityList.mockImplementation(({ page }: { page: number }) => {
      if (page !== 1) return Promise.resolve(secondPage);
      firstPageReads += 1;
      if (firstPageReads === 1) return Promise.resolve(firstPage(communities[0]!));
      // 두 번째 1쪽 조회는 폐쇄 뒤의 재조회다 — 거절보다 먼저 떠나 거절 뒤에 도착한다(버전 0).
      if (firstPageReads === 2) return new Promise((resolve) => { finishLateFirstPage = resolve; });
      return new Promise((resolve) => { finishFreshFirstPage = resolve; });
    });
    mocks.updateCommunity.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 409'), {
      response: { status: 409, data: { code: 'C013', message: '다른 사용자가 먼저 수정했습니다.' } },
    }));
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });

    // 1쪽에서 '독서 모임'(버전 0)을 고른 채 다른 행을 폐쇄해 1쪽을 다시 읽기 시작하고, 응답 전에 2쪽으로 옮긴다.
    await user.click(within(list).getByRole('button', { name: '독서 모임 수정' }));
    await user.click(within(list).getByRole('button', { name: '글쓰기 모임 폐쇄' }));
    await waitFor(() => expect(firstPageReads).toBe(2));
    await user.click(screen.getByRole('button', { name: '2쪽으로' }));
    await screen.findByText('등산 모임');

    // 다른 운영자가 먼저 고쳤다 — 저장은 거절된다.
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));

    // 1쪽으로 돌아온 뒤에야, 거절보다 먼저 떠난 1쪽 응답(버전 0)이 도착한다.
    await user.click(screen.getByRole('button', { name: '1쪽으로' }));
    await act(async () => {
      finishLateFirstPage(firstPage(communities[0]!));
    });
    // 거절 뒤에 떠난 1쪽 조회가 따로 있고, 그것이 끝나기 전에는 보이는 행(버전 0)을 고를 수 없다.
    await waitFor(() => expect(firstPageReads).toBe(3));
    expect(screen.getByRole('button', { name: '독서 모임 수정' })).toBeDisabled();

    await act(async () => {
      finishFreshFirstPage(firstPage(revised));
    });
    const freshEdit = await screen.findByRole('button', { name: '독서 모임(개편) 수정' });
    await waitFor(() => expect(freshEdit).toBeEnabled());
    await user.click(freshEdit);
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateCommunity).toHaveBeenCalledTimes(2));
    expect(mocks.updateCommunity).toHaveBeenLastCalledWith(11, expect.objectContaining({ version: 1 }));
  });

  it('거절(409 C013) 뒤에도 그 전에 떠난 회원 목록 조회의 응답은 버리지 않는다', async () => {
    const user = userEvent.setup();
    const members = { list: [{ userId: 'hong', userNm: '홍길동', status: 'REQUESTED', mbrSttsCd: 'P' }], total: 1, page: 0, size: 20, totalPage: 1 };
    let finishFirstMembers: (value: typeof members) => void = () => undefined;
    // 첫 회원 조회만 응답한다. 그 뒤의 조회는 끝나지 않으므로, 패널을 다시 열어 보이는 회원은 첫 응답이 남긴 것이다.
    mocks.getMembers
      .mockImplementationOnce(() => new Promise<typeof members>((resolve) => { finishFirstMembers = resolve; }))
      .mockImplementation(() => new Promise<typeof members>(() => undefined));
    mocks.updateCommunity.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 409'), {
      response: { status: 409, data: { code: 'C013', message: '다른 사용자가 먼저 수정했습니다.' } },
    }));
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });

    // 회원 조회가 떠난 채로 목록으로 돌아온다.
    await user.click(within(list).getByRole('button', { name: '독서 모임 회원 관리' }));
    await waitFor(() => expect(mocks.getMembers).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: '커뮤니티 목록으로' }));

    // 다른 커뮤니티의 수정이 거절된다.
    const restored = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(restored).getByRole('button', { name: '폐쇄된 모임 수정' }));
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    await waitFor(() => expect(mocks.getCommunityList).toHaveBeenCalledTimes(2));

    // 거절 뒤에 도착한 회원 응답이 남아, 패널을 다시 열면 바로 보인다.
    await act(async () => {
      finishFirstMembers(members);
    });
    await user.click(within(await screen.findByRole('list', { name: '커뮤니티 목록' })).getByRole('button', { name: '독서 모임 회원 관리' }));
    expect(await within(await screen.findByRole('list', { name: '회원 목록' })).findByText('홍길동')).toBeInTheDocument();
  });

  it('동시 수정이 아닌 409 는 편집을 끝내지 않고 입력을 남긴다', async () => {
    const user = userEvent.setup();
    mocks.updateCommunity.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 409'), {
      response: { status: 409, data: { code: 'C014', message: '사용 중이라 바꿀 수 없습니다.' } },
    }));
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '독서 모임 수정' }));
    const name = screen.getByDisplayValue('독서 모임');
    await user.clear(name);
    await user.type(name, '독서 모임 2기');
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(screen.getByRole('form', { name: '커뮤니티 수정' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('독서 모임 2기')).toBeInTheDocument();
    expect(mocks.getCommunityList).toHaveBeenCalledTimes(1);
  });

  it('폐쇄는 확인 뒤 한 번만 부르고 pending 동안 disabled·aria-busy 이며, 실패는 토스트로 드러내고 행을 남긴다', async () => {
    let rejectClose: (reason?: unknown) => void = () => undefined;
    mocks.deleteCommunity.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectClose = reject; }));
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    const closeButton = within(list).getByRole('button', { name: '독서 모임 폐쇄' });
    fireEvent.dblClick(closeButton);
    fireEvent.click(closeButton);

    await waitFor(() => expect(mocks.deleteCommunity).toHaveBeenCalledTimes(1));
    expect(mocks.deleteCommunity).toHaveBeenCalledWith(11, 0);
    expect(closeButton).toBeDisabled();
    expect(closeButton).toHaveAttribute('aria-busy', 'true');
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: '커뮤니티 폐쇄', confirmText: '폐쇄', variant: 'destructive' }));

    await act(async () => rejectClose(new Error('network')));
    // extractErrorMessage 는 서버/오류 원문 메시지를 우선한다 — 문구가 아니라 '오류 토스트가 났다' 는 사실을 본다.
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(within(list).getByText('독서 모임')).toBeInTheDocument();
    await waitFor(() => expect(within(list).getByRole('button', { name: '독서 모임 폐쇄' })).not.toBeDisabled());
  });

  it('그 사이 다른 운영자가 고쳐 폐쇄가 거절되면(409) 목록을 다시 읽는다', async () => {
    const user = userEvent.setup();
    mocks.deleteCommunity.mockRejectedValueOnce({ response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '독서 모임 폐쇄' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    await waitFor(() => expect(mocks.getCommunityList).toHaveBeenCalledTimes(2));
  });

  it('폐쇄 성공은 토스트를 내고 목록을 다시 읽는다', async () => {
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '커뮤니티 목록' });
    await user.click(within(list).getByRole('button', { name: '독서 모임 폐쇄' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('커뮤니티를 폐쇄했습니다.', 'success'));
    await waitFor(() => expect(mocks.getCommunityList).toHaveBeenCalledTimes(2));
  });
});
