import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BookOpen } from 'lucide-react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 지식 허브 게시판 셸의 호스트 계약(허브 분해 H2). 셸 고유 탭은 위키·FAQ·Q&A 이고 다른 기능의 탭은 hub-tabs-knowledge 레지스트리에서 온다 —
 * 여기서는 레지스트리를 가짜 기여로 바꿔 셸이 하는 일만 본다. 실제 커뮤니티 탭은 커뮤니티 디렉터리의 시험이 실제 레지스트리로 본다.
 */

const mocks = vi.hoisted(() => ({ search: '', getArticles: vi.fn(), getHotArticles: vi.fn(), getStats: vi.fn(), getBoardMeta: vi.fn(), tabs: [] as unknown[] }));
const boardMeta = (bbsId: string, inUse = true) => ({ bbsId, bbsTtl: '시험 게시판', inUse, requiredEditPermissions: [], prvtPstPlcyCd: 'NONE' });

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/admin/help',
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'u', permissions: ['BOARD_READ'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
// [2026-10-26 ADR-0043] 허브는 열린 탭 게시판의 사용자용 메타를 읽는다(글쓰기 판정·실제 게시판 이름) — 실제 요청을 보내지 않게 대역을 둔다.
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { getBoardMeta: mocks.getBoardMeta } }));
vi.mock('@/services/business/knowledge/knowledgeService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/business/knowledge/knowledgeService')>()),
  knowledgeService: { getArticles: mocks.getArticles, getHotArticles: mocks.getHotArticles, getStats: mocks.getStats },
}));
vi.mock('@/extensions/generated-hub-tabs-knowledge', () => ({ hubTabsKnowledge: [mocks.tabs] }));

import KnowledgeHubClient from '../KnowledgeHubClient';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

const Actions = () => <button type="button">가짜 머리 동작</button>;
const tab = (id: string, order: number, label: string, bbsId: string) =>
  ({ id, order, label, view: { description: `${label} 설명`, icon: BookOpen, bbsId, Actions }, visibleWhen: { always: '시험' } });

function renderHub(search: string) {
  mocks.search = search;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><KnowledgeHubClient /></QueryClientProvider>);
}
/** 이용 현황 패널을 사용자처럼 연다 — 요약을 눌러 details 의 toggle 이 일어나야 조회가 시작된다. */
async function openStats(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  await user.click(within(panel).getByText('게시판 이용 현황'));
  await waitFor(() => expect((panel as HTMLDetailsElement).open).toBe(true));
}
const tabNames = () => within(screen.getByRole('tablist', { name: '지식 카테고리' })).getAllByRole('tab')
  .map((element) => [element.querySelector('span span')?.textContent, element.getAttribute('aria-selected')]);

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.clearAllMocks();
  mocks.getArticles.mockResolvedValue({ list: [], total: 0 });
  mocks.getHotArticles.mockResolvedValue({ list: [] });
  mocks.getStats.mockResolvedValue({});
  mocks.getBoardMeta.mockImplementation(async (bbsId: string) => boardMeta(bbsId));
  // 대역 모듈이 같은 배열을 들고 있어 제자리에서 바꾼다. 레지스트리는 지식 허브 전용이라(GAP-SLOT-001) 다른 허브의 탭이 섞일 수 없다.
  mocks.tabs.splice(0, Infinity, tab('LOUNGE', 50, '라운지', 'BBSMSTR_LOUNGE'), tab('CLUB', 40, '동호회', 'BBSMSTR_CLUB'));
});

