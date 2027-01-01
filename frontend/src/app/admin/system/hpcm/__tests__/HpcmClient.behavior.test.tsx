import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import HpcmClient from '../HpcmClient';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  replace: vi.fn(),
  toast: vi.fn(),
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
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/system/hpcm',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/dynamic', () => ({
  default: () => function TestModal({ isOpen, title, children, footer }: {
    isOpen: boolean;
    title: string;
    children: ReactNode;
    footer?: ReactNode;
  }) {
    return isOpen ? <section aria-label={title}>{children}{footer}</section> : null;
  },
}));
vi.mock('@/services/foundation/system/HpcmAdminService', () => ({
  hpcmAdminService: {
    getHpcmList: (...args: unknown[]) => mocks.list(...args),
    createHpcm: (...args: unknown[]) => mocks.create(...args),
    updateHpcm: (...args: unknown[]) => mocks.update(...args),
    deleteHpcm: (...args: unknown[]) => mocks.remove(...args),
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ title, actions, filter, totalCount, activeFilters = [], children }: {
    title: string;
    actions?: ReactNode;
    filter?: ReactNode;
    totalCount?: number;
    activeFilters?: Array<{ id: string; label: string; onClear: () => void }>;
    children: ReactNode;
  }) => (
    <main>
      <h1>{title}</h1>
      <span data-testid="total-count">{totalCount === undefined ? '없음' : String(totalCount)}</span>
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
  StandardDataTable: ({ columns, data, error, pagination }: {
    columns: Array<{ header: string; accessor: (item: Record<string, unknown>) => ReactNode }>;
    data: Array<Record<string, unknown>>;
    error?: Error | null;
    pagination?: {
      currentPage: number;
      totalPages: number;
      onPageChange: (n: number) => void;
      onPageSizeChange?: (size: number) => void;
    };
  }) => (
    <div>
      {error ? <p role="alert">{error.message}</p> : null}
      <div data-testid="headers">{columns.map((c) => c.header).join('|')}</div>
      {data.map((item, row) => (
        <div key={row}>{columns.map((column, index) => (
          <span key={`${row}-${index}`}>{column.accessor(item)}</span>
        ))}</div>
      ))}
      {pagination ? (
        <nav data-testid="pager">
          <span data-testid="total-pages">{pagination.totalPages}</span>
          <button type="button" onClick={() => pagination.onPageChange(pagination.currentPage + 1)}>다음 페이지</button>
          <button type="button" onClick={() => pagination.onPageSizeChange?.(20)}>20건씩 보기</button>
        </nav>
      ) : null}
    </div>
  ),
}));

const ROW = { hlpSn: 7, hlpSeCd: 'BBS', hlpDfn: '게시판 삭제 가이드', hlpExpln: '물리 삭제 절차', version: 0 };

const PAGE = { list: [ROW], total: 42, page: 0, size: 10, totalPage: 5 };

/**
 * 폼 조회는 모달 안으로 좁힌다.
 *
 * 조회 조건 입력의 라벨도 '도움말 명칭' 이다(서버가 hlpDfn 만 검색하므로 그 범위를 그대로
 * 말한 것이다 — 카탈로그 G15). 화면 전체에서 이름으로 찾으면 두 컨트롤이 함께 잡힌다.
 */
const modal = (title: '도움말 콘텐츠 등록' | '도움말 콘텐츠 수정') =>
  within(screen.getByRole('region', { name: title }));

function fillValidForm() {
  const form = modal('도움말 콘텐츠 등록');
  fireEvent.change(form.getByRole('textbox', { name: /^분류 구분/ }), { target: { value: 'BBS' } });
  fireEvent.change(form.getByRole('textbox', { name: /^도움말 명칭/ }), { target: { value: '입력한 도움말' } });
  fireEvent.change(form.getByRole('textbox', { name: /^도움말 상세 설명/ }), { target: { value: '입력한 상세 설명' } });
}

const renderClient = (props: Partial<Parameters<typeof HpcmClient>[0]> = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <HpcmClient initialData={{ list: [], total: 0 }} {...props} />
    </QueryClientProvider>,
  );
  return { ...result, client };
};

