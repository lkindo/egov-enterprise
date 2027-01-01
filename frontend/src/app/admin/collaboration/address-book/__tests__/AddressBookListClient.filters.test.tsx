import { Suspense } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AddressBookListClient from '../select-address-book-list/AddressBookListClient';

const mocks = vi.hoisted(() => ({
  getAddressBooks: vi.fn(),
  deleteAddressBook: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', permissions: ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_CREATE', 'ADBK_DELETE'], authorizationVersion: 'v1' },
  }),
}));
vi.mock('@/services/business/user/addressbook/AddressbookUserService', () => ({
  addressbookUserService: {
    getAddressBooks: mocks.getAddressBooks,
    getAddressBook: async () => ({ adbkNm: '주소록', editToken: 'token' }),
    deleteAddressBook: mocks.deleteAddressBook,
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));
vi.mock('@/app/components/ui/data-export-excel', () => ({ DataExportExcel: () => null }));

function renderList(pageUnit = 10) {
  if (pageUnit !== 10) {
    window.sessionStorage.setItem('egov.list-session.v1:collaboration-address-book', JSON.stringify({ pageUnit }));
  }
  const initialData = {
    list: [{ adbkSn: 1, adbkNm: '내 기본 주소록', rlsScopeCd: 'G', wrterId: 'admin-1', frstRgtrId: 'admin-1', crtDt: '2026-12-20T09:00:00' }],
    total: 1,
    totalPage: 1,
    ownerUserId: 'admin-1',
  };
  const dataPromise = Object.assign(Promise.resolve(initialData), { status: 'fulfilled' as const, value: initialData });
  return render(
    <Suspense fallback={null}>
      <AddressBookListClient dataPromise={dataPromise} initialParams={{ pageNo: 1, searchWrd: '' }} />
    </Suspense>,
  );
}

describe('AddressBookListClient 조회 범위·초안 배너·PII 비저장', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
    mocks.getAddressBooks.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
  });

  it('2쪽의 마지막 주소록을 지우면 적용한 검색어와 쪽 크기를 유지한 채 1쪽으로 돌아온다', async () => {
    const book = { adbkSn: 2, adbkNm: '현장 연락망', wrterId: 'admin-1', frstRgtrId: 'admin-1' };
    mocks.getAddressBooks
      .mockResolvedValueOnce({ list: [book], total: 11, totalPage: 2 })
      .mockResolvedValueOnce({ list: [book], total: 11, totalPage: 2 })
      .mockResolvedValueOnce({ list: [], total: 10, totalPage: 1 })
      .mockResolvedValueOnce({ list: [{ ...book, adbkNm: '복귀한 연락망' }], total: 10, totalPage: 1 });
    renderList();
    fireEvent.change(screen.getByRole('textbox', { name: '주소록 검색' }), { target: { value: '연락망' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    fireEvent.click(await screen.findByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: '현장 연락망 주소록 삭제' }));
    expect(await screen.findByText('복귀한 연락망')).toBeVisible();
    expect(mocks.getAddressBooks).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '연락망' });
  });

  it('조회 범위를 필터 바에 두고 초안 안내·Esc 초기화·0건 복구를 제공하며 검색어·범위는 sessionStorage 에 저장하지 않는다', async () => {
    renderList();
    expect(await screen.findByText('내 기본 주소록')).toBeInTheDocument();

    const searchForm = screen.getByRole('search');
    expect(within(searchForm).getByRole('group', { name: '조회 범위' })).toBeInTheDocument();

    const searchInput = screen.getByRole('textbox', { name: '주소록 검색' });
    fireEvent.change(searchInput, { target: { value: '  홍길동  ' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 검색을 눌러 주세요.')).toBeVisible();

    // IME 조합 중 Esc 는 초기화하지 않는다.
    fireEvent.keyDown(searchInput, { key: 'Escape', isComposing: true });
    expect(searchInput).toHaveValue('  홍길동  ');

    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '홍길동' }));
    expect(searchInput).toHaveValue('홍길동');
    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '전체 주소록' }));
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '홍길동', scope: 'all' }));

    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '내 주소록 보기' })).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Escape' });
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '' }));
    expect(searchInput).toHaveValue('');

    // 세션 저장소에는 pageUnit 만 들어갈 수 있으며 검색어·범위는 남지 않는다.
    const raw = window.sessionStorage.getItem('egov.list-session.v1:collaboration-address-book');
    expect(raw).toBeNull();
  });

  it('총 건수가 남아 있으면 빈 쪽이어도 0건 복구 막대를 표시하지 않는다', async () => {
    mocks.getAddressBooks.mockResolvedValue({ list: [], total: 10, totalPage: 1 });
    renderList();
    await screen.findByText('내 기본 주소록');
    fireEvent.change(screen.getByRole('textbox', { name: '주소록 검색' }), { target: { value: '남은결과' } });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '남은결과' }));
    expect(await screen.findByText('"남은결과"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });

  it('세션에 저장된 페이지당 건수를 복원한다', async () => {
    renderList(50);
    await waitFor(() => expect(mocks.getAddressBooks).toHaveBeenCalledWith({ page: 1, size: 50, searchWrd: '' }));
    const raw = window.sessionStorage.getItem('egov.list-session.v1:collaboration-address-book');
    expect(JSON.parse(raw ?? '{}')).toEqual({ pageUnit: 50 });
  });
});
