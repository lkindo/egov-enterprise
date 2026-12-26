import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { BoardMasterSummary } from '@/services/foundation/system/BoardAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 게시판 관리 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getBoardMasterList: vi.fn() }));

vi.mock('@/services/foundation/system/BoardAdminService', () => ({
  boardAdminService: { getBoardMasterList: mocks.getBoardMasterList, batchUpdateBoardMasterStatus: vi.fn() },
}));
vi.mock('../useBoardAccessSources', () => ({
  useBoardAccessSources: () => ({
    menuSource: { status: 'no-permission' },
    groupSource: { status: 'no-permission' },
    retry: () => undefined,
  }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/community/boards/master',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['BBS_MST_READ'], authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { BoardMasterListClient } = await import('../BoardMasterListClient');

const BUSY_TEXT = '게시판 관리 목록 불러오는 중…';
const pageOf = (page: number, bbsId: string, bbsTtl: string): PageResponse<BoardMasterSummary> => ({
  list: [{ bbsId, bbsTtl, bbsTypeCd: 'BBST01', bbsAtrbCd: 'BBSA01', tmpltId: 'TMPLT_LIST', useYn: 'Y', designations: [] }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderList() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <BoardMasterListClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '게시판 관리 목록' });

describe('게시판 관리 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<BoardMasterSummary>>();
    mocks.getBoardMasterList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, 'BBSMSTR_AAAAAAAAAAAA', '첫 쪽 게시판')) : nextPage.promise
    ));
    renderList();
    expect(await screen.findByText('첫 쪽 게시판')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 게시판')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, 'BBSMSTR_BBBBBBBBBBBB', '둘째 쪽 게시판'));
    expect(await screen.findByText('둘째 쪽 게시판')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