describe('HpcmClient validation behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.create.mockResolvedValue(1);
    mocks.confirm.mockResolvedValue(true);
  });

  it('invalid 등록을 write하지 않고 summary와 첫 필드로 연결한다', async () => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: /콘텐츠 등록/ }));
    const first = screen.getByRole('textbox', { name: /^분류 구분/ });

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    expect(await screen.findByText('분류 구분을 입력해 주세요.')).toBeVisible();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(first).toHaveAttribute('aria-required', 'true');
    expect(first).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    await waitFor(() => expect(first).toHaveFocus());
  });

  it('structured server field 오류를 inline으로 표시하고 입력값과 모달을 보존한다', async () => {
    const message = '이미 등록된 도움말 명칭입니다.';
    mocks.create.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'hlpDfn', message }] } },
    });
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: /콘텐츠 등록/ }));
    fillValidForm();
    const target = modal('도움말 콘텐츠 등록').getByRole('textbox', { name: /^도움말 명칭/ });

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(target).toHaveValue('입력한 도움말');
    expect(target).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(target).toHaveFocus());
    expect(screen.getByRole('region', { name: '도움말 콘텐츠 등록' })).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.any(String), 'error');
  });
});

/**
 * 등록한 도움말을 고치고 지울 수 있다.
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 서버는 `PUT /help/hpcm/{hlpSn}`·`DELETE /help/hpcm/{hlpSn}` 를 갖췄고 프런트 서비스에도
 * `updateHpcm`·`deleteHpcm` 이 있었는데 **소비처가 0건**이었다. 목록에 '관리' 열 자체가 없어,
 * 도움말을 한 번 등록하면 오타 하나도 고칠 수 없고 지울 수도 없었다. 같은 컨트롤러를 쓰는
 * 형제 화면(온라인 매뉴얼)은 수정·삭제를 모두 갖추고 있어 비대칭이 분명했다.
 */
