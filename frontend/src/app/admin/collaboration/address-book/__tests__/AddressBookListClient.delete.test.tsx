import { Suspense } from 'react';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AddressBookListClient from '../select-address-book-list/AddressBookListClient';

const mocks = vi.hoisted(() => ({
  permissions: ['ADBK_CREATE', 'ADBK_DELETE'] as string[],
  confirm: vi.fn(),
  deleteAddressBook: vi.fn(),
  getAddressBooks: vi.fn(),
  toast: vi.fn(),
  columnHeaders: [] as unknown[],
  exportHeaders: [] as { label: string; key: string }[],
  exportDisabled: undefined as boolean | undefined,
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }) }));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

vi.mock('@/services/business/user/addressbook/AddressbookUserService', () => ({
  addressbookUserService: {
    deleteAddressBook: mocks.deleteAddressBook,
    getAddressBooks: mocks.getAddressBooks,
  },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({
  useConfirm: () => mocks.confirm,
}));

vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, filter, toolbarActions, children }: { actions?: ReactNode; filter?: ReactNode; toolbarActions?: ReactNode; children?: ReactNode }) => (
    <main>{actions}{filter}{toolbarActions}{children}</main>
  ),
}));

vi.mock('@/app/components/ui/data-export-excel', () => ({
  DataExportExcel: ({ headers, disabled }: { headers: { label: string; key: string }[]; disabled?: boolean }) => {
    mocks.exportHeaders = headers;
    mocks.exportDisabled = disabled;
    return null;
  },
}));

vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data }: any) => {
    mocks.columnHeaders = columns.map((column: any) => column.header);
    return (
      <div>
        {data.map((item: any, rowIndex: number) => (
          <div key={item.adbkSn}>
            {columns.map((column: any, columnIndex: number) => (
              <span key={columnIndex}>{column.accessor(item, rowIndex)}</span>
            ))}
          </div>
        ))}
      </div>
    );
  },
}));

const addressBook = {
  adbkSn: 7,
  adbkNm: '보존할 주소록',
  rlsScopeCd: 'G',
  crtDt: '2026-08-26T00:00:00',
  wrterId: 'user-1',
};

function renderClient(initialData: { list: (typeof addressBook)[]; total: number; totalPage: number; fetchError?: string } = { list: [addressBook], total: 1, totalPage: 1 }) {
  const dataPromise = Object.assign(Promise.resolve(initialData), {
    status: 'fulfilled' as const,
    value: initialData,
  });
  return render(
    <Suspense fallback={<span>주소록 로딩</span>}>
      <AddressBookListClient
        dataPromise={dataPromise}
        initialParams={{ pageNo: 1, searchWrd: '' }}
      />
    </Suspense>,
  );
}

describe('AddressBookListClient delete guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.columnHeaders = [];
    mocks.exportHeaders = [];
    mocks.permissions = ['ADBK_CREATE', 'ADBK_DELETE'];
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteAddressBook.mockResolvedValue(undefined);
    mocks.getAddressBooks.mockResolvedValue({ list: [addressBook], total: 1, totalPage: 1 });
  });

  it.each([
    { permissions: ['ADBK_READ'], create: false, remove: false },
    { permissions: ['ADBK_CREATE'], create: true, remove: false },
    { permissions: ['ADBK_DELETE'], create: false, remove: true },
  ])('목록은 각 행위 권한으로 등록·삭제를 표시한다: $permissions', ({ permissions, create, remove }) => {
    mocks.permissions = permissions;
    renderClient();
    expect(screen.queryByRole('button', { name: '주소록 등록' }) !== null).toBe(create);
    expect(screen.queryByRole('button', { name: '보존할 주소록 주소록 삭제' }) !== null).toBe(remove);
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
  });

  // 공개 범위는 서버가 열람 판정에 쓰지 않는다 — 표·내보내기에 열로 두면 공유된다고 읽힌다.
  it('목록 표와 내보내기에 공개 범위 열을 두지 않는다', () => {
    renderClient();
    expect(screen.getByText('보존할 주소록')).toBeInTheDocument();
    expect(mocks.columnHeaders).toEqual(['번호', '주소록 명칭', '등록일자', '관리']);
    expect(mocks.exportHeaders.map((header) => header.key)).toEqual(['adbkSn', 'adbkNm', 'crtDt']);
    expect(screen.queryByText('G')).toBeNull();
  });

  it('같은 tick의 삭제 재요청을 막고 실패 후 행과 제어를 복구한다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    const pendingDelete = new Promise<void>((_, reject) => {
      rejectDelete = reject;
    });
    mocks.deleteAddressBook.mockReturnValue(pendingDelete);
    renderClient();
    const remove = screen.getByRole('button', { name: '보존할 주소록 주소록 삭제' });

    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });

    await waitFor(() => expect(mocks.deleteAddressBook).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(remove).toHaveAccessibleName('보존할 주소록 주소록 삭제 중');

    rejectDelete(new Error('삭제 서버 오류'));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('삭제에 실패했습니다.', 'error'));
    expect(screen.getByText('보존할 주소록')).toBeInTheDocument();
    expect(remove).not.toBeDisabled();
  });
});

