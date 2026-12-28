import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { WorkReport } from '@/services/business/user/ReportService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 업무 보고 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getReports: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { role: 'ROLE_USER', permissions: ['WORK_RPT_READ'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/business/user/ReportService', () => ({
  reportService: { getReports: mocks.getReports, createReport: vi.fn(), updateReport: vi.fn(), deleteReport: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));
vi.mock('@/app/components/ui/standard-modal', () => ({
  StandardModal: ({ isOpen, children, title }: React.PropsWithChildren<{ isOpen: boolean; title: string }>) =>
    isOpen ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));

const { default: WorkReportClient } = await import('../WorkReportClient');

const BUSY_TEXT = '업무 보고 목록 불러오는 중…';
const pageOf = (page: number, rptTtl: string): PageResponse<WorkReport> => ({
  list: [{ rptpSn: page, rptTtl, rptYmd: '20261211', userId: 'writer', userNm: '홍길동' }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderScreen() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <WorkReportClient initialYmd="20261211" />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '업무 보고 목록' });

describe('업무 보고 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it('2쪽의 마지막 업무 보고 삭제 후 첫 쪽을 다시 읽는다', async () => {
    const user = userEvent.setup();
    mocks.getReports
      .mockResolvedValueOnce({ ...pageOf(1, '처음'), total: 11, totalPage: 2 })
      .mockResolvedValueOnce({ ...pageOf(2, '마지막'), total: 11, totalPage: 2,
        list: [{ rptpSn: 2, rptTtl: '마지막', rptYmd: '20261211', deletable: true, version: 1 }] })
      .mockResolvedValueOnce({ ...pageOf(2, ''), list: [], total: 10, totalPage: 1 })
      .mockResolvedValueOnce({ ...pageOf(1, '복귀'), total: 10, totalPage: 1 });
    renderScreen();
    await user.click(await screen.findByRole('button', { name: '다음 페이지' }));
    await user.click(await screen.findByRole('button', { name: '마지막 보고 삭제' }));
    expect(await screen.findByText('복귀')).toBeVisible();
    expect(mocks.getReports).toHaveBeenLastCalledWith(mocks.getReports.mock.calls[0]![0]);
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<WorkReport>>();
    mocks.getReports.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 보고')) : nextPage.promise
    ));
    renderScreen();
    expect(await screen.findByText('첫 쪽 보고')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 보고')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 보고'));
    expect(await screen.findByText('둘째 쪽 보고')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
