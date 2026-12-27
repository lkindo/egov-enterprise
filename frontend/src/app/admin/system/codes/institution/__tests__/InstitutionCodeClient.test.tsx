/**
 * 기관코드 수신 — 화면이 약속하는 것과 서버가 하는 일이 같아야 한다.
 *
 * ── 무엇이 틀려 있었나 ──────────────────────────────────────────────────────────
 * '반영' 버튼은 확인 모달에서 "‘…’ 의 수신 내역을 **기관코드 원장에 반영합니다**. 반영 후에는
 * 되돌릴 수 없습니다." 라고 말하고, 성공하면 "성공적으로 반영되었습니다" 를 띄운 뒤 행을
 * '완료' 로 굳혔다.
 *
 * 서버는 원장을 건드리지 않는다 — `InstitutionCodeService.updateInstitutionCodeRecptn` 은 수신
 * 로그 행의 `procSe` 만 완료로 바꾼다. 원장(`tb_inst_cd`)에 쓰는 경로는 애플리케이션에 없다 —
 * 원장 행은 DB 직접 적재로만 들어온다.
 *
 * 그래서 이 버튼은 **원장을 그대로 둔 채 대기 신호만 지웠다.** 종전(400 으로 큰 소리를 내며
 * 실패)보다 나쁜 형태다 — 조용히 성공하므로 아무도 눈치채지 못한다.
 *
 * 원장 반영 자체를 구현하지 않은 이유는 `chgSeCd`(변경구분)의 값 도메인이 저장소 어디에도
 * 확정돼 있지 않기 때문이다(이 화면은 1/2/3, 백엔드 테스트는 "I", DB 주석은 '변경구분코드'
 * 뿐). 근거 없이 해석하면 코어 데이터를 잘못 덮어쓴다 — GAP-CODE-001 로 남겼다.
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';

// 초점 복귀는 실제 Radix 대화상자의 닫힘 처리(onCloseAutoFocus)를 거쳐야 보인다.
vi.unmock('@/components/ui/dialog');

const mocks = vi.hoisted(() => ({
  getList: vi.fn(),
  getReceptions: vi.fn(),
  process: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  search: '',
  replace: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => '/admin/system/codes/institution',
  useSearchParams: () => new URLSearchParams(mocks.search),
}));

vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: {
    getInstitutionCodeList: mocks.getList,
    getInstitutionCodeRecptnList: mocks.getReceptions,
    processInstitutionCodeRecptn: mocks.process,
  },
}));
// 처리 완료 버튼은 그 동작의 기능 권한(INST_CODE_IMPORT)으로 보인다 — 기본은 처리 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const FULL_PERMISSIONS = ['INST_CODE_READ', 'INST_CODE_IMPORT'];
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
// 확인은 기본으로 응답 함수(mocks.confirm)가 받는다. 초점 복귀를 보는 시험만 실제 확인 창(ConfirmProvider)을 쓴다.
const confirmMode = vi.hoisted(() => ({ real: false }));
vi.mock('@/app/components/ui/confirm-modal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/components/ui/confirm-modal')>();
  return {
    ...actual,
    useConfirm: () => {
      const realConfirm = actual.useConfirm();
      return confirmMode.real ? realConfirm : mocks.confirm;
    },
  };
});
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ title, actions, navigation, filter, toolbarActions, children }: {
    title: string; actions?: ReactNode; navigation?: ReactNode; filter?: ReactNode; toolbarActions?: ReactNode; children: ReactNode;
  }) => <main><h1>{title}</h1>{actions}{navigation}{filter}{toolbarActions}{children}</main>,
}));
// 현재 쪽 반출 단추가 받은 값만 본다 — 파일 쓰기는 그 부품의 시험이 본다.
const exportHarness = vi.hoisted(() => ({ props: {} as Record<string, { disabled?: boolean; data?: unknown[] }> }));
vi.mock('@/app/components/ui/data-export-excel', () => ({
  DataExportExcel: (props: { filename?: string; disabled?: boolean; data?: unknown[] }) => {
    exportHarness.props[String(props.filename)] = props;
    return null;
  },
}));
// 표가 받은 쪽 이동·다시 조회 함수를 시험이 부른다 — 쪽 이동 중 자리표시·재조회 실패 상태를 만든다.
const tableHarness = vi.hoisted(() => ({
  props: {} as { pagination?: { onPageChange: (page: number) => void }; onRetry?: () => unknown },
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, emptyMessage, keyField, pagination, onRetry }: {
    columns: Array<{ header: string; accessor: (item: Record<string, unknown>) => ReactNode }>;
    data: Array<Record<string, unknown>>;
    emptyMessage?: string;
    keyField?: string;
    pagination?: { onPageChange: (page: number) => void };
    onRetry?: () => unknown;
  }) => {
    tableHarness.props = { pagination, onRetry };
    return (
      <div>
        {data.length === 0 && emptyMessage ? <p>{emptyMessage}</p> : null}
        {data.map((item, row) => (
          // 실제 표처럼 넘겨받은 keyField 값을 행 키로 쓴다 — 시험이 그 값을 읽는다.
          <div key={row} data-testid="table-row" data-row-key={String(keyField ? item[keyField] : row)}>{columns.map((column, index) => (
            <span key={`${row}-${index}`}>{column.accessor(item)}</span>
          ))}</div>
        ))}
      </div>
    );
  },
}));

import InstitutionCodeClient, { INSTITUTION_EMPTY_MESSAGE, RECEPTION_EMPTY_MESSAGE } from '../InstitutionCodeClient';
import { ConfirmProvider } from '@/app/components/ui/confirm-modal';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

beforeEach(() => {
  confirmMode.real = false;
  purgeSessionListState();
  window.sessionStorage.clear();
});

const RECEPTION = {
  receptionKey: '20260828:A001:1',
  ocrnYmd: '20260828',
  instCd: 'A001',
  jobSn: 1,
  allInstNm: '서울특별시',
  chgSeCd: '1',
  procSe: '0',
};

/** 처리 단추의 접근성 이름 — 같은 기관의 수신 건끼리 구별되도록 발생 일자와 작업 번호를 싣는다. */
const BUTTON_NAME = '서울특별시 20260828 작업 번호 1 수신 건 처리 완료로 표시';

