import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishedPagesClient } from '../PublishedPagesClient';

const mocks = vi.hoisted(() => ({
  getPublishedPages: vi.fn(),
  permissions: [] as string[],
}));

vi.mock('@/services/business/cms/CmsService', () => ({ cmsService: { getPublishedPages: mocks.getPublishedPages } }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/layout/DynamicBreadcrumb', () => ({ DynamicBreadcrumb: () => null }));

const pageOf = (list: { contsPathNm: string; contsTtl: string; contsExpln?: string; publishedAt?: string }[], total = list.length) =>
  ({ list, total, page: 1, size: 10, totalPage: Math.max(1, Math.ceil(total / 10)) });

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(<QueryClientProvider client={client}><PublishedPagesClient /></QueryClientProvider>);
  return { ...result, client };
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  mocks.getPublishedPages.mockReset();
  mocks.permissions = [];
});

describe('PublishedPagesClient — 사용자용 안내 페이지 목록(ADR-0042)', () => {
  it('게시본 제목·요약·게시일을 보이고 제목이 그 페이지로 잇는다', async () => {
    mocks.getPublishedPages.mockResolvedValue(pageOf([
      { contsPathNm: 'leave-guide', contsTtl: '휴가 신청 안내', contsExpln: '휴가 신청 절차', publishedAt: '2026-10-20T09:30:00' },
    ]));
    renderList();
    const link = await screen.findByRole('link', { name: '휴가 신청 안내' });
    expect(link).toHaveAttribute('href', '/pages/leave-guide');
    expect(screen.getByRole('heading', { level: 1, name: '안내 페이지' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '휴가 신청 안내' })).toBeInTheDocument();
    expect(screen.getByText('휴가 신청 절차')).toBeInTheDocument();
    expect(screen.getByText('2026-10-20')).toHaveAttribute('datetime', '2026-10-20');
    expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 1건');
    expect(mocks.getPublishedPages).toHaveBeenCalledWith({ keyword: '', page: 1, size: 10 },
      expect.objectContaining({ suppressErrorToast: true }));
  });

  it('처음부터 게시된 페이지가 없으면 데이터 없음으로 말한다(검색 조건 안내 없음)', async () => {
    mocks.getPublishedPages.mockResolvedValue(pageOf([]));
    renderList();
    const empty = await screen.findByTestId('published-pages-empty');
    expect(empty).toHaveTextContent('게시된 안내 페이지가 없습니다.');
    expect(empty).toHaveTextContent('관리자가 안내 페이지를 게시하면 이 목록에 보입니다.');
    expect(empty).not.toHaveTextContent('검색');
    expect(within(empty).queryByRole('link')).toBeNull();
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();
  });

  it('작성할 수 있는 사람에게는 빈 목록에서 콘텐츠 페이지 관리로 잇는다', async () => {
    mocks.permissions = ['CMS_ADMIN_READ'];
    mocks.getPublishedPages.mockResolvedValue(pageOf([]));
    renderList();
    const empty = await screen.findByTestId('published-pages-empty');
    expect(within(empty).getByRole('link', { name: '콘텐츠 페이지 관리' })).toHaveAttribute('href', '/admin/system/content-pages');
  });

  it('검색어에 맞는 것이 없으면 결과 없음으로 말하고, 검색어는 주소가 아니라 화면 상태로 서버에 보낸다', async () => {
    mocks.getPublishedPages.mockImplementation(async ({ keyword }: { keyword: string }) => (keyword
      ? pageOf([])
      : pageOf([{ contsPathNm: 'leave-guide', contsTtl: '휴가 신청 안내' }])));
    const { client, unmount } = renderList();
    await screen.findByRole('link', { name: '휴가 신청 안내' });
    const input = screen.getByLabelText('제목·요약');
    fireEvent.change(input, { target: { value: '출장' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeInTheDocument();
    fireEvent.submit(screen.getByRole('search', { name: '안내 페이지 찾기' }));
    const empty = await screen.findByTestId('published-pages-empty');
    expect(empty).toHaveTextContent('"출장"에 대한 검색 결과가 없습니다.');
    expect(empty).toHaveTextContent('다른 검색어로 찾거나 초기화를 눌러 전체 목록을 보세요.');
    expect(within(screen.getByTestId('work-list-active-filters')).getByText('제목·요약: 출장')).toBeInTheDocument();
    expect(await screen.findByTestId('empty-recovery-bar')).toBeInTheDocument();
    expect(mocks.getPublishedPages).toHaveBeenLastCalledWith({ keyword: '출장', page: 1, size: 10 }, expect.anything());
    expect(window.location.search).toBe('');

    // 캐시된 0건 데이터가 남은 상태에서 재조회가 실패하면 복구 막대를 숨긴다.
    // 앞서 조회한 빈 검색어 키가 한 번의 실패를 소비하지 않도록 활성 키만 정확히 재조회한다.
    const activeListKey = ['cms', 'published', { keyword: '출장', page: 1, size: 10 }] as const;
    mocks.getPublishedPages.mockRejectedValueOnce(new Error('503'));
    await act(async () => { await client.refetchQueries({ queryKey: activeListKey, exact: true }); });
    expect(await screen.findByRole('alert')).toHaveTextContent('안내 페이지 목록을 불러오지 못했습니다.');
    expect(screen.queryByTestId('empty-recovery-bar')).toBeNull();

    // 복구 후 재마운트 시 세션 검색어 복원 + IME 보호 Esc 초기화
    mocks.getPublishedPages.mockImplementation(async ({ keyword }: { keyword: string }) => (keyword
      ? pageOf([])
      : pageOf([{ contsPathNm: 'leave-guide', contsTtl: '휴가 신청 안내' }])));
    await act(async () => { await client.refetchQueries({ queryKey: activeListKey, exact: true }); });
    await screen.findByTestId('empty-recovery-bar');
    unmount();

    renderList();
    const restoredInput = screen.getByLabelText('제목·요약');
    expect(restoredInput).toHaveValue('출장');
    fireEvent.keyDown(restoredInput, { key: 'Escape', isComposing: true });
    expect(restoredInput).toHaveValue('출장');
    fireEvent.keyDown(restoredInput, { key: 'Escape' });
    expect(await screen.findByRole('link', { name: '휴가 신청 안내' })).toBeInTheDocument();
  });

  it('세션에 저장된 쪽 번호가 전체 쪽 수를 넘으면 마지막 유효 쪽으로 보정하고 빈 상태를 노출하지 않는다', async () => {
    window.sessionStorage.setItem('egov.list-session.v1:cms-published-pages', JSON.stringify({ keyword: '', page: 5 }));
    mocks.getPublishedPages.mockImplementation(async ({ page }: { page: number }) => (page === 2
      ? { list: [{ contsPathNm: 'p11', contsTtl: '열한 번째 안내' }], total: 11, page: 2, size: 10, totalPage: 2 }
      : { list: [], total: 11, page, size: 10, totalPage: 2 }));
    renderList();

    expect(await screen.findByRole('link', { name: '열한 번째 안내' })).toBeInTheDocument();
    expect(screen.queryByTestId('published-pages-empty')).toBeNull();
    expect(mocks.getPublishedPages).toHaveBeenCalledWith({ keyword: '', page: 5, size: 10 }, expect.anything());
    expect(mocks.getPublishedPages).toHaveBeenCalledWith({ keyword: '', page: 2, size: 10 }, expect.anything());
  });

  it('조회에 실패하면 목록 자리에서 알리고 다시 시도할 수 있다 — 빈 목록으로 위장하지 않는다', async () => {
    mocks.getPublishedPages.mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce(pageOf([{ contsPathNm: 'leave-guide', contsTtl: '휴가 신청 안내' }]));
    renderList();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('안내 페이지 목록을 불러오지 못했습니다.');
    expect(screen.queryByTestId('published-pages-empty')).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByRole('link', { name: '휴가 신청 안내' })).toBeInTheDocument());
  });
});
