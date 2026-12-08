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
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getList: vi.fn(),
  getReceptions: vi.fn(),
  process: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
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
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ title, actions, filter, children }: {
    title: string; actions?: ReactNode; filter?: ReactNode; children: ReactNode;
  }) => <main><h1>{title}</h1>{actions}{filter}{children}</main>,
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, emptyMessage, keyField }: {
    columns: Array<{ header: string; accessor: (item: Record<string, unknown>) => ReactNode }>;
    data: Array<Record<string, unknown>>;
    emptyMessage?: string;
    keyField?: string;
  }) => (
    <div>
      {data.length === 0 && emptyMessage ? <p>{emptyMessage}</p> : null}
      {data.map((item, row) => (
        // 실제 표처럼 넘겨받은 keyField 값을 행 키로 쓴다 — 시험이 그 값을 읽는다.
        <div key={row} data-testid="table-row" data-row-key={String(keyField ? item[keyField] : row)}>{columns.map((column, index) => (
          <span key={`${row}-${index}`}>{column.accessor(item)}</span>
        ))}</div>
      ))}
    </div>
  ),
}));

import InstitutionCodeClient, { INSTITUTION_EMPTY_MESSAGE, RECEPTION_EMPTY_MESSAGE } from '../InstitutionCodeClient';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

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
  return render(
    <QueryClientProvider client={client}>
      <InstitutionCodeClient />
    </QueryClientProvider>,
  );
};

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

    expect(screen.getByText('대기')).toBeInTheDocument();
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
