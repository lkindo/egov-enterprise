import type { PropsWithChildren, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import InstitutionCodeClient from '../InstitutionCodeClient';

/**
 * 공공기관 코드 화면이 셸 툴바에 넘기는 총 건수.
 *
 * [2026-11-08 화면 용어 원장 후속] 총계를 지금 탭 조회의 `data?.total ?? 0` 으로 만들고 오류도 거르지 않아, 첫 응답 전·오프라인
 * 정지·조회 실패에 툴바가 "총 0건" 을 보이고 aria-live 로 읽어 줬다 — 불러오는 중이나 실패를 '데이터 없음' 으로 말한다.
 * 판정은 지금 탭의 조회로 한다. 서버가 내려준 첫 페이지 자리표시자의 총 건수는 받은 값이므로 그대로 보인다.
 */
const mocks = vi.hoisted(() => ({ getList: vi.fn(), getReceptions: vi.fn() }));
const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  listener: undefined as (() => void) | undefined,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace, prefetch: vi.fn() }),
  usePathname: () => '/admin/system/codes/institution',
  useSearchParams: () => nav.params,
}));
vi.mock('@/services/foundation/system/CodeAdminService', () => ({
  codeAdminService: {
    getInstitutionCodeList: mocks.getList,
    getInstitutionCodeRecptnList: mocks.getReceptions,
  },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['INST_CODE_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ totalCount, actions, navigation, children }: PropsWithChildren<{ totalCount?: number; actions?: ReactNode; navigation?: ReactNode }>) => (
    <main>
      <output data-testid="shell-total-count">{totalCount === undefined ? '없음' : String(totalCount)}</output>
      {actions}
      {navigation}
      {children}
    </main>
  ),
}));
// 실패 사례가 실패 상태에 닿은 뒤에 보게, 표가 받은 오류를 드러낸다(대기 중에도 총 건수는 '없음' 이라 그것만으로는 통과해 버린다).
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ error }: { error?: unknown }) => <div>{error ? '표 오류' : null}</div>,
}));

const INSTITUTION = { instCd: 'A001', allInstNm: '서울특별시', lwtrkInstNm: '서울특별시', telno: '', ablYn: '0' };

function renderList(initialData?: Parameters<typeof InstitutionCodeClient>[0]['initialData']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <InstitutionCodeClient initialData={initialData} />
    </QueryClientProvider>,
  );
  nav.listener = () => view.rerender(
    <QueryClientProvider client={client}>
      <InstitutionCodeClient initialData={initialData} />
    </QueryClientProvider>,
  );
  return view;
}

