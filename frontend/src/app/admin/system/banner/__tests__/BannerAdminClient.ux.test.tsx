import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import BannerAdminClient from '../BannerAdminClient';

const mocks = vi.hoisted(() => ({
  getBanners: vi.fn(),
  getPopups: vi.fn(),
  query: '',
  replace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  usePathname: () => '/admin/system/banner',
  useSearchParams: () => new URLSearchParams(mocks.query),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { permissions: ['BANNER_ADMIN_READ', 'POPUP_ADMIN_READ'], authorizationVersion: 'v1' }, loading: false }),
}));
vi.mock('next/dynamic', () => ({ default: () => function TestModal() { return null; } }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/attachment-image', () => ({
  AttachmentImage: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
  extractAtchFileSn: () => null,
}));
vi.mock('@/services/foundation/system/BannerAdminService', () => ({
  bannerAdminService: { getBannerList: (...args: unknown[]) => mocks.getBanners(...args) },
}));
vi.mock('@/services/foundation/system/PopupAdminService', () => ({
  popupAdminService: { getPopupList: (...args: unknown[]) => mocks.getPopups(...args) },
}));
vi.mock('@/services/foundation/system/FileAdminService', () => ({ fileAdminService: { uploadFiles: vi.fn() } }));
vi.mock('@/app/actions/promotionActions', () => ({
  saveBannerAction: vi.fn(), deleteBannerAction: vi.fn(), savePopupAction: vi.fn(), deletePopupAction: vi.fn(),
}));

const BANNER = { bnrSn: 1, bnrNm: '메인 배너', linkUrl: '', bnrImgNm: '', sortOrdr: 1, rfltYn: 'Y' as const, version: 0 };
const POPUP = {
  popupSn: 2, popupTtlNm: '공지 팝업', fileUrl: '', popupWdthPstn: '0', popupVrtcPstn: '0',
  popupWdthSz: '400', popupVrtcSz: '300', ntceBgnde: '2026-12-01', ntceEndde: '2026-12-31',
  stopvewSetupYn: 'N' as const, ntceYn: 'Y' as const, version: 0,
};

function renderClient(initialQuery = '') {
  mocks.query = initialQuery;
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <BannerAdminClient initialBanners={[]} initialPopups={[]} />
    </QueryClientProvider>
  );
  const view = render(tree());
  const rerenderQuery = (nextQuery: string) => {
    mocks.query = nextQuery;
    view.rerender(tree());
  };
  let mounted = true;
  const origUnmount = view.unmount.bind(view);
  view.unmount = () => {
    mounted = false;
    origUnmount();
  };
  mocks.replace.mockImplementation((url: string) => {
    const next = new URL(url, 'http://localhost');
    const qs = next.search.replace(/^\?/, '');
    queueMicrotask(() => {
      if (mounted) rerenderQuery(qs);
    });
  });
  return { ...view, rerenderQuery };
}

