import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import AdministCodeClient from '../AdministCodeClient';

const mocks = vi.hoisted(() => ({
  getAdministCodeList: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['ADMCODE_READ'], authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('next/dynamic', () => ({ default: () => function TestModal() { return null; } }));
vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: {
    getAdministCodeList: (...args: unknown[]) => mocks.getAdministCodeList(...args),
  },
}));

const SEOUL = {
  admdstCd: '1100000000',
  admdstSeCd: '1',
  admdstZoneNm: '서울특별시',
  upAdmdstCd: '',
  useYn: 'Y',
  version: 1,
};

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AdministCodeClient />
    </QueryClientProvider>,
  );
}

describe('AdministCodeClient 조회·필터·복구 UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    mocks.getAdministCodeList.mockResolvedValue({ list: [SEOUL], total: 1, page: 1, size: 10, totalPage: 1 });
  });

  it('구분·상태 필터를 서버 파라미터로 전달하고, 0건 복구 막대와 전체 초기화로 되돌린다', async () => {
    const user = userEvent.setup();
    mocks.getAdministCodeList.mockImplementation(({ admdstSeCd, useYn }: { admdstSeCd?: string; useYn?: string }) => (
      admdstSeCd === '2' || useYn === 'N'
        ? Promise.resolve({ list: [], total: 0, page: 1, size: 10, totalPage: 1 })
        : Promise.resolve({ list: [SEOUL], total: 1, page: 1, size: 10, totalPage: 1 })
    ));
    renderClient();
    expect(await screen.findByText('서울특별시')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: '구분' }), '2');
    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenLastCalledWith(
      expect.objectContaining({ admdstSeCd: '2', page: 1, size: 10 }),
    ));
    expect(await screen.findByText('조건에 맞는 행정 구역 코드가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('구분: 행정동')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체 구분으로 보기' }));
    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ admdstSeCd: '2' }),
    ));
    expect(await screen.findByText('서울특별시')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: '상태' }), 'N');
    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenLastCalledWith(
      expect.objectContaining({ useYn: 'N', page: 1, size: 10 }),
    ));
    expect(await screen.findByText('조건에 맞는 행정 구역 코드가 없습니다.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체 상태로 보기' }));
    expect(await screen.findByText('서울특별시')).toBeInTheDocument();
  });

  it('세션에 저장된 필터 조건을 복원하고 검색어와 함께 0건 결과를 복구한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:system-codes-administ',
      JSON.stringify({ searchKeyword: '없는구역', admdstSeCd: '1', useYn: 'Y', page: 1, size: 10 }),
    );
    mocks.getAdministCodeList.mockImplementation(({ searchKeyword }: { searchKeyword?: string }) => (
      searchKeyword === '없는구역'
        ? Promise.resolve({ list: [], total: 0, page: 1, size: 10, totalPage: 1 })
        : Promise.resolve({ list: [SEOUL], total: 1, page: 1, size: 10, totalPage: 1 })
    ));
    renderClient();

    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenCalledWith({
      searchKeyword: '없는구역',
      admdstSeCd: '1',
      useYn: 'Y',
      page: 1,
      size: 10,
    }));
    expect(await screen.findByText('"없는구역"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('검색어: 없는구역')).toBeInTheDocument();
    expect(screen.getByText('구분: 법정동')).toBeInTheDocument();
    expect(screen.getByText('상태: 활성')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenLastCalledWith({
      searchKeyword: '',
      page: 1,
      size: 10,
    }));
    expect(await screen.findByText('서울특별시')).toBeInTheDocument();
  });

  it('저장된 페이지가 총 페이지 수를 초과하면 마지막 유효 페이지로 자동 보정한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:system-codes-administ',
      JSON.stringify({ searchKeyword: '', admdstSeCd: '', useYn: '', page: 3, size: 10 }),
    );
    mocks.getAdministCodeList.mockImplementation(({ page }: { page: number }) => (
      page === 3
        ? Promise.resolve({ list: [], total: 5, page: 3, size: 10, totalPage: 1 })
        : Promise.resolve({ list: [SEOUL], total: 5, page: 1, size: 10, totalPage: 1 })
    ));
    renderClient();

    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenCalledWith(expect.objectContaining({ page: 3 })));
    await waitFor(() => expect(mocks.getAdministCodeList).toHaveBeenCalledWith(expect.objectContaining({ page: 1 })));
    expect(await screen.findByText('서울특별시')).toBeInTheDocument();
  });
});