describe('공공기관 코드 — 셸 툴바의 총 건수', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    nav.params = new URLSearchParams();
    nav.listener = undefined;
    nav.replace.mockImplementation((url: string) => {
      const qs = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
      nav.params = new URLSearchParams(qs);
      nav.listener?.();
    });
    mocks.getReceptions.mockReturnValue(new Promise(() => undefined));
  });

  it('조회가 끝나기 전에는 총 건수를 내지 않는다 — 0건이라고 말하지 않는다', async () => {
    mocks.getList.mockReturnValue(new Promise(() => undefined));
    renderList();

    await waitFor(() => expect(mocks.getList).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
  });

  // 오프라인이면 TanStack v5 는 조회를 멈추고(fetchStatus 'paused') isLoading 이 false 다 — 받은 값이 없으면 0건이 아니다.
  it('오프라인으로 조회가 멈춰 받은 값이 없을 때도 총 건수를 내지 않는다', async () => {
    mocks.getList.mockResolvedValue({ list: [], total: 7, totalPage: 1 });
    onlineManager.setOnline(false);
    try {
      renderList();
      await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음'));
      expect(mocks.getList).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('조회가 끝나면 서버가 센 총 건수를 낸다', async () => {
    mocks.getList.mockResolvedValue({ list: [], total: 7, totalPage: 1 });
    renderList();

    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('7'));
  });

  // 종전에는 오류를 거르지 않아 실패도 "총 0건" 이었다.
  it('조회가 실패하면 총 건수를 내지 않는다', async () => {
    mocks.getList.mockRejectedValue(new Error('기관 코드 조회 실패'));
    renderList();

    await waitFor(() => expect(mocks.getList).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('표 오류')).toBeInTheDocument();
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
  });

  // 서버가 내려준 첫 페이지는 받은 값이다 — 응답을 기다리는 동안에도 그 총 건수(목록 길이가 아니라 서버 총계)를 보인다.
  it('서버가 내려준 첫 페이지가 있으면 응답 전에도 그 총 건수를 보인다', async () => {
    mocks.getList.mockReturnValue(new Promise(() => undefined));
    renderList({ list: [INSTITUTION], total: 42, page: 1, size: 10, totalPage: 5 });

    await waitFor(() => expect(mocks.getList).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('42');
  });

  // 독립 검토 반례: 서버가 빈 첫 페이지를 정상으로 돌려줬으면 확인된 0건이다 — 선조회 실패(page.tsx 가 넘기는 null)와 가른다.
  it('서버가 빈 첫 페이지를 정상으로 내려줬으면 응답 전에도 확인된 0건을 보이고, 선조회가 실패했으면 비운다', async () => {
    mocks.getList.mockReturnValue(new Promise(() => undefined));
    const confirmed = renderList({ list: [], total: 0, page: 1, size: 10, totalPage: 0 });
    await waitFor(() => expect(mocks.getList).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('0');
    confirmed.unmount();

    renderList(null);
    await waitFor(() => expect(mocks.getList).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
  });

  it('수신 이력 탭은 그 탭의 조회로 판정한다 — 받기 전에는 비우고, 받으면 그 총 건수를 낸다', async () => {
    mocks.getList.mockResolvedValue({ list: [], total: 7, totalPage: 1 });
    let resolveReceptions: (page: unknown) => void = () => undefined;
    mocks.getReceptions.mockReturnValue(new Promise((done) => { resolveReceptions = done; }));
    renderList();
    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('7'));

    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    await waitFor(() => expect(mocks.getReceptions).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');

    resolveReceptions({ list: [], total: 3, totalPage: 1 });
    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('3'));
  });

  // 첫 조회 실패는 받은 값이 없어 data 가드로도 비지만, 다시 조회가 실패하면 앞서 받은 값이 남는다 — 그때는 오류 가드가 비운다.
  it('다시 조회하는 동안은 받은 총 건수를 유지하고, 다시 조회가 실패하면 내린다', async () => {
    let rejectRefetch: (error: unknown) => void = () => undefined;
    mocks.getList
      .mockResolvedValueOnce({ list: [], total: 7, totalPage: 1 })
      .mockReturnValueOnce(new Promise((_, fail) => { rejectRefetch = fail; }));
    renderList();
    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('7'));

    // 탭을 다녀오면 기관 목록 조회가 다시 켜지며 다시 조회한다(앞서 받은 값은 남아 있다).
    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    fireEvent.click(screen.getByRole('tab', { name: /기관 목록/ }));
    await waitFor(() => expect(mocks.getList).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('7');

    rejectRefetch(new Error('기관 코드 다시 조회 실패'));
    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음'));
  });

  it('수신 이력 조회가 실패하면 기관 목록이 성공했어도 총 건수를 내지 않는다', async () => {
    mocks.getList.mockResolvedValue({ list: [], total: 7, totalPage: 1 });
    mocks.getReceptions.mockRejectedValue(new Error('수신 이력 조회 실패'));
    renderList();
    await waitFor(() => expect(screen.getByTestId('shell-total-count')).toHaveTextContent('7'));

    fireEvent.click(screen.getByRole('tab', { name: /수신 이력/ }));
    await waitFor(() => expect(mocks.getReceptions).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('표 오류')).toBeInTheDocument();
    expect(screen.getByTestId('shell-total-count')).toHaveTextContent('없음');
  });
});
