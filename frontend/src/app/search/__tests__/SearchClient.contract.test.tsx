import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchHits } from '@/extensions/slots';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { SearchResultsContent, searchScopeSentence } from '../SearchClient';

const mocks = vi.hoisted(() => ({
  searchPosts: vi.fn(),
  searchDocuments: vi.fn(),
  getDeptJobList: vi.fn(),
  searchAssignableUsers: vi.fn(),
  getHeadMenus: vi.fn(),
  auth: undefined as { loading?: boolean; user?: { id: string; permissions: string[]; authorizationVersion: string } | null } | undefined,
}));

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => mocks.auth }));

// 확장 자리의 칸은 가짜 둘로 본다 — 기능의 검색 함수는 그 기능의 시험이 본다. 권한은 모든 구성에 있는 것으로 둔다. 화면은 그 구성에
// 등록된 권한만 인정하므로, 게시판·결재 권한을 쓰면 그 기능이 빠진 구성에서 칸이 사라진다.
vi.mock('@/extensions/generated-search-sources', async () => {
  const { FileText } = await import('lucide-react');
  const source = (id: string, order: number, label: string, field: string, search: () => unknown, permission: string) =>
    ({ id, order, label, field, icon: FileText, listHref: `/${id}`, search, visibleWhen: { permissions: [permission] } });
  return {
    searchSources: [
      [source('approvals', 40, '결재', '제목과 문서 번호', mocks.searchDocuments, 'MENU_READ')],
      [source('articles', 10, '게시글', '제목과 본문', mocks.searchPosts, 'CODE_READ')],
    ],
  };
});
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({ deptJobUserService: { getDeptJobList: mocks.getDeptJobList } }));
vi.mock('@/services/business/user/UserSearchService', () => ({ userSearchService: { searchAssignableUsers: mocks.searchAssignableUsers } }));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: mocks.getHeadMenus } }));

const NONE: SearchHits = { hits: [], more: false };
const hits = (count: number, more = false): SearchHits => ({
  hits: Array.from({ length: count }, (_, index) => ({ key: String(index), title: `글 ${index + 1}`, href: `/post/${index + 1}`, facts: ['홍길동'] })),
  more,
});
const users = [{ esntlId: 'synthetic-user-1', userNm: '홍길동', deptNm: '연구부' }];
const signedIn = (...permissions: string[]) => ({ loading: false, user: { id: 'member', permissions, authorizationVersion: 'v1' } });

const ui = (query: string, queryError?: string, client = createAppQueryClient()) => (
  <QueryClientProvider client={client}><SearchResultsContent query={query} queryError={queryError} /></QueryClientProvider>
);
const show = (query: string, queryError?: string) => render(ui(query, queryError));
/** 시험 환경의 아이콘은 이름을 글자로 그린다. */
const tabNames = () => screen.getAllByRole('tab').map((tab) => tab.textContent?.replace(/^[A-Za-z]+/, ''));

