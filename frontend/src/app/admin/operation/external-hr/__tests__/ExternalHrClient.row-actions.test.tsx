import type { ReactElement, ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExternalHrClient from '../ExternalHrClient';

/**
 * 🛠 운영 도메인 정정 경로 — 외부인사의 행 액션(수정·삭제) 계약.
 *
 * 종전에는 외부인사가 등록만 되고 고칠 수 없었다(감사 D11-01). 판정은
 * "어느 식별자로 어떤 sink 를 부르는가" 다 — 복합키(evntSn·otsdHrId)를 경로로 보내고 그 두 입력은 수정 모달에서 잠긴다. 삭제는 확인 후 한 번만 부르고, pending 동안 disabled·aria-busy 이며,
 * 실패는 토스트로 드러난다(폼 검증 census 의 destructive action 계약).
 *
 * 외부인사·포상은 따로 고르는 기능이라 시험도 화면마다 둔다 — 한 파일에 섞으면 한쪽만 고른 생성물에서 두 시험이 함께 사라진다.
 */
const mocks = vi.hoisted(() => ({
  getEvents: vi.fn(),
  getExternalHrList: vi.fn(),
  getExternalHr: vi.fn(),
  createExternalHr: vi.fn(),
  updateExternalHr: vi.fn(),
  deleteExternalHr: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 자기가 등록한 행에 쓰기 권한을 모두 가진 담당자(대행 권한 없음)이고,
// 표시 판정 테스트만 권한이나 등록자를 바꾼다.
const READ_ONLY_PERMISSIONS = ['EXT_HR_READ'];
const FULL_PERMISSIONS = [...READ_ONLY_PERMISSIONS, 'EXT_HR_CREATE', 'EXT_HR_UPDATE', 'EXT_HR_DELETE', 'EVENT_READ'];
const auth = vi.hoisted(() => ({ id: 'operator', permissions: [] as string[], version: 'v1' }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: auth.id, permissions: auth.permissions, authorizationVersion: auth.version } }) }));
beforeEach(() => { auth.id = 'operator'; auth.permissions = FULL_PERMISSIONS; auth.version = 'v1'; });

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/external-hr',
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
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

vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, children, filter, title, totalCount }: { actions?: ReactNode; children: ReactNode; filter?: ReactNode; title: string; totalCount?: number }) => (
    <main>
      <h1>{title}</h1>
      <output data-testid="shell-total-count">{totalCount === undefined ? '없음' : String(totalCount)}</output>
      {actions}{filter}{children}
    </main>
  ),
}));

vi.mock('@/app/components/patterns/keyword-filter', () => ({
  KeywordFilter: ({ label, value, onSearch, children }: { label: string; value?: string; onSearch?: (keyword: string) => void; children?: ReactNode }) => (
    <div>
      <input
        aria-label={label}
        value={value ?? ''}
        onChange={(event) => onSearch?.(event.target.value)}
      />
      {children}
    </div>
  ),
}));