// 내보내기는 넘겨받은 행 그대로 파일을 만든다 — 지금 조건의 결과가 아닌 행(재조회 중·실패)이면 잠근다.
describe('AddressBookListClient 내보내기 잠금', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exportDisabled = undefined;
    mocks.permissions = ['ADBK_READ'];
  });

  it('조회된 행과 확인된 0건은 내보낼 수 있다', () => {
    const { unmount } = renderClient();
    expect(mocks.exportDisabled).toBe(false);
    unmount();

    renderClient({ list: [], total: 0, totalPage: 0 });
    expect(mocks.exportDisabled).toBe(false);
  });

  it('첫 조회가 실패했으면 머리글만 있는 파일을 내보내지 않는다', () => {
    renderClient({ list: [], total: 0, totalPage: 0, fetchError: '주소록 목록을 불러오지 못했습니다.' });
    expect(mocks.exportDisabled).toBe(true);
  });

  it('재조회 중에는 이전 행을 내보내지 않고, 실패하면 잠근 채 둔다', async () => {
    let rejectFetch!: (reason?: unknown) => void;
    mocks.getAddressBooks.mockReturnValueOnce(new Promise((_, reject) => { rejectFetch = reject; }));
    renderClient();
    expect(mocks.exportDisabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '주소록 목록 새로고침' }));
    await waitFor(() => expect(mocks.exportDisabled).toBe(true));

    // 실패 뒤에도 표에는 이전 행이 남지만, 그 행은 지금 조건의 결과라고 확인된 것이 아니다.
    await act(async () => { rejectFetch(new Error('조회 서버 오류')); });
    expect(screen.getByText('보존할 주소록')).toBeInTheDocument();
    expect(mocks.exportDisabled).toBe(true);

    mocks.getAddressBooks.mockResolvedValueOnce({ list: [addressBook], total: 1, totalPage: 1 });
    fireEvent.click(screen.getByRole('button', { name: '주소록 목록 새로고침' }));
    await waitFor(() => expect(mocks.exportDisabled).toBe(false));
  });

  // 조회가 겹치면 가장 나중에 시작한 조회만 목록·오류·잠금을 정한다.
  const page = (adbkSn: number, adbkNm: string) => ({ list: [{ ...addressBook, adbkSn, adbkNm }], total: 1, totalPage: 1 });

  it('겹친 조회에서 앞선 조회가 먼저 끝나도 나중 조회가 끝날 때까지 잠그고 앞선 행을 넣지 않는다', async () => {
    let resolveEarlier!: (value: unknown) => void;
    let resolveLater!: (value: unknown) => void;
    mocks.getAddressBooks
      .mockReturnValueOnce(new Promise((resolve) => { resolveEarlier = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveLater = resolve; }));
    renderClient();
    const refresh = screen.getByRole('button', { name: '주소록 목록 새로고침' });

    fireEvent.click(refresh);
    fireEvent.click(refresh);
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));
    expect(mocks.exportDisabled).toBe(true);

    await act(async () => { resolveEarlier(page(8, '앞선 조회의 주소록')); });
    expect(screen.queryByText('앞선 조회의 주소록')).toBeNull();
    expect(mocks.exportDisabled).toBe(true);

    await act(async () => { resolveLater(page(9, '나중 조회의 주소록')); });
    expect(screen.getByText('나중 조회의 주소록')).toBeInTheDocument();
    expect(mocks.exportDisabled).toBe(false);
  });

  it('나중 조회가 먼저 성공한 뒤 앞선 조회가 늦게 실패해도 받은 행을 그대로 내보낼 수 있다', async () => {
    let rejectEarlier!: (reason?: unknown) => void;
    let resolveLater!: (value: unknown) => void;
    mocks.getAddressBooks
      .mockReturnValueOnce(new Promise((_, reject) => { rejectEarlier = reject; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveLater = resolve; }));
    renderClient();
    const refresh = screen.getByRole('button', { name: '주소록 목록 새로고침' });

    fireEvent.click(refresh);
    fireEvent.click(refresh);
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));

    await act(async () => { resolveLater(page(9, '나중 조회의 주소록')); });
    expect(mocks.exportDisabled).toBe(false);

    await act(async () => { rejectEarlier(new Error('늦게 온 실패')); });
    expect(screen.getByText('나중 조회의 주소록')).toBeInTheDocument();
    expect(mocks.exportDisabled).toBe(false);
  });

  it('나중 조회가 먼저 성공한 뒤 앞선 조회가 늦게 성공해도 나중 조회의 행이 남는다', async () => {
    let resolveEarlier!: (value: unknown) => void;
    let resolveLater!: (value: unknown) => void;
    mocks.getAddressBooks
      .mockReturnValueOnce(new Promise((resolve) => { resolveEarlier = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveLater = resolve; }));
    renderClient();
    const refresh = screen.getByRole('button', { name: '주소록 목록 새로고침' });

    fireEvent.click(refresh);
    fireEvent.click(refresh);
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));

    await act(async () => { resolveLater(page(9, '나중 조회의 주소록')); });
    await act(async () => { resolveEarlier(page(8, '앞선 조회의 주소록')); });
    expect(screen.getByText('나중 조회의 주소록')).toBeInTheDocument();
    expect(screen.queryByText('앞선 조회의 주소록')).toBeNull();
    expect(mocks.exportDisabled).toBe(false);
  });
});
