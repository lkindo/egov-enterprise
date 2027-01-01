import { Suspense } from 'react';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AddressBookListClient from '../select-address-book-list/AddressBookListClient';

const mocks = vi.hoisted(() => ({
  getAddressBooks: vi.fn(),
  deleteAddressBook: vi.fn(),
  confirm: vi.fn(),
  createAddressBook: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-1', permissions: ['ADBK_READ', 'ADBK_CREATE', 'ADBK_DELETE'], authorizationVersion: 'v1' } }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('@/services/business/user/addressbook/AddressbookUserService', () => ({
  addressbookUserService: {
    getAddressBooks: mocks.getAddressBooks,
    deleteAddressBook: mocks.deleteAddressBook,
    getAddressBook: async () => ({ adbkNm: '주소록', editToken: 'token' }),
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/lib/safe-error-log', () => ({ logErrorSafely: vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, filter, children }: { actions?: ReactNode; filter?: ReactNode; children?: ReactNode }) => (
    <main>{actions}{filter}{children}</main>
  ),
}));
// 실제 등록 창처럼 저장 응답을 기다린 뒤, 저장을 누른 때 받은 완료 콜백을 부른다 — 그 사이 목록이 다시 그려져도 콜백은 옛것이다.
vi.mock('../AddressBookCreateDialog', () => ({
  AddressBookCreateDialog: ({ onCreated }: { onCreated: () => void }) => (
    <button type="button" onClick={() => { void mocks.createAddressBook().then(onCreated); }}>등록 저장</button>
  ),
}));
vi.mock('@/app/components/ui/data-export-excel', () => ({ DataExportExcel: () => null }));
// 표가 받은 목록·조회 중·오류를 그대로 드러내고, 쪽 이동과 마지막 열(관리 — 삭제 단추)만 흉내 낸다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data, loading, error, pagination }: {
    columns: { accessor: (item: { adbkSn: number; adbkNm: string }) => ReactNode }[];
    data: { adbkSn: number; adbkNm: string }[];
    loading: boolean;
    error: Error | null;
    pagination: { onPageChange: (page: number) => void };
  }) => (
    <div>
      <p data-testid="table-state">{loading ? '조회 중' : '조회 끝'}{error ? ' 오류' : ''}</p>
      <ul>{data.map((item) => <li key={item.adbkSn}>{item.adbkNm}{columns[columns.length - 1]?.accessor(item)}</li>)}</ul>
      <button type="button" onClick={() => pagination.onPageChange(1)}>1 페이지로</button>
      <button type="button" onClick={() => pagination.onPageChange(2)}>2 페이지로</button>
      <button type="button" onClick={() => pagination.onPageChange(3)}>3 페이지로</button>
    </div>
  ),
}));

type Row = { adbkSn: number; adbkNm: string; rlsScopeCd: string; wrterId: string; frstRgtrId: string; crtDt: string };
type Page = { list: Row[]; total: number; totalPage: number };

function deferredPage() {
  let resolve!: (value: Page) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Page>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const page = (adbkSn: number, adbkNm: string): Page => ({
  list: [{ adbkSn, adbkNm, rlsScopeCd: 'PRIVATE', wrterId: 'user', frstRgtrId: 'user-1', crtDt: '2026-12-01T09:00:00' }],
  total: 30,
  totalPage: 3,
});

async function renderWithTwoPendingRequests() {
  const second = deferredPage();
  const third = deferredPage();
  mocks.getAddressBooks.mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
  const initialData = page(1, '1쪽 주소록');
  const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
  render(
    <Suspense fallback={null}>
      <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
    </Suspense>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '2 페이지로' }));
  fireEvent.click(screen.getByRole('button', { name: '3 페이지로' }));
  expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2);
  return { second, third };
}

/**
 * 이 화면은 조회 함수를 직접 부른다. 쪽을 잇달아 옮기면 두 요청이 함께 떠 있고, 응답은 보낸 순서대로 오지 않는다.
 * 화면이 보이는 쪽 번호는 마지막에 누른 쪽이므로, 표의 내용도 마지막 요청의 것이어야 한다.
 */
