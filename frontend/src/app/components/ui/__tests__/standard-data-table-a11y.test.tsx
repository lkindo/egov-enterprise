import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StandardDataTable, type Column } from '../standard-data-table';
import type { StandardDataTablePaginationOptions } from '../standard-data-table-pagination';

/**
 * [2026-10-01] 공용 표의 접근성 결함 세 가지.
 * ① 좁은 화면에서 숨긴 머리글 행의 정렬·전체 선택이 보이지 않는 포커스 정지점이었다 → 머리글은 탭 순서에서 빼고,
 *    카드 위에 보이는 전체 선택·정렬 기준을 한 번 둔다.
 * ② 행 체크박스가 모두 '항목 선택' 이라 일괄 삭제 대상을 구분할 수 없었다.
 * ③ 첫·끝 페이지에서 이전·다음 버튼이 disabled 가 되며 누른 버튼의 포커스가 사라졌다.
 */
/**
 * 미디어 블록을 여는 중괄호부터 짝이 맞는 닫는 중괄호까지 자른다(주석은 먼저 걷는다). 끝을 다음 @media 의 시작으로 잡으면
 * 블록이 닫힌 뒤 그 사이에 놓인 규칙까지 블록 안으로 셈해, 규칙을 블록 밖으로 옮겨도 시험이 통과한다.
 */
function mediaBlock(css: string, query: string): string {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const start = code.indexOf(query);
  expect(start, query).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = code.indexOf('{', start); i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}' && (depth -= 1) === 0) return code.slice(start, i + 1);
  }
  throw new Error(`${query} 블록이 닫히지 않았습니다.`);
}

type Row = { id: number; name: string; date: string };
const rows: Row[] = [{ id: 1, name: '인사팀', date: '2026-10-01' }, { id: 2, name: '재무팀', date: '2026-09-30' }];
const columns: Column<Row>[] = [
  { header: '이름', accessor: 'name', sortKey: 'name' },
  { header: '날짜', accessor: 'date' },
];

