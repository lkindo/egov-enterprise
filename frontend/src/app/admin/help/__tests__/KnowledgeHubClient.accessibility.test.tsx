import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { menuService } from '@/services/business/user/MenuService';
import { expectNoAxeViolations } from '@/test-utils/axe';
import { inProjection } from '@/test-utils/projection';

const harness = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  // [2026-08-29] 탭을 스펙마다 바꿀 수 있게 한다. 종전에는 'tab=FAQ' 가 하드코딩돼 있어
  //   defaultTab 을 무엇으로 주든 화면이 FAQ 였고, Q&A 분기는 스펙이 닿지 못했다.
  search: 'tab=FAQ',
  statsLoading: false,
  articlesError: null as Error | null,
  /**
   * 인기 문서·최근 활동(기본 목록과 같은 조회)의 첫 응답 전 — 받은 값이 아직 없다. 'paused' 는 오프라인으로 멈춘 첫 조회라
   * isPending 이지만 isLoading 은 false 다(isLoading 으로 판정하면 이 상태를 빈 결과로 잘못 읽는다).
   */
  asidePending: false as false | 'fetching' | 'paused',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/help/faq',
  useRouter: () => ({ push: harness.push, replace: harness.replace }),
  useSearchParams: () => new URLSearchParams(harness.search),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'ROLE_ADMIN' } }),
}));

const article = {
  pstSn: 101,
  bbsId: 'BBSMSTR_AAAAAAAAAAAA',
  pstTtl: '합성 FAQ 문서',
  inqCnt: 3,
  // [2026-09-26 DIP V2] 서버가 싣는 필드로 만든다 — 종전 픽스처는 서버가 보내지 않는 frstRegisterNm·
  //   frstRegisterPnttmStr 을 넣어 화면이 그 필드를 읽는다는 사실이 스펙에서 보이지 않았다.
  userNm: '합성 작성자',
  crtDt: '2026-08-21T09:00:00',
  // [2026-08-29] statusCd 를 걷고 실재하는 Q&A 상태 컬럼을 쓴다. statusCd 는 백엔드에 없는
  //   필드였고(main 소스·Flyway 전체 grep 0건), 픽스처가 그 값을 넣고 있어 "화면이 없는
  //   필드를 읽는다" 는 사실이 이 스펙에서 보이지 않았다.
  qnaSttsCd: 'SOLVED',
};

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  // [DIP B5 F10] 최근 활동은 기본 목록 조회를 공유하고 select 로 바꾼다 — 모의 구현도 select 를 적용한다.
  useQuery: ({ queryKey, select }: { queryKey: string[]; select?: (data: unknown) => unknown }) => {
    const common = {
      isError: false,
      error: null,
      isLoading: false,
      isFetching: false,
      refetch: vi.fn(),
    };

    switch (queryKey[0]) {
      case 'knowledge-articles':
        if (harness.articlesError) {
          return { ...common, isError: true, error: harness.articlesError, data: undefined };
        }
        if (harness.asidePending) return { ...common, isPending: true, isLoading: harness.asidePending === 'fetching', data: undefined };
        return { ...common, data: select ? select({ list: [article], total: 1 }) : { list: [article], total: 1 } };
      case 'hot-articles':
        if (harness.asidePending) return { ...common, isPending: true, isLoading: harness.asidePending === 'fetching', data: undefined };
        return { ...common, data: { list: [article] } };
      case 'knowledge-stats':
        if (harness.statsLoading) return { ...common, isLoading: true, data: undefined };
        return {
          ...common,
          data: { totalViews: 3, topContributor: '합성 작성자' },
        };
      // [2026-10-26 ADR-0043] 열린 탭 게시판의 사용자용 메타(글쓰기 판정·실제 게시판 이름).
      case 'board-masters':
        return {
          ...common,
          isPending: false,
          data: { bbsId: 'BBSMSTR_AAAAAAAAAAAA', bbsTtl: '공지사항', inUse: true, requiredEditPermissions: ['NOTICE_EDIT', 'FAQ_EDIT'], prvtPstPlcyCd: 'NONE' },
        };
      default:
        throw new Error(`unexpected query: ${queryKey[0]}`);
    }
  },
}));

import KnowledgeHubClient from '../KnowledgeHubClient';

