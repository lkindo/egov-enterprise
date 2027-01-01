import { Suspense } from 'react';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AddressBookListClient from '../select-address-book-list/AddressBookListClient';

const mocks = vi.hoisted(() => ({
  userId: 'user-1',
  authVersion: 'v1',
  permissions: ['ADBK_CREATE', 'ADBK_DELETE'] as string[],
  confirm: vi.fn(),
  deleteAddressBook: vi.fn(),
  getAddressBooks: vi.fn(),
  getAddressBook: vi.fn(),
  toast: vi.fn(),
  columnHeaders: [] as unknown[],
  exportHeaders: [] as { label: string; key: string }[],
  exportData: [] as unknown[],
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: mocks.userId, permissions: mocks.permissions, authorizationVersion: mocks.authVersion } }) }));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

vi.mock('@/services/business/user/addressbook/AddressbookUserService', () => ({
  addressbookUserService: {
    deleteAddressBook: mocks.deleteAddressBook,
    getAddressBooks: mocks.getAddressBooks,
    getAddressBook: mocks.getAddressBook,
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
  DataExportExcel: ({ data, headers }: { data: unknown[]; headers: { label: string; key: string }[] }) => {
    mocks.exportData = data;
    mocks.exportHeaders = headers;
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
  frstRgtrId: 'user-1',
};

function renderClient() {
  const initialData = {
    list: [{ ...addressBook, wrterId: mocks.userId, frstRgtrId: mocks.userId }],
    total: 1,
    totalPage: 1,
    ownerUserId: mocks.userId,
  };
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
    window.sessionStorage.clear();
    vi.clearAllMocks();
    mocks.userId = 'user-1';
    mocks.authVersion = 'v1';
    mocks.columnHeaders = [];
    mocks.exportHeaders = [];
    mocks.exportData = [];
    mocks.permissions = ['ADBK_READ', 'ADBK_CREATE', 'ADBK_DELETE'];
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteAddressBook.mockResolvedValue(undefined);
    mocks.getAddressBooks.mockResolvedValue({ list: [addressBook], total: 1, totalPage: 1 });
    mocks.getAddressBook.mockImplementation(async (adbkSn: number) => ({ ...addressBook, adbkSn, editToken: `token-${adbkSn}` }));
  });

  it.each([
    { permissions: ['ADBK_READ'], create: false, remove: false },
    { permissions: ['ADBK_READ', 'ADBK_CREATE'], create: true, remove: false },
    { permissions: ['ADBK_READ', 'ADBK_DELETE'], create: false, remove: true },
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
    expect(mocks.columnHeaders).toEqual(['주소록 명칭', '등록일자', '관리']);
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

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('삭제 서버 오류', 'error'));
    expect(screen.getByText('보존할 주소록')).toBeInTheDocument();
    expect(remove).not.toBeDisabled();
  });

  it('지울 주소록을 먼저 읽어 그 이름으로 확인하고, 확인하는 동안 바뀌어 거절되면(409) 사유를 알리고 목록을 다시 읽는다', async () => {
    mocks.getAddressBook.mockResolvedValueOnce({ ...addressBook, adbkNm: '방금 바뀐 이름', editToken: 'token-seen' });
    mocks.deleteAddressBook.mockRejectedValueOnce({ response: { status: 409, data: { message: '주소록이 변경되었습니다.' } } });
    renderClient();

    fireEvent.click(screen.getByRole('button', { name: '보존할 주소록 주소록 삭제' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('주소록이 변경되었습니다.', 'error'));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('방금 바뀐 이름') }));
    expect(mocks.deleteAddressBook).toHaveBeenCalledWith(7, 'token-seen');
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(1));
  });

  it('다른 사람이 먼저 지운 주소록이면(404) 사유를 알리고 목록을 다시 읽는다', async () => {
    mocks.getAddressBook.mockRejectedValueOnce({ response: { status: 404, data: { message: '주소록을 찾을 수 없습니다.' } } });
    renderClient();

    fireEvent.click(screen.getByRole('button', { name: '보존할 주소록 주소록 삭제' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('주소록을 찾을 수 없습니다.', 'error'));
    expect(mocks.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(1));
  });

  it('읽는 동안 삭제 권한을 잃으면 확인 창을 열지 않는다', async () => {
    let finishRead!: (value: unknown) => void;
    mocks.getAddressBook.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    const initialData = { list: [addressBook], total: 1, totalPage: 1, ownerUserId: 'user-1' };
    const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
    const client = () => (
      <Suspense fallback={null}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>
    );
    const view = render(client());
    fireEvent.click(screen.getByRole('button', { name: '보존할 주소록 주소록 삭제' }));
    await waitFor(() => expect(mocks.getAddressBook).toHaveBeenCalledWith(7));

    mocks.permissions = ['ADBK_READ'];
    mocks.authVersion = 'v2';
    view.rerender(client());
    await act(async () => { finishRead({ ...addressBook, editToken: 'token-7' }); });

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
  });

  it('전체 주소록 보기에서 소유자 열을 표시하고 ADBK_DELETE_ALL 없는 계정은 타인 행 삭제를 숨긴다', async () => {
    mocks.userId = 'admin-1';
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE'];
    mocks.getAddressBooks.mockResolvedValue({
      list: [
        { ...addressBook, adbkSn: 7, adbkNm: '내 주소록', wrterId: 'admin-1', frstRgtrId: 'admin-1' },
        { ...addressBook, adbkSn: 8, adbkNm: '타인 주소록', wrterId: 'other-1', frstRgtrId: 'other-1' },
      ],
      total: 2,
      totalPage: 1,
    });
    renderClient();

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));

    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledWith(expect.objectContaining({ scope: 'all', page: 1 })));
    expect(await screen.findByText('타인 주소록')).toBeInTheDocument();
    expect(mocks.columnHeaders).toEqual(['주소록 명칭', '소유자', '등록일자', '관리']);
    expect(mocks.exportHeaders.map((header) => header.key)).toEqual(['adbkSn', 'adbkNm', 'frstRgtrId', 'crtDt']);
    expect(screen.getByRole('button', { name: '내 주소록 주소록 삭제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '타인 주소록 주소록 삭제' })).not.toBeInTheDocument();
  });

  it('ADBK_DELETE 와 ADBK_DELETE_ALL 을 모두 보유하면 전체 보기에서 타인 행을 삭제할 수 있으며 확인 문구에 소유자를 표시한다', async () => {
    mocks.userId = 'admin-1';
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE', 'ADBK_DELETE_ALL'];
    mocks.getAddressBooks.mockResolvedValue({
      list: [{ ...addressBook, adbkSn: 8, adbkNm: '타인 주소록', wrterId: 'other-1', frstRgtrId: 'other-1' }],
      total: 1,
      totalPage: 1,
    });
    renderClient();

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));
    const deleteBtn = await screen.findByRole('button', { name: '타인 주소록 주소록 삭제' });
    fireEvent.click(deleteBtn);

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('other-1') }),
    ));
    await waitFor(() => expect(mocks.deleteAddressBook).toHaveBeenCalledWith(8, 'token-8'));
  });

  it('ADBK_DELETE 없이 ADBK_DELETE_ALL 만 있으면 삭제 버튼을 표시하지 않는다', async () => {
    mocks.userId = 'admin-1';
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE_ALL'];
    mocks.getAddressBooks.mockResolvedValue({
      list: [{ ...addressBook, adbkSn: 8, adbkNm: '타인 주소록', wrterId: 'other-1', frstRgtrId: 'other-1' }],
      total: 1,
      totalPage: 1,
    });
    renderClient();

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));
    expect(await screen.findByText('타인 주소록')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '타인 주소록 주소록 삭제' })).not.toBeInTheDocument();
  });

  it('전체 주소록에서 내 주소록으로 전환하는 즉시 타인 행·삭제 버튼·CSV 반출 데이터를 비운다', async () => {
    mocks.userId = 'admin-1';
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE'];
    let resolveMine!: (value: { list: typeof addressBook[]; total: number; totalPage: number }) => void;
    mocks.getAddressBooks
      .mockResolvedValueOnce({
        list: [{ ...addressBook, adbkSn: 8, adbkNm: '타인 주소록', wrterId: 'other-esntl', frstRgtrId: 'other-1' }],
        total: 1,
        totalPage: 1,
      })
      .mockReturnValueOnce(new Promise((resolve) => { resolveMine = resolve; }));
    renderClient();

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));
    expect(await screen.findByText('타인 주소록')).toBeInTheDocument();
    expect(mocks.exportData).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '내 주소록' }));
    expect(screen.queryByText('타인 주소록')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '타인 주소록 주소록 삭제' })).not.toBeInTheDocument();
    expect(mocks.exportData).toEqual([]);

    await act(async () => { resolveMine({ list: [], total: 0, totalPage: 0 }); });
  });

  it('전체 조회 중 ADBK_READ_ALL 이 회수되면 타인 행·CSV를 즉시 비우고 확인 완료 삭제와 scope=all 재조회를 막는다', async () => {
    mocks.userId = 'admin-1';
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE', 'ADBK_DELETE_ALL'];
    let resolveConfirm!: (value: boolean) => void;
    mocks.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveConfirm = resolve; }));
    mocks.getAddressBooks.mockResolvedValueOnce({
      list: [{ ...addressBook, adbkSn: 8, adbkNm: '타인 주소록', wrterId: 'other-esntl', frstRgtrId: 'other-1' }],
      total: 1,
      totalPage: 1,
    });
    const initialData = {
      list: [{ ...addressBook, wrterId: 'admin-1', frstRgtrId: 'admin-1' }],
      total: 1,
      totalPage: 1,
      ownerUserId: 'admin-1',
    };
    const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
    const view = render(
      <Suspense fallback={<span>주소록 로딩</span>}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>,
    );

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));
    fireEvent.click(await screen.findByRole('button', { name: '타인 주소록 주소록 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));

    mocks.permissions = ['ADBK_READ', 'ADBK_DELETE', 'ADBK_DELETE_ALL'];
    mocks.authVersion = 'v2';
    mocks.getAddressBooks.mockResolvedValueOnce({ list: [], total: 0, totalPage: 0 });
    view.rerender(
      <Suspense fallback={<span>주소록 로딩</span>}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>,
    );

    expect(screen.queryByText('타인 주소록')).not.toBeInTheDocument();
    expect(mocks.exportData).toEqual([]);
    await act(async () => { resolveConfirm(true); });
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith(expect.not.objectContaining({ scope: 'all' }));
  });

  it('ADBK_READ 없이 ADBK_READ_ALL 만 있으면 전체 주소록 토글을 숨긴다', () => {
    mocks.permissions = ['ADBK_READ_ALL'];
    renderClient();
    expect(screen.queryByRole('button', { name: '전체 주소록' })).not.toBeInTheDocument();
    expect(screen.queryByText('보존할 주소록')).not.toBeInTheDocument();
  });

  it('frstRgtrId 가 없고 wrterId 만 같으면 ADBK_DELETE_ALL 없이 삭제 버튼을 표시하지 않는다', () => {
    mocks.permissions = ['ADBK_READ', 'ADBK_DELETE'];
    const initialData = {
      list: [{ adbkSn: 9, adbkNm: '식별자 누락 주소록', rlsScopeCd: 'G', crtDt: '2026-08-26T00:00:00', wrterId: 'user-1' }],
      total: 1,
      totalPage: 1,
    };
    const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
    render(
      <Suspense fallback={<span>주소록 로딩</span>}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>,
    );
    expect(screen.getByText('식별자 누락 주소록')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '식별자 누락 주소록 주소록 삭제' })).not.toBeInTheDocument();
  });

  it('A의 최초 dataPromise 가 대기 중일 때 B로 전환하면 A 행·CSV 를 폐기하고 B 목록을 다시 조회한다', async () => {
    let resolveInitial!: (value: { list: typeof addressBook[]; total: number; totalPage: number; ownerUserId: string }) => void;
    const dataPromise = new Promise<{ list: typeof addressBook[]; total: number; totalPage: number; ownerUserId: string }>((resolve) => {
      resolveInitial = resolve;
    });
    mocks.userId = 'user-b';
    mocks.permissions = ['ADBK_READ'];
    mocks.getAddressBooks.mockResolvedValueOnce({
      list: [{ ...addressBook, adbkSn: 21, adbkNm: 'B 사용자 주소록', wrterId: 'user-b', frstRgtrId: 'user-b' }],
      total: 1,
      totalPage: 1,
    });

    await act(async () => {
      render(
        <Suspense fallback={<span>주소록 로딩</span>}>
          <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
        </Suspense>,
      );
    });

    await act(async () => {
      resolveInitial({
        list: [{ ...addressBook, adbkSn: 11, adbkNm: 'A 비밀 주소록', wrterId: 'user-a', frstRgtrId: 'user-a' }],
        total: 1,
        totalPage: 1,
        ownerUserId: 'user-a',
      });
      await dataPromise;
    });

    expect(await screen.findByText('B 사용자 주소록')).toBeInTheDocument();
    expect(screen.queryByText('A 비밀 주소록')).not.toBeInTheDocument();
    expect(mocks.exportData).toEqual([expect.objectContaining({ adbkNm: 'B 사용자 주소록' })]);
    expect(mocks.getAddressBooks).toHaveBeenCalledTimes(1);
  });

  it('ADBK_READ_ALL 회수 시 열려 있던 타인 주소록 삭제 확인창의 AbortSignal 을 중단한다', async () => {
    mocks.userId = 'admin-1';
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE', 'ADBK_DELETE_ALL'];
    let capturedSignal: AbortSignal | undefined;
    let resolveConfirm!: (value: boolean) => void;
    mocks.confirm.mockImplementationOnce((options: { signal?: AbortSignal }) => {
      capturedSignal = options.signal;
      return new Promise<boolean>((resolve) => { resolveConfirm = resolve; });
    });
    mocks.getAddressBooks.mockResolvedValueOnce({
      list: [{ ...addressBook, adbkSn: 8, adbkNm: '타인 주소록', wrterId: 'other-esntl', frstRgtrId: 'other-1' }],
      total: 1,
      totalPage: 1,
    });
    const initialData = { list: [{ ...addressBook, frstRgtrId: 'admin-1' }], total: 1, totalPage: 1, ownerUserId: 'admin-1' };
    const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
    const view = render(
      <Suspense fallback={<span>주소록 로딩</span>}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>,
    );

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));
    fireEvent.click(await screen.findByRole('button', { name: '타인 주소록 주소록 삭제' }));
    await waitFor(() => expect(capturedSignal?.aborted).toBe(false));

    mocks.permissions = ['ADBK_READ', 'ADBK_DELETE', 'ADBK_DELETE_ALL'];
    mocks.authVersion = 'v2';
    mocks.getAddressBooks.mockResolvedValueOnce({ list: [], total: 0, totalPage: 0 });
    view.rerender(
      <Suspense fallback={<span>주소록 로딩</span>}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
      </Suspense>,
    );

    await waitFor(() => expect(capturedSignal?.aborted).toBe(true));
    await act(async () => { resolveConfirm(false); });
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
  });

  it('2페이지 마지막 주소록을 삭제해 총 1페이지로 줄면 1페이지로 복귀한다', async () => {
    mocks.getAddressBooks
      .mockResolvedValueOnce({ list: [], total: 1, totalPage: 1 })
      .mockResolvedValueOnce({ list: [{ ...addressBook, adbkSn: 1, adbkNm: '남은 주소록' }], total: 1, totalPage: 1 });
    const initialData = {
      list: [{ ...addressBook, adbkSn: 11, adbkNm: '2쪽 주소록', wrterId: mocks.userId, frstRgtrId: mocks.userId }],
      total: 11,
      totalPage: 2,
      ownerUserId: mocks.userId,
    };
    const dataPromise = Object.assign(Promise.resolve(initialData), {
      status: 'fulfilled' as const,
      value: initialData,
    });
    render(
      <Suspense fallback={<span>주소록 로딩</span>}>
        <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 2, searchWrd: '' }} />
      </Suspense>,
    );

    fireEvent.click(screen.getByRole('button', { name: '2쪽 주소록 주소록 삭제' }));
    expect(await screen.findByText('남은 주소록')).toBeInTheDocument();
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });
});