const renderClient = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <InstitutionCodeClient />
      </ConfirmProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  mocks.replace.mockImplementation((url: string) => {
    const next = new URL(url, 'http://localhost');
    mocks.search = next.search.replace(/^\?/, '');
    view.rerender(tree());
  });
  return view;
};

beforeEach(() => { mocks.search = ''; });

/** 수신 이력 탭으로 이동한다 — 반영 액션은 그 탭에만 있다. */
const openReceptionTab = async () => {
  fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
  await screen.findByText('서울특별시');
};

describe('기관코드 빈 상태 — 왜 비었는지 말한다(GAP-CODE-001)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    mocks.getList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.getReceptions.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
  });

  it('기관 코드와 수신 내역이 비면 이 제품에 적재 경로가 없고 데이터베이스에 직접 넣어야 한다고 말한다', async () => {
    renderClient();
    expect(await screen.findByText(INSTITUTION_EMPTY_MESSAGE)).toBeInTheDocument();
    expect(INSTITUTION_EMPTY_MESSAGE).toContain('받아 오거나 등록하는 기능이 없어');
    expect(INSTITUTION_EMPTY_MESSAGE).toContain('데이터베이스에 직접 넣어야');

    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    expect(await screen.findByText(RECEPTION_EMPTY_MESSAGE)).toBeInTheDocument();
    expect(RECEPTION_EMPTY_MESSAGE).toContain('데이터베이스에 직접 넣어야');
  });
});

