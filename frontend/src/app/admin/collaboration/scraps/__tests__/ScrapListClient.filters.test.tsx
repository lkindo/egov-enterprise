import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getMyScraps: vi.fn(),
  permissions: ['SCRAP_READ', 'SCRAP_CREATE', 'SCRAP_UPDATE', 'SCRAP_DELETE'],
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }),
}));
vi.mock('@/services/business/user/ScrapService', () => ({
  scrapService: { getMyScraps: mocks.getMyScraps },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/collaboration/scraps/selectScrapList',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));

import ScrapListClient from '../selectScrapList/ScrapListClient';

const renderList = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ScrapListClient />
  </QueryClientProvider>,
);

describe('ScrapListClient 하이브리드 필터·세션·0건 복구', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
    mocks.getMyScraps.mockResolvedValue({
      list: [{ scrapSn: 1, scrapNm: '전자정부 가이드', scrapUrl: 'https://example.com/guide', scrapExpln: '참고', targetAvailable: null }],
      total: 1,
      totalPage: 1,
    });
  });

  it('번호 열을 제거하고 시맨틱 text-primary 링크와 검색·0건 복구·세션 유지를 제공한다', async () => {
    const view = renderList();
    const link = await screen.findByRole('link', { name: /https:\/\/example\.com\/guide/ });
    expect(link).toHaveClass('text-primary');
    expect(link).not.toHaveClass('text-hub-blue');
    expect(screen.queryByRole('columnheader', { name: '번호' })).toBeNull();

    mocks.getMyScraps.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    const searchInput = screen.getByRole('textbox', { name: '스크랩명·URL·설명' });
    fireEvent.change(searchInput, { target: { value: '없는문서' } });
    expect(screen.getByText('아직 적용하지 않은 조건이 있습니다. 조회를 눌러 주세요.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '조회' }));

    await waitFor(() => expect(mocks.getMyScraps).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '없는문서' }));
    expect(await screen.findByText('"없는문서"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    await screen.findByTestId('empty-recovery-bar');

    view.unmount();
    renderList();
    await waitFor(() => expect(mocks.getMyScraps).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '없는문서' }));
    expect(screen.getByRole('textbox', { name: '스크랩명·URL·설명' })).toHaveValue('없는문서');

    const remountedRecovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(remountedRecovery).getByRole('button', { name: '조건 모두 지우기' }));
    await waitFor(() => expect(mocks.getMyScraps).toHaveBeenLastCalledWith({ page: 1, size: 10 }));
    expect(screen.getByRole('textbox', { name: '스크랩명·URL·설명' })).toHaveValue('');
  });
});
