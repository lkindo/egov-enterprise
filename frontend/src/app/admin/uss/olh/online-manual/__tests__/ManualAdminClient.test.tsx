import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  createManual: vi.fn(),
  deleteManual: vi.fn(),
  manuals: [] as Array<Record<string, unknown>>,
  /** 마지막 렌더에서 목록 조회에 넘긴 옵션 — 조회 키와 선채움(initialData) 판정을 본다. */
  listQueryOptions: undefined as { queryKey: unknown[]; initialData?: unknown } | undefined,
  pagination: undefined as { onPageSizeChange: (size: number) => void } | undefined,
  searchParams: new URLSearchParams(),
  refetch: vi.fn(),
  invalidateQueries: vi.fn(),
  replace: vi.fn(),
  toast: vi.fn(),
  updateManual: vi.fn(),
  queryState: {
    isPending: false,
    isSuccess: true,
    isPlaceholderData: false,
    isError: false,
    error: null,
  } as {
    isPending: boolean;
    isSuccess: boolean;
    isPlaceholderData: boolean;
    isError: boolean;
    error: Error | null;
    total?: number;
  },
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 쓰기 권한을 모두 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const READ_ONLY_PERMISSIONS = ['HELP_READ'];
const FULL_PERMISSIONS = [...READ_ONLY_PERMISSIONS, 'HELP_CREATE', 'HELP_UPDATE', 'HELP_DELETE'];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  auth.permissions = FULL_PERMISSIONS;
  mocks.queryState = { isPending: false, isSuccess: true, isPlaceholderData: false, isError: false, error: null, total: undefined };
});

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/uss/olh/online-manual',
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: (options: { queryKey: unknown[]; initialData?: unknown }) => {
    mocks.listQueryOptions = options;
    return {
      data: { list: mocks.manuals, total: mocks.queryState.total ?? mocks.manuals.length, totalPage: 1 },
      isLoading: false,
      isPending: mocks.queryState.isPending,
      isSuccess: mocks.queryState.isSuccess,
      isPlaceholderData: mocks.queryState.isPlaceholderData,
      isError: mocks.queryState.isError,
      error: mocks.queryState.error,
      refetch: mocks.refetch,
      isFetching: false,
    };
  },
}));

vi.mock('@/services/foundation/user/ManualAdminService', () => ({
  manualAdminService: {
    getManualList: vi.fn(),
    createManual: mocks.createManual,
    updateManual: mocks.updateManual,
    deleteManual: mocks.deleteManual,
  },
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/patterns/empty-result-message', () => ({ emptyResultMessage: (_value: string, fallback: string) => fallback }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, filter, activeFilters = [], children }: React.PropsWithChildren<{
    actions?: React.ReactNode;
    filter?: React.ReactNode;
    activeFilters?: Array<{ id: string; label: string; onClear: () => void }>;
  }>) => (
    <main>
      {activeFilters.length > 0 && (
        <div data-testid="work-list-active-filters">
          {activeFilters.map((chip) => (
            <button key={chip.id} type="button" onClick={chip.onClear}>{chip.label}</button>
          ))}
        </div>
      )}
      {actions}{filter}{children}
    </main>
  ),
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, pagination }: { columns: Array<{ accessor: (item: Record<string, unknown>, index: number) => React.ReactNode }>; data: Array<Record<string, unknown>>; pagination?: { onPageSizeChange: (size: number) => void } }) => {
    mocks.pagination = pagination;
    return (
      <div>{data.map((item, index) => <div key={String(item.onlnMnlSn)}>{columns.map((column, columnIndex) => <React.Fragment key={columnIndex}>{column.accessor(item, index)}</React.Fragment>)}</div>)}</div>
    );
  },
}));

import ManualAdminClient from '../ManualAdminClient';

function renderClient() {
  return render(<ManualAdminClient initialManuals={null} />);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

async function getManualFields(scope: ReturnType<typeof within>) {
  const submit = scope.getByRole('button', { name: /등록 완료|수정 완료/ });
  return {
    name: scope.getByRole('textbox', { name: /매뉴얼 명칭/ }),
    path: scope.getByRole('textbox', { name: '리소스 경로' }),
    description: scope.getByRole('textbox', { name: '상세 설명' }),
    cancel: scope.getByRole('button', { name: '취소' }),
    submit,
    form: submit.closest('form')!,
  };
}

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  renderClient();
  await user.click(screen.getByRole('button', { name: /새 매뉴얼 등록/ }));
  return getManualFields(within(await screen.findByRole('dialog')));
}