// 행 액션은 표의 열 accessor 안에 산다 — 열을 실제로 렌더하는 표 mock 이어야 버튼이 보인다.
// 행 key(keyField 값)와 빈 결과 문구도 실제 표처럼 드러낸다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, emptyMessage, keyField }: {
    columns: Array<{ header: string; accessor: string | ((item: never, index: number) => ReactNode) }>;
    data: Array<Record<string, unknown>>;
    emptyMessage?: string;
    keyField?: string;
  }) => (
    <table>
      <tbody>
        {data.length === 0 ? <tr><td>{emptyMessage}</td></tr> : null}
        {data.map((item, rowIndex) => (
          <tr key={rowIndex} data-row-key={String(item[keyField ?? 'id'] ?? '')}>
            {columns.map((column, columnIndex) => (
              <td key={columnIndex}>
                {typeof column.accessor === 'function'
                  ? column.accessor(item as never, rowIndex)
                  : String(item[column.accessor] ?? '')}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
}));

vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/foundation/operation/eventService', () => ({
  eventService: { getEvents: (...args: unknown[]) => mocks.getEvents(...args) },
}));
vi.mock('@/services/foundation/operation/ExternalHrAdminService', () => ({
  externalHrAdminService: {
    getExternalHrList: (...args: unknown[]) => mocks.getExternalHrList(...args),
    getExternalHr: (...args: unknown[]) => mocks.getExternalHr(...args),
    createExternalHr: (...args: unknown[]) => mocks.createExternalHr(...args),
    updateExternalHr: (...args: unknown[]) => mocks.updateExternalHr(...args),
    deleteExternalHr: (...args: unknown[]) => mocks.deleteExternalHr(...args),
  },
}));

const HR = {
  evntSn: 1, otsdHrId: 'HR-001', otsdHrNm: '홍길동', ogdpInstNm: '테스트 기관',
  areaNo: '02', mdTelno: '1234', endTelno: '5678', emlAddr: 'hong@example.com', brdtYmd: '19900101', version: 0,
  frstRgtrId: 'operator',
};
const HR_OF_OTHERS = { ...HR, frstRgtrId: 'other-writer' };
/**
 * 식별자와 등록자만 있는 행 — API 로 최소 필드만 등록하면 이 모습이다(등록자는 서버가 채운다).
 * 서버 DTO·엔티티·물리 컬럼 어디에도 나머지 값이 필수라는 선언이 없다.
 * 응답에서 값이 없는 필드는 Jackson 이 생략하므로 부재(undefined)로 온다 — 화면은 `?? ''` 로 받는다.
 */
const SPARSE_HR = { evntSn: 1, otsdHrId: 'HR-002', frstRgtrId: 'operator' };

function pageOf<T>(item: T) {
  return { list: [item], total: 1, page: 1, size: 10, totalPage: 1 };
}

function renderWithClient(node: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, nextReject) => { resolve = next; reject = nextReject; });
  return { promise, resolve, reject };
}

