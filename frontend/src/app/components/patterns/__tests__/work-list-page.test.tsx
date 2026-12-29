import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WorkListPage } from '../work-list-page';

// 브레드크럼은 메뉴 SSOT 를 조회한다 — 이 테스트의 대상은 셸의 골격이므로 메뉴 응답은 고정한다.
vi.mock('@/services/business/user/MenuService', () => ({
  menuService: { getHeadMenus: vi.fn().mockResolvedValue([]) },
}));

/**
 * A1(조회형 목록) archetype 문법 불변식.
 *
 * 정본 스펙: docs/02-architecture/work-screen-grammar-catalog.md §5 A1 · §3 G1~G3.
 * 이 셸의 존재 이유는 화면마다 조립 순서를 재발명하지 않는 것이므로, "무엇이 렌더되는가"가
 * 아니라 **순서와 단일성**을 검사한다 — 총 건수가 두 곳에서 나오거나 조회 조건이 표 아래로
 * 내려가면 컴포넌트가 있어도 문법은 무너진 것이다.
 */

const STORAGE_KEY = 'work-list-filter-open:test-screen';

/** 두 요소가 문서 순서상 앞뒤인지 — 클래스명이 아니라 DOM 순서로 골격을 고정한다. */
function precedes(first: Element, second: Element): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function renderPage(overrides: Partial<React.ComponentProps<typeof WorkListPage>> = {}) {
  return render(
    <WorkListPage
      title="업무 요청 목록"
      totalCount={1234}
      filter={<input aria-label="검색어" />}
      filterStateKey="test-screen"
      {...overrides}
    >
      <table data-testid="result-table">
        <caption>결과</caption>
        <tbody><tr><td>행</td></tr></tbody>
      </table>
    </WorkListPage>,
  );
}

