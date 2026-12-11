import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { BoardPost } from '@/types/business/board';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 운영 화면 게시물 탭 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 게시물 조회는 직전 쪽 응답을 자리표시로 준다(keepPreviousData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 앱 조회 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getPosts: vi.fn(), getBoardMeta: vi.fn() }));

vi.mock('@/services/business/user/board/BoardUserService', () => ({
  boardUserService: { getPosts: mocks.getPosts, getBoardMeta: mocks.getBoardMeta },
}));
vi.mock('@/services/foundation/system/BoardAdminService', () => ({ boardAdminService: {} }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/community/boards/master/BBSMSTR_AAAAAAAAAAAA',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams('tab=posts'),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['BBS_MST_READ', 'BOARD_READ_ALL'], authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { BoardPostsTab } = await import('../BoardPostsTab');

const BBS_ID = 'BBSMSTR_AAAAAAAAAAAA';
const DETAIL = {
  bbsId: BBS_ID, bbsTtl: '공지사항', bbsTypeCd: 'BBST02', bbsAtrbCd: 'BBSA01', tmpltId: 'TMPLT_LIST', ansPsbltyYn: 'N',
  fileAtchPsbltyYn: 'Y', atchPsbltyFileQty: 3, useYn: 'Y', version: 4, designations: [], rsvtPstgPsbltyYn: 'Y',
  upendFixPsbltyYn: 'Y', upendFixUplmtNocs: 5, upendFixBscDayCnt: 30,
};
const BUSY_TEXT = '공지사항 게시물 목록 불러오는 중…';
/** 유효 고정 수 조회(같은 목록 API 의 pinned=true·크기 1) — 목록 조회와 나눠 답한다. */
const isPinCountCall = (params: Record<string, unknown>) => params.size === 1 && params.pinned === true;
const pageOf = (page: number, pstSn: number, pstTtl: string): PageResponse<BoardPost> => ({
  list: [{ pstSn, bbsId: BBS_ID, pstTtl, pstCn: '', useYn: 'Y', userId: 'u', userNm: '홍길동', crtDt: '2026-10-01T09:00:00', postingStatus: 'POSTING', version: 0, pinned: false }],
  total: 25,
  page,
  size: 20,
  totalPage: 2,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderTab() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <BoardPostsTab detail={DETAIL as never} />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '공지사항 게시물 목록' });

describe('게시물 탭 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 조회 조건·쪽은 세션 목록 상태에 남는다 — 시험끼리 섞이지 않게 비운다.
    window.sessionStorage.clear();
    mocks.getBoardMeta.mockResolvedValue({ requiredEditPermissions: [] });
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<BoardPost>>();
    mocks.getPosts.mockImplementation((_bbsId: string, params: Record<string, unknown>) => {
      if (isPinCountCall(params)) return Promise.resolve({ list: [], total: 0, page: 1, size: 1, totalPage: 0 });
      return params.page === 1 ? Promise.resolve(pageOf(1, 7, '첫 쪽 게시글')) : nextPage.promise;
    });
    renderTab();
    expect(await screen.findByText('첫 쪽 게시글')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 게시글')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, 8, '둘째 쪽 게시글'));
    expect(await screen.findByText('둘째 쪽 게시글')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