describe('AddressBookListClient 늦게 온 조회 응답', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    mocks.getAddressBooks.mockReset();
    mocks.deleteAddressBook.mockReset();
    mocks.confirm.mockReset();
    mocks.createAddressBook.mockReset();
  });

  // 마지막 쪽이 비면 표가 스스로 앞 쪽으로 옮긴다(쪽 이동 처리기를 부른다). 등록 창이 저장을 기다리는 동안 그 일이 일어나면
  //   창의 완료 콜백은 옮기기 전의 쪽을 쥐고 있다.
  it('등록을 기다리는 동안 표가 쪽을 옮기면, 등록 뒤와 그다음 삭제 뒤에도 지금 쪽을 다시 읽는다 — 창이 쥔 옛 쪽으로 되돌리지 않는다', async () => {
    let finishCreate!: () => void;
    mocks.createAddressBook.mockReturnValue(new Promise<void>((resolve) => { finishCreate = resolve; }));
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteAddressBook.mockResolvedValue(undefined);
    mocks.getAddressBooks.mockResolvedValue(page(1, '1쪽 주소록'));
    const initialData = page(2, '2쪽 주소록');
    const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
    render(
      <Suspense fallback={null}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 2, searchWrd: '' }} />
      </Suspense>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '주소록 등록' }));
    fireEvent.click(screen.getByRole('button', { name: '등록 저장' }));
    fireEvent.click(screen.getByRole('button', { name: '1 페이지로' }));
    expect(await screen.findByText('1쪽 주소록')).toBeInTheDocument();
    expect(mocks.getAddressBooks).toHaveBeenCalledTimes(1);

    await act(async () => { finishCreate(); });
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, searchWrd: '' }));

    fireEvent.click(screen.getByRole('button', { name: '1쪽 주소록 주소록 삭제' }));
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(3));
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, searchWrd: '' }));
    expect(mocks.getAddressBooks).not.toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
  });

  it('삭제를 기다리는 동안 쪽을 옮기면, 삭제 뒤에는 옮긴 쪽을 다시 읽는다 — 삭제를 누른 쪽으로 표를 되돌리지 않는다', async () => {
    let finishDelete!: () => void;
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteAddressBook.mockReturnValue(new Promise<void>((resolve) => { finishDelete = resolve; }));
    const movedPage = deferredPage();
    const afterDelete = deferredPage();
    mocks.getAddressBooks.mockReturnValueOnce(movedPage.promise).mockReturnValueOnce(afterDelete.promise);
    const initialData = page(1, '1쪽 주소록');
    const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
    render(
      <Suspense fallback={null}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '1쪽 주소록 주소록 삭제' }));
    await waitFor(() => expect(mocks.deleteAddressBook).toHaveBeenCalledWith(1, 'token'));
    fireEvent.click(screen.getByRole('button', { name: '2 페이지로' }));
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));

    await act(async () => { finishDelete(); });
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, searchWrd: '' }));

    // 삭제 뒤의 조회가 마지막 요청이다. 쪽을 옮기며 보낸 앞 요청이 더 늦게 와도 표는 마지막 요청의 것이다.
    await act(async () => { afterDelete.resolve(page(2, '2쪽 주소록(삭제 뒤)')); });
    await act(async () => { movedPage.resolve(page(2, '2쪽 주소록(삭제 전)')); });
    expect(screen.getByText('2쪽 주소록(삭제 뒤)')).toBeInTheDocument();
    expect(screen.queryByText('1쪽 주소록')).toBeNull();
    expect(screen.getByTestId('table-state')).toHaveTextContent(/^조회 끝$/);
  });

  it('뒤 요청보다 늦게 온 앞 요청의 목록으로 표를 덮어쓰지 않는다', async () => {
    const { second, third } = await renderWithTwoPendingRequests();

    await act(async () => { third.resolve(page(3, '3쪽 주소록')); });
    await act(async () => { second.resolve(page(2, '2쪽 주소록')); });

    expect(screen.getByText('3쪽 주소록')).toBeInTheDocument();
    expect(screen.queryByText('2쪽 주소록')).toBeNull();
    expect(screen.getByTestId('table-state')).toHaveTextContent('조회 끝');
  });

  it('뒤 요청보다 늦게 온 앞 요청의 실패를 지금 목록의 오류로 보이지 않는다', async () => {
    const { second, third } = await renderWithTwoPendingRequests();

    await act(async () => { third.resolve(page(3, '3쪽 주소록')); });
    await act(async () => { second.reject(new Error('timeout')); });

    expect(screen.getByText('3쪽 주소록')).toBeInTheDocument();
    expect(screen.getByTestId('table-state')).toHaveTextContent(/^조회 끝$/);
  });

  it('앞 요청이 먼저 끝나도 뒤 요청이 끝나기 전에는 조회 중을 풀지 않는다', async () => {
    const { second, third } = await renderWithTwoPendingRequests();

    await act(async () => { second.resolve(page(2, '2쪽 주소록')); });
    expect(screen.getByTestId('table-state')).toHaveTextContent('조회 중');
    expect(screen.queryByText('2쪽 주소록')).toBeNull();

    await act(async () => { third.resolve(page(3, '3쪽 주소록')); });
    expect(screen.getByTestId('table-state')).toHaveTextContent(/^조회 끝$/);
    expect(screen.getByText('3쪽 주소록')).toBeInTheDocument();
  });
});