describe('통합 검색 화면', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.searchPosts.mockResolvedValue(NONE);
    mocks.searchDocuments.mockResolvedValue(NONE);
    mocks.getDeptJobList.mockResolvedValue({ list: [], total: 0 });
    mocks.searchAssignableUsers.mockResolvedValue(users);
    mocks.getHeadMenus.mockResolvedValue([]);
    mocks.auth = signedIn('CODE_READ', 'MENU_READ', 'DEPT_JOB_READ');
  });

  describe('칸', () => {
    it('순서대로 탭을 두고, 권한이 없는 칸은 탭도 두지 않고 요청도 보내지 않는다', async () => {
      mocks.auth = signedIn('CODE_READ');
      show('연차');

      expect(await screen.findByText('홍길동')).toBeInTheDocument();
      expect(tabNames()).toEqual(['전체 결과', '게시글 0건', '임직원 1건', '메뉴 바로가기 0건']);
      expect(mocks.searchDocuments).not.toHaveBeenCalled();
      expect(mocks.getDeptJobList).not.toHaveBeenCalled();
      expect(screen.getByText('게시글은 제목과 본문에서, 임직원은 성명에서, 메뉴는 이름에서 찾습니다.')).toBeInTheDocument();
    });

    it('부서 업무는 부서 전체 범위를 업무 이름으로 찾아 그 업무를 바로 연다', async () => {
      mocks.getDeptJobList.mockResolvedValue({ list: [{ deptTaskSn: 7, deptTaskNm: '연차 정리', picNm: '이담당', ddlnYmd: '20261231' }], total: 1 });
      show(' 연차 ');

      const link = await screen.findByRole('link', { name: /연차 정리/ });
      expect(link).toHaveAttribute('href', '/smart-toolkit/dept-job/7');
      expect(link).toHaveTextContent('담당자 이담당');
      expect(link).toHaveTextContent('마감 2026-12-31');
      expect(mocks.getDeptJobList).toHaveBeenCalledWith({ scope: 'dept', searchCondition: '0', searchWrd: '연차', page: 1, size: 10 });
      expect(tabNames()).toEqual(['전체 결과', '게시글 0건', '업무 1건', '결재 0건', '임직원 1건', '메뉴 바로가기 0건']);
    });

    it('본문 발췌와 배지를 글자로만 보이고, 배지의 종류를 화면 낭독기에 알린다', async () => {
      mocks.searchPosts.mockResolvedValue({ hits: [{ key: 'a', title: '안내', href: '/post/1', badge: { kind: '게시판', label: '업무게시판' },
        excerpt: '…남은 <b>연차</b>는…', facts: ['홍길동', '2026-12-25'] }], more: false });
      show('연차');

      const link = await screen.findByRole('link', { name: /게시판 업무게시판 안내/ });
      expect(within(link).getByText('…남은 <b>연차</b>는…')).toBeInTheDocument();
      expect(link.querySelector('b')).toBeNull();
    });

    it('찾는 범위를 같은 값끼리 묶고 받침에 맞는 조사로 말한다', () => {
      expect(searchScopeSentence([
        { label: '게시글', field: '제목과 본문' }, { label: '업무', field: '제목' }, { label: '일정', field: '제목' },
        { label: '결재', field: '제목과 문서 번호' }, { label: '보고', field: '제목' },
      ])).toBe('게시글은 제목과 본문에서, 업무·일정·보고는 제목에서, 결재는 제목과 문서 번호에서, 임직원은 성명에서, 메뉴는 이름에서 찾습니다.');
    });
  });

  describe('건수', () => {
    it('전체 탭은 칸마다 다섯 건만 보이고, 모두 보기는 그 칸의 탭을 열고 포커스를 옮긴다', async () => {
      mocks.searchPosts.mockResolvedValue(hits(20, true));
      show('글감');
      const showAll = await screen.findByRole('button', { name: '게시글 20건 모두 보기' });
      expect(screen.getAllByRole('link', { name: /^글 / })).toHaveLength(5);

      fireEvent.click(showAll);
      const tab = screen.getByRole('tab', { name: '게시글 20건' });
      expect(tab).toHaveAttribute('aria-selected', 'true');
      expect(tab).toHaveFocus();
      expect(screen.getAllByRole('link', { name: /^글 / })).toHaveLength(20);
      expect(screen.getByRole('link', { name: '게시글 화면에서 더 찾기' })).toHaveAttribute('href', '/articles');
    });

    it('더 없으면 목록 화면으로 보내지 않는다', async () => {
      mocks.searchPosts.mockResolvedValue(hits(3));
      show('글감');
      fireEvent.click(await screen.findByRole('tab', { name: '게시글 3건' }));

      expect(screen.getAllByRole('link', { name: /^글 / })).toHaveLength(3);
      expect(screen.queryByRole('link', { name: /더 찾기/ })).not.toBeInTheDocument();
    });
  });

  describe('실패와 지연', () => {
    it('한 칸이 실패하면 그 칸만 실패라고 말하고 나머지는 보이며, 다시 찾으면 회복한다', async () => {
      mocks.searchPosts.mockRejectedValueOnce(new Error('private upstream detail'));
      show('홍길');

      expect(await screen.findByText('홍길동')).toBeInTheDocument();
      expect(await screen.findByRole('alert')).toHaveTextContent('게시글 검색 결과를 불러오지 못했습니다');
      expect(screen.getByRole('tab', { name: '게시글 (조회 실패)' })).toBeInTheDocument();
      expect(screen.queryByText('일치하는 결과가 없습니다.')).not.toBeInTheDocument();
      expect(screen.queryByText('private upstream detail')).not.toBeInTheDocument();

      mocks.searchPosts.mockResolvedValue(hits(1));
      fireEvent.click(screen.getByRole('button', { name: '게시글 다시 찾기' }));
      expect(await screen.findByRole('link', { name: /글 1/ })).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('사용자·메뉴 검색의 실패도 0건으로 말하지 않는다', async () => {
      mocks.searchAssignableUsers.mockRejectedValue(new Error('down'));
      mocks.getHeadMenus.mockRejectedValue(new Error('down'));
      show('홍길');

      await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
      expect(screen.getByRole('tab', { name: '임직원 (조회 실패)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: '메뉴 바로가기 (조회 실패)' })).toBeInTheDocument();
      expect(screen.getByText('현재 표시할 수 있는 정상 응답 결과가 없습니다.')).toBeInTheDocument();
    });

    it('늦는 칸을 기다리지 않고 먼저 온 결과를 보이며, 모두 끝나기 전에는 결과 없음이라 하지 않는다', async () => {
      let finish: (value: SearchHits) => void = () => undefined;
      mocks.searchPosts.mockReturnValue(new Promise<SearchHits>((resolve) => { finish = resolve; }));
      mocks.searchAssignableUsers.mockResolvedValue([]);
      mocks.getHeadMenus.mockResolvedValue([{ menuNo: 1, menuNm: '연차 안내', modernRoute: '/search' }]);
      show('연차');

      expect(await screen.findByText('연차 안내')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('tab', { name: '게시글' }));
      expect(screen.queryByText('일치하는 결과가 없습니다.')).not.toBeInTheDocument();
      finish(NONE);
      expect(await screen.findByText('일치하는 결과가 없습니다.')).toBeInTheDocument();
    });

    it('늦게 온 답이 새 검색어의 결과를 덮지 않는다', async () => {
      let finishOld: (value: SearchHits) => void = () => undefined;
      mocks.searchPosts.mockImplementation((keyword: string) => (keyword === '옛말'
        ? new Promise<SearchHits>((resolve) => { finishOld = resolve; })
        : Promise.resolve({ hits: [{ key: 'new', title: '새 결과', href: '/new', facts: [] }], more: false })));
      const client = createAppQueryClient();
      const view = render(ui('옛말', undefined, client));
      await waitFor(() => expect(mocks.searchPosts).toHaveBeenCalledWith('옛말'));
      view.rerender(ui('새말', undefined, client));
      expect(await screen.findByText('새 결과')).toBeInTheDocument();

      expect(client.isFetching()).toBe(1);
      finishOld({ hits: [{ key: 'old', title: '옛 결과', href: '/old', facts: [] }], more: false });
      // 옛 요청이 끝나고 화면이 그것을 반영할 틈을 준 뒤에 본다.
      await waitFor(() => expect(client.isFetching()).toBe(0));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
      expect(screen.getByText('새 결과')).toBeInTheDocument();
      expect(screen.queryByText('옛 결과')).not.toBeInTheDocument();
    });

    it('권한을 확인하는 동안에는 결과 없음이라 하지 않는다', async () => {
      mocks.auth = { loading: true, user: null };
      mocks.searchAssignableUsers.mockResolvedValue([]);
      show('연차');

      await waitFor(() => expect(screen.getByRole('tab', { name: '임직원 0건' })).toBeInTheDocument());
      expect(screen.queryByText('일치하는 결과가 없습니다.')).not.toBeInTheDocument();
    });
  });

  describe('검색어', () => {
    it('한 글자면 메뉴만 찾고 두 글자 이상이 필요하다고 안내한다', async () => {
      mocks.getHeadMenus.mockResolvedValue([{ menuNo: 1, menuNm: '홍보 관리', modernRoute: '/search' }]);
      show('홍');

      expect(await screen.findByRole('status')).toHaveTextContent('2자 이상 입력해야 찾습니다');
      expect(await screen.findByText('홍보 관리')).toBeInTheDocument();
      expect(mocks.searchAssignableUsers).not.toHaveBeenCalled();
      expect(mocks.searchPosts).not.toHaveBeenCalled();
      expect(mocks.getDeptJobList).not.toHaveBeenCalled();
    });

    it('검색어 없이 들어오면 아무것도 부르지 않고 결과 없음 대신 검색 방법만 안내한다', () => {
      show('');

      expect(screen.getByText('검색어를 입력하고 검색 실행을 눌러 주세요.')).toBeInTheDocument();
      expect(screen.queryByText('일치하는 결과가 없습니다.')).not.toBeInTheDocument();
      for (const call of [mocks.searchPosts, mocks.getDeptJobList, mocks.searchAssignableUsers, mocks.getHeadMenus]) expect(call).not.toHaveBeenCalled();
    });

    it('주소의 검색어 오류를 0건으로 말하지 않고 요청을 보내지 않는다', () => {
      show('', '검색어는 200자 이내로 입력해 주세요.');

      expect(screen.getByRole('alert')).toHaveTextContent('200자 이내');
      expect(screen.getByRole('textbox', { name: '통합검색어' })).toHaveAttribute('maxlength', '200');
      expect(screen.getByRole('textbox', { name: '통합검색어' })).toHaveAttribute('aria-invalid', 'true');
      expect(screen.queryByText('일치하는 결과가 없습니다.')).not.toBeInTheDocument();
      expect(mocks.getHeadMenus).not.toHaveBeenCalled();
    });

    // renderToString 은 효과 전, 곧 서버 HTML 이 하이드레이션까지 보이는 그 렌더다.
    it('검색어로 들어온 첫 렌더는 결과 없음이 아니라 불러오는 중 자리를 그린다', () => {
      const container = document.createElement('div');
      container.innerHTML = renderToString(ui('홍길'));

      expect(container.textContent).not.toContain('일치하는 결과가 없습니다.');
      expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    });
  });

  describe('메뉴 바로가기', () => {
    it('기능 권한이 없어 들어갈 수 없는 메뉴는 내지 않는다', async () => {
      mocks.auth = signedIn('USER_READ');
      mocks.getHeadMenus.mockResolvedValue([
        { menuNo: 1, menuNm: '관리', children: [
          { menuNo: 2, menuNm: '시스템 메뉴 관리', modernRoute: '/admin/system/menus' },
          { menuNo: 3, menuNm: '사용자 메뉴 배정 현황', modernRoute: '/admin/user/manage' },
        ] },
      ]);
      show('메뉴');

      expect(await screen.findByText('사용자 메뉴 배정 현황')).toBeInTheDocument();
      expect(screen.queryByText('시스템 메뉴 관리')).toBeNull();
    });

    it('하위 단계 메뉴를 조상 경로와 안전한 목적지로 찾고 중지 분류는 제외한다', async () => {
      mocks.auth = undefined;
      mocks.getHeadMenus.mockResolvedValue([
        { menuNo: 1, menuNm: '업무', modernRoute: '/admin/work-hub', children: [
          { menuNo: 11, menuNm: '팀 업무', children: [
            { menuNo: 111, menuNm: '보고 목록', modernRoute: '/reports?tab=list#results', children: [
              { menuNo: 1111, menuNm: '보고 상세', modernRoute: '/reports/detail?view=summary#content' },
              { menuNo: 1112, menuNm: '위험 보고', modernRoute: '//external.example', chkURL: 'legacy/report.do' },
            ] },
          ] },
          { menuNo: 88, menuNm: '중지 분류', useYn: 'N', children: [
            { menuNo: 89, menuNm: '중지 보고', modernRoute: '/reports?tab=list#results' },
          ] },
        ] },
      ]);
      show('보고');

      expect(await screen.findByRole('link', { name: '보고 목록 업무 > 팀 업무 모듈' })).toHaveAttribute('href', '/reports?tab=list#results');
      expect(screen.getByRole('link', { name: '보고 상세 업무 > 팀 업무 > 보고 목록 모듈' })).toHaveAttribute('href', '/reports/detail?view=summary#content');
      expect(screen.getByRole('tab', { name: '메뉴 바로가기 2건' })).toBeInTheDocument();
      expect(screen.queryByText('위험 보고')).toBeNull();
      expect(screen.queryByText('중지 보고')).toBeNull();
    });

    it('앞뒤 공백을 빼고 대소문자를 가리지 않는다', async () => {
      mocks.getHeadMenus.mockResolvedValue([{ menuNo: 1, menuNm: 'FAQ 게시판', modernRoute: '/search' }]);
      show('  faq ');

      expect(await screen.findByText('FAQ 게시판')).toBeInTheDocument();
    });
  });

  it('고른 칸만 0건이면 다른 칸의 결과 대신 빈 상태를 보이고, 탭이 패널의 이름이 된다', async () => {
    mocks.searchPosts.mockResolvedValue(hits(1));
    mocks.searchAssignableUsers.mockResolvedValue([]);
    show('게시글');

    expect(await screen.findByRole('link', { name: /글 1/ })).toBeInTheDocument();
    const emptyTab = await screen.findByRole('tab', { name: '임직원 0건' });
    fireEvent.click(emptyTab);
    expect(emptyTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', emptyTab.id);
    expect(emptyTab).toHaveAttribute('aria-controls', screen.getByRole('tabpanel').id);
    expect(screen.getByText('일치하는 결과가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /글 1/ })).not.toBeInTheDocument();
  });
});