describe('ExternalHrClient 행 액션', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '가을 워크숍' }], total: 1, page: 1, size: 200, totalPage: 1 });
    mocks.getExternalHrList.mockResolvedValue(pageOf(HR));
    mocks.getExternalHr.mockResolvedValue(HR);
    mocks.updateExternalHr.mockResolvedValue(HR);
    mocks.deleteExternalHr.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('선택지의 첫 쪽에 없는 행사의 소속과 이름은 수정 창에서도 유지된다', async () => {
    const person = { ...HR, evntSn: 5001, evntNm: '마지막 행사' };
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '첫 행사' }], total: 5001 });
    mocks.getExternalHrList.mockResolvedValue(pageOf(person));
    mocks.getExternalHr.mockResolvedValue({ ...HR, evntSn: 5001 });
    renderWithClient(<ExternalHrClient initialPage={pageOf(person)} />);
    fireEvent.click(await screen.findByRole('button', { name: HR.otsdHrNm + ' 수정' }));
    const scope = within(await screen.findByRole('region', { name: '외부 인사 정보 수정' }));
    const select = scope.getByRole('combobox', { name: /소속 행사/ });
    expect(select).toBeDisabled();
    expect(select).toHaveValue('5001');
    expect(select).toHaveDisplayValue('마지막 행사');
    expect(mocks.getEvents).toHaveBeenCalledTimes(1);
  });

  it('수정을 누르면 값이 채워진 수정 모달이 열리고 식별자 입력은 잠기며, 저장은 update 를 복합키로 부른다', async () => {
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);
    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));

    const modal = await screen.findByRole('region', { name: '외부 인사 정보 수정' });
    const scope = within(modal);
    expect(scope.getByRole('textbox', { name: /외부인사 ID/ })).toHaveValue('HR-001');
    expect(scope.getByRole('textbox', { name: /외부인사 ID/ })).toBeDisabled();
    expect(scope.getByRole('combobox', { name: /소속 행사/ })).toBeDisabled();
    expect(scope.getByRole('textbox', { name: /^성명/ })).toHaveValue('홍길동');

    fireEvent.change(scope.getByRole('textbox', { name: /^성명/ }), { target: { value: '홍길순' } });
    fireEvent.click(scope.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateExternalHr).toHaveBeenCalledTimes(1));
    expect(mocks.updateExternalHr).toHaveBeenCalledWith(1, 'HR-001', expect.objectContaining({ otsdHrNm: '홍길순', emlAddr: 'hong@example.com', version: 0 }));
    expect(mocks.createExternalHr).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('외부인사 정보를 수정했습니다.', 'success');
  });

  it('수정 저장이 409 로 거부되면 서버 사유를 그대로 알리고 목록을 다시 읽는다 — 고정 문구로는 옛 버전 저장을 되풀이한다', async () => {
    const stale = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    mocks.updateExternalHr.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { message: stale } } });
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);
    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));
    const scope = within(await screen.findByRole('region', { name: '외부 인사 정보 수정' }));
    const listReadsBefore = mocks.getExternalHrList.mock.calls.length;

    fireEvent.change(scope.getByRole('textbox', { name: /^성명/ }), { target: { value: '홍길순' } });
    fireEvent.click(scope.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(stale, 'error'));
    expect(mocks.toast).not.toHaveBeenCalledWith('수정 중 오류가 발생했습니다.', 'error');
    await waitFor(() => expect(mocks.getExternalHrList.mock.calls.length).toBeGreaterThan(listReadsBefore));
  });

  it('수정 저장이 그 밖의 이유(5xx)로 실패하면 서버 원문 대신 고정 문구로 알리고 목록을 다시 읽지 않는다', async () => {
    mocks.updateExternalHr.mockRejectedValueOnce({ isAxiosError: true, response: { status: 500, data: { message: 'internal' } } });
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);
    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));
    const scope = within(await screen.findByRole('region', { name: '외부 인사 정보 수정' }));
    await waitFor(() => expect(mocks.getExternalHrList).toHaveBeenCalled());
    const listReadsBefore = mocks.getExternalHrList.mock.calls.length;

    fireEvent.click(scope.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('수정 중 오류가 발생했습니다.', 'error'));
    expect(mocks.toast).not.toHaveBeenCalledWith('internal', 'error');
    expect(mocks.getExternalHrList.mock.calls.length).toBe(listReadsBefore);
  });

  it('빈 칸이 많은 행도 이름만 고쳐 저장된다 — 등록 필수 규칙을 수정에 강제하지 않는다', async () => {
    mocks.getExternalHrList.mockResolvedValue(pageOf(SPARSE_HR));
    mocks.getExternalHr.mockResolvedValue(SPARSE_HR);
    mocks.updateExternalHr.mockResolvedValue(SPARSE_HR);
    renderWithClient(<ExternalHrClient initialPage={pageOf(SPARSE_HR)} />);

    fireEvent.click(await screen.findByRole('button', { name: 'HR-002 수정' }));
    const modal = await screen.findByRole('region', { name: '외부 인사 정보 수정' });
    const scope = within(modal);

    // 소속기관·연락처·이메일·생년월일은 비어 있는 그대로 둔다.
    fireEvent.change(scope.getByRole('textbox', { name: /^성명/ }), { target: { value: '김철수' } });
    fireEvent.click(scope.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateExternalHr).toHaveBeenCalledTimes(1));
    expect(mocks.updateExternalHr).toHaveBeenCalledWith(1, 'HR-002', expect.objectContaining({ otsdHrNm: '김철수' }));
    expect(mocks.toast).toHaveBeenCalledWith('외부인사 정보를 수정했습니다.', 'success');
  });

  it('수정에서도 형식은 본다 — 이메일이 형식에 맞지 않으면 저장하지 않는다', async () => {
    mocks.getExternalHrList.mockResolvedValue(pageOf(SPARSE_HR));
    mocks.getExternalHr.mockResolvedValue(SPARSE_HR);
    renderWithClient(<ExternalHrClient initialPage={pageOf(SPARSE_HR)} />);

    fireEvent.click(await screen.findByRole('button', { name: 'HR-002 수정' }));
    const modal = await screen.findByRole('region', { name: '외부 인사 정보 수정' });
    const scope = within(modal);

    fireEvent.change(scope.getByRole('textbox', { name: /^이메일/ }), { target: { value: 'not-an-email' } });
    fireEvent.click(scope.getByRole('button', { name: '수정 저장' }));

    await waitFor(() =>
      expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/));
    expect(mocks.updateExternalHr).not.toHaveBeenCalled();
  });

  it('등록은 종전대로 필수를 요구한다 — 완화는 수정 모드에만 적용된다', async () => {
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    fireEvent.click(await screen.findByRole('button', { name: /인사 등록/ }));
    const modal = await screen.findByRole('region', { name: '외부 인사 정보 등록' });
    const scope = within(modal);

    await scope.findByRole('option', { name: '가을 워크숍' });
    fireEvent.change(scope.getByRole('combobox', { name: /소속 행사/ }), { target: { value: '1' } });
    fireEvent.change(scope.getByRole('textbox', { name: /외부인사 ID/ }), { target: { value: 'HR-003' } });
    fireEvent.change(scope.getByRole('textbox', { name: /^성명/ }), { target: { value: '이영희' } });
    fireEvent.click(scope.getByRole('button', { name: '최종 등록' }));

    await waitFor(() =>
      expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/));
    expect(mocks.createExternalHr).not.toHaveBeenCalled();
  });

  it('삭제는 확인 후 delete 를 한 번만 부르고, pending 동안 disabled·aria-busy 이며, 실패는 토스트로 드러낸다', async () => {
    const pending = deferred<void>();
    mocks.deleteExternalHr.mockReturnValue(pending.promise);
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);
    const remove = await screen.findByRole('button', { name: '홍길동 삭제' });

    fireEvent.click(remove);
    fireEvent.click(remove);

    await waitFor(() => expect(mocks.deleteExternalHr).toHaveBeenCalledTimes(1));
    expect(mocks.deleteExternalHr).toHaveBeenCalledWith(1, 'HR-001', 0);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    const busy = screen.getByRole('button', { name: '홍길동 삭제 중' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');

    await act(async () => pending.reject(new Error('삭제 권한이 없습니다.')));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('삭제 권한이 없습니다.', 'error'));
    await waitFor(() => expect(screen.getByRole('button', { name: '홍길동 삭제' })).not.toBeDisabled());
  });

  it('확인을 취소하면 delete 를 부르지 않는다', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);
    fireEvent.click(await screen.findByRole('button', { name: '홍길동 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.deleteExternalHr).not.toHaveBeenCalled();
  });

  it('수정으로 연 창은 채운 값 그대로면 확인 없이 닫히고, 한 글자라도 고치면 닫기 전에 한 번 확인한다', async () => {
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);
    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));
    await screen.findByRole('region', { name: '외부 인사 정보 수정' });

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '외부 인사 정보 수정' })).not.toBeInTheDocument());
    expect(mocks.confirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '홍길동 수정' }));
    const scope = within(await screen.findByRole('region', { name: '외부 인사 정보 수정' }));
    fireEvent.change(scope.getByRole('textbox', { name: /^성명/ }), { target: { value: '홍길동A' } });
    fireEvent.click(scope.getByRole('button', { name: '모달 닫기 요청' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: '외부 인사 정보 수정' })).not.toBeInTheDocument());
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });

  it('같은 외부인사 ID 가 두 행사에 있어도 행 key 는 행사와 ID 를 함께 써서 겹치지 않는다', async () => {
    const page = { list: [HR, { ...HR, evntSn: 2 }], total: 2, page: 1, size: 10, totalPage: 1 };
    mocks.getExternalHrList.mockResolvedValue(page);
    renderWithClient(<ExternalHrClient initialPage={page} />);

    await screen.findAllByRole('button', { name: '홍길동 수정' });
    const keys = Array.from(document.querySelectorAll('tr[data-row-key]')).map((row) => row.getAttribute('data-row-key'));
    expect(keys).toEqual(['1:HR-001', '2:HR-001']);
  });

  it('검색어 없이 행사만 고른 0건은 행사 번호를 검색어처럼 인용하지 않고 그 행사에 참여자가 없다고 말한다', async () => {
    mocks.getExternalHrList.mockImplementation(({ evntSn }: { evntSn?: number }) => Promise.resolve(
      evntSn === undefined ? pageOf(HR) : { list: [], total: 0, page: 1, size: 10, totalPage: 0 },
    ));
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    const eventSelect = await screen.findByRole('combobox', { name: '참여 행사 필터' });
    await within(eventSelect).findByRole('option', { name: '가을 워크숍' });
    fireEvent.change(eventSelect, { target: { value: '1' } });

    expect(await screen.findByText('선택한 행사에 참여한 외부 인사가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/"1"에 대한 검색 결과가 없습니다/)).not.toBeInTheDocument();
  });
});