describe('도움말 콘텐츠 — 수정과 삭제', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue(PAGE);
    mocks.update.mockResolvedValue(undefined);
    mocks.remove.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('목록에 관리 열이 있다 — 종전에는 열 자체가 없었다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    // 부분 일치로 검사하면 '관리_무엇' 같은 이름으로 바뀌어도 통과한다 — 열 이름을 정확히 본다.
    const headers = (await screen.findByTestId('headers')).textContent?.split('|') ?? [];
    expect(headers).toContain('관리');
    expect(screen.getByRole('button', { name: '게시판 삭제 가이드 수정' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '게시판 삭제 가이드 삭제' })).toBeEnabled();
  });

  it('수정을 열면 기존 값이 채워지고 저장은 update 로 나간다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.click(await screen.findByRole('button', { name: '게시판 삭제 가이드 수정' }));

    expect(await screen.findByRole('region', { name: '도움말 콘텐츠 수정' })).toBeInTheDocument();
    const form = modal('도움말 콘텐츠 수정');
    expect(form.getByRole('textbox', { name: /^도움말 명칭/ })).toHaveValue('게시판 삭제 가이드');
    expect(form.getByRole('textbox', { name: /^도움말 상세 설명/ })).toHaveValue('물리 삭제 절차');

    fireEvent.change(form.getByRole('textbox', { name: /^도움말 명칭/ }), { target: { value: '고친 명칭' } });
    fireEvent.click(screen.getByRole('button', { name: /수정 저장/ }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update.mock.calls[0]![0]).toBe(7);
    expect(mocks.update.mock.calls[0]![1]).toMatchObject({ hlpSn: 7, hlpDfn: '고친 명칭', version: 0 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('다른 관리자가 먼저 고쳐 거절되면(409) 목록을 다시 읽고 입력은 창에 둔다', async () => {
    mocks.list.mockResolvedValue(PAGE);
    mocks.update.mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: '다른 사용자가 먼저 수정했습니다.' } } });
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.click(await screen.findByRole('button', { name: '게시판 삭제 가이드 수정' }));
    const form = modal('도움말 콘텐츠 수정');
    fireEvent.change(form.getByRole('textbox', { name: /^도움말 명칭/ }), { target: { value: '고친 명칭' } });
    const listReads = mocks.list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /수정 저장/ }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    // 목록을 다시 읽는다 — 창을 닫고 다시 열면 지금 버전으로 고칠 수 있다.
    await waitFor(() => expect(mocks.list.mock.calls.length).toBe(listReads + 1));
    expect(modal('도움말 콘텐츠 수정').getByRole('textbox', { name: /^도움말 명칭/ })).toHaveValue('고친 명칭');
  });

  it('삭제 확인은 대상 이름과 되돌릴 수 없다는 사실을 말한다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.click(await screen.findByRole('button', { name: '게시판 삭제 가이드 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    const message = String(mocks.confirm.mock.calls[0]![0].message);
    expect(message).toContain('게시판 삭제 가이드');
    expect(message).toContain('되돌릴 수 없습니다');
  });

  it('확인을 취소하면 삭제하지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.click(await screen.findByRole('button', { name: '게시판 삭제 가이드 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  /**
   * 삭제 액션의 세 성질을 **한 테스트에서** 함께 증명한다.
   * 나눠 놓으면 각각은 통과하는데 조합이 깨질 수 있다 — 진행 중 재클릭이 두 번째 삭제를
   * 보내면서도 실패 안내는 정상으로 보이는 상태가 가능하다.
   */
  it('삭제 중에는 한 번만 보내고 상태를 드러내며, 실패 사유를 보여 준다', async () => {
    // 대상: HpcmClient.handleDelete → hpcmAdminService.deleteHpcm
    let rejectDelete!: (reason?: unknown) => void;
    mocks.remove.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));
    renderClient({ initialData: { list: [ROW], total: 42 } });

    const trigger = await screen.findByRole('button', { name: '게시판 삭제 가이드 삭제' });
    fireEvent.click(trigger);

    const pending = await screen.findByRole('button', { name: '게시판 삭제 가이드 삭제 중…' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    // 수정 버튼도 함께 잠긴다 — 삭제 중에 같은 행을 편집하면 사라진 대상을 저장하게 된다.
    expect(screen.getByRole('button', { name: '게시판 삭제 가이드 수정' })).toBeDisabled();

    fireEvent.click(pending);
    expect(mocks.remove).toHaveBeenCalledTimes(1);

    const reads = mocks.list.mock.calls.length;
    rejectDelete({ response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    await waitFor(() => expect(mocks.list.mock.calls.length).toBeGreaterThan(reads));
    // 실패했으므로 다시 시도할 수 있어야 한다.
    await waitFor(() => expect(screen.getByRole('button', { name: '게시판 삭제 가이드 삭제' })).toBeEnabled());
  });

  it('등록 진입은 직전 편집 값을 물고 가지 않는다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.click(await screen.findByRole('button', { name: '게시판 삭제 가이드 수정' }));
    await screen.findByDisplayValue('게시판 삭제 가이드');

    fireEvent.click(screen.getByRole('button', { name: /콘텐츠 등록/ }));

    expect(await screen.findByRole('region', { name: '도움말 콘텐츠 등록' })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('게시판 삭제 가이드')).not.toBeInTheDocument();
  });
});

/**
 * 11건째부터 사라지던 축.
 *
 * 서버는 기본 10건만 내려주는데 화면에는 페이저도 검색도 없었고, 상단 '총 N건'은 현재 페이지의
 * 행 수(항상 10)를 그대로 썼다. 그래서 11번째 도움말은 볼 방법이 없고 총건수는 사용자를 오도했다.
 *
 * 페이저를 다는 것과 정렬을 고정하는 것은 같은 변경이어야 한다 — 서버의 파생 질의는 Sort 를
 * 주지 않으면 순서가 정해지지 않아, 2페이지에서 1페이지 행이 되풀이될 수 있다.
 */
