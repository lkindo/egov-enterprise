import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 협업 허브 스크랩 탭의 **등록·수정 진입점** 계약. 스크랩 탭은 스크랩 소유 hub-tabs-collaboration 기여라(허브 분해 H1) 이 시험도
 * 스크랩 디렉터리에 두고 실제 레지스트리로 허브를 그린다 — 스크랩이 빠진 구성에서는 기능과 함께 지워진다.
 *
 * ── 이 파일이 막는 회귀 ──────────────────────────────────────────────────────
 * §A3-1 이행으로 `insertScrap`(등록)과 `selectScrapDetail/[id]`(수정)이 page-redirect 가 됐는데
 * 이 허브는 두 라우트를 **계속 가리키고 있었다**. 결과는 둘 다 조용한 고장이었다.
 *
 *   - '스크랩 등록' → insertScrap → 스크랩 목록. 등록이라 적힌 버튼이 목록으로 떨어졌다.
 *   - 행 클릭 → selectScrapDetail/{scrapSn} → 스크랩 목록. **어느 스크랩을 눌렀는지
 *     식별자가 통째로 버려졌다.** 리다이렉트가 200 을 돌려주므로 오류도 남지 않는다.
 *
 * 같은 디렉터리의 소스 가드(`src/__tests__/a3-1-migrated-route-guard.test.ts`)는 "퇴역 라우트를
 * 가리키지 않는다" 만 본다. 그것만으로는 **링크를 지우고 아무것도 안 해도 통과**하므로,
 * 여기서 두 진입점이 실제로 모달을 여는 것과 수정 모달이 그 행의 값을 들고 오는 것을 고정한다.
 *
 * ⚠ 라우터 이동이 없다는 것도 함께 단언한다 — 모달을 열면서 동시에 이동하면 맥락(현재 탭·목록)이
 *   다시 사라지고, 그것이 이 이행이 없애려던 바로 그 손실이다.
 */

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  push: vi.fn(),
  replace: vi.fn(),
  listScraps: vi.fn(),
  createScrap: vi.fn(),
  updateScrap: vi.fn(),
  deleteMutation: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  scrapRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  usePathname: () => '/admin/collaboration',
  useSearchParams: () => new URLSearchParams('tab=SCRAPS'),
}));

vi.mock('@/queries/scrap-query-options', () => ({
  scrapKeys: { all: ['scraps'], lists: () => ['scraps', 'list'], list: (params: unknown) => ['scraps', 'list', params] },
  scrapQueryOptions: {
    list: (params: unknown) => ({
      queryKey: ['scraps', 'list', params],
      queryFn: () => mocks.listScraps(params),
    }),
  },
  scrapMutationOptions: {
    create: () => ({ mutationFn: mocks.createScrap }),
    update: () => ({ mutationFn: mocks.updateScrap }),
    remove: () => ({ mutationFn: mocks.deleteMutation }),
  },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast, success: mocks.toast, error: mocks.toast, removeToast: () => {} }),
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({
  useConfirm: () => mocks.confirm,
}));

// 스크랩 탭은 내 스크랩 목록 조회 권한(SCRAP_READ)이 있는 주체에게 보인다(허브 분해 H5) — 그 권한을 가진 주체를 대역한다.
vi.mock('@/contexts/AuthContext', () => {
  const user = { id: 'u', permissions: mocks.permissions, authorizationVersion: 'v1' };
  return { useAuth: () => ({ user }), useOptionalAuth: () => ({ user }) };
});

import CollaborationHubClient from '../../CollaborationHubClient';

function renderHub() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <CollaborationHubClient defaultTab="SCRAPS" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permissions.splice(0, mocks.permissions.length, 'SCRAP_READ', 'SCRAP_CREATE', 'SCRAP_UPDATE');
  mocks.scrapRows = [
    {
      scrapSn: 17,
      scrapNm: '참고 자료',
      scrapUrl: 'https://example.com/reference',
      scrapExpln: '나중에 다시 볼 것',
      useYn: 'Y',
    },
  ];
  mocks.listScraps.mockImplementation(async () => ({ list: mocks.scrapRows, total: mocks.scrapRows.length, totalPage: 1 }));
});