describe('지식 허브 게시판 셸', () => {
  it('셸 고유 탭 뒤에 자기 허브의 기여 탭을 order 순으로 붙이고, 기여 탭은 그 게시판을 조회하며 머리 동작을 둔다', async () => {
    renderHub('tab=club');
    expect(tabNames()).toEqual([['위키', 'false'], ['자주 묻는 질문', 'false'], ['질의응답', 'false'], ['동호회', 'true'], ['라운지', 'false']]);
    expect(screen.getByText('동호회 설명')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '가짜 머리 동작' })).toBeInTheDocument();
    await waitFor(() => expect(mocks.getArticles).toHaveBeenCalledWith(expect.objectContaining({ bbsId: 'BBSMSTR_CLUB' })));
  });

  it('`?bbsId=` 는 기여 탭의 게시판도 그 탭으로 연다', () => {
    renderHub('bbsId=BBSMSTR_LOUNGE');
    expect(tabNames().find(([, selected]) => selected === 'true')).toEqual(['라운지', 'true']);
  });

  it('셸 고유 탭에는 기여의 머리 동작이 없다', () => {
    renderHub('tab=FAQ');
    expect(screen.queryByRole('button', { name: '가짜 머리 동작' })).toBeNull();
  });

  it('기여가 없는 구성에서는 탭 셋만 있고, 기여 탭 값은 기본 탭(위키)으로 떨어진다', () => {
    mocks.tabs.splice(0, Infinity);
    renderHub('tab=COMMUNITY');
    expect(tabNames()).toEqual([['위키', 'true'], ['자주 묻는 질문', 'false'], ['질의응답', 'false']]);
  });

  // 사용 안 함 게시판의 통계는 서버가 운영자에게도 404 로 닫는다 — 조회하면 늘 실패하는 '다시 시도'만 남는다.
  it('사용 안 함 게시판은 이용 현황을 조회하지 않고, 실패·다시 시도 대신 이유를 말한다', async () => {
    mocks.getBoardMeta.mockImplementation(async (bbsId: string) => boardMeta(bbsId, false));
    renderHub('');
    const statsPanel = screen.getByText('게시판 이용 현황').closest('details') as HTMLElement;

    expect(await within(statsPanel).findByText('사용 안 함 게시판은 이용 현황을 제공하지 않습니다.')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getHotArticles).toHaveBeenCalled());
    expect(mocks.getStats).not.toHaveBeenCalled();
    expect(within(statsPanel).queryByText('조회 실패')).toBeNull();
    expect(within(statsPanel).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  // 이용 현황은 닫힌 패널이고 서버가 조회마다 게시판 전체를 집계한다 — 열지 않은 사용자에게는 부르지 않는다.
  it('이용 현황은 패널을 열기 전에는 조회하지 않고, 열면 그 게시판의 값을 부른다', async () => {
    mocks.getStats.mockResolvedValue({ totalArticles: 12, totalViews: 34, topContributor: '기여자' });
    const user = userEvent.setup();
    renderHub('');
    const statsPanel = screen.getByText('게시판 이용 현황').closest('details') as HTMLElement;

    await waitFor(() => expect(mocks.getBoardMeta).toHaveBeenCalled());
    await waitFor(() => expect(mocks.getHotArticles).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(mocks.getStats).not.toHaveBeenCalled();

    await openStats(user, statsPanel);
    expect(await within(statsPanel).findByText('기여자')).toBeInTheDocument();
    expect(within(statsPanel).getByText('12')).toBeInTheDocument();
    expect(mocks.getStats).toHaveBeenCalledTimes(1);
    // 열린 탭(기본 위키)의 게시판을 집계한다 — 주 목록이 부른 게시판과 같다.
    expect(mocks.getStats).toHaveBeenCalledWith(mocks.getArticles.mock.calls[0]![0].bbsId);
  });

  it('이용 현황에 값이 없으면 0 을 지어내지 않고 - 로 둔다', async () => {
    const user = userEvent.setup();
    renderHub('');
    const statsPanel = screen.getByText('게시판 이용 현황').closest('details') as HTMLElement;

    await openStats(user, statsPanel);
    await waitFor(() => expect(mocks.getStats).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(statsPanel).queryAllByText('불러오는 중…')).toHaveLength(0));
    expect(within(statsPanel).getAllByText('-')).toHaveLength(3);
    expect(within(statsPanel).queryByText('0')).toBeNull();
  });

  it('게시판 메타를 받는 동안에는 이용 현황을 조회하지 않고 불러오는 중이라고 말한 뒤, 사용 중이면 조회한다', async () => {
    let settle!: (meta: ReturnType<typeof boardMeta>) => void;
    mocks.getBoardMeta.mockImplementation(() => new Promise((resolve) => { settle = resolve; }));
    mocks.getStats.mockResolvedValue({ totalArticles: 12, totalViews: 34, topContributor: '기여자' });
    const user = userEvent.setup();
    renderHub('');
    const statsPanel = screen.getByText('게시판 이용 현황').closest('details') as HTMLElement;
    await openStats(user, statsPanel);

    await waitFor(() => expect(mocks.getHotArticles).toHaveBeenCalled());
    expect(within(statsPanel).getAllByText('불러오는 중…')).toHaveLength(3);
    expect(mocks.getStats).not.toHaveBeenCalled();

    await act(async () => { settle(boardMeta('BBSMSTR_WIKI')); });
    expect(await within(statsPanel).findByText('기여자')).toBeInTheDocument();
    expect(mocks.getStats).toHaveBeenCalledTimes(1);
  });

  // 앱 QueryClient 는 데이터 없는 첫 조회의 5xx 를 오류 경계로 올린다. 인기 문서·통계는 패널 안에서 실패를 말하는 보조 조회라
  // 그 실패로 주 목록까지 오류 화면으로 바뀌지 않는다.
  it('🚨 인기 문서·통계의 첫 조회가 5xx 여도 허브를 오류 경계로 바꾸지 않고 패널 안에서 알린다', async () => {
    const serverError = () => Object.assign(new Error('HTTP 503'), { response: { status: 503 } });
    mocks.getHotArticles.mockRejectedValue(serverError());
    mocks.getStats.mockRejectedValue(serverError());
    mocks.search = '';
    const user = userEvent.setup();
    render(<QueryClientProvider client={createAppQueryClient()}><KnowledgeHubClient /></QueryClientProvider>);
    await openStats(user, screen.getByText('게시판 이용 현황').closest('details') as HTMLElement);

    expect(await screen.findByText('인기 문서를 불러오지 못했습니다.', undefined, { timeout: 5000 })).toHaveAttribute('role', 'alert');
    await waitFor(() => expect(screen.getAllByText('조회 실패')).toHaveLength(3));
    expect(screen.getByRole('tablist', { name: '지식 카테고리' })).toBeInTheDocument();
  });

  it('🚨 인기 문서·통계의 5xx 실패 안내 자리의 다시 시도는 그 조회만 다시 불러 패널을 채운다', async () => {
    const serverError = () => Object.assign(new Error('HTTP 503'), { response: { status: 503 } });
    mocks.getHotArticles.mockRejectedValue(serverError());
    mocks.getStats.mockRejectedValue(serverError());
    mocks.search = '';
    const user = userEvent.setup();
    render(<QueryClientProvider client={createAppQueryClient()}><KnowledgeHubClient /></QueryClientProvider>);
    await openStats(user, screen.getByText('게시판 이용 현황').closest('details') as HTMLElement);

    const hotAlert = await screen.findByText('인기 문서를 불러오지 못했습니다.', undefined, { timeout: 5000 });
    await waitFor(() => expect(screen.getAllByText('조회 실패')).toHaveLength(3));
    const articleCalls = mocks.getArticles.mock.calls.length;
    mocks.getHotArticles.mockResolvedValue({ list: [{ pstSn: 7, bbsId: 'BBSMSTR_HOT', pstTtl: '복구된 인기 문서', inqCnt: 5 }] });
    mocks.getStats.mockResolvedValue({ totalArticles: 12, totalViews: 34, topContributor: '복구 작성자' });

    await user.click(within(hotAlert.parentElement as HTMLElement).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('복구된 인기 문서')).toBeInTheDocument();
    expect(screen.queryByText('인기 문서를 불러오지 못했습니다.')).toBeNull();

    const statsPanel = screen.getByText('게시판 이용 현황').closest('details') as HTMLElement;
    await user.click(within(statsPanel).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(statsPanel).queryAllByText('조회 실패')).toHaveLength(0));
    expect(within(statsPanel).getByText('복구 작성자')).toBeInTheDocument();
    expect(within(statsPanel).queryByRole('button', { name: '다시 시도' })).toBeNull();
    // 보조 패널의 재시도는 주 목록을 다시 부르지 않는다.
    expect(mocks.getArticles).toHaveBeenCalledTimes(articleCalls);
  });
});