/*
 * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
 * 이 화면은 조회 권한(EXT_HR_READ)만으로 들어올 수 있어, 종전에는 조회만 맡은 사람에게도 등록·수정·삭제가 모두 보였고
 * 누른 뒤에야 403 을 만났다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다.
 */
describe('외부인사 쓰기 권한 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '가을 워크숍' }], total: 1, page: 1, size: 200, totalPage: 1 });
    mocks.getExternalHrList.mockResolvedValue(pageOf(HR));
    // clearAllMocks 는 구현을 지우지 않는다 — 상세 응답을 바꾼 시험의 값이 다음 시험으로 넘어가지 않게 매번 되돌린다.
    mocks.getExternalHr.mockResolvedValue(HR);
  });

  it('조회 권한만 있으면 등록·수정·삭제 버튼은 숨기되 원문 상세 보기 버튼으로 조회 전용 창을 열 수 있다', async () => {
    auth.permissions = READ_ONLY_PERMISSIONS;
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    expect(await screen.findByText('홍길동')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '인사 등록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 삭제' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '홍길동 상세 보기' }));
    await waitFor(() => expect(mocks.getExternalHr).toHaveBeenCalledWith(1, 'HR-001'));
    const scope = within(await screen.findByRole('region', { name: '외부 인사 정보 상세' }));
    expect(scope.queryByRole('button', { name: '수정 저장' })).not.toBeInTheDocument();
  });

  it('행사 조회 권한(EVENT_READ)이 없으면 행사 목록을 부르지 않고, 등록 창은 다시 불러오기 대신 권한이 없다고 알린다', async () => {
    auth.permissions = FULL_PERMISSIONS.filter((code) => code !== 'EVENT_READ');
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    fireEvent.click(await screen.findByRole('button', { name: /인사 등록/ }));
    const modal = await screen.findByRole('region', { name: '외부 인사 정보 등록' });
    expect(await within(modal).findByText(/행사를 볼 권한이 없어 소속 행사를 고를 수 없습니다/)).toBeInTheDocument();
    expect(within(modal).queryByRole('button', { name: '다시 불러오기' })).not.toBeInTheDocument();
    expect(mocks.getEvents).not.toHaveBeenCalled();

    // 필터는 닫힌 상태에서도 거를 수 없는 이유를 보이고 고르지 못하게 한다.
    const filter = screen.getByRole('combobox', { name: '참여 행사 필터' });
    expect(filter).toBeDisabled();
    expect(filter).toHaveDisplayValue('행사를 볼 권한이 없어 행사로 거를 수 없습니다');
  });

  it('행사 조회 권한이 없어도 수정 창은 연 행의 행사 번호를 보이고 권한 요청 안내를 띄우지 않는다 — 수정은 행사를 바꾸지 않는다', async () => {
    auth.permissions = FULL_PERMISSIONS.filter((code) => code !== 'EVENT_READ');
    mocks.getExternalHr.mockResolvedValue(HR);
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));
    const modal = await screen.findByRole('region', { name: '외부 인사 정보 수정' });
    const eventSelect = within(modal).getByRole('combobox', { name: /소속 행사/ });
    await waitFor(() => expect(eventSelect).toHaveDisplayValue('행사 #1'));
    expect(within(modal).queryByText(/행사를 볼 권한이 없어/)).not.toBeInTheDocument();
    expect(mocks.getEvents).not.toHaveBeenCalled();
  });

  it('외부인사 권한은 동작마다 따로 본다 — 삭제 권한만 있으면 삭제 버튼만 보인다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'EXT_HR_DELETE'];
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    expect(await screen.findByRole('button', { name: '홍길동 삭제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '인사 등록' })).not.toBeInTheDocument();
  });

  it.each([
    ['남이 등록한 행', HR_OF_OTHERS],
    ['등록자가 비어 있는 행', { ...HR, frstRgtrId: undefined }],
  ])('%s은 대행 권한(EXT_HR_*_ALL) 없이 수정·삭제를 숨기고, 원문 상세는 조회 전용 창으로 연다', async (_label, hr) => {
    // 목록은 마스킹된 값만 싣는다 — 창의 원문은 단건 상세 응답에서만 올 수 있다.
    const maskedRow = { ...hr, mdTelno: '****', emlAddr: 'ho***@example.com' };
    mocks.getExternalHrList.mockResolvedValue(pageOf(maskedRow));
    mocks.getExternalHr.mockResolvedValue(hr);
    renderWithClient(<ExternalHrClient initialPage={pageOf(maskedRow)} />);

    // 목록과 등록은 그대로다 — 가리는 것은 그 행의 수정·삭제뿐이다.
    expect(await screen.findByText('홍길동')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '홍길동 상세 보기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /인사 등록/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 삭제' })).not.toBeInTheDocument();

    // 수정 권한으로 읽던 원문 상세는 그대로 읽힌다 — 단건 상세 API(열람 기록 대상)로 불러오고, 고치는 길만 없다.
    fireEvent.click(screen.getByRole('button', { name: '홍길동 상세 보기' }));
    await waitFor(() => expect(mocks.getExternalHr).toHaveBeenCalledWith(1, 'HR-001'));
    const scope = within(await screen.findByRole('region', { name: '외부 인사 정보 상세' }));
    expect(scope.getByRole('textbox', { name: /^이메일/ })).toHaveValue('hong@example.com');
    expect(scope.getByRole('textbox', { name: /국번/ })).toHaveValue('1234');
    expect(scope.getByRole('textbox', { name: /^성명/ })).toBeDisabled();
    expect(scope.queryByRole('button', { name: '수정 저장' })).not.toBeInTheDocument();
    expect(scope.getByRole('button', { name: '닫기' })).toBeInTheDocument();
    expect(scope.queryByText(/삭제 후 다시 등록하세요/)).not.toBeInTheDocument();

    // 저장 단추가 없어도 폼에 제출이 직접 들어올 수 있다 — 그래도 저장하지 않는다.
    fireEvent.submit(document.getElementById('external-hr-register-form')!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(mocks.updateExternalHr).not.toHaveBeenCalled();
    expect(mocks.createExternalHr).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: '외부 인사 정보 상세' })).toBeInTheDocument();

    // 조회 전용은 입력이 잠겨 고친 것이 없다 — 닫기는 미저장 확인 없이 닫는다.
    fireEvent.click(scope.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '외부 인사 정보 상세' })).not.toBeInTheDocument());
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('대행 권한은 동작마다 따로 본다 — 남이 등록한 행은 가진 대행 권한의 동작만 보인다', async () => {
    auth.permissions = [...FULL_PERMISSIONS, 'EXT_HR_UPDATE_ALL'];
    mocks.getExternalHrList.mockResolvedValue(pageOf(HR_OF_OTHERS));
    const { unmount } = renderWithClient(<ExternalHrClient initialPage={pageOf(HR_OF_OTHERS)} />);

    expect(await screen.findByRole('button', { name: '홍길동 수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 삭제' })).not.toBeInTheDocument();
    unmount();

    auth.permissions = [...FULL_PERMISSIONS, 'EXT_HR_DELETE_ALL'];
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR_OF_OTHERS)} />);

    expect(await screen.findByRole('button', { name: '홍길동 삭제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 수정' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '홍길동 상세 보기' })).toBeInTheDocument();
  });

  it('대행 권한만으로는 쓰지 못한다 — 그 동작의 기능 권한이 없으면 버튼을 보이지 않는다', async () => {
    auth.permissions = [...READ_ONLY_PERMISSIONS, 'EXT_HR_UPDATE_ALL', 'EXT_HR_DELETE_ALL'];
    mocks.getExternalHrList.mockResolvedValue(pageOf(HR_OF_OTHERS));
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR_OF_OTHERS)} />);

    expect(await screen.findByText('홍길동')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 삭제' })).not.toBeInTheDocument();
  });

  it('목록은 마스킹돼 있어도 수정을 누르면 단건 상세 API 로 원문을 불러와 채우고 실패 시 모달을 열지 않는다', async () => {
    const maskedRow = { ...HR, brdtYmd: '1990****', mdTelno: '****', emlAddr: 'ho***@example.com' };
    renderWithClient(<ExternalHrClient initialPage={pageOf(maskedRow)} />);

    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));

    await waitFor(() => expect(mocks.getExternalHr).toHaveBeenCalledWith(1, 'HR-001'));
    const modal = await screen.findByRole('region', { name: '외부 인사 정보 수정' });
    const scope = within(modal);
    expect(scope.getByRole('textbox', { name: /^이메일/ })).toHaveValue('hong@example.com');
    expect(scope.getByRole('textbox', { name: /생년월일/ })).toHaveValue('19900101');
    expect(scope.getByRole('textbox', { name: /국번/ })).toHaveValue('1234');

    fireEvent.click(scope.getByRole('button', { name: '모달 닫기 요청' }));
    mocks.getExternalHr.mockRejectedValueOnce(new Error('상세 조회 실패'));
    fireEvent.click(screen.getByRole('button', { name: '홍길동 수정' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('상세 조회 실패', 'error'));
    expect(screen.queryByRole('region', { name: '외부 인사 정보 수정' })).not.toBeInTheDocument();
  });

  it('참여 행사 필터를 선택하면 evntSn 조건으로 목록을 다시 조회한다', async () => {
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    const eventSelect = await screen.findByRole('combobox', { name: '참여 행사 필터' });
    await within(eventSelect).findByRole('option', { name: '가을 워크숍' });
    fireEvent.change(eventSelect, { target: { value: '1' } });

    await waitFor(() =>
      expect(mocks.getExternalHrList).toHaveBeenCalledWith(
        expect.objectContaining({ evntSn: 1, name: '', page: 1, size: 10 }),
      ));
  });

  it('상세 조회가 지연된 사이 인사 등록으로 전환해도 늦은 상세 응답이 등록 입력과 모드를 덮어쓰지 않는다', async () => {
    const pendingEdit = deferred<typeof HR>();
    mocks.getExternalHr.mockReturnValueOnce(pendingEdit.promise);
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));

    const createModal = await screen.findByRole('region', { name: '외부 인사 정보 등록' });
    const createScope = within(createModal);
    const idInput = createScope.getByRole('textbox', { name: /외부인사 ID/ });
    const nameInput = createScope.getByRole('textbox', { name: /^성명/ });
    fireEvent.change(idInput, { target: { value: 'NEW-HR-9' } });
    fireEvent.change(nameInput, { target: { value: '새 담당자' } });

    pendingEdit.resolve(HR);
    await waitFor(() => expect(mocks.getExternalHr).toHaveBeenCalledTimes(1));

    expect(await screen.findByRole('region', { name: '외부 인사 정보 등록' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '외부 인사 정보 수정' })).not.toBeInTheDocument();
    expect(idInput).toHaveValue('NEW-HR-9');
    expect(idInput).not.toBeDisabled();
    expect(nameInput).toHaveValue('새 담당자');
  });

  it('EXT_HR_UPDATE 만 있고 EXT_HR_READ 가 없으면 목록·총계·상세/수정 버튼을 숨기고 조회하지 않는다', async () => {
    auth.permissions = ['EXT_HR_UPDATE'];
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} />);

    expect(await screen.findByText('외부인사 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('홍길동')).not.toBeInTheDocument();
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
    expect(screen.queryByRole('button', { name: '홍길동 수정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '홍길동 상세 보기' })).not.toBeInTheDocument();
    expect(mocks.getExternalHrList).not.toHaveBeenCalled();
    expect(mocks.getExternalHr).not.toHaveBeenCalled();
  });

  it('행사 조회 권한만 사라져도 선택한 행사가 있는 수정 창을 닫는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const person = { ...HR, evntNm: '행사 조회 전용 이름' };
    mocks.getExternalHrList.mockResolvedValue(pageOf(person));
    const tree = () => <QueryClientProvider client={client}><ExternalHrClient initialPage={pageOf(person)} /></QueryClientProvider>;
    const view = render(tree());
    fireEvent.click(await screen.findByRole('button', { name: HR.otsdHrNm + ' 수정' }));
    await screen.findByRole('region', { name: '외부 인사 정보 수정' });
    auth.permissions = FULL_PERMISSIONS.filter(code => code !== 'EVENT_READ');
    view.rerender(tree());
    expect(screen.queryByRole('region', { name: '외부 인사 정보 수정' })).toBeNull();
    expect(screen.queryByText('행사 조회 전용 이름')).toBeNull();
  });

  it('상세 개인정보 창을 연 뒤 EXT_HR_READ 가 회수되면 캐시 초기화 후에도 목록·총계·창을 즉시 비우고 재조회하지 않는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ExternalHrClient initialPage={pageOf(HR)} initialPrincipalId="operator" />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('1');
    fireEvent.click(await screen.findByRole('button', { name: '홍길동 수정' }));
    expect(await screen.findByRole('region', { name: '외부 인사 정보 수정' })).toBeInTheDocument();
    // 창을 띄운 렌더의 효과까지 끝낸 뒤 거둔다. 남아 있던 효과가 캐시를 비운 뒤에 돌면 권한이 있던 때의 조회를 다시 보낸다.
    await act(async () => {});
    const callsBeforeRevoke = mocks.getExternalHrList.mock.calls.length;

    auth.permissions = [];
    auth.version = 'v2';
    act(() => {
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <ExternalHrClient initialPage={pageOf(HR)} initialPrincipalId="operator" />
        </QueryClientProvider>,
      );
      void queryClient.cancelQueries();
      queryClient.clear();
    });

    await waitFor(() => expect(screen.queryByRole('region', { name: '외부 인사 정보 수정' })).not.toBeInTheDocument());
    expect(screen.getByText('외부인사 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('홍길동')).not.toBeInTheDocument();
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
    expect(mocks.getExternalHrList).toHaveBeenCalledTimes(callsBeforeRevoke);
  });

  it('initialPrincipalId 가 현재 사용자와 다르면 SSR initialPage 를 폐기하고 현재 사용자 목록을 다시 조회한다', async () => {
    mocks.getExternalHrList.mockResolvedValueOnce(pageOf({ ...HR, otsdHrId: 'HR-999', otsdHrNm: '현재 사용자 대상' }));
    renderWithClient(<ExternalHrClient initialPage={pageOf(HR)} initialPrincipalId="other-user" />);

    expect(screen.queryByText('홍길동')).not.toBeInTheDocument();
    expect(await screen.findByText('현재 사용자 대상')).toBeInTheDocument();
    expect(mocks.getExternalHrList).toHaveBeenCalledTimes(1);
  });

  it('계정 전환 시 이전 사용자의 성명 검색어를 비우고 새 계정 조회에 쓰지 않는다', async () => {
    mocks.getExternalHrList.mockResolvedValue(pageOf(HR));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ExternalHrClient initialPage={pageOf(HR)} initialPrincipalId="operator" />
      </QueryClientProvider>,
    );

    const searchInput = await screen.findByRole('textbox', { name: '인사 성명' });
    fireEvent.change(searchInput, { target: { value: '홍길동' } });
    await waitFor(() => expect(mocks.getExternalHrList).toHaveBeenCalledWith(expect.objectContaining({ name: '홍길동' })));

    auth.id = 'user-b';
    auth.version = 'v2';
    auth.permissions = ['EXT_HR_READ'];
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ExternalHrClient initialPage={pageOf(HR)} initialPrincipalId="operator" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByRole('textbox', { name: '인사 성명' })).toHaveValue(''));
    await waitFor(() => expect(mocks.getExternalHrList).toHaveBeenLastCalledWith(expect.objectContaining({ name: '', page: 1, size: 10 })));
  });
});