describe('ManualAdminClient form validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.manuals = [];
    mocks.confirm.mockResolvedValue(true);
    mocks.createManual.mockResolvedValue(1);
    mocks.deleteManual.mockResolvedValue(undefined);
    mocks.updateManual.mockResolvedValue(undefined);
  });

  it('공백 매뉴얼 명칭을 write sink로 보내지 않고 summary와 첫 오류 이동을 제공한다', async () => {
    const user = userEvent.setup();
    const fields = await openCreate(user);
    await user.type(fields.name, '   ');

    fireEvent.submit(fields.form);

    expect(mocks.createManual).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/매뉴얼 명칭.*입력/)).not.toHaveLength(0);
    expect(document.querySelector('[data-form-error-summary="true"]')).toBeInTheDocument();
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('매뉴얼 명칭 max+1을 차단하고 해당 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    const fields = await openCreate(user);
    fireEvent.change(fields.name, { target: { value: '가'.repeat(101) } });

    fireEvent.submit(fields.form);

    expect(mocks.createManual).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/100/)).not.toHaveLength(0);
    expect(document.querySelector('[data-form-error-summary="true"]')).toBeInTheDocument();
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('리소스 경로 max+1을 차단한다', async () => {
    const user = userEvent.setup();
    const fields = await openCreate(user);
    await user.type(fields.name, '운영 매뉴얼');
    fireEvent.change(fields.path, { target: { value: 'a'.repeat(1001) } });

    fireEvent.submit(fields.form);

    expect(mocks.createManual).not.toHaveBeenCalled();
    expect(await screen.findAllByText(/1000/)).not.toHaveLength(0);
    await waitFor(() => expect(fields.path).toHaveFocus());
  });

  it('수정 서버 필드 오류를 매뉴얼 명칭에 연결하고 입력값을 보존한다', async () => {
    mocks.manuals = [{
      onlnMnlSn: 7,
      onlnMnlNm: '기존 매뉴얼',
      onlnMnlDfn: '/manual/existing',
      onlnMnlExpln: '기존 설명',
      onlnMnlSeCd: 'GNR',
    }];
    mocks.updateManual.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'onlnMnlNm', message: '이미 사용 중인 매뉴얼 명칭입니다.' }] } },
    });
    const user = userEvent.setup();
    renderClient();
    await user.click(await screen.findByRole('button', { name: '기존 매뉴얼 수정' }));
    const fields = await getManualFields(within(await screen.findByRole('dialog')));

    fireEvent.submit(fields.form);

    expect(await screen.findAllByText('이미 사용 중인 매뉴얼 명칭입니다.')).not.toHaveLength(0);
    expect(fields.name).toHaveValue('기존 매뉴얼');
    expect(fields.path).toHaveValue('/manual/existing');
    await waitFor(() => expect(fields.name).toHaveFocus());
  });

  it('다른 관리자가 먼저 고쳐 거절되면(409) 목록을 다시 읽고 입력은 창에 둔다', async () => {
    mocks.manuals = [{
      onlnMnlSn: 7,
      onlnMnlNm: '기존 매뉴얼',
      onlnMnlDfn: '/manual/existing',
      onlnMnlExpln: '기존 설명',
      onlnMnlSeCd: 'GNR',
      version: 2,
    }];
    mocks.updateManual.mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: '다른 사용자가 먼저 수정했습니다.' } } });
    const user = userEvent.setup();
    renderClient();
    await user.click(await screen.findByRole('button', { name: '기존 매뉴얼 수정' }));
    const fields = await getManualFields(within(await screen.findByRole('dialog')));
    await user.clear(fields.name);
    await user.type(fields.name, '고친 매뉴얼');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    // 목록을 다시 읽는다 — 창을 닫고 다시 열면 지금 버전으로 고칠 수 있다.
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    // 창이 열린 채 입력이 남는다. 저장 전에 잡아 둔 입력은 창이 닫혀도 값을 쥐고 있으므로 화면에서 다시 찾아 본다.
    const shown = await getManualFields(within(screen.getByRole('dialog')));
    expect(shown.name).toHaveValue('고친 매뉴얼');
  });

  it('일반 서버 오류는 실제 메시지를 안내하고 입력값을 보존한다', async () => {
    mocks.createManual.mockRejectedValueOnce(new Error('매뉴얼 서버에 연결할 수 없습니다.'));
    const user = userEvent.setup();
    const fields = await openCreate(user);
    await user.type(fields.name, '보존할 매뉴얼');
    await user.type(fields.description, '보존할 설명');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('매뉴얼 서버에 연결할 수 없습니다.', 'error'));
    expect(fields.name).toHaveValue('보존할 매뉴얼');
    expect(fields.description).toHaveValue('보존할 설명');
    // 동시 수정 거절(409)이 아니면 목록을 다시 읽지 않는다.
    expect(mocks.refetch).not.toHaveBeenCalled();
  });

  it('저장 pending 중 동기 재제출해도 write sink를 한 번만 호출한다', async () => {
    let resolveCreate!: (value: number) => void;
    mocks.createManual.mockReturnValueOnce(new Promise<number>((resolve) => { resolveCreate = resolve; }));
    const user = userEvent.setup();
    const fields = await openCreate(user);
    await user.type(fields.name, '중복 방지 매뉴얼');

    act(() => {
      fireEvent.submit(fields.form);
      fireEvent.submit(fields.form);
    });

    await waitFor(() => expect(mocks.createManual).toHaveBeenCalledTimes(1));
    expect(fields.submit).toBeDisabled();
    resolveCreate(1);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('새 매뉴얼을 등록했습니다.', 'success'));
  });

  it('수정 저장 pending 동안 delete를 막고 취소와 입력 상태를 보존한다', async () => {
    mocks.manuals = [{
      onlnMnlSn: 7,
      onlnMnlNm: '교차 잠금 매뉴얼',
      onlnMnlDfn: '/manual/cross-lock',
      onlnMnlExpln: '기존 설명',
      onlnMnlSeCd: 'GNR',
      version: 2,
    }];
    const pending = deferred<void>();
    mocks.updateManual.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup();
    renderClient();
    const editButton = await screen.findByRole('button', { name: '교차 잠금 매뉴얼 수정' });
    const deleteButton = screen.getByRole('button', { name: '교차 잠금 매뉴얼 삭제' });
    const createButton = screen.getByRole('button', { name: /새 매뉴얼 등록/ });
    await user.click(editButton);
    const fields = await getManualFields(within(await screen.findByRole('dialog')));
    await user.clear(fields.name);
    await user.type(fields.name, '수정 중 보존 매뉴얼');

    fireEvent.submit(fields.form);

    await waitFor(() => expect(mocks.updateManual).toHaveBeenCalledTimes(1));
    expect(mocks.updateManual).toHaveBeenCalledWith(7, expect.objectContaining({ onlnMnlSn: 7, version: 2 }));
    expect(fields.submit).toBeDisabled();
    expect(fields.submit).toHaveAttribute('aria-busy', 'true');
    expect(fields.cancel).toBeDisabled();
    expect(editButton).toBeDisabled();
    expect(deleteButton).toBeDisabled();
    expect(createButton).toBeDisabled();
    act(() => {
      deleteButton.click();
      fields.cancel.click();
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.deleteManual).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await act(async () => pending.reject(new Error('매뉴얼 수정 교차 오류')));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('매뉴얼 수정 교차 오류', 'error'));
    expect(fields.name).toHaveValue('수정 중 보존 매뉴얼');
    expect(fields.cancel).toBeEnabled();
    expect(deleteButton).toBeEnabled();
    expect(createButton).toBeEnabled();
  });

  it('삭제 pending 동안 edit/update를 막고 모달 입력과 취소 상태를 보존한다', async () => {
    mocks.manuals = [{
      onlnMnlSn: 7,
      onlnMnlNm: '삭제 교차 매뉴얼',
      onlnMnlDfn: '/manual/delete-cross',
      onlnMnlExpln: '삭제 중 보존 설명',
      onlnMnlSeCd: 'GNR',
      version: 3,
    }];
    const pending = deferred<void>();
    mocks.deleteManual.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup();
    renderClient();
    const editButton = await screen.findByRole('button', { name: '삭제 교차 매뉴얼 수정' });
    const deleteButton = screen.getByRole('button', { name: '삭제 교차 매뉴얼 삭제' });
    const createButton = screen.getByRole('button', { name: /새 매뉴얼 등록/ });
    await user.click(editButton);
    const fields = await getManualFields(within(await screen.findByRole('dialog')));
    await user.clear(fields.description);
    await user.type(fields.description, '삭제 중에도 보존할 설명');

    act(() => {
      deleteButton.click();
      deleteButton.click();
    });

    await waitFor(() => expect(mocks.deleteManual).toHaveBeenCalledTimes(1));
    const pendingDelete = screen.getByRole('button', { name: '삭제 교차 매뉴얼 삭제 중…' });
    expect(pendingDelete).toBeDisabled();
    expect(pendingDelete).toHaveAttribute('aria-busy', 'true');
    expect(editButton).toBeDisabled();
    expect(createButton).toBeDisabled();
    expect(fields.submit).toBeDisabled();
    expect(fields.cancel).toBeDisabled();
    fireEvent.submit(fields.form);
    fields.cancel.click();
    await waitFor(() => expect(mocks.updateManual).not.toHaveBeenCalled());
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await act(async () => pending.reject(new Error('매뉴얼 삭제 교차 오류')));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('매뉴얼 삭제 교차 오류', 'error'));
    expect(fields.description).toHaveValue('삭제 중에도 보존할 설명');
    expect(fields.submit).toBeEnabled();
    expect(fields.cancel).toBeEnabled();
    expect(createButton).toBeEnabled();
  });

  it('삭제는 같은 tick 중복 실행을 막고 pending·실패를 안내한다', async () => {
    mocks.manuals = [{
      onlnMnlSn: 7,
      onlnMnlNm: '삭제 대상 매뉴얼',
      onlnMnlDfn: '/manual/delete',
      onlnMnlExpln: '삭제 대상',
      onlnMnlSeCd: 'GNR',
      version: 3,
    }];
    const pending = deferred<void>();
    mocks.deleteManual.mockReturnValueOnce(pending.promise);
    renderClient();
    const deleteButton = await screen.findByRole('button', { name: '삭제 대상 매뉴얼 삭제' });

    act(() => {
      deleteButton.click();
      deleteButton.click();
    });

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.deleteManual).toHaveBeenCalledWith(7, 3));
    const pendingButton = screen.getByRole('button', { name: '삭제 대상 매뉴얼 삭제 중…' });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute('aria-busy', 'true');
    await act(async () => pending.reject(new Error('매뉴얼 삭제 서버 오류')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('매뉴얼 삭제 서버 오류', 'error'));
  });
});