describe('도움말 콘텐츠 — 목록 조회', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue(PAGE);
    mocks.confirm.mockResolvedValue(true);
  });

  it('총건수는 현재 페이지 행 수가 아니라 서버가 준 전체 건수다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    expect(await screen.findByTestId('total-count')).toHaveTextContent('42');
  });

  it('페이저가 있고 페이지를 넘기면 서버에 같은 번호(1부터)로 요청한다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    expect(await screen.findByTestId('pager')).toBeInTheDocument();
    expect(screen.getByTestId('total-pages')).toHaveTextContent('5');

    fireEvent.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    const last = mocks.list.mock.calls[mocks.list.mock.calls.length - 1]![0];
    expect(last).toMatchObject({ page: 2, size: 10 });
  });

  it('조회는 결정적 정렬을 명시한다 — 없으면 페이지마다 순서가 흔들린다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.click(await screen.findByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    const last = mocks.list.mock.calls[mocks.list.mock.calls.length - 1]![0];
    expect(last.sort).toBe('hlpSn,DESC');
  });

  // 서버 렌더는 10건만 가져온다. 그 10건을 20건 키에 채우면 신선한 값으로 남아 11번째 행부터 다시 조회하지 않는다.
  //   앱과 같은 조회 기본값(신선 유지 시간·이전 쪽 자리표시)을 쓰는 QueryClient 로 본다.
  it('쪽당 건수를 바꾸면 서버 렌더의 10건을 재사용하지 않고 새 크기로 다시 조회해 11번째 행부터 보인다', async () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({ ...ROW, hlpSn: 100 + index, hlpDfn: `도움말 ${index + 1}` }));
    let resolveTwenty!: (page: unknown) => void;
    mocks.list.mockImplementation(({ size }: { size: number }) => (
      size === 20
        ? new Promise((resolve) => { resolveTwenty = resolve; })
        : Promise.resolve({ list: rows.slice(0, 10), total: 42, page: 1, size: 10, totalPage: 5 })
    ));
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <HpcmClient initialData={{ list: rows.slice(0, 10), total: 42, totalPage: 5 }} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('도움말 10')).toBeInTheDocument();
    expect(screen.queryByText('도움말 11')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '20건씩 보기' }));

    await waitFor(() => expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, size: 20 })));
    act(() => resolveTwenty({ list: rows, total: 42, page: 1, size: 20, totalPage: 3 }));
    expect(await screen.findByText('도움말 11')).toBeInTheDocument();
    expect(screen.getByText('도움말 20')).toBeInTheDocument();
    expect(screen.getByTestId('total-count')).toHaveTextContent('42');
  });

  it('검색어는 서버로 나가고 1페이지로 되돌린다', async () => {
    renderClient({ initialData: { list: [ROW], total: 42 } });

    fireEvent.change(await screen.findByLabelText(/도움말 명칭/), { target: { value: '게시판' } });
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    await waitFor(() => {
      const last = mocks.list.mock.calls[mocks.list.mock.calls.length - 1]![0];
      expect(last).toMatchObject({ keyword: '게시판', page: 1 });
    });
  });

  it('초안 배너·칩·IME 보호 Esc 초기화·세션 복원을 제공하고 0건 캐시 재조회 실패 시 복구 막대를 숨긴다', async () => {
    mocks.list.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    const { client, unmount } = renderClient({ initialData: { list: [ROW], total: 1 } });

    const input = await screen.findByRole('textbox', { name: '도움말 명칭' });
    fireEvent.change(input, { target: { value: '없는 도움말' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '없는 도움말', page: 1 })));
    expect(within(screen.getByTestId('work-list-active-filters')).getByText('도움말 명칭: 없는 도움말')).toBeInTheDocument();
    await screen.findByTestId('empty-recovery-bar');

    // 캐시된 0건 데이터가 남은 상태에서 같은 키 재조회가 실패하면 !listError 가드가 복구 막대를 숨긴다.
    // 앞서 캐시된 빈 검색어 쿼리가 단건 실패를 소비하지 않도록 활성 키만 정확히 재조회한다.
    const activeListKey = ['admin-hpcm', '없는 도움말', 1, 10] as const;
    mocks.list.mockRejectedValueOnce(new Error('재조회 실패'));
    await act(async () => { await client.refetchQueries({ queryKey: activeListKey, exact: true }); });
    const alert = await screen.findByText('재조회 실패');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    // 복구 후 재마운트 시 세션 검색어가 복원된다.
    mocks.list.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    await act(async () => { await client.refetchQueries({ queryKey: activeListKey, exact: true }); });
    await screen.findByTestId('empty-recovery-bar');
    unmount();

    renderClient({ initialData: { list: [ROW], total: 1 } });
    const restoredInput = await screen.findByRole('textbox', { name: '도움말 명칭' });
    expect(restoredInput).toHaveValue('없는 도움말');

    // IME 조합 중 Esc 무시, 일반 Esc 초기화
    fireEvent.keyDown(restoredInput, { key: 'Escape', isComposing: true });
    expect(restoredInput).toHaveValue('없는 도움말');
    fireEvent.keyDown(restoredInput, { key: 'Escape' });
    await waitFor(() => expect(restoredInput).toHaveValue(''));
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });
});

