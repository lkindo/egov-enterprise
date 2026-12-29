import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepPreviousPageData } from '@/lib/query/list-query-defaults';
import { UnsavedChangesProvider } from '@/contexts/UnsavedChangesContext';

const mocks = vi.hoisted(() => ({
  getPending: vi.fn(),
  getMyHistory: vi.fn(),
  getProcessed: vi.fn(),
  getReferenced: vi.fn(),
  getDetail: vi.fn(),
  getTaskTypes: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/approvals',
  useSearchParams: () => new URLSearchParams(''),
  useParams: () => ({}),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'approver', esntlId: 'approver', permissions: ['APPROVAL_READ', 'APPROVAL_CREATE', 'APPROVAL_APPROVE', 'APPROVAL_CANCEL'], authorizationVersion: 'v1' },
  }),
}));
vi.mock('@/extensions/generated-delivery-channels', () => ({ deliveryChannels: [] }));
vi.mock('../ApprovalDraftDialog', () => ({ ApprovalDraftDialog: () => null }));
vi.mock('../ApprovalStepper', () => ({ ApprovalStepper: () => null }));
vi.mock('@/services/business/user/approval/ApprovalUserService', () => ({
  SANCTION_STATUS: { REQUESTED: 'A', APPROVED: 'C', REJECTED: 'R', WITHDRAWN: 'W' },
  approvalUserService: {
    cancelDraft: vi.fn(),
    confirm: vi.fn(),
    createDraft: vi.fn(),
    getMyHistory: mocks.getMyHistory,
    getPending: mocks.getPending,
    getProcessed: mocks.getProcessed,
    getReferenced: mocks.getReferenced,
    addReferences: vi.fn(),
    getTaskTypes: mocks.getTaskTypes,
    getDetail: mocks.getDetail,
    requestSupplement: vi.fn(),
    replaceApprover: vi.fn(),
    answerSupplement: vi.fn(),
  },
}));

import ApprovalHubClient from '../ApprovalHubClient';

const pendingRow = {
  ifmlAtrzSn: 73,
  aplcntId: 'drafter',
  aplcntNm: '기안자',
  aprvrId: 'approver',
  aprvrNm: '결재자',
  aprvYn: 'A',
  reqYmd: '20261220',
  taskSeCd: 'LEAVE',
  taskSeNm: '휴가 신청',
};

function renderHub(withPlaceholder = false) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, ...(withPlaceholder ? { placeholderData: keepPreviousPageData } : {}) },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider><ApprovalHubClient /></UnsavedChangesProvider>
    </QueryClientProvider>,
  );
}

