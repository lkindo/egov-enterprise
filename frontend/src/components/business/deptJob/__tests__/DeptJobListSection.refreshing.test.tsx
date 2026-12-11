import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { DeptJobVO } from '@/types/business/deptJob';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 부서 업무 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 쪽 상태는 이 탭의 sessionStorage 에 남으므로 사례마다 비우고 시작한다.
 */
const mocks = vi.hoisted(() => ({ getDeptJobList: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { role: 'ROLE_USER', permissions: [], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: { getDeptJobList: mocks.getDeptJobList, createDeptJob: vi.fn(), deleteDeptJob: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { DeptJobListSection } = await import('../DeptJobListSection');

const BUSY_TEXT = '부서 업무 목록 불러오는 중…';
const pageOf = (page: number, deptTaskNm: string): PageResponse<DeptJobVO> => ({
  list: [{ deptTaskSn: page, deptTaskNm, deptTaskBoxNm: '기본 업무함', picNm: '홍길동', prrtyRnk: '2', deletable: false }],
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

function renderSection() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <DeptJobListSection />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '부서 업무 목록' });

describe('부서 업무 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<DeptJobVO>>();
    mocks.getDeptJobList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 업무')) : nextPage.promise
    ));
    renderSection();
    expect(await screen.findByText('첫 쪽 업무')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 업무')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 업무'));
    expect(await screen.findByText('둘째 쪽 업무')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
