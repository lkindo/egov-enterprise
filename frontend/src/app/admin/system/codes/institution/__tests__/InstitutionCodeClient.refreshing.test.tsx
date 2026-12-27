import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { InstitutionCode, InstitutionCodeRecptn } from '@/services/foundation/system/CodeAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 기관코드 — 쪽을 옮기는 동안의 갱신 표시(기관 목록·수신 이력 두 표).
 *
 * 새 쪽의 응답이 올 때까지 각 탭의 조회는 직전 쪽 응답을 자리표시로 준다(이 화면 조회의 placeholderData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 두 표는 탭으로 갈리고 조회도 따로라, 표마다 본다.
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
    processInstitutionCodeRecptn: vi.fn(),
  },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['INST_CODE_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/data-export-excel', () => ({ DataExportExcel: () => null }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ actions, navigation, children }: React.PropsWithChildren<{ actions?: React.ReactNode; navigation?: React.ReactNode }>) => <main>{actions}{navigation}{children}</main>,
}));

const { default: InstitutionCodeClient } = await import('../InstitutionCodeClient');

const listPageOf = (page: number, allInstNm: string): PageResponse<InstitutionCode> => ({
  list: [{ instCd: `A00${page}`, allInstNm, lwtrkInstNm: '민원과', telno: '', ablYn: '0' }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});
const receptionPageOf = (page: number, allInstNm: string): PageResponse<InstitutionCodeRecptn> => ({
  list: [{
    receptionKey: `20261201:B00${page}:1`, ocrnYmd: '20261201', instCd: `B00${page}`, jobSn: 1, chgSeCd: '1', procSe: '0', etcCd: '',
    allInstNm, lwtrkInstNm: allInstNm, telno: '', faxNo: '', crtYmd: '20261201', ablYmd: '', ablYn: '0', crtDt: '2026-12-01 09:00:00',
    frstRgtrId: 'admin',
  }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});
const EMPTY_LIST: PageResponse<InstitutionCode> = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderClient() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const view = render(
    <QueryClientProvider client={client}>
      <InstitutionCodeClient />
    </QueryClientProvider>,
  );
  nav.listener = () => view.rerender(
    <QueryClientProvider client={client}>
      <InstitutionCodeClient />
    </QueryClientProvider>,
  );
  return view;
}

describe('기관코드 — 쪽을 옮기는 동안의 갱신 표시', () => {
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
  });

  it('기관 목록: 다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const busyText = '공공기관 코드 목록 불러오는 중…';
    const listTable = () => screen.getByRole('table', { name: '공공기관 코드 목록' });
    const nextPage = deferred<PageResponse<InstitutionCode>>();
    mocks.getList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(listPageOf(1, '첫 쪽 기관')) : nextPage.promise
    ));
    renderClient();
    expect(await screen.findByText('첫 쪽 기관')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 기관')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === busyText)).not.toHaveClass('sr-only');

    nextPage.resolve(listPageOf(2, '둘째 쪽 기관'));
    expect(await screen.findByText('둘째 쪽 기관')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === busyText)).not.toBeInTheDocument();
  });

  it('수신 이력: 다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const busyText = '기관코드 수신 이력 불러오는 중…';
    const receptionTable = () => screen.getByRole('table', { name: '기관코드 수신 이력' });
    const nextPage = deferred<PageResponse<InstitutionCodeRecptn>>();
    mocks.getList.mockResolvedValue(EMPTY_LIST);
    mocks.getReceptions.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(receptionPageOf(1, '첫 쪽 수신 기관')) : nextPage.promise
    ));
    renderClient();
    await user.click(screen.getByRole('tab', { name: /수신 이력/ }));
    expect(await screen.findByText('첫 쪽 수신 기관')).toBeInTheDocument();
    expect(receptionTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(receptionTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 수신 기관')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === busyText)).not.toHaveClass('sr-only');

    nextPage.resolve(receptionPageOf(2, '둘째 쪽 수신 기관'));
    expect(await screen.findByText('둘째 쪽 수신 기관')).toBeInTheDocument();
    expect(receptionTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === busyText)).not.toBeInTheDocument();
  });
});
