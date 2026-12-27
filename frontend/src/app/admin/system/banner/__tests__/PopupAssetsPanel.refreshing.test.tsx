import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { Popup } from '@/types/foundation/banner';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 팝업 목록 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 패널이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 셸(URL·페이지 크기)은 이 시험의 관심이 아니라 패널이 받는 값만 상태로 준다.
 */
const mocks = vi.hoisted(() => ({ getPopupList: vi.fn() }));

vi.mock('@/services/foundation/system/PopupAdminService', () => ({
  popupAdminService: { getPopupList: mocks.getPopupList },
}));
vi.mock('@/services/foundation/system/FileAdminService', () => ({ fileAdminService: { uploadFiles: vi.fn() } }));
vi.mock('@/app/actions/promotionActions', () => ({
  deleteBannerAction: vi.fn(), deletePopupAction: vi.fn(), saveBannerAction: vi.fn(), savePopupAction: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['POPUP_ADMIN_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('next/dynamic', () => ({ default: () => function TestModal() { return null; } }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));

const { usePopupAssetsPanel } = await import('../PopupAssetsPanel');
const { usePromotionWriteCoordination } = await import('../promotion-asset-form');

const BUSY_TEXT = '팝업 목록 불러오는 중…';
const pageOf = (page: number, popupTtlNm: string): PageResponse<Popup> => ({
  list: [{
    popupSn: page, popupTtlNm, fileUrl: '', popupWdthPstn: '0', popupVrtcPstn: '0', popupWdthSz: '400', popupVrtcSz: '300',
    ntceBgnde: '2026-12-01', ntceEndde: '2026-12-31', stopvewSetupYn: 'Y', ntceYn: 'Y', version: 0,
  }],
  total: 25,
  page,
  size: 20,
  totalPage: 2,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function PopupPanel() {
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(20);
  const coordination = usePromotionWriteCoordination();
  const panel = usePopupAssetsPanel({
    active: true, page, pageSize, onPageChange: setPage, changePageSize: setPageSize,
    initialItems: [], initialTotal: null, coordination,
  });
  return <main>{panel.table}</main>;
}

function renderPanel() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <PopupPanel />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '팝업 목록' });

describe('팝업 목록 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<Popup>>();
    mocks.getPopupList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 팝업')) : nextPage.promise
    ));
    renderPanel();
    expect(await screen.findByText('첫 쪽 팝업')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 팝업')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 팝업'));
    expect(await screen.findByText('둘째 쪽 팝업')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
