import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeptJobBoxManageDialog } from '../DeptJobBoxManageDialog';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 🗂 업무함 관리 다이얼로그 계약 (감사 D10-01).
 *
 * 판정은 "어느 식별자로 어떤 sink 를 부르는가" 다 — 등록은 이름·부서·정렬을 그대로 보내고(빈 정렬은 보내지
 * 않는다), 수정은 행의 deptTaskBoxSn 을 경로로 보내며, 삭제는 확인 후 한 번만 부르고 pending 동안
 * disabled·aria-busy 이고 실패(서버 409 '산하 업무 존재' 포함)는 토스트로 드러난다.
 */
const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  getDeptJobBoxes: vi.fn(),
  createDeptJobBox: vi.fn(),
  updateDeptJobBox: vi.fn(),
  deleteDeptJobBox: vi.fn(),
  getDeptTree: vi.fn(),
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
// Radix Select 는 jsdom 에서 pointer 이벤트로 열리지 않는다 — 네이티브 select 로 대체해 값 전달만 검사한다.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children, disabled }: { value?: string; onValueChange: (value: string) => void; children: ReactNode; disabled?: boolean }) => (
    <select data-testid="mock-select" disabled={disabled} value={value ?? ''} onChange={(event) => onValueChange(event.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    getDeptJobBoxes: mocks.getDeptJobBoxes,
    createDeptJobBox: mocks.createDeptJobBox,
    updateDeptJobBox: mocks.updateDeptJobBox,
    deleteDeptJobBox: mocks.deleteDeptJobBox,
  },
}));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({
  deptAdminService: { getDeptTree: mocks.getDeptTree },
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const boxes = [
  { deptTaskBoxSn: 1, deptTaskBoxNm: '기획', deptId: 'D1', deptNm: '기획부', sortOrdr: 1, version: 3 },
  { deptTaskBoxSn: 2, deptTaskBoxNm: '인사', deptId: undefined, sortOrdr: undefined, version: 5 },
];

function renderDialog(onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <DeptJobBoxManageDialog isOpen onClose={onClose} />
    </QueryClientProvider>,
  );
  return { ...result, client };
}

describe('DeptJobBoxManageDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['DEPT_BOX_READ', 'DEPT_BOX_CREATE', 'DEPT_BOX_UPDATE', 'DEPT_BOX_DELETE', 'DEPT_READ'];
    mocks.getDeptJobBoxes.mockResolvedValue({ list: boxes, total: 2, page: 0, size: 10, totalPage: 1 });
    mocks.getDeptTree.mockResolvedValue([{ ognzId: 'D1', ognzNm: '기획부' }, { ognzId: 'D2', ognzNm: '인사부' }]);
    mocks.createDeptJobBox.mockResolvedValue(3);
    mocks.updateDeptJobBox.mockResolvedValue(undefined);
    mocks.deleteDeptJobBox.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('등록된 업무함을 부서·순서와 함께 나열한다', async () => {
    renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    expect(within(list).getByText('기획')).toBeInTheDocument();
    expect(within(list).getByText('기획부 · 순서 1')).toBeInTheDocument();
    expect(within(list).getByText('부서 미지정')).toBeInTheDocument();
    expect(mocks.getDeptJobBoxes).toHaveBeenCalledWith(
      { page: 1, size: 10 },
      expect.objectContaining({ signal: expect.any(AbortSignal), suppressErrorToast: true }),
    );
  });

  it('조회 권한만 있으면 등록·수정·삭제를 표시하지 않는다', async () => {
    mocks.permissions = ['DEPT_BOX_READ'];
    renderDialog();
    await screen.findByRole('list', { name: '업무함 목록' });
    expect(screen.queryByRole('button', { name: '업무함 등록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '기획 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '기획 삭제' })).not.toBeInTheDocument();
    expect(mocks.createDeptJobBox).not.toHaveBeenCalled();
    expect(mocks.updateDeptJobBox).not.toHaveBeenCalled();
    expect(mocks.deleteDeptJobBox).not.toHaveBeenCalled();
  });

  it('조회 권한만 있고 목록이 비었을 때는 등록을 유도하지 않고 빈 상태 안내를 보인다', async () => {
    mocks.permissions = ['DEPT_BOX_READ'];
    mocks.getDeptJobBoxes.mockResolvedValueOnce({ list: [], total: 0, page: 0, size: 10, totalPage: 0 });
    renderDialog();
    expect(await screen.findByText('조회 가능한 업무함이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/아래에서 첫 업무함을 등록하세요/)).not.toBeInTheDocument();
  });

  it('등록은 이름·부서를 보내고 빈 정렬 순서는 보내지 않는다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '업무함 목록' });
    await user.type(screen.getByRole('textbox', { name: /업무함 이름/ }), '대외협력');
    await waitFor(() => expect(screen.getByRole('option', { name: '인사부' })).toBeInTheDocument());
    await user.selectOptions(screen.getByTestId('mock-select'), 'D2');
    await user.click(screen.getByRole('button', { name: '업무함 등록' }));

    await waitFor(() => expect(mocks.createDeptJobBox).toHaveBeenCalledTimes(1));
    expect(mocks.createDeptJobBox).toHaveBeenCalledWith({ deptTaskBoxNm: '대외협력', deptId: 'D2' });
    expect(mocks.toast).toHaveBeenCalledWith('업무함을 등록했습니다.', 'success');
    await waitFor(() => expect(screen.getByRole('textbox', { name: /업무함 이름/ })).toHaveValue(''));
  });

  it('빈 이름은 서버를 부르지 않고 인라인 오류를 낸다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '업무함 목록' });
    await user.click(screen.getByRole('button', { name: '업무함 등록' }));
    expect(await screen.findAllByText('업무함 이름을 입력하세요.')).not.toHaveLength(0);
    expect(mocks.createDeptJobBox).not.toHaveBeenCalled();
  });

  it('수정은 행의 값을 폼에 싣고 deptTaskBoxSn 경로로 PUT 한다', async () => {
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    await user.click(within(list).getByRole('button', { name: '기획 수정' }));
    const nameInput = screen.getByRole('textbox', { name: /업무함 이름/ });
    expect(nameInput).toHaveValue('기획');
    expect(screen.getByRole('form', { name: '업무함 수정' })).toBeInTheDocument();
    await user.clear(nameInput);
    await user.type(nameInput, '기획조정');
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateDeptJobBox).toHaveBeenCalledTimes(1));
    // 편집을 시작할 때 읽은 버전을 보낸다(V2_168) — 그 사이 다른 사람이 저장했으면 서버가 409 로 막는다.
    expect(mocks.updateDeptJobBox).toHaveBeenCalledWith(1, { deptTaskBoxNm: '기획조정', deptId: 'D1', sortOrdr: 1, version: 3 });
    expect(mocks.createDeptJobBox).not.toHaveBeenCalled();
  });

  it('수정이 409 면 덮어쓰지 않았다고 알리고 편집을 끝낸 뒤 목록을 다시 읽는다 — 옛 입력을 새 버전으로 다시 보내지 않는다', async () => {
    const user = userEvent.setup();
    mocks.updateDeptJobBox.mockRejectedValueOnce({ response: { status: 409, data: { success: false, code: 'C013' } } });
    renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    await user.click(within(list).getByRole('button', { name: '기획 수정' }));
    const loadsBefore = mocks.getDeptJobBoxes.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('저장하지 않았습니다'), 'error'));
    expect(screen.getByRole('form', { name: '업무함 등록' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.getDeptJobBoxes.mock.calls.length).toBeGreaterThan(loadsBefore));
    expect(mocks.updateDeptJobBox).toHaveBeenCalledTimes(1);
  });

  it('부서 초기 조회 중에는 선택과 저장을 막고 조회 완료 뒤 작성한 이름을 유지한다', async () => {
    let resolveDepartments!: (departments: Array<{ ognzId: string; ognzNm: string }>) => void;
    mocks.getDeptTree.mockReturnValueOnce(new Promise((resolve) => { resolveDepartments = resolve; }));
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '업무함 목록' });
    const nameInput = screen.getByRole('textbox', { name: /업무함 이름/ });
    await user.type(nameInput, '대외협력');
    expect(screen.getByRole('status')).toHaveTextContent('담당 부서를 불러오는 중입니다.');
    expect(screen.getByTestId('mock-select')).toBeDisabled();
    expect(screen.getByRole('button', { name: '업무함 등록' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '업무함 등록' }));
    await act(async () => {});
    expect(mocks.createDeptJobBox).not.toHaveBeenCalled();

    await act(async () => resolveDepartments([{ ognzId: 'D2', ognzNm: '인사부' }]));
    await waitFor(() => expect(screen.getByTestId('mock-select')).toBeEnabled());
    expect(nameInput).toHaveValue('대외협력');
    expect(screen.getByRole('button', { name: '업무함 등록' })).toBeEnabled();
  });

  it('부서 조회 실패를 표시하고 해당 조회만 재시도하며 이름과 순서를 보존한다', async () => {
    mocks.getDeptTree.mockRejectedValueOnce(new Error('부서 조회 실패'));
    const user = userEvent.setup();
    renderDialog();
    expect(await screen.findByRole('alert', { name: '담당 부서 조회 오류' })).toHaveTextContent('담당 부서를 불러오지 못했습니다.');
    const nameInput = screen.getByRole('textbox', { name: /업무함 이름/ });
    const orderInput = screen.getByRole('textbox', { name: '정렬 순서' });
    await user.type(nameInput, '지원');
    await user.type(orderInput, '3');
    expect(screen.getByTestId('mock-select')).toBeDisabled();
    expect(screen.getByRole('button', { name: '업무함 등록' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '업무함 등록' }));
    await act(async () => {});
    expect(mocks.createDeptJobBox).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '부서 다시 조회' }));
    await waitFor(() => expect(screen.getByTestId('mock-select')).toBeEnabled());
    expect(mocks.getDeptTree).toHaveBeenCalledTimes(2);
    expect(mocks.getDeptJobBoxes).toHaveBeenCalledTimes(1);
    expect(nameInput).toHaveValue('지원');
    expect(orderInput).toHaveValue('3');
    await user.selectOptions(screen.getByTestId('mock-select'), 'D2');
    await user.click(screen.getByRole('button', { name: '업무함 등록' }));
    await waitFor(() => expect(mocks.createDeptJobBox).toHaveBeenCalledWith({ deptTaskBoxNm: '지원', deptId: 'D2', sortOrdr: 3 }));
  });

  it('기존 부서 데이터가 남아 있는 재조회 실패도 저장을 막고 수정 중 선택을 재시도 뒤 보존한다', async () => {
    const user = userEvent.setup();
    const { client } = renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    await user.click(within(list).getByRole('button', { name: '기획 수정' }));
    await waitFor(() => expect(screen.getByRole('option', { name: '인사부' })).toBeInTheDocument());
    await user.selectOptions(screen.getByTestId('mock-select'), 'D2');
    const nameInput = screen.getByRole('textbox', { name: /업무함 이름/ });
    await user.clear(nameInput);
    await user.type(nameInput, '기획조정');
    mocks.getDeptTree.mockRejectedValueOnce(new Error('새로고침 실패'));
    await act(async () => { await client.invalidateQueries({ queryKey: ['dept-tree', 'box-manage'] }); });
    expect(await screen.findByRole('alert', { name: '담당 부서 조회 오류' })).toHaveTextContent('담당 부서를 불러오지 못했습니다.');
    expect(screen.getByRole('option', { name: '인사부' })).toBeInTheDocument();
    expect(screen.getByTestId('mock-select')).toHaveValue('D2');
    expect(screen.getByTestId('mock-select')).toBeDisabled();
    expect(screen.getByRole('button', { name: '수정 저장' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: '업무함 수정' }));
    await act(async () => {});
    expect(mocks.updateDeptJobBox).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '부서 다시 조회' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '수정 저장' })).toBeEnabled());
    expect(nameInput).toHaveValue('기획조정');
    expect(screen.getByTestId('mock-select')).toHaveValue('D2');
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateDeptJobBox).toHaveBeenCalledWith(1, { deptTaskBoxNm: '기획조정', deptId: 'D2', sortOrdr: 1, version: 3 }));
  });

  it('부서 조회 권한이 없으면 API를 부르지 않고 신규 미지정 안내와 수정의 기존 부서를 보존한다', async () => {
    mocks.permissions = ['DEPT_BOX_READ', 'DEPT_BOX_CREATE', 'DEPT_BOX_UPDATE'];
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    expect(screen.getByRole('status')).toHaveTextContent('새 업무함은 부서 미지정으로 등록됩니다.');
    expect(screen.getByTestId('mock-select')).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: /업무함 이름/ }), '공동');
    await user.click(screen.getByRole('button', { name: '업무함 등록' }));
    await waitFor(() => expect(mocks.createDeptJobBox).toHaveBeenCalledWith({ deptTaskBoxNm: '공동', deptId: undefined }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: /업무함 이름/ })).toHaveValue(''));

    await user.click(within(list).getByRole('button', { name: '기획 수정' }));
    expect(screen.getByRole('status')).toHaveTextContent('기존 담당 부서는 유지되며 이름과 정렬 순서만 수정할 수 있습니다.');
    expect(screen.getByTestId('mock-select')).toHaveValue('D1');
    expect(screen.getByRole('option', { name: '기획부' })).toBeInTheDocument();
    const nameInput = screen.getByRole('textbox', { name: /업무함 이름/ });
    await user.clear(nameInput);
    await user.type(nameInput, '기획조정');
    // 이벤트를 강제로 보내도 조회 권한 없는 수정에서 기존 소속을 제거할 수 없다.
    fireEvent.change(screen.getByTestId('mock-select'), { target: { value: '__none__' } });
    await user.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateDeptJobBox).toHaveBeenCalledWith(1, { deptTaskBoxNm: '기획조정', deptId: 'D1', sortOrdr: 1, version: 3 }));
    expect(mocks.getDeptTree).not.toHaveBeenCalled();
  });

  it('삭제는 확인 뒤 한 번만 부르고 pending 동안 disabled·aria-busy 이며, 실패(산하 업무 409)는 토스트로 드러내고 행을 남긴다', async () => {
    let rejectDelete: (reason?: unknown) => void = () => undefined;
    mocks.deleteDeptJobBox.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectDelete = reject; }));
    const { client } = renderDialog();
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    const deleteButton = within(list).getByRole('button', { name: '기획 삭제' });
    fireEvent.dblClick(deleteButton);
    fireEvent.click(deleteButton);

    await waitFor(() => expect(mocks.deleteDeptJobBox).toHaveBeenCalledTimes(1));
    expect(mocks.deleteDeptJobBox).toHaveBeenCalledWith(1, 3);
    expect(deleteButton).toBeDisabled();
    expect(deleteButton).toHaveAttribute('aria-busy', 'true');
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: '업무함 삭제', variant: 'destructive' }));

    await act(async () => rejectDelete({ response: { status: 409, data: { message: '업무가 남아 있어 삭제할 수 없습니다.' } } }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dept-job-boxes'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['work-jobs'] });
    expect(within(list).getByText('기획')).toBeInTheDocument();
    await waitFor(() => expect(within(list).getByRole('button', { name: '기획 삭제' })).not.toBeDisabled());
    expect(within(list).getByRole('button', { name: '기획 삭제' })).toHaveAttribute('aria-busy', 'false');
  });

  it('삭제 성공은 토스트를 내고 목록을 다시 읽는다', async () => {
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    await user.click(within(list).getByRole('button', { name: '인사 삭제' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('업무함을 삭제했습니다.', 'success'));
    expect(mocks.deleteDeptJobBox).toHaveBeenCalledWith(2, 5);
    await waitFor(() => expect(mocks.getDeptJobBoxes).toHaveBeenCalledTimes(2));
  });

  it('확인을 거절하면 아무것도 부르지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    const user = userEvent.setup();
    renderDialog();
    const list = await screen.findByRole('list', { name: '업무함 목록' });
    await user.click(within(list).getByRole('button', { name: '인사 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.deleteDeptJobBox).not.toHaveBeenCalled();
  });

  it('2페이지의 마지막 업무함을 삭제하면 1페이지로 되돌려 다시 조회한다', async () => {
    const page1Boxes = Array.from({ length: 10 }, (_, idx) => ({
      deptTaskBoxSn: idx + 1,
      deptTaskBoxNm: `업무함${idx + 1}`,
      deptId: 'D1',
      deptNm: '기획부',
      sortOrdr: idx + 1,
      version: idx + 1,
    }));
    const page2Boxes = [
      { deptTaskBoxSn: 11, deptTaskBoxNm: '마지막함', deptId: 'D1', deptNm: '기획부', sortOrdr: 11, version: 9 },
    ];
    mocks.getDeptJobBoxes.mockImplementation(({ page }: { page?: number }) => Promise.resolve(
      page === 2
        ? { list: page2Boxes, total: 11, page: 2, size: 10, totalPage: 2 }
        : { list: page1Boxes, total: 11, page: 1, size: 10, totalPage: 2 },
    ));

    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '업무함 목록' });

    await user.click(screen.getByRole('button', { name: '2' }));
    const page2List = await screen.findByRole('list', { name: '업무함 목록' });
    expect(within(page2List).getByText('마지막함')).toBeInTheDocument();

    await user.click(within(page2List).getByRole('button', { name: '마지막함 삭제' }));
    await waitFor(() => expect(mocks.deleteDeptJobBox).toHaveBeenCalledWith(11, 9));
    await waitFor(() => expect(mocks.getDeptJobBoxes).toHaveBeenLastCalledWith(
      { page: 1, size: 10 },
      expect.objectContaining({ signal: expect.any(AbortSignal), suppressErrorToast: true }),
    ));
  });

  it('앱 QueryClient에서 대화상자를 닫았다가 다시 열면 이전 부서 목록과 건수를 숨기고 서버에서 다시 확인한다', async () => {
    mocks.permissions = ['DEPT_BOX_READ'];
    const appClient = createAppQueryClient();
    appClient.setDefaultOptions({
      queries: { ...appClient.getDefaultOptions().queries, retryDelay: 0 },
    });

    mocks.getDeptJobBoxes.mockResolvedValueOnce({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '기획부 함', deptId: 'D1', deptNm: '기획부', sortOrdr: 1 }],
      total: 1,
      page: 1,
      size: 10,
      totalPage: 1,
    });

    const view = render(
      <QueryClientProvider client={appClient}>
        <DeptJobBoxManageDialog isOpen onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    const list1 = await screen.findByRole('list', { name: '업무함 목록' });
    expect(within(list1).getByText('기획부 함')).toBeInTheDocument();

    view.rerender(
      <QueryClientProvider client={appClient}>
        <DeptJobBoxManageDialog isOpen={false} onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    let resolveNext!: (value: { list: Array<{ deptTaskBoxSn: number; deptTaskBoxNm: string; deptId: string; deptNm: string; sortOrdr: number }>; total: number; page: number; size: number; totalPage: number }) => void;
    let signal2: AbortSignal | undefined;
    mocks.getDeptJobBoxes.mockImplementationOnce((_params, config?: { signal?: AbortSignal }) => {
      signal2 = config?.signal;
      return new Promise((resolve) => { resolveNext = resolve; });
    });

    view.rerender(
      <QueryClientProvider client={appClient}>
        <DeptJobBoxManageDialog isOpen onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mocks.getDeptJobBoxes).toHaveBeenCalledTimes(2));
    expect(signal2?.aborted).toBe(false);
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    expect(screen.queryByText('기획부 함')).not.toBeInTheDocument();
    expect(screen.queryByText(/등록된 업무함.*1개/)).not.toBeInTheDocument();

    resolveNext({
      list: [{ deptTaskBoxSn: 2, deptTaskBoxNm: '재무부 함', deptId: 'D2', deptNm: '재무부', sortOrdr: 1 }],
      total: 1,
      page: 1,
      size: 10,
      totalPage: 1,
    });

    const list2 = await screen.findByRole('list', { name: '업무함 목록' });
    expect(within(list2).getByText('재무부 함')).toBeInTheDocument();
    expect(screen.queryByText('기획부 함')).not.toBeInTheDocument();
  });

  it('현재 페이지가 비어 있고 total이 더 작은 마지막 페이지를 가리키면 유효한 마지막 페이지로 보정한다', async () => {
    mocks.permissions = ['DEPT_BOX_READ'];
    const page1Boxes = [{ deptTaskBoxSn: 1, deptTaskBoxNm: '남은 함', deptId: 'D1', deptNm: '기획부', sortOrdr: 1 }];
    const page2Boxes = [{ deptTaskBoxSn: 11, deptTaskBoxNm: '사라질 함', deptId: 'D1', deptNm: '기획부', sortOrdr: 2 }];
    mocks.getDeptJobBoxes
      .mockResolvedValueOnce({ list: page2Boxes, total: 11, page: 1, size: 10, totalPage: 2 })
      .mockResolvedValueOnce({ list: [], total: 5, page: 2, size: 10, totalPage: 1 })
      .mockResolvedValueOnce({ list: page1Boxes, total: 5, page: 1, size: 10, totalPage: 1 });

    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole('list', { name: '업무함 목록' });

    await user.click(screen.getByRole('button', { name: '2' }));

    const list = await screen.findByRole('list', { name: '업무함 목록' });
    expect(within(list).getByText('남은 함')).toBeInTheDocument();
    expect(mocks.getDeptJobBoxes).toHaveBeenLastCalledWith(
      { page: 1, size: 10 },
      expect.objectContaining({ signal: expect.any(AbortSignal), suppressErrorToast: true }),
    );
  });
});