/**
 * 조회 실패를 '데이터 없음'으로 위장하지 않는다.
 *
 * 종전 page.tsx 는 `catch { console.error(...) }` 로 실패를 빈 배열로 삼켜, 화면이
 * '등록된 도움말 콘텐츠가 없습니다' 라고 말했다. 사용자에게 두 상황은 전혀 다르다.
 */
describe('도움말 콘텐츠 — 조회 실패', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.confirm.mockResolvedValue(true);
  });

  it('서버 렌더에 이어 화면의 재조회도 실패하면 사유를 표로 드러내고 총건수를 지어내지 않는다', async () => {
    mocks.list.mockRejectedValue(new Error('도움말 콘텐츠를 불러오지 못했습니다.'));
    renderClient({ fetchError: '서버 렌더 조회 실패' });

    // useAppForm 이 document.body 에 sr-only 오류 알림(role="alert")을 하나 더 붙이므로
    // role 만으로는 유일하지 않다 — 표가 그린 오류 문단으로 범위를 좁힌다.
    const shown = await screen.findByText('도움말 콘텐츠를 불러오지 못했습니다.');
    expect(shown).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('total-count')).toHaveTextContent('없음');
  });

  // 서버 렌더가 실패하면 화면이 곧바로 다시 조회한다 — 그 결과가 왔는데도 처음의 실패를 앞세우면 목록 위에 오류가 남고 총건수가 가려진다.
  it('서버 렌더가 실패해도 화면의 재조회가 성공하면 오류를 걷고 목록과 총건수를 보인다', async () => {
    mocks.list.mockResolvedValue(PAGE);
    renderClient({ fetchError: '서버 렌더 조회 실패' });

    expect(await screen.findByText('게시판 삭제 가이드')).toBeInTheDocument();
    expect(screen.queryByText('서버 렌더 조회 실패')).not.toBeInTheDocument();
    expect(screen.getByTestId('total-count')).toHaveTextContent('42');
  });
});

/*
 * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
 * 이 화면은 조회 권한(HELP_READ)만으로 들어올 수 있어, 종전에는 조회만 맡은 사람에게도 등록·수정·삭제가 모두 보였고
 * 누른 뒤에야 403 을 만났다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다.
 */
describe('도움말 콘텐츠 — 쓰기 권한 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue(PAGE);
  });

  it('조회 권한만 있으면 콘텐츠 등록 버튼과 관리 열을 보이지 않는다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderClient({ initialData: { list: [ROW], total: 42 } });

    // 목록은 그대로 읽힌다 — 가리는 것은 쓰기 동작뿐이다.
    const headers = (await screen.findByTestId('headers')).textContent?.split('|') ?? [];
    expect(screen.getByText('게시판 삭제 가이드')).toBeInTheDocument();
    expect(headers).not.toContain('관리');
    expect(screen.queryByRole('button', { name: '콘텐츠 등록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '게시판 삭제 가이드 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '게시판 삭제 가이드 삭제' })).not.toBeInTheDocument();
  });

  it('권한은 동작마다 따로 본다 — 수정 권한만 있으면 수정 버튼만 보인다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'HELP_UPDATE'];
    renderClient({ initialData: { list: [ROW], total: 42 } });

    expect(await screen.findByRole('button', { name: '게시판 삭제 가이드 수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '게시판 삭제 가이드 삭제' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '콘텐츠 등록' })).not.toBeInTheDocument();
  });
});