describe('WorkListPage — A1 archetype 문법', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('G1 — 헤더 → 조회 조건 → 결과 툴바 → 표 순서를 유지한다', () => {
    renderPage();

    const breadcrumb = screen.getByRole('navigation', { name: '현재 위치' });
    const heading = screen.getByRole('heading', { level: 1, name: '업무 요청 목록' });
    const filter = screen.getByTestId('work-list-filter');
    const toolbar = screen.getByTestId('work-list-toolbar');
    const table = screen.getByTestId('result-table');

    expect(precedes(breadcrumb, heading)).toBe(true);
    expect(precedes(heading, filter)).toBe(true);
    expect(precedes(filter, toolbar)).toBe(true);
    expect(precedes(toolbar, table)).toBe(true);
  });

  it('조회 조건만 상하 여백을 줄이고 제목과 본문의 시작선을 맞춘다', () => {
    renderPage();
    expect(screen.getByTestId('work-list-filter').querySelector('summary')).toHaveClass('px-query-x', 'py-2');
    expect(screen.getByLabelText('검색어').parentElement).toHaveClass('px-query-x', 'py-query-y');
  });

  it('G3 — 총 건수는 표 위 툴바에 한 번만 나온다', () => {
    const { container } = renderPage();

    const toolbar = screen.getByTestId('work-list-toolbar');
    expect(toolbar).toHaveTextContent('총 1,234건');
    // 문구는 `총 <span>1,234</span>건` 로 쪼개져 있으므로 요소가 아니라 문서 전체 텍스트로 센다.
    expect(container.textContent?.match(/총\s*[\d,]+건/g)).toHaveLength(1);
    expect(precedes(toolbar, screen.getByTestId('result-table'))).toBe(true);
  });

  it('G3 — 총 건수 live region 은 값이 없어도 유지된다', () => {
    const { container } = renderPage({ totalCount: undefined });

    const liveRegion = container.querySelector('[aria-live="polite"]');
    expect(liveRegion).not.toBeNull();
    expect(liveRegion).toHaveTextContent('');
  });

  it('G2 — 조회 조건은 기본으로 펼쳐진다', () => {
    renderPage();

    expect(screen.getByTestId<HTMLDetailsElement>('work-list-filter').open).toBe(true);
  });

  it('G2 — 저장된 접힘 상태를 복원한다', () => {
    window.localStorage.setItem(STORAGE_KEY, 'false');
    renderPage();

    expect(screen.getByTestId<HTMLDetailsElement>('work-list-filter').open).toBe(false);
  });

  it('G2 — 접힘 상태 변경을 저장한다', () => {
    renderPage();
    const details = screen.getByTestId<HTMLDetailsElement>('work-list-filter');

    details.open = false;
    details.dispatchEvent(new Event('toggle'));

    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('false');
  });

  it('메뉴 밖 화면은 브레드크럼을 끌 수 있다', () => {
    renderPage({ showBreadcrumb: false });

    expect(screen.queryByRole('navigation', { name: '현재 위치' })).toBeNull();
  });

  it('긴 제목은 잘리지 않고 줄을 바꾸며, 머리 동작이 많아도 제목 칸이 기준 폭을 지키고 동작은 오른쪽 칸 안에서 꺾인다', () => {
    renderPage({
      description: '지식 허브의 글을 모아 봅니다.',
      actions: <button type="button">글쓰기</button>,
    });

    const heading = screen.getByRole('heading', { level: 1, name: '업무 요청 목록' });
    expect(heading).toHaveClass('break-words');
    expect(heading).not.toHaveClass('truncate');

    const titleColumn = heading.parentElement as HTMLElement;
    // 하한은 가로 배치(sm 이상)에서만 건다 — 그 아래의 좁은 내장 카드에서는 min-w-0 으로 줄어든다.
    expect(titleColumn).toHaveClass('min-w-0', 'flex-1', 'sm:min-w-[16rem]');
    expect(titleColumn).not.toHaveClass('min-w-[16rem]');
    // 어절 단위로 줄을 바꾸되, 칸보다 긴 어절(설명에 넣는 공백 없는 게시판명 등)은 아무 데서나 끊어 칸을 넘치지 않는다.
    expect(screen.getByText('지식 허브의 글을 모아 봅니다.')).toHaveClass('break-keep', '[overflow-wrap:anywhere]');

    const actionColumn = screen.getByRole('button', { name: '글쓰기' }).parentElement as HTMLElement;
    expect(actionColumn).toHaveClass('flex-wrap', 'sm:justify-end');
    // 동작 칸이 줄지 않으면 좁은 가로 배치에서 단추가 한 줄로 넘친다.
    expect(actionColumn).not.toHaveClass('shrink-0');
    expect(actionColumn.parentElement).not.toHaveClass('sm:flex-wrap');
  });

  it('상위 허브가 h1을 소유하면 패널 제목과 조회 조건 heading을 한 단계 내린다', () => {
    renderPage({ headingLevel: 2, showBreadcrumb: false });

    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '업무 요청 목록' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: '조회 조건' })).toBeVisible();
  });

  it('조회 조건이 없으면 조회 조건 영역 자체를 렌더하지 않는다', () => {
    renderPage({ filter: undefined });

    expect(screen.queryByTestId('work-list-filter')).toBeNull();
    expect(screen.getByTestId('work-list-toolbar')).toBeInTheDocument();
  });

  /*
    탭 전환 슬롯(A2 셸의 `navigation` 과 같은 계약). 두 가지를 고정한다 —
      (a) 탭은 조회조건보다 **앞**이다. 무엇을 조회할지가 조건보다 먼저 정해지기 때문이고,
          뒤에 두면 조건을 채운 뒤 탭을 바꿔 그 조건이 버려지는 순서가 된다.
      (b) 탭은 주요 액션과 **다른 줄**이다. 화면 전환과 쓰기 동작이 같은 줄에 붙으면 오조작이 된다.
  */
  it('탭 전환 슬롯은 헤더 아래·조회 조건 위에 오고 주요 액션과 같은 줄에 있지 않다', () => {
    renderPage({
      navigation: <nav aria-label="화면 전환"><button type="button">부서</button></nav>,
      actions: <button type="button">신규 등록</button>,
    });

    const heading = screen.getByRole('heading', { level: 1, name: '업무 요청 목록' });
    const actions = screen.getByRole('button', { name: '신규 등록' });
    const navigation = screen.getByTestId('work-list-navigation');
    const filter = screen.getByTestId('work-list-filter');

    expect(precedes(heading, navigation)).toBe(true);
    expect(precedes(navigation, filter)).toBe(true);
    expect(navigation.contains(actions)).toBe(false);
    expect(screen.getByRole('navigation', { name: '화면 전환' })).toBeVisible();
  });

  // 목록 전체에 걸리는 설정은 화면 전환 아래·조회 조건 위다 — 결과 툴바 아래로 내려가면 총 건수가 표에서 떨어진다.
  it('목록 전체 설정 슬롯은 화면 전환 아래·조회 조건 위에 오고, 주지 않으면 렌더하지 않는다', () => {
    const { unmount } = renderPage();
    expect(screen.queryByTestId('work-list-scope-settings')).toBeNull();
    unmount();

    renderPage({
      navigation: <nav aria-label="화면 전환"><button type="button">부서</button></nav>,
      scopeSettings: <section aria-label="사이트 설정">사이트 전체 스위치</section>,
    });

    const settings = screen.getByTestId('work-list-scope-settings');
    expect(precedes(screen.getByTestId('work-list-navigation'), settings)).toBe(true);
    expect(precedes(settings, screen.getByTestId('work-list-filter'))).toBe(true);
    expect(settings).toHaveTextContent('사이트 전체 스위치');
  });

  it('탭 전환 슬롯이 없으면 그 자리 자체를 렌더하지 않는다', () => {
    renderPage();

    expect(screen.queryByTestId('work-list-navigation')).toBeNull();
  });

  /*
    [2026-10-05] 업무면 fill 셸(카탈로그 §4). 기본(prop 없음)은 DOM 이 한 글자도 달라지지 않아야 한다 — 콘텐츠를 감싸는 div 도
    만들지 않는다. fill 은 work-fill 조건 안에서만 루트를 화면 높이의 세로 flex 로 만들고, children 을 감싼 콘텐츠 영역이
    남은 높이를 받는다. G1 순서(헤더 → 조회조건 → 툴바 → 콘텐츠)는 두 변형이 같다.
  */
  describe('업무면 fill 셸', () => {
    it('기본은 콘텐츠를 감싸지 않고 fill 클래스·표지를 갖지 않는다', () => {
      renderPage();
      const root = screen.getByTestId('work-list-page');

      expect(screen.queryByTestId('work-list-content')).toBeNull();
      expect(screen.getByTestId('result-table').parentElement).toBe(root);
      // 표지는 fill 화면의 푸터 숨김 근거다(globals.css :has) — 기본 셸이 표지를 달면 일반 화면의 푸터가 넓은 화면에서 사라진다.
      expect(root).not.toHaveAttribute('data-work-fill');
      expect(root.className).not.toMatch(/work-fill:/);
    });

    it('fill 이면 루트가 화면 높이의 세로 flex 가 되고 콘텐츠 영역이 남은 높이를 받는다', () => {
      renderPage({ fill: true });
      const root = screen.getByTestId('work-list-page');
      const content = screen.getByTestId('work-list-content');

      expect(root).toHaveAttribute('data-work-fill');
      // 루트는 최소 높이(창이 낮으면 늘어나 페이지가 스크롤한다), 콘텐츠 영역은 기준 0px 로 남은 높이만 받고 바닥값·안전판을 둔다.
      expect(root).toHaveClass('work-fill:flex', 'work-fill:flex-col', 'work-fill:min-h-[var(--work-fill-height)]');
      expect(root.className).not.toMatch(/work-fill:h-\[/);
      expect(content).toHaveClass(
        'work-fill:flex', 'work-fill:flex-col', 'work-fill:flex-[1_1_0px]', 'work-fill:min-h-[12rem]',
        'work-fill:relative', 'work-fill:overflow-y-auto', 'work-fill:-m-1', 'work-fill:p-1',
      );
      expect(content.parentElement).toBe(root);
      expect(content).toContainElement(screen.getByTestId('result-table'));
      expect(precedes(screen.getByTestId('work-list-toolbar'), content)).toBe(true);
    });
  });

  /*
    [2026-10-05] 건수가 없는 업무면은 빈 결과 툴바 줄을 시각적으로만 숨길 수 있다(opt-in). 툴바와 live region 은 DOM 에 남아
    위 'live region 은 값이 없어도 유지된다' 계약을 지킨다 — 마운트를 조건부로 바꾸면 건수가 처음 생길 때 낭독되지 않는다.
  */
  describe('hideEmptyToolbar', () => {
    it('기본은 건수가 없어도 툴바 줄을 보인다', () => {
      renderPage({ totalCount: undefined });

      expect(screen.getByTestId('work-list-toolbar')).not.toHaveClass('sr-only');
      expect(screen.getByTestId('work-list-toolbar')).toHaveClass('min-h-6');
    });

    it('보일 것이 없으면 툴바를 sr-only 로 숨기되 live region 은 남긴다', () => {
      const { container } = renderPage({ totalCount: undefined, hideEmptyToolbar: true });
      const toolbar = screen.getByTestId('work-list-toolbar');

      expect(toolbar).toHaveClass('sr-only');
      expect(toolbar).not.toHaveClass('min-h-6');
      // [2026-10-05 반박 리뷰 반영] 숨긴 툴바는 group 역할·이름을 떼어 낸다 — 내용 없는 '결과 도구' 묶음이 화면낭독기에 빈 정지점으로
      // 남지 않게 한다(종전 단언은 숨긴 동안에도 role=group 을 요구했다). 건수 live region 은 그대로 남는다.
      expect(toolbar).not.toHaveAttribute('role');
      expect(toolbar).not.toHaveAttribute('aria-label');
      expect(screen.queryByRole('group', { name: '결과 도구' })).toBeNull();
      expect(container.querySelector('[aria-live="polite"]')).not.toBeNull();
    });

    it('건수나 툴바 동작이 생기면 다시 보인다', () => {
      const { rerender } = renderPage({ totalCount: undefined, hideEmptyToolbar: true });
      rerender(
        <WorkListPage title="업무 요청 목록" totalCount={3} hideEmptyToolbar>
          <table data-testid="result-table"><caption>결과</caption><tbody><tr><td>행</td></tr></tbody></table>
        </WorkListPage>,
      );
      expect(screen.getByTestId('work-list-toolbar')).not.toHaveClass('sr-only');
      expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 3건');
      // 다시 보이면 '결과 도구' 묶음도 돌아온다.
      expect(screen.getByRole('group', { name: '결과 도구' })).toBe(screen.getByTestId('work-list-toolbar'));

      rerender(
        <WorkListPage title="업무 요청 목록" hideEmptyToolbar toolbarActions={<button type="button">내보내기</button>}>
          <table data-testid="result-table"><caption>결과</caption><tbody><tr><td>행</td></tr></tbody></table>
        </WorkListPage>,
      );
      expect(screen.getByTestId('work-list-toolbar')).not.toHaveClass('sr-only');
      expect(screen.getByRole('button', { name: '내보내기' })).toBeVisible();
    });
  });

  describe('접힌 조회 조건 요약 칩(activeFilters)', () => {
    it('summary 안에 버튼을 넣지 않고 details 형제 ul로 요약 칩을 렌더한다(G1 순서 유지)', () => {
      renderPage({
        defaultFilterOpen: false,
        activeFilters: [
          { id: 'status', label: '계정 상태: 승인 대기', onClear: vi.fn() },
          { id: 'lock', label: '로그인 잠금: 잠김', onClear: vi.fn() },
        ],
      });

      const details = screen.getByTestId('work-list-filter') as HTMLDetailsElement;
      const summary = details.querySelector('summary')!;
      const chipList = screen.getByTestId('work-list-active-filters');
      const toolbar = screen.getByTestId('work-list-toolbar');
      const table = screen.getByTestId('result-table');
      const firstChipItem = chipList.querySelector('li')!;
      const firstChipText = firstChipItem.querySelector('span')!;
      const firstChipClear = firstChipItem.querySelector('button')!;
      expect(firstChipItem).toHaveClass('min-w-0', 'max-w-full');
      expect(firstChipText).toHaveClass('min-w-0', '[overflow-wrap:anywhere]');
      expect(firstChipClear).toHaveClass('shrink-0');

      expect(details).toHaveClass('peer');
      expect(details.open).toBe(false);
      expect(summary.querySelectorAll('button')).toHaveLength(0);
      expect(summary).toHaveTextContent('(2건 적용)');
      expect(summary.querySelector('.group-open\\:hidden')).not.toBeNull();

      expect(chipList.tagName).toBe('UL');
      expect(chipList).toHaveAttribute('aria-label', '적용된 조회 조건');
      expect(chipList).toHaveClass('peer-open:hidden');
      expect(details.contains(chipList)).toBe(false);

      expect(precedes(details, chipList)).toBe(true);
      expect(precedes(chipList, toolbar)).toBe(true);
      expect(precedes(toolbar, table)).toBe(true);
    });

    it('칩 해제 시 다음 칩으로 포커스를 옮기고, 마지막 칩 해제 시 summary로 복귀시킨다', async () => {
      const user = userEvent.setup();

      function StatefulChips() {
        const [chips, setChips] = useState([
          { id: 'status', label: '계정 상태: 승인 대기' },
          { id: 'lock', label: '로그인 잠금: 잠김' },
        ]);
        return (
          <WorkListPage
            title="업무 요청 목록"
            defaultFilterOpen={false}
            filter={<div>조건 폼</div>}
            activeFilters={chips.map((c) => ({
              ...c,
              onClear: () => setChips((prev) => prev.filter((item) => item.id !== c.id)),
            }))}
          >
            <table data-testid="result-table"><caption>결과</caption><tbody><tr><td>행</td></tr></tbody></table>
          </WorkListPage>
        );
      }

      render(<StatefulChips />);
      const summary = screen.getByTestId('work-list-filter').querySelector('summary')!;

      const firstClear = screen.getByRole('button', { name: '계정 상태: 승인 대기 해제' });
      expect(firstClear).toHaveClass('min-h-6', 'min-w-6');
      await user.click(firstClear);

      const secondClear = screen.getByRole('button', { name: '로그인 잠금: 잠김 해제' });
      await waitFor(() => expect(secondClear).toHaveFocus());

      await user.click(secondClear);
      await waitFor(() => {
        expect(screen.queryByTestId('work-list-active-filters')).toBeNull();
        expect(summary).toHaveFocus();
      });
    });

    it('칩을 해제한 뒤 사용자가 다른 칩이나 검색어로 옮겨 갔으면 초점을 빼앗지 않는다', async () => {
      const frames: FrameRequestCallback[] = [];
      const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
      onTestFinished(() => frame.mockRestore());
      const user = userEvent.setup();

      const nextFrame = () => act(() => frames.splice(0).forEach((callback) => callback(0)));

      function SearchWithChips() {
        const [chips, setChips] = useState(['가', '나', '다']);
        return (
          <WorkListPage
            title="업무 요청 목록"
            defaultFilterOpen={false}
            filter={<input aria-label="검색어" />}
            activeFilters={chips.map((id) => ({
              id,
              label: `상태: ${id}`,
              onClear: () => setChips((current) => current.filter((chip) => chip !== id)),
            }))}
          >
            <p>결과</p>
          </WorkListPage>
        );
      }

      render(<SearchWithChips />);
      await user.click(screen.getByRole('button', { name: '상태: 나 해제' }));
      act(() => screen.getByRole('button', { name: '상태: 가 해제' }).focus());
      nextFrame();
      expect(screen.getByRole('button', { name: '상태: 가 해제' })).toHaveFocus();

      await user.click(screen.getByRole('button', { name: '상태: 가 해제' }));
      expect(frames).toHaveLength(1);
      (screen.getByTestId('work-list-filter') as HTMLDetailsElement).open = true;
      await user.type(screen.getByRole('textbox', { name: '검색어' }), '예산');
      nextFrame();
      await user.keyboard(' 점검');
      expect(screen.getByRole('textbox', { name: '검색어' })).toHaveValue('예산 점검');
    });
  });
});