/*
 * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
 * 이 화면은 조회 권한(HELP_READ)만으로 들어올 수 있어, 종전에는 조회만 맡은 사람에게도 등록·수정·삭제가 모두 보였고
 * 누른 뒤에야 403 을 만났다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다.
 */
describe('ManualAdminClient 쓰기 권한 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.manuals = [{ onlnMnlSn: 7, onlnMnlNm: '결재 매뉴얼', onlnMnlDfn: '/manual/approval', onlnMnlExpln: '결재 절차', onlnMnlSeCd: 'GNR' }];
  });

  it('조회 권한만 있으면 매뉴얼 등록·수정·삭제 버튼을 보이지 않는다', () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderClient();

    // 목록은 그대로 읽힌다 — 가리는 것은 쓰기 동작뿐이다.
    expect(screen.getByText('결재 매뉴얼')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /새 매뉴얼 등록/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '결재 매뉴얼 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '결재 매뉴얼 삭제' })).not.toBeInTheDocument();
  });

  it('권한은 동작마다 따로 본다 — 등록 권한만 있으면 등록 버튼만 보인다', () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'HELP_CREATE'];
    renderClient();

    expect(screen.getByRole('button', { name: /새 매뉴얼 등록/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '결재 매뉴얼 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '결재 매뉴얼 삭제' })).not.toBeInTheDocument();
  });
});