// 원장의 폐지 여부는 '0' 사용 중, '1' 폐지다(V2_33 의 검사 제약). 값이 비어 있으면 폐지로 단정하지 않는다.
describe('기관코드 상태 — 원장 값대로 말한다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    mocks.getReceptions.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
  });

  it('사용 중·폐지는 원장 값으로, 값이 없으면 확인 필요라고 보인다', async () => {
    const row = (instCd: string, allInstNm: string, ablYn: string | null) => ({ instCd, allInstNm, lwtrkInstNm: allInstNm, telno: '', ablYn });
    mocks.getList.mockResolvedValue({ list: [row('C001', '대전광역시', '0'), row('C002', '옛 기관', '1'), row('C003', '값 없는 기관', null)], total: 3, totalPage: 1 });
    renderClient();

    const rows = await screen.findAllByTestId('table-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('사용 중');
    expect(rows[1]).toHaveTextContent('폐지');
    expect(rows[2]).toHaveTextContent('확인 필요');
    expect(rows[2]).not.toHaveTextContent('폐지');
  });
});

// 넘겨받은 행이 지금 조건의 결과가 아니면 실패가 0행 파일로, 이전 쪽 행이 지금 쪽으로 나간다 — 그때는 잠근다.
describe('기관코드 현재 쪽 반출 — 지금 조건의 결과일 때만 연다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    exportHarness.props = {};
  });

  it('첫 조회가 끝나기 전에는 잠그고, 확인된 0건은 잠그지 않는다', async () => {
    let resolveList!: (value: unknown) => void;
    mocks.getList.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    renderClient();
    expect(exportHarness.props['기관코드']?.disabled).toBe(true);

    resolveList({ list: [], total: 0, totalPage: 1 });
    await waitFor(() => expect(exportHarness.props['기관코드']?.disabled).toBe(false));
    expect(exportHarness.props['기관코드']?.data).toEqual([]);
  });

  it('조회가 실패하면 잠근다 — 수신 이력 탭도 같다', async () => {
    mocks.getList.mockRejectedValue(new Error('조회 실패'));
    mocks.getReceptions.mockRejectedValue(new Error('조회 실패'));
    renderClient();
    await waitFor(() => expect(mocks.getList).toHaveBeenCalled());
    expect(exportHarness.props['기관코드']?.disabled).toBe(true);

    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    await waitFor(() => expect(mocks.getReceptions).toHaveBeenCalled());
    expect(exportHarness.props['기관코드_수신이력']?.disabled).toBe(true);
  });

  const INSTITUTION = { instCd: 'B001', allInstNm: '부산광역시', lwtrkInstNm: '부산광역시', telno: '', ablYn: '0' };
  // 두 탭은 반출 잠금식을 따로 가진다 — 탭마다 같은 두 상태를 본다.
  const TAB_CASES = [
    { tab: 'list', filename: '기관코드', fetch: () => mocks.getList, row: INSTITUTION },
    { tab: 'reception', filename: '기관코드_수신이력', fetch: () => mocks.getReceptions, row: RECEPTION },
  ] as const;
  const renderTabWithFirstPage = async ({ tab, filename, fetch, row }: (typeof TAB_CASES)[number]) => {
    mocks.getList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.getReceptions.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    fetch().mockResolvedValueOnce({ list: [row], total: 25, totalPage: 3 });
    renderClient();
    if (tab === 'reception') fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    await waitFor(() => expect(exportHarness.props[filename]?.disabled).toBe(false));
    expect(exportHarness.props[filename]?.data).toHaveLength(1);
  };

  it.each(TAB_CASES)('$tab 탭: 다음 쪽 응답을 기다리는 동안 앞 쪽 행이 남아 있어도 잠근다', async (tabCase) => {
    await renderTabWithFirstPage(tabCase);
    let resolveSecond!: (page: unknown) => void;
    tabCase.fetch().mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    act(() => tableHarness.props.pagination!.onPageChange(2));
    await waitFor(() => expect(tabCase.fetch()).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    // 자리표시로 앞 쪽 행이 넘어온 상태다 — 그 행을 2쪽으로 반출하지 않는다.
    expect(exportHarness.props[tabCase.filename]?.data).toHaveLength(1);
    expect(exportHarness.props[tabCase.filename]?.disabled).toBe(true);

    resolveSecond({ list: [tabCase.row, tabCase.row], total: 25, totalPage: 3 });
    await waitFor(() => expect(exportHarness.props[tabCase.filename]?.disabled).toBe(false));
    expect(exportHarness.props[tabCase.filename]?.data).toHaveLength(2);
  });

  it.each(TAB_CASES)('$tab 탭: 다시 조회가 실패하면 앞서 받은 행이 남아 있어도 잠근다', async (tabCase) => {
    await renderTabWithFirstPage(tabCase);
    tabCase.fetch().mockRejectedValueOnce(new Error('재조회 실패'));
    await act(async () => { await tableHarness.props.onRetry!(); });
    await waitFor(() => expect(exportHarness.props[tabCase.filename]?.disabled).toBe(true));
    // 캐시된 행은 그대로 넘어오지만 지금 조건의 확인된 결과가 아니다.
    expect(exportHarness.props[tabCase.filename]?.data).toHaveLength(1);
  });

  it('수신 이력이 조회되면 그 탭의 반출을 연다', async () => {
    mocks.getList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.getReceptions.mockResolvedValue({ list: [RECEPTION], total: 1, totalPage: 1 });
    renderClient();
    await openReceptionTab();
    expect(exportHarness.props['기관코드_수신이력']?.disabled).toBe(false);
    expect(exportHarness.props['기관코드_수신이력']?.data).toHaveLength(1);
  });
});

