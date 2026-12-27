import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import InstitutionCodeClient from '../InstitutionCodeClient';

const mocks = vi.hoisted(() => ({
  getList: vi.fn(),
  getReceptions: vi.fn(),
  search: '',
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  usePathname: () => '/admin/system/codes/institution',
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['INST_CODE_READ'], authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/data-export-excel', () => ({ DataExportExcel: () => null }));
vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: {
    getInstitutionCodeList: (...args: unknown[]) => mocks.getList(...args),
    getInstitutionCodeRecptnList: (...args: unknown[]) => mocks.getReceptions(...args),
    processInstitutionCodeRecptn: vi.fn(),
  },
}));

const INSTITUTION = { instCd: 'A001', allInstNm: '서울특별시', lwtrkInstNm: '서울민원과', telno: '02-120', ablYn: '0' };
const RECEPTION = {
  receptionKey: '20261201:B001:1',
  ocrnYmd: '20261201',
  instCd: 'B001',
  jobSn: 1,
  allInstNm: '부산광역시',
  chgSeCd: '1',
  procSe: '0',
};

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <InstitutionCodeClient />
    </QueryClientProvider>
  );
  const view = render(tree());
  mocks.replace.mockImplementation((url: string) => {
    const next = new URL(url, 'http://localhost');
    mocks.search = next.search.replace(/^\?/, '');
    view.rerender(tree());
  });
  return view;
}

describe('InstitutionCodeClient 조회·탭 슬롯·복구 UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    mocks.search = '';
    mocks.getList.mockResolvedValue({ list: [INSTITUTION], total: 1, page: 1, size: 10, totalPage: 1 });
    mocks.getReceptions.mockResolvedValue({ list: [RECEPTION], total: 1, page: 1, size: 10, totalPage: 1 });
  });

  it('탭 전환은 navigation 영역의 tablist 로 분리되고, 탭별 필터(ablYn·procSe)가 독립적으로 동작한다', async () => {
    const user = userEvent.setup();
    mocks.getList.mockImplementation(({ ablYn }: { ablYn?: string }) => (
      ablYn === '1'
        ? Promise.resolve({ list: [], total: 0, page: 1, size: 10, totalPage: 1 })
        : Promise.resolve({ list: [INSTITUTION], total: 1, page: 1, size: 10, totalPage: 1 })
    ));
    mocks.getReceptions.mockImplementation(({ procSe }: { procSe?: string }) => (
      procSe === '1'
        ? Promise.resolve({ list: [], total: 0, page: 1, size: 10, totalPage: 1 })
        : Promise.resolve({ list: [RECEPTION], total: 1, page: 1, size: 10, totalPage: 1 })
    ));

    renderClient();
    const tablist = screen.getByRole('tablist', { name: '기관코드 화면 전환' });
    expect(within(tablist).getByRole('tab', { name: /기관 목록/ })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('서울특별시')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: '상태' }), '1');
    await waitFor(() => expect(mocks.getList).toHaveBeenLastCalledWith(
      expect.objectContaining({ ablYn: '1', page: 1, size: 10 }),
    ));
    expect(await screen.findByText('조건에 맞는 공공기관 코드가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('상태: 폐지')).toBeInTheDocument();

    await user.click(within(tablist).getByRole('tab', { name: /수신 이력/ }));
    expect(await screen.findByText('부산광역시')).toBeInTheDocument();
    expect(mocks.getReceptions).toHaveBeenLastCalledWith({ searchKeyword: '', page: 1, size: 10 });

    await user.selectOptions(screen.getByRole('combobox', { name: '처리 상태' }), '1');
    await waitFor(() => expect(mocks.getReceptions).toHaveBeenLastCalledWith(
      expect.objectContaining({ procSe: '1', page: 1, size: 10 }),
    ));
    expect(await screen.findByText('조건에 맞는 수신 내역이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('처리 상태: 완료')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체 상태로 보기' }));
    expect(await screen.findByText('부산광역시')).toBeInTheDocument();
  });
});