/*
 * 서버 렌더(page.tsx)는 1쪽 10건만 가져온다. 그 10건을 다른 쪽당 건수의 조회 키에 초기값으로 넣으면,
 * 앱 QueryClient 가 받은 값을 60초 동안 신선하게 보므로 11번째 행부터 다시 조회하지 않는다.
 */
describe('ManualAdminClient 서버 렌더 선채움 재사용 범위', () => {
  const PREFILLED = { list: [], total: 42, page: 1, size: 10, totalPage: 5 };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.manuals = [];
    mocks.listQueryOptions = undefined;
    mocks.pagination = undefined;
    mocks.searchParams = new URLSearchParams();
  });

  it('쪽당 건수를 바꾸면 미리 채운 10건을 그 크기의 초기값으로 쓰지 않고 ?page=3 도 제거한다', () => {
    render(<ManualAdminClient initialManuals={PREFILLED} />);
    expect(mocks.listQueryOptions?.queryKey).toContain(10);
    expect(mocks.listQueryOptions?.initialData).toBe(PREFILLED);

    act(() => mocks.pagination?.onPageSizeChange(20));

    expect(mocks.listQueryOptions?.queryKey).toContain(20);
    expect(mocks.listQueryOptions?.initialData).toBeUndefined();
    expect(mocks.replace).toHaveBeenCalledWith('/admin/uss/olh/online-manual', { scroll: false });

    mocks.replace.mockClear();
    mocks.queryState.total = 60;
    mocks.searchParams = new URLSearchParams('page=3');
    const view = render(<ManualAdminClient initialManuals={null} />);
    expect(mocks.listQueryOptions?.queryKey).toContain(3);
    act(() => mocks.pagination?.onPageSizeChange(20));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/uss/olh/online-manual', { scroll: false });
    view.unmount();
  });

  it('매뉴얼 구분 코드 입력란이 노출되고 수정한 값이 제출에 실린다', async () => {
    const user = userEvent.setup();
    renderClient();
    await user.click(screen.getByRole('button', { name: /새 매뉴얼 등록/ }));
    const dialog = within(await screen.findByRole('dialog'));
    const codeInput = dialog.getByRole('textbox', { name: /매뉴얼 구분 코드/ });
    await user.clear(codeInput);
    await user.type(codeInput, 'FAQ');
    await user.type(dialog.getByRole('textbox', { name: /매뉴얼 명칭/ }), '자주 묻는 질문');
    await user.click(dialog.getByRole('button', { name: '등록 완료' }));

    await waitFor(() => expect(mocks.createManual).toHaveBeenCalledWith(expect.objectContaining({
      onlnMnlNm: '자주 묻는 질문',
      onlnMnlSeCd: 'FAQ',
    })));
  });

  it('초안 배너·칩·IME 보호 Esc 초기화·세션 복원을 제공하고 오류·자리표시 중 복구 막대를 숨긴다', () => {
    const view = renderClient();
    const input = screen.getByRole('textbox', { name: '매뉴얼 명' });
    fireEvent.change(input, { target: { value: '결재' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    expect(within(screen.getByTestId('work-list-active-filters')).getByText('매뉴얼 명: 결재')).toBeInTheDocument();
    expect(screen.getByTestId('empty-recovery-bar')).toBeInTheDocument();

    mocks.queryState = { isPending: false, isSuccess: true, isPlaceholderData: true, isError: false, error: null };
    view.rerender(<ManualAdminClient initialManuals={null} />);
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    mocks.queryState = { isPending: false, isSuccess: false, isPlaceholderData: false, isError: true, error: new Error('실패') };
    view.rerender(<ManualAdminClient initialManuals={null} />);
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    mocks.queryState = { isPending: false, isSuccess: true, isPlaceholderData: false, isError: false, error: null, total: undefined };
    view.unmount();
    renderClient();
    const restoredInput = screen.getByRole('textbox', { name: '매뉴얼 명' });
    expect(restoredInput).toHaveValue('결재');
    fireEvent.keyDown(restoredInput, { key: 'Escape', isComposing: true });
    expect(restoredInput).toHaveValue('결재');
    fireEvent.keyDown(restoredInput, { key: 'Escape' });
    expect(restoredInput).toHaveValue('');
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });

  it('URL ?page= 값이 바뀌면 다시 마운트하지 않아도 목록 조회 페이지가 동기화된다', () => {
    mocks.queryState.total = 60;
    mocks.searchParams = new URLSearchParams('page=1');
    const view = render(<ManualAdminClient initialManuals={null} />);
    expect(mocks.listQueryOptions?.queryKey).toContain(1);

    mocks.searchParams = new URLSearchParams('page=3');
    view.rerender(<ManualAdminClient initialManuals={null} />);
    expect(mocks.listQueryOptions?.queryKey).toContain(3);

    mocks.searchParams = new URLSearchParams();
    view.rerender(<ManualAdminClient initialManuals={null} />);
    expect(mocks.listQueryOptions?.queryKey).toContain(1);
    view.unmount();
  });
});