describe('StandardDataTable 접근성', () => {
  it('행 체크박스 이름은 행마다 다르다 — 첫 열 값, 또는 지정한 이름', () => {
    const { unmount } = render(<StandardDataTable columns={columns} data={rows} keyField="id" enableSelection bulkActions={[]} />);
    expect(screen.getAllByRole('checkbox', { name: '인사팀 선택' })).toHaveLength(1);
    expect(screen.getAllByRole('checkbox', { name: '재무팀 선택' })).toHaveLength(1);
    unmount();

    render(
      <StandardDataTable columns={columns} data={rows} keyField="id" enableSelection bulkActions={[]}
        selectionLabel={(row) => `${row.name} 부서 선택`} />,
    );
    expect(screen.getByRole('checkbox', { name: '인사팀 부서 선택' })).toBeInTheDocument();
  });

  it('본문 행·셀은 좁은 화면(display:block)에서도 표 의미를 잃지 않게 역할을 명시한다', () => {
    render(<StandardDataTable columns={columns} data={rows} keyField="id" />);
    const body = screen.getAllByRole('rowgroup')[1];
    expect(within(body!).getAllByRole('row')).toHaveLength(2);
    expect(within(body!).getAllByRole('cell').length).toBeGreaterThanOrEqual(4);
  });

  it('좁은 화면용 전체 선택·정렬 기준을 표 위에 한 번 둔다(넓은 화면에서는 CSS 로 숨김)', async () => {
    render(<StandardDataTable columns={columns} data={rows} keyField="id" enableSelection bulkActions={[]} />);
    const sortBy = screen.getByRole('combobox', { name: '정렬 기준' });
    expect(sortBy.closest('div')).toHaveClass('standard-data-table-narrow-controls');
    await userEvent.selectOptions(sortBy, within(sortBy).getByRole('option', { name: '이름 내림차순' }));
    const body = screen.getAllByRole('rowgroup')[1];
    expect(within(body!).getAllByRole('row')[0]).toHaveTextContent('재무팀');
    expect(screen.getByRole('checkbox', { name: '전체 선택' }).closest('div')).toHaveClass('standard-data-table-narrow-controls');
  });

  it('좁은 화면에서 숨긴 머리글의 조작 요소만 탭 순서에서 빠지고, 머리글 칸은 열 이름을 계속 알린다', () => {
    const css = readFileSync(join(__dirname, '../../../globals.css'), 'utf8');
    const narrow = css.slice(css.indexOf('@media (max-width: 767px)'));
    const buttonRule = narrow.slice(narrow.indexOf('.standard-data-table-responsive > thead button {'));
    expect(buttonRule.slice(0, buttonRule.indexOf('}'))).toContain('visibility: hidden');
    // 머리글 행 자체를 숨기면(visibility/display) 좁은 화면에서 열 이름이 접근성 트리에서 사라진다.
    const theadRule = narrow.slice(narrow.indexOf('.standard-data-table-responsive > thead {'));
    expect(theadRule.slice(0, theadRule.indexOf('}'))).not.toMatch(/visibility|display:\s*none/);
  });

  it('좁은 화면 카드 스택에서는 스크롤 상자의 세로 상한만 풀어 카드가 상자 안에서 잘리지 않는다', () => {
    const css = readFileSync(join(__dirname, '../../../globals.css'), 'utf8');
    // 카드 규칙과 같은 미디어 블록 안이어야 카드 전환과 높이 해제 사이에 틈이 없다.
    const narrowBlock = mediaBlock(css, '@media (max-width: 767px)');
    const selector = 'div[data-slot="standard-data-table-scroll-region"] {';
    expect(narrowBlock).toContain(selector);
    const regionRule = narrowBlock.slice(narrowBlock.indexOf(selector));
    const body = regionRule.slice(0, regionRule.indexOf('}'));
    expect(body).toContain('max-height: none');
    // 가로 넘침을 가두는 overflow 는 풀지 않는다(스크롤 상자 계약).
    expect(body).not.toMatch(/overflow/);
  });

  it('좁은 화면 카드는 한국어 열 이름을 벌리지 않고, 긴 값·열 max-w·빈/오류 행이 카드 틀을 깨지 않는다', () => {
    const css = readFileSync(join(__dirname, '../../../globals.css'), 'utf8');
    const narrowBlock = mediaBlock(css, '@media (max-width: 767px)');
    // 같은 선택자가 블록 첫머리의 display:block 묶음에도 있어 마지막 규칙(카드 격자)을 고른다.
    const ruleBody = (selector: string) => {
      const at = narrowBlock.lastIndexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThan(-1);
      const rest = narrowBlock.slice(at);
      return rest.slice(0, rest.indexOf('}'));
    };

    // 열 이름 라벨에 대문자 변환·넓은 자간을 주면 한국어 라벨이 글자마다 벌어진다.
    const label = ruleBody('.standard-data-table-responsive > tbody > tr > td::before');
    expect(label).toContain('letter-spacing: 0.025em');
    expect(label).toContain('text-transform: none');
    expect(label).not.toMatch(/uppercase/);
    // 값 칸의 최소가 min-content 면 끊을 곳 없는 긴 값(URL·토큰)이 카드 밖으로 나간다. 열 className 의 max-w 는 카드에서 푼다.
    const cell = ruleBody('.standard-data-table-responsive > tbody > tr > td');
    expect(cell).toContain('grid-template-columns: minmax(5rem, 38%) minmax(0, 1fr)');
    expect(cell).toContain('overflow-wrap: anywhere');
    expect(cell).toContain('max-width: none');
    expect(ruleBody('.standard-data-table-responsive > tbody > tr > td:not([data-label])'))
      .toContain('grid-template-columns: minmax(0, 1fr)');
    // 빈 결과·오류 행(colSpan 칸)에 카드 테두리를 그리면 스크롤 상자 안에 상자가 또 생긴다.
    expect(ruleBody('.standard-data-table-responsive > tbody > tr:has(> td[colspan])')).toContain('border: 0');

    // 그 선택자가 고르는 것은 빈·오류 행뿐이다 — 데이터 행 칸에는 colSpan 이 없어 카드로 남는다.
    const { unmount } = render(<StandardDataTable columns={columns} data={[]} keyField="id" />);
    expect(screen.getByTestId('empty-table-msg')).toHaveAttribute('colspan');
    unmount();
    render(<StandardDataTable columns={columns} data={rows} keyField="id" />);
    const dataCells = within(screen.getAllByRole('rowgroup')[1]!).getAllByRole('cell');
    expect(dataCells.some((cellElement) => cellElement.hasAttribute('colspan'))).toBe(false);
  });

  it('끝 페이지의 다음 버튼은 disabled 가 아니라 aria-disabled 라 누른 뒤에도 포커스가 남는다', async () => {
    const onPageChange = vi.fn();
    render(
      <StandardDataTable columns={columns} data={rows} keyField="id"
        pagination={{ currentPage: 2, totalPages: 2, onPageChange }} />,
    );
    const next = screen.getByRole('button', { name: '다음 페이지' });
    expect(next).not.toBeDisabled();
    expect(next).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(next);
    expect(onPageChange).not.toHaveBeenCalled();
    expect(next).toHaveFocus();
  });

  it('다시 불러오는 동안 보이던 행을 스켈레톤으로 바꾸지 않고 표에 aria-busy 와 상태 문장을 건다(G15)', () => {
    const { rerender } = render(<StandardDataTable columns={columns} data={rows} keyField="id" loading />);
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('인사팀')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('불러오는 중');

    rerender(<StandardDataTable columns={columns} data={[]} keyField="id" loading />);
    const body = screen.getAllByRole('rowgroup')[1];
    expect(within(body!).queryAllByRole('row')).toHaveLength(0);
  });
});