describe('협업 허브 스크랩 탭: 등록·수정은 라우트 이동이 아니라 모달이다', () => {
  it('조회만 가능하면 제목은 표시하고 등록과 편집은 열지 않는다', async () => {
    mocks.permissions.splice(1);
    renderHub();
    expect(await screen.findByText('참고 자료')).toBeVisible();
    expect(screen.queryByRole('button', { name: /스크랩 등록|참고 자료 스크랩 열기/ })).toBeNull();
    await userEvent.click(screen.getByText('참고 자료'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('행을 열면 그 스크랩의 수정 모달이 값과 함께 뜨고 라우터는 움직이지 않는다', async () => {
    const user = userEvent.setup();
    renderHub();

    const openRow = await screen.findByRole('button', { name: '참고 자료 스크랩 열기' });
    await user.click(openRow);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    // 제목이 '수정' 이어야 한다 — 등록 모달이 뜨면 사용자는 새 스크랩을 만들게 된다.
    expect(await screen.findByText('스크랩 수정')).toBeInTheDocument();

    // 행의 값이 폼에 실려 와야 한다. 비어 있으면 저장 시 기존 값이 지워진다.
    expect(screen.getByTestId('scrap-name-input')).toHaveValue('참고 자료');
    expect(screen.getByTestId('scrap-url-input')).toHaveValue('https://example.com/reference');

    // 퇴역 라우트로의 이동이 남아 있으면 맥락이 다시 사라진다.
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("'스크랩 등록'은 빈 등록 모달을 열고 라우터는 움직이지 않는다", async () => {
    const user = userEvent.setup();
    renderHub();

    await user.click(await screen.findByRole('button', { name: /스크랩 등록/ }));

    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(screen.getByText('스크랩 등록', { selector: 'h2, h3, [id]' })).toBeInTheDocument();
    expect(screen.getByTestId('scrap-name-input')).toHaveValue('');
    expect(mocks.push).not.toHaveBeenCalled();
  });
});

describe('협업 허브 스크랩 탭: 표 이름', () => {
  it('표 탐색으로 들어온 화면 낭독기 사용자에게 기본값이 아니라 스크랩 목록이라고 알린다', async () => {
    renderHub();

    await screen.findByRole('button', { name: '참고 자료 스크랩 열기' });
    expect(screen.getByRole('table', { name: '스크랩 목록' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: '데이터 목록' })).toBeNull();
  });

  it('ScrapCollaborationTab: SCRAP_DELETE 권한이 없으면 삭제 버튼을 숨기고, 있으면 중복 방지(disabled/aria-busy)와 실패 안내를 지킨다', async () => {
    const user = userEvent.setup();
    const deleteMutation = mocks.deleteMutation;
    mocks.confirm.mockResolvedValue(true);
    let rejectDelete!: (error: Error) => void;
    deleteMutation.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectDelete = reject; }));
    const first = renderHub();
    expect(await screen.findByText('https://example.com/reference')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /참고 자료 삭제/ })).not.toBeInTheDocument();
    first.unmount();

    mocks.permissions.push('SCRAP_DELETE');
    renderHub();
    const deleteBtn = await screen.findByRole('button', { name: '참고 자료 삭제' });
    await user.click(deleteBtn);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(deleteMutation).toHaveBeenCalledTimes(1));
    expect(deleteBtn).toBeDisabled();
    expect(deleteBtn).toHaveAttribute('aria-busy', 'true');
    await user.click(deleteBtn);
    expect(deleteMutation).toHaveBeenCalledTimes(1);

    rejectDelete(new Error('삭제 실패'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('삭제 실패', 'error'));
  });

  it('검색 필터가 query 파라미터로 전달되고 0건 복구 막대가 조건을 초기화한다', async () => {
    const user = userEvent.setup();
    renderHub();

    expect(await screen.findByText('참고 자료')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '번호' })).toBeNull();

    mocks.listScraps.mockResolvedValue({ list: [], total: 0, totalPage: 0 });
    const searchInput = screen.getByRole('textbox', { name: '스크랩명·URL·설명' });
    await user.type(searchInput, '가이드');
    await user.click(screen.getByRole('button', { name: '조회' }));

    await waitFor(() => expect(mocks.listScraps).toHaveBeenLastCalledWith({ page: 1, size: 10, searchWrd: '가이드' }));
    expect(await screen.findByRole('button', { name: '스크랩명·URL·설명: "가이드" 해제' })).toBeInTheDocument();
    const recovery = await screen.findByTestId('empty-recovery-bar');
    const resetBtn = recovery.querySelector('button');
    expect(resetBtn).not.toBeNull();
    await user.click(resetBtn!);
    await waitFor(() => expect(mocks.listScraps).toHaveBeenLastCalledWith({ page: 1, size: 10 }));
    expect(searchInput).toHaveValue('');
  });
});