describe('기관코드 수신 처리 — 없는 원장 반영을 약속하지 않는다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    mocks.getList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.getReceptions.mockResolvedValue({ list: [RECEPTION], total: 1, totalPage: 1 });
    mocks.process.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('확인 문구가 원장이 바뀌지 않는다는 사실을 말한다', async () => {
    renderClient();
    await openReceptionTab();

    fireEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    const message = String(mocks.confirm.mock.calls[0]![0].message);
    expect(message).toContain('서울특별시');
    expect(message).toContain('기관코드 원장은 이 동작으로 바뀌지 않으며');
    // 서버가 하지 않는 일을 약속하지 않는다.
    expect(message).not.toContain('원장에 반영합니다');
  });

  it('성공 안내도 반영했다고 말하지 않는다', async () => {
    renderClient();
    await openReceptionTab();

    fireEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));

    await waitFor(() => expect(mocks.process).toHaveBeenCalledWith({
      ocrnYmd: '20260828', instCd: 'A001', jobSn: 1,
    }));
    await waitFor(() => expect(mocks.toast)
      .toHaveBeenCalledWith('수신 내역을 처리 완료로 표시했습니다.', 'success'));
    const said = mocks.toast.mock.calls.map((c) => String(c[0])).join(' ');
    expect(said).not.toMatch(/반영되었습니다/);
  });

  it('같은 날 같은 기관의 대기 건이 여럿이면 작업 번호로 구별되고, 누른 건만 처리한다', async () => {
    mocks.getReceptions.mockResolvedValue({
      list: [RECEPTION, { ...RECEPTION, receptionKey: '20260828:A001:2', jobSn: 2 }], total: 2, totalPage: 1,
    });
    renderClient();
    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    await screen.findAllByText('서울특별시');

    // 행 키는 수신 한 건의 식별자다 — 작업 번호만 쓰면 기관이 다른 같은 번호 행끼리 겹친다.
    const rows = screen.getAllByTestId('table-row');
    expect(rows.map((row) => row.getAttribute('data-row-key'))).toEqual(['20260828:A001:1', '20260828:A001:2']);
    // 처리 단추가 없는 조회 전용 담당자도 두 건을 가르도록 각 행에 작업 번호가 보인다.
    expect(within(rows[0]!).getByText('1')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: BUTTON_NAME })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '서울특별시 20260828 작업 번호 2 수신 건 처리 완료로 표시' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(String(mocks.confirm.mock.calls[0]![0].message)).toContain('발생 일자 20260828, 작업 번호 2');
    await waitFor(() => expect(mocks.process).toHaveBeenCalledWith({ ocrnYmd: '20260828', instCd: 'A001', jobSn: 2 }));
    expect(mocks.process).toHaveBeenCalledTimes(1);
  });

  it('처리하는 동안 누른 건을 진행 중으로 알리고, 재조회로 완료가 보일 때까지 다시 누를 수 없다', async () => {
    const SECOND = { ...RECEPTION, receptionKey: '20260828:A001:2', jobSn: 2 };
    const PENDING_NAME = '서울특별시 20260828 작업 번호 1 수신 건 처리 완료 표시 중…';
    const SECOND_NAME = '서울특별시 20260828 작업 번호 2 수신 건 처리 완료로 표시';
    let resolveProcess!: () => void;
    mocks.process.mockReturnValueOnce(new Promise<void>((resolve) => { resolveProcess = resolve; }));
    mocks.getReceptions.mockResolvedValue({ list: [RECEPTION, SECOND], total: 2, totalPage: 1 });
    renderClient();
    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    await screen.findAllByText('서울특별시');

    fireEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));

    const pending = await screen.findByRole('button', { name: PENDING_NAME });
    // 잠금은 aria-disabled 다 — 확인 창이 닫힐 때 초점을 받아야 하므로 disabled 로 잠그지 않는다.
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    expect(pending).toHaveAttribute('aria-busy', 'true');
    expect(pending).toHaveTextContent('처리 완료 표시 중…');
    // 한 번에 한 건만 처리한다 — 다른 건의 단추도 함께 잠기고, 잠긴 동안 누른 것은 확인 창도 요청도 내지 않는다.
    expect(screen.getByRole('button', { name: SECOND_NAME })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(pending);
    fireEvent.click(screen.getByRole('button', { name: SECOND_NAME }));
    await waitFor(() => expect(mocks.process).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);

    // 서버 처리가 끝나도, 재조회가 행을 '완료'로 바꾸기 전에는 잠금을 풀지 않는다.
    let resolveRefetch!: (page: unknown) => void;
    mocks.getReceptions.mockReturnValueOnce(new Promise((resolve) => { resolveRefetch = resolve; }));
    resolveProcess();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('수신 내역을 처리 완료로 표시했습니다.', 'success'));
    await waitFor(() => expect(mocks.getReceptions).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: PENDING_NAME })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: SECOND_NAME })).toHaveAttribute('aria-disabled', 'true');

    resolveRefetch({ list: [{ ...RECEPTION, procSe: '1' }, SECOND], total: 2, totalPage: 1 });
    await waitFor(() => expect(screen.queryByRole('button', { name: /작업 번호 1 수신 건/ })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: SECOND_NAME })).not.toHaveAttribute('aria-disabled');
    expect(mocks.process).toHaveBeenCalledTimes(1);
  });

  it('키보드로 확정한 뒤 요청이 늦게 실패해도 초점이 같은 행의 처리 단추로 돌아온다', async () => {
    confirmMode.real = true;
    const PENDING_NAME = '서울특별시 20260828 작업 번호 1 수신 건 처리 완료 표시 중…';
    let rejectProcess!: (error: Error) => void;
    mocks.process.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { rejectProcess = reject; }));
    const user = userEvent.setup();
    renderClient();
    await openReceptionTab();

    screen.getByRole('button', { name: BUTTON_NAME }).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: '수신 내역 처리 완료' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '취소' })).toHaveFocus());
    await user.tab();
    expect(within(dialog).getByRole('button', { name: '처리 완료로 표시' })).toHaveFocus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(mocks.process).toHaveBeenCalledTimes(1));
    // 요청이 진행 중인 동안에도 초점은 잠긴 그 단추에 있다.
    const pending = screen.getByRole('button', { name: PENDING_NAME });
    await waitFor(() => expect(pending).toHaveFocus());
    expect(pending).toHaveAttribute('aria-disabled', 'true');

    act(() => rejectProcess(new Error('처리 실패')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('처리 완료 표시 중 오류가 발생했습니다.', 'error'));
    const restored = screen.getByRole('button', { name: BUTTON_NAME });
    expect(restored).not.toHaveAttribute('aria-disabled');
    expect(restored).toHaveFocus();
  });

  it('확인을 취소하면 아무것도 보내지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient();
    await openReceptionTab();

    fireEvent.click(screen.getByRole('button', { name: BUTTON_NAME }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.process).not.toHaveBeenCalled();
  });

  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 종전에는 조회만 맡은 담당자에게도 처리 완료가 보였고 누르면 403 이었다.
  it('조회 권한만 있으면 처리 완료 버튼을 보이지 않는다 — 수신 이력과 처리 상태는 그대로 읽힌다', async () => {
    auth.permissions = ['INST_CODE_READ'];
    renderClient();
    await openReceptionTab();

    expect(screen.getByText('대기', { ignore: 'option, script, style' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: BUTTON_NAME })).not.toBeInTheDocument();
  });
});