/*
 * 쪽을 옮기는 동안 목록 조회는 직전 쪽 응답을 같은 참조로 자리표시한다(keepPreviousPageData). 호출부가 첫 조회 플래그만 넘겨도
 * 표가 '지금 보이는 행이 지금 쪽의 것이 아님'을 스스로 판단해 갱신 중임을 알린다(G15 — 행은 그대로 두고 알리기만 한다).
 */
describe('StandardDataTable 쪽을 옮기는 동안 직전 쪽 행(G15)', () => {
  const busyText = '부서 목록 불러오는 중…';
  const pageTwoRows: Row[] = [{ id: 3, name: '총무팀', date: '2026-09-29' }];
  const pager = (currentPage: number, pageSize = 10): StandardDataTablePaginationOptions => ({
    currentPage, totalPages: 3, pageSize, onPageChange: vi.fn(), onPageSizeChange: vi.fn(),
  });
  type Extra = { loading?: boolean; error?: unknown; rowDensity?: 'default' | 'work' };
  const table = (data: Row[], pagination?: StandardDataTablePaginationOptions, extra: Extra = {}) => (
    <StandardDataTable columns={columns} data={data} keyField="id" accessibleLabel="부서 목록" pagination={pagination} {...extra} />
  );
  const pagerSummary = () => screen.getByText((_, element) => element?.tagName === 'P' && element.getAttribute('aria-live') === 'polite');
  const expectIdle = () => {
    expect(screen.getByRole('table')).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText(busyText)).not.toBeInTheDocument();
  };
  /** 보이는 상태 문장이 페이저 요약 줄 안에 하나만 있다 — 표 안의 sr-only 문장과 겹치지 않는다. */
  const expectBusyInPager = () => {
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    const status = screen.getByText(busyText);
    expect(pagerSummary()).toContainElement(status);
    expect(status).not.toHaveClass('sr-only');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  };

  it('같은 행 배열로 쪽 번호만 바뀌면 aria-busy 와 보이는 상태 문장이 나오고 직전 쪽 행은 그대로다', () => {
    const { rerender } = render(table(rows, pager(1)));
    expectIdle();

    rerender(table(rows, pager(2)));
    expectBusyInPager();
    expect(screen.getByText('인사팀')).toBeInTheDocument();
  });

  it('새 쪽의 행 배열이 오면 꺼진다', () => {
    const { rerender } = render(table(rows, pager(1)));
    rerender(table(rows, pager(2)));
    expectBusyInPager();

    rerender(table(pageTwoRows, pager(2)));
    expectIdle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('내용이 같은 새 배열이 와도 꺼진다 — 내용이 아니라 받은 참조로 판단한다', () => {
    const { rerender } = render(table(rows, pager(1)));
    rerender(table(rows, pager(2)));
    expectBusyInPager();

    rerender(table([...rows], pager(2)));
    expectIdle();
  });

  it('쪽 크기만 바뀌어도 켜진다', () => {
    const { rerender } = render(table(rows, pager(1, 10)));
    rerender(table(rows, pager(1, 20)));
    expectBusyInPager();
  });

  it('페이저가 없는 표는 켜지지 않는다 — 같은 행으로 페이저가 빠져도 그렇다', () => {
    const { rerender } = render(table(rows));
    rerender(table(rows));
    expectIdle();

    rerender(table(pageTwoRows, pager(2)));
    rerender(table(pageTwoRows));
    expectIdle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('캐시에 있는 쪽으로 돌아가 쪽 번호와 행이 같은 렌더에서 바뀌면 한 박자도 켜지지 않는다', () => {
    const { rerender } = render(table(rows, pager(1)));
    rerender(table(pageTwoRows, pager(2)));
    const tableElement = screen.getByRole('table');
    // effect 로 한 박자 늦게 기억하면 aria-busy 가 켜졌다 꺼진다 — 최종 상태만 보면 놓치므로 속성 변경 기록을 본다.
    const observer = new MutationObserver(() => {});
    observer.observe(tableElement, { attributes: true, attributeFilter: ['aria-busy'] });

    rerender(table(rows, pager(1)));
    const flips = observer.takeRecords();
    observer.disconnect();
    expect(flips).toHaveLength(0);
    expectIdle();
  });

  it('오류를 보이는 동안에는 켜지지 않는다', () => {
    const { rerender } = render(table(rows, pager(1)));
    rerender(table(rows, pager(2), { error: new Error('목록을 불러오지 못했습니다.') }));
    expectIdle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('loading 을 받은 동안에도 행이 보이면 같은 자리(페이저 요약 줄)에 보이는 문장 하나로 알린다', () => {
    render(table(rows, pager(1), { loading: true }));
    expectBusyInPager();
  });

  it('페이저에 자리가 없으면 상태 문장을 표 안 sr-only 하나로 둔다 — 스켈레톤·업무 밀도·그려지지 않는 페이저', () => {
    const expectBusyInTable = () => {
      expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('status')).toHaveTextContent(busyText);
      expect(screen.getByRole('status')).toHaveClass('sr-only');
      expect(screen.getAllByText(busyText)).toHaveLength(1);
    };
    // 스켈레톤(보일 행 없음)
    const skeleton = render(table([], pager(2), { loading: true }));
    expectBusyInTable();
    expect(pagerSummary()).not.toHaveTextContent(busyText);
    skeleton.unmount();

    // 업무 밀도 페이저는 위 여백이 없다
    const work = render(table(rows, pager(1), { rowDensity: 'work' }));
    work.rerender(table(rows, pager(2), { rowDensity: 'work' }));
    expectBusyInTable();
    work.unmount();

    // 쪽이 하나뿐이고 총 건수·크기 선택이 없어 페이저가 그려지지 않는다
    const onPageChange = vi.fn();
    const hidden = render(table(rows, { currentPage: 1, totalPages: 1, onPageChange }));
    hidden.rerender(table(rows, { currentPage: 2, totalPages: 1, onPageChange }));
    expect(screen.queryByRole('navigation', { name: '페이지 탐색' })).not.toBeInTheDocument();
    expectBusyInTable();
  });
});
