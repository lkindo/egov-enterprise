import { Suspense } from 'react';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AddressBookListClient from '../select-address-book-list/AddressBookListClient';

const mocks = vi.hoisted(() => ({ getAddressBooks: vi.fn() }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['ADBK_READ'], authorizationVersion: 'v1' } }) }));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('@/services/business/user/addressbook/AddressbookUserService', () => ({
  addressbookUserService: { getAddressBooks: mocks.getAddressBooks, deleteAddressBook: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/lib/safe-error-log', () => ({ logErrorSafely: vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ filter, children }: { filter?: ReactNode; children?: ReactNode }) => <main>{filter}{children}</main>,
}));
vi.mock('@/app/components/ui/data-export-excel', () => ({ DataExportExcel: () => null }));
// 표가 받은 목록·조회 중·오류를 그대로 드러내고, 쪽 이동만 흉내 낸다.
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ data, loading, error, pagination }: {
    data: { adbkSn: number; adbkNm: string }[];
    loading: boolean;
    error: Error | null;
    pagination: { onPageChange: (page: number) => void };
  }) => (
    <div>
      <p data-testid="table-state">{loading ? '조회 중' : '조회 끝'}{error ? ' 오류' : ''}</p>
      <ul>{data.map((item) => <li key={item.adbkSn}>{item.adbkNm}</li>)}</ul>
      <button type="button" onClick={() => pagination.onPageChange(2)}>2 페이지로</button>
      <button type="button" onClick={() => pagination.onPageChange(3)}>3 페이지로</button>
    </div>
  ),
}));

type Row = { adbkSn: number; adbkNm: string; rlsScopeCd: string; wrterId: string; crtDt: string };
type Page = { list: Row[]; total: number; totalPage: number };

function deferredPage() {
  let resolve!: (value: Page) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Page>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const page = (adbkSn: number, adbkNm: string): Page => ({
  list: [{ adbkSn, adbkNm, rlsScopeCd: 'PRIVATE', wrterId: 'user', crtDt: '2026-12-01T09:00:00' }],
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
    mocks.getAddressBooks.mockReset();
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