describe('BannerAdminClient 조회·필터·복구 UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeSessionListState();
    window.sessionStorage.clear();
    mocks.query = '';
    mocks.getBanners.mockResolvedValue({ list: [BANNER], total: 1, page: 1, size: 20, totalPage: 1 });
    mocks.getPopups.mockResolvedValue({ list: [POPUP], total: 1, page: 1, size: 20, totalPage: 1 });
  });

  it('배너·팝업 전환은 button+aria-pressed 로 유지하고, rfltYn·postingState 필터와 0건 복구 막대를 제공한다', async () => {
    const user = userEvent.setup();
    mocks.getBanners.mockImplementation(({ rfltYn }: { rfltYn?: string }) => (
      rfltYn === 'N'
        ? Promise.resolve({ list: [], total: 0, page: 1, size: 20, totalPage: 1 })
        : Promise.resolve({ list: [BANNER], total: 1, page: 1, size: 20, totalPage: 1 })
    ));
    mocks.getPopups.mockImplementation(({ postingState }: { postingState?: string }) => (
      postingState === 'ENDED'
        ? Promise.resolve({ list: [], total: 0, page: 1, size: 20, totalPage: 1 })
        : Promise.resolve({ list: [POPUP], total: 1, page: 1, size: 20, totalPage: 1 })
    ));

    renderClient();
    const bannerBtn = screen.getByRole('button', { name: /배너 설정/ });
    const popupBtn = screen.getByRole('button', { name: /팝업 설정/ });
    expect(bannerBtn).toHaveAttribute('aria-pressed', 'true');
    expect(popupBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(await screen.findByText('메인 배너')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: '게시 상태' }), 'N');
    await waitFor(() => expect(mocks.getBanners).toHaveBeenLastCalledWith(
      expect.objectContaining({ rfltYn: 'N', page: 1, size: 20 }),
    ));
    expect(await screen.findByText('조건에 맞는 배너가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('게시 상태: 대기 중')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체 상태로 보기' }));
    expect(await screen.findByText('메인 배너')).toBeInTheDocument();

    await user.click(popupBtn);
    expect(await screen.findByText('공지 팝업')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: '게시 여부' }), 'ENDED');
    await waitFor(() => expect(mocks.getPopups).toHaveBeenLastCalledWith(
      expect.objectContaining({ postingState: 'ENDED', page: 1, size: 20 }),
    ));
    expect(await screen.findByText('조건에 맞는 팝업이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('게시 여부: 게시 종료')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '전체 상태로 보기' }));
    expect(await screen.findByText('공지 팝업')).toBeInTheDocument();
  });

  it('비활성 탭에 필터 조건이 남아 있으면 툴바 요약에 (조건 적용) 을 표시하고, 3쪽 필터 변경 시 대기 표시·이전 쪽 이동 해제를 처리한다', async () => {
    const user = userEvent.setup();
    mocks.getBanners.mockImplementation(({ rfltYn, page }: { rfltYn?: string; page: number }) => (
      rfltYn === 'N'
        ? Promise.resolve({ list: [], total: 0, page, size: 20, totalPage: 1 })
        : Promise.resolve({ list: [BANNER], total: 60, page, size: 20, totalPage: 3 })
    ));
    const view = renderClient('tab=banner&page=3');
    expect(await screen.findByText('메인 배너')).toBeInTheDocument();
    mocks.getBanners.mockClear();

    // URL 반영을 잠시 지연시켜 낡은 page=3 으로 새 필터 조회가 나가지 않고 갱신 중 표시가 뜨는지 검증한다.
    mocks.replace.mockImplementation(() => undefined);

    await user.selectOptions(screen.getByRole('combobox', { name: '게시 상태' }), 'N');
    expect(mocks.replace).toHaveBeenCalledWith('/admin/system/banner?page=1&tab=banner', { scroll: false });
    expect(mocks.getBanners).not.toHaveBeenCalledWith(expect.objectContaining({ page: 3, rfltYn: 'N' }));
    expect(screen.getByRole('table', { name: '배너 목록' })).toHaveAttribute('aria-busy', 'true');

    // 대기 중 이전 페이지로 이동하면 pendingResetFilterKey 가 풀려 2쪽 조회가 실행된다.
    mocks.replace.mockImplementation((url: string) => {
      const next = new URL(url, 'http://localhost');
      const qs = next.search.replace(/^\?/, '');
      queueMicrotask(() => view.rerenderQuery(qs));
    });
    await user.click(screen.getByRole('button', { name: '이전 페이지' }));
    await waitFor(() => expect(mocks.getBanners).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, rfltYn: 'N' }),
    ));

    // URL 이 page=1 로 반영되면 1쪽을 조회하고 갱신 중 표시가 거둬진다.
    view.rerenderQuery('tab=banner&page=1');
    await waitFor(() => expect(mocks.getBanners).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, rfltYn: 'N' }),
    ));
    await waitFor(() => expect(screen.getByRole('table', { name: '배너 목록' })).not.toHaveAttribute('aria-busy'));

    // 팝업 탭으로 전환하면 배너 요약에 조건 적용 표식이 나타난다.
    view.rerenderQuery('tab=popup&page=1');
    const toolbar = await screen.findByTestId('work-list-toolbar');
    await waitFor(() => expect(toolbar).toHaveTextContent('배너 0 (조건 적용)'));
    view.unmount();
  });
});