describe('기관코드 변경 구분 — 모르는 값을 지어내지 않는다', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    mocks.getList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.process.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it('알 수 없는 변경 구분은 원문 그대로 보여 준다 — 종전에는 전부 신규로 떨어졌다', async () => {
    /*
     * chgSeCd 의 값 도메인은 확정돼 있지 않다. 종전 `typeMap[x] || typeMap['1']` 은 서버가
     * 무엇을 보내든 '신규' 로 표시해, 근거 없는 값을 실측값처럼 보이게 만들었다.
     */
    mocks.getReceptions.mockResolvedValue({
      list: [{ ...RECEPTION, chgSeCd: 'I' }], total: 1, totalPage: 1,
    });
    renderClient();
    await openReceptionTab();

    expect(screen.getByText('I')).toBeInTheDocument();
    expect(screen.queryByText('신규')).not.toBeInTheDocument();
  });

  it('아는 값은 그대로 라벨로 보여 준다', async () => {
    mocks.getReceptions.mockResolvedValue({
      list: [{ ...RECEPTION, chgSeCd: '2' }], total: 1, totalPage: 1,
    });
    renderClient();
    await openReceptionTab();

    expect(screen.getByText('수정')).toBeInTheDocument();
  });
});

describe('기관코드 탭 URL 동기화', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = FULL_PERMISSIONS;
    mocks.search = '';
    mocks.getList.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    mocks.getReceptions.mockResolvedValue({ list: [RECEPTION], total: 1, totalPage: 1 });
  });

  it('단독 화면에서는 tab=reception 쿼리로 수신 이력 탭을 동기화하고 복원한다', async () => {
    mocks.search = 'tab=reception';
    renderClient();

    expect(await screen.findByText('서울특별시')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /수신 이력/ })).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(screen.getByRole('tab', { name: /기관 목록/ }));
    expect(mocks.replace).toHaveBeenLastCalledWith('/admin/system/codes/institution', { scroll: false });

    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    expect(mocks.replace).toHaveBeenLastCalledWith('/admin/system/codes/institution?tab=reception', { scroll: false });
  });

  it('허브에 embedded 된 경우에는 바깥 ?tab=INSTITUTION 을 건드리지 않고 로컬 상태로 탭을 바꾼다', async () => {
    mocks.search = 'tab=INSTITUTION';
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <InstitutionCodeClient embedded />
        </ConfirmProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByRole('tab', { name: /기관 목록/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));

    expect(await screen.findByText('서울특별시')).toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