describe('KnowledgeHubClient accessibility semantics', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
    harness.search = 'tab=FAQ';
    harness.statsLoading = false;
    harness.articlesError = null;
    harness.asidePending = false;
  });

  it('uses semantic foregrounds on matching card surfaces and preserves truthful FAQ status', async () => {
    const headMenus = vi.spyOn(menuService, 'getHeadMenus');
    const { container } = render(<KnowledgeHubClient defaultTab="FAQ" />);

    expect(screen.getByRole('heading', { level: 1, name: '자주 묻는 질문' })).toBeVisible();
    // [2026-10-26 ADR-0043 NAV-01 A안] 설명은 탭이 실제로 보여 주는 게시판을 말한다('자주 묻는 질문' 탭 = 공지사항 게시판).
    expect(screen.getByText('공지사항 게시판의 글을 보여 줍니다. 제목으로 검색할 수 있습니다.')).toHaveClass('text-muted-foreground');
    /*
     * [2026-09-20] A1 셸 이행으로 총계의 소유자가 화면에서 WorkListPage 결과 툴바로 옮겼다.
     * 셸은 수치만 강조하려고 `총 <span>N</span>건` 으로 쪼개 렌더하므로 getByText('총 1건')
     * 은 **원리적으로** 맞지 않는다(RTL 의 getNodeText 는 직계 텍스트 노드만 잇는다).
     * 그래서 선택자만 옮기고 단언의 내용은 둘 다 그대로 둔다 — 값(총 1건)과 대비(muted).
     * live region 이라는 사실까지 함께 고정해 종전보다 좁아지지 않게 한다.
     */
    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent('총 1건');
    expect(toolbar.querySelector('p[aria-live="polite"]')).toHaveClass('text-muted-foreground');
    expect(screen.getByRole('button', { name: '최신순', pressed: true }))
      .toHaveClass('bg-primary/10', 'text-foreground', 'font-bold');
    /*
     * [2026-08-29] 종전에는 FAQ 행의 '공개' 배지 대비를 검사했다. 그 배지는 어떤 조건도 보지
     * 않는 고정 문자열이었다 — 읽던 필드 `statusCd` 는 이 제품의 백엔드에 존재하지 않아
     * (main 소스·Flyway 전체 grep 0건) 언제나 undefined 였고, 세 분기가 전부 기본값으로
     * 떨어져 FAQ·커뮤니티는 무조건 '공개', 위키는 무조건 '초안', Q&A 는 무조건 '미해결'
     * 이었다. 대비만 완벽한 거짓 상태였다.
     *
     * 배지는 실제 상태 컬럼이 있는 Q&A 에만 남겼으므로, 여기서는 **FAQ 에 상태가 없다**는
     * 사실을 고정한다. 상태 축이 생겨 배지를 되살리면 이 단언이 red 가 되어 알려 준다.
     */
    expect(screen.queryByText('공개')).toBeNull();
    expect(screen.queryByText('상태')).toBeNull();
    const activitySection = screen.getByRole('heading', { name: '최근 활동' }).closest('.bg-card') as HTMLElement;
    expect(within(activitySection).getByText('2026-08-21').parentElement).toHaveClass('text-muted-foreground');
    expect(activitySection).not.toHaveClass('hub-card-dark');

    const search = screen.getByRole('textbox', { name: '지식 검색어' });
    expect(search).toHaveClass('placeholder:text-muted-foreground');

    /*
     * [2026-09-20] 인기 문서 순위 숫자의 선택자를 크기 클래스(span.text-3xl — 30px 장식)에서
     * 의미 훅으로 옮겼다. 검사하는 것은 크기가 아니라 **대비**였고, 그 단언은 그대로다.
     */
    const hotItem = screen.getAllByRole('button', { name: /합성 FAQ 문서.*상세 보기$/ })
      .find((button) => button.querySelector('[data-testid="hot-article-rank"]'));
    expect(hotItem, '인기 문서 항목을 찾지 못했다 — 단언이 vacuous 하다').toBeDefined();
    expect(hotItem?.querySelector('[data-testid="hot-article-rank"]')).toHaveClass('text-muted-foreground');

    // [2026-10-28 D6-2] 인기 문서 단추(순위·제목·조회수)와 목록·현황 카드를 axe 로도 본다 — 보이는 글자가 이름에 없는 단추
    //   (axe 4.14 label-content-name-mismatch) 같은 결함을 격리 E2E 전에 잡는다. 위치 표시(DynamicBreadcrumb)의 메뉴 조회가 끝나
    //   다시 그린 뒤 감사한다 — 감사 도중 DOM 이 바뀌지 않게(그 갱신은 act 밖에서 끝나 경고도 남겼다).
    expect(headMenus).toHaveBeenCalledOnce();
    await act(async () => { await headMenus.mock.results[0]?.value?.catch(() => undefined); });
    await expectNoAxeViolations(container);
  });

  /**
   * [2026-08-29] Q&A 상태는 서버 값에서 온다.
   *
   * 종전에는 존재하지 않는 `statusCd` 를 읽어 답변이 끝난 문의도 빨간 '미해결' 로 보였다.
   * 판정은 값 도메인이 저장소 안에서 갈려 있어(엔티티 기본값 OPEN · 등록 경로 QA01 ·
   * 완료 SOLVED) 이미 있는 SSOT `isQnaSolved` 를 쓴다 — 여기서 자체 비교를 다시 만들면
   * 그 갈림이 화면마다 또 갈라진다.
   */
  it('Q&A 상태를 서버의 qnaSttsCd 로 판정한다 — 지어낸 고정값을 쓰지 않는다', () => {
    harness.search = 'tab=QNA';
    render(<KnowledgeHubClient defaultTab="QNA" />);

    expect(screen.getByText('해결됨')).toBeInTheDocument();
    expect(screen.queryByText('미해결')).toBeNull();
  });

  /**
   * 게시판 이용 현황은 불러오는 동안 0 을 쓰지 않는다.
   * 종전에는 조회 중 상태를 받지 않아 "게시글 수 0 · 누적 조회수 0" 이 먼저 보였다.
   */
  it('게시판 이용 현황은 불러오는 동안 0 이 아니라 불러오는 중을 말한다', () => {
    harness.statsLoading = true;
    render(<KnowledgeHubClient defaultTab="FAQ" />);

    for (const label of ['게시글 수', '누적 조회수', '최다 기여자']) {
      // [2026-09-20] 선택자만 장식 클래스(.hub-card-premium)에서 의미 훅으로 옮겼다.
      const card = screen.getByText(label).closest('[data-testid="board-stat-card"]') as HTMLElement;
      expect(card, `${label} 칸을 찾지 못했다 — 단언이 vacuous 하다`).not.toBeNull();
      expect(within(card).getByText('불러오는 중…')).toBeInTheDocument();
      expect(within(card).queryByText('0')).toBeNull();
    }
  });

  it.each(['fetching', 'paused'] as const)('인기 문서·최근 활동은 첫 응답 전(%s)에 없다고 단정하지 않고 불러오는 중이라고 말한다', (state) => {
    harness.asidePending = state;
    render(<KnowledgeHubClient defaultTab="FAQ" />);

    expect(screen.getByText('인기 문서를 불러오는 중입니다.')).toHaveAttribute('role', 'status');
    expect(screen.getByText('최근 활동을 불러오는 중입니다.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('표시할 문서가 없습니다.')).toBeNull();
    expect(screen.queryByText('표시할 활동이 없습니다.')).toBeNull();
  });

  /**
   * 조회 실패 패널은 axios 가 만든 전송 오류 원문을 보이지 않는다.
   * 서버가 준 문장이나, axios 오류가 아닌 오류의 문장만 덧붙인다(server-error mustNotImply).
   */
  it('문서 목록 조회 실패 패널은 전송 오류 원문을 보이지 않고 사용자 문장만 보인다', () => {
    harness.articlesError = new Error('Request failed with status code 500');
    const { unmount } = render(<KnowledgeHubClient defaultTab="FAQ" />);
    const alert = screen.getByRole('alert');
    expect(within(alert).queryByText('Request failed with status code 500')).toBeNull();
    expect(within(alert).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument();
    unmount();

    harness.articlesError = new Error('권한이 없습니다.');
    render(<KnowledgeHubClient defaultTab="FAQ" />);
    expect(within(screen.getByRole('alert')).getByText('권한이 없습니다.')).toBeInTheDocument();
  });

  it.each([
    ['FAQ', '자주 묻는 질문'],
    ...(inProjection('frontend/src/extensions/community/hub-tabs-knowledge.ts') ? [['COMMUNITY', '커뮤니티']] : []),
  ])('%s의 조회 조건을 접어도 결과 도구에서 정렬과 새로고침을 함께 쓴다', (tab, title) => {
    harness.search = `tab=${tab}`;
    render(<KnowledgeHubClient />);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeVisible();

    const filters = screen.getByTestId('work-list-filter');
    expect(within(filters).queryByText('정렬')).not.toBeInTheDocument();
    filters.removeAttribute('open');
    const tools = within(screen.getByRole('group', { name: '결과 도구' }));
    const sort = within(tools.getByRole('group', { name: '문서 정렬' }));
    expect(sort.getAllByRole('button')).toHaveLength(2);
    expect(sort.getByRole('button', { name: '최신순', pressed: true })).toHaveClass('font-bold');
    expect(sort.getByRole('button', { name: '조회수순', pressed: false })).toHaveClass('font-medium');
    for (const button of sort.getAllByRole('button')) {
      expect(button.className).toContain('--control-h-sm');
      expect(button.className).not.toContain('--filter-control-h');
      expect(button).toHaveAttribute('type', 'button');
    }
    expect(tools.getByRole('button', { name: '지식 문서 목록 새로고침' })).toBeVisible();
  });
});