describe('ApprovalHubClient 조회 필터·집중 모드 Esc 분리·0건 복구', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/approvals');
    mocks.confirm.mockResolvedValue(true);
    mocks.getPending.mockResolvedValue({ list: [pendingRow], total: 1 });
    mocks.getMyHistory.mockResolvedValue({ list: [pendingRow], total: 1 });
    mocks.getProcessed.mockResolvedValue({ list: [], total: 0 });
    mocks.getReferenced.mockResolvedValue({ list: [], total: 0 });
    mocks.getTaskTypes.mockResolvedValue([]);
    mocks.getDetail.mockResolvedValue({ ...pendingRow, version: 1, canApprove: true, canWithdraw: false, canResubmit: false });
  });

  it('집중 모드 중 검색 입력창 Esc 는 조건만 초기화하고 집중 모드는 유지한다', async () => {
    renderHub();
    await screen.findByText('휴가 신청');

    const focusToggle = screen.getByRole('button', { name: '집중 모드' });
    fireEvent.click(focusToggle);
    expect(focusToggle).toHaveAttribute('aria-pressed', 'true');

    const keywordInput = screen.getByRole('textbox', { name: '제목·번호' });
    fireEvent.change(keywordInput, { target: { value: '출장' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeVisible();

    // IME 조합 중 Esc 는 초기화도 종료도 하지 않는다.
    fireEvent.keyDown(keywordInput, { key: 'Escape', isComposing: true });
    expect(keywordInput).toHaveValue('출장');
    expect(focusToggle).toHaveAttribute('aria-pressed', 'true');

    // 검색 입력창의 일반 Esc 는 조건만 비우고 집중 모드를 유지한다.
    fireEvent.keyDown(keywordInput, { key: 'Escape' });
    expect(keywordInput).toHaveValue('');
    expect(focusToggle).toHaveAttribute('aria-pressed', 'true');

    // 목록 영역(입력 밖)에서 Esc 를 누르면 집중 모드를 끝낸다.
    fireEvent.keyDown(screen.getByRole('button', { name: /휴가 신청/ }), { key: 'Escape' });
    expect(focusToggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('0건 복구 막대의 기간 해제·전체 상태 보기를 제공하고 반려 의견 공용 Textarea 를 쓴다', async () => {
    renderHub();
    const rejectTextarea = await screen.findByLabelText('결재 의견 (반려·보완 요청 시 필수)');
    expect(rejectTextarea).toHaveAttribute('data-slot', 'textarea');

    fireEvent.click(screen.getByRole('tab', { name: '내가 올린 결재' }));
    await screen.findByLabelText('문서 상태');
    mocks.getMyHistory.mockResolvedValue({ list: [], total: 0 });
    fireEvent.click(screen.getByRole('button', { name: '최근 1주' }));
    fireEvent.change(screen.getByLabelText('문서 상태'), { target: { value: 'R' } });

    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '기간 해제' })).toBeInTheDocument();
    expect(within(recovery).getByRole('button', { name: '전체 상태 보기' })).toBeInTheDocument();

    fireEvent.click(within(recovery).getByRole('button', { name: '기간 해제' }));
    await waitFor(() => expect(mocks.getMyHistory).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ fromYmd: expect.anything(), toYmd: expect.anything() }),
    ));
    expect(screen.getByLabelText('문서 상태')).toHaveValue('R');

    const recoveryAfterPeriod = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(recoveryAfterPeriod).getByRole('button', { name: '전체 상태 보기' }));
    await waitFor(() => expect(mocks.getMyHistory).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ status: expect.anything() }),
    ));
  });

  it('0건 조회가 진행 중이거나 총 건수가 남아 있으면 0건 복구 막대를 표시하지 않는다', async () => {
    mocks.getPending.mockResolvedValue({ list: [], total: 0 });
    renderHub(true);
    expect(await screen.findByText('대기 중인 결재가 없습니다.')).toBeInTheDocument();

    let resolveNext!: (value: { list: unknown[]; total: number }) => void;
    mocks.getPending.mockReturnValueOnce(new Promise((resolve) => { resolveNext = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '최근 1주' }));
    expect(await screen.findByText('조건에 맞는 결재가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    resolveNext({ list: [], total: 5 });
    await waitFor(() => expect(screen.getByText('조건에 맞는 결재가 없습니다.')).toBeInTheDocument());
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });

  it('작성 중인 결재 의견이 있을 때 검색창 Esc 확인을 취소하면 의견이 유지된다', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    renderHub();
    const rejectTextarea = await screen.findByLabelText('결재 의견 (반려·보완 요청 시 필수)');
    fireEvent.change(rejectTextarea, { target: { value: '검토 중인 반려 의견' } });

    const keywordInput = screen.getByRole('textbox', { name: '제목·번호' });
    fireEvent.keyDown(keywordInput, { key: 'Escape' });

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(rejectTextarea).toHaveValue('검토 중인 반려 의견');
  });

  it('역순 기간은 서버 파라미터로 보내지 않고 0건 복구 막대에 기간 해제도 표시하지 않는다', async () => {
    mocks.getPending.mockResolvedValue({ list: [], total: 0 });
    renderHub();
    expect(await screen.findByText('대기 중인 결재가 없습니다.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('요청일 시작일'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('요청일 종료일'), { target: { value: '2026-12-10' } });

    expect(await screen.findByText(/시작일이 종료일보다 늦습니다\./)).toBeInTheDocument();
    expect(mocks.getPending.mock.calls.some(([params]) => params.fromYmd !== undefined || params.toYmd !== undefined)).toBe(false);
    expect(screen.queryByRole('button', { name: '기간 해제' })).not.toBeInTheDocument();
  });
});
