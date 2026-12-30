import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  Column,
  RowActionLabel,
  StandardDataTable,
  StandardDataTableProps,
} from '../standard-data-table';

interface TestRow {
  id: number;
  name: string;
  state: string;
}

const rows: TestRow[] = [
  { id: 11, name: '홍길동', state: '활성' },
  { id: 12, name: '김영희', state: '대기' },
];

const columns: Column<TestRow>[] = [
  { header: '이름', accessor: 'name' },
  { header: '상태', accessor: (row, index) => `${row.state}-${index}` },
];

type TestTableOverrides = Partial<
  Omit<StandardDataTableProps<TestRow>, 'onRowClick' | 'rowActionLabel' | 'rowActionText'>
> & (
  | { onRowClick: (item: TestRow) => void; rowActionLabel: RowActionLabel<TestRow>; rowActionText?: RowActionLabel<TestRow> }
  | { onRowClick?: undefined; rowActionLabel?: never; rowActionText?: never }
);

function renderTable(overrides: TestTableOverrides = {}) {
  const props: StandardDataTableProps<TestRow> = {
    columns,
    data: rows,
    keyField: 'id',
    ...overrides,
  };
  return render(<StandardDataTable {...props} />);
}

describe('StandardDataTable', () => {
  it('md 미만 카드 표현이 쓸 열 라벨을 각 셀의 data-label 로 제공한다', () => {
    // [2026-08-22 ADR-0006] 종전에는 모바일 전용 카드 컴포넌트가 열 라벨을 SPAN 으로 **한 벌 더**
    //   렌더했다(그래서 이 테스트가 `.md\:hidden` 안의 SPAN 을 찾았다). 이제 DOM 은 하나이고
    //   카드 표현은 CSS 가 `td::before { content: attr(data-label) }` 로 만든다.
    //   라벨의 존재는 여기서, 시각 표현은 globals.css 의 미디어쿼리에서 책임진다.
    renderTable();

    const table = screen.getByRole('table');
    const firstBodyRow = within(table).getAllByRole('row')[1];
    const labels = within(firstBodyRow!)
      .getAllByRole('cell')
      .map((cell) => cell.getAttribute('data-label'));

    // 문자열 header 를 가진 열은 모두 라벨을 갖는다. 라벨이 없으면 md 미만에서 값만 남아
    // "이게 무슨 값인지" 알 수 없게 된다.
    expect(labels).toContain('이름');
    expect(labels).toContain('상태');
  });

  it('머리 글자를 숨긴 열은 카드 라벨을 내지 않는다 — 빈 라벨은 카드에 빈 라벨 칸을 남긴다', () => {
    renderTable({
      columns: [
        { header: '이름', accessor: 'name' },
        { header: '작업', accessor: (row) => `${row.state} 열기`, hideHeader: true },
      ],
    });

    const firstBodyRow = within(screen.getByRole('table')).getAllByRole('row')[1];
    const [nameCell, actionCell] = within(firstBodyRow!).getAllByRole('cell');
    expect(nameCell).toHaveAttribute('data-label', '이름');
    expect(actionCell).not.toHaveAttribute('data-label');
    // 화면 낭독기에는 머리칸 이름이 그대로 남는다.
    expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument();
  });

  it('본문 셀 글자 크기는 밀도 토큰(--font-size-body)을 따르고 줄 높이는 20px 로 둔다', () => {
    renderTable();

    const firstBodyRow = within(screen.getByRole('table')).getAllByRole('row')[1];
    for (const cell of within(firstBodyRow!).getAllByRole('cell')) {
      expect(cell).toHaveClass('text-[length:var(--font-size-body)]', 'leading-5');
      // 고정 text-sm 이면 compact 밀도(13px)에서도 셀 글자가 14px 로 남는다.
      expect(cell).not.toHaveClass('text-sm');
    }
  });

  // 칸 굵기는 칸이 정한다(조상 굵기가 새지 않게 font-normal 을 적는다). 강조가 필요한 열은 열 className 으로 준다.
  it('본문 셀은 기본 굵기(font-normal)이고, 열 className 의 굵기가 그것을 이긴다', () => {
    renderTable({
      columns: [
        { header: '이름', accessor: 'name' },
        { header: '상태', accessor: 'state', className: 'font-semibold' },
      ],
    });

    const firstBodyRow = within(screen.getByRole('table')).getAllByRole('row')[1];
    const [nameCell, stateCell] = within(firstBodyRow!).getAllByRole('cell');
    expect(nameCell).toHaveClass('font-normal');
    expect(nameCell).not.toHaveClass('font-medium');
    expect(stateCell).toHaveClass('font-semibold');
    expect(stateCell).not.toHaveClass('font-normal');
  });

  it('머리글 내용 상자는 인라인이라 열 className 의 text-align(text-right·text-center)을 따른다', () => {
    renderTable({
      columns: [
        { header: '이름', accessor: 'name', sortKey: 'name', className: 'text-right' },
        { header: '상태', accessor: 'state', className: 'text-center' },
      ],
    });

    const sortButton = within(screen.getByRole('columnheader', { name: '이름' })).getByRole('button', { name: /이름/ });
    expect(sortButton).toHaveClass('inline-flex');
    expect(sortButton).not.toHaveClass('flex');
    const plainHeaderBox = screen.getByRole('columnheader', { name: '상태' }).firstElementChild;
    expect(plainHeaderBox).toHaveClass('inline-flex');
    expect(plainHeaderBox).not.toHaveClass('flex');
  });

  it('정렬 단추·스크롤 상자의 초점 고리는 고대비(forced-colors)에서도 윤곽선이 남는 focus-visible:outline-hidden 을 쓴다', () => {
    const { container } = renderTable({ columns: [{ header: '이름', accessor: 'name', sortKey: 'name' }] });

    const sortButton = screen.getByRole('button', { name: /이름/ });
    const region = container.querySelector<HTMLElement>('[data-slot="standard-data-table-scroll-region"]')!;
    for (const element of [sortButton, region]) {
      expect(element).toHaveClass('focus-visible:outline-hidden', 'focus-visible:ring-2');
      // outline-none 은 outline-style 만 지우고 강제 색상 모드의 대체 윤곽선이 없어, 그림자 고리가 사라지면 초점이 보이지 않는다.
      expect(element).not.toHaveClass('outline-none');
    }
  });

  it('표에 접근 가능한 이름을 제공하고 클릭 콜백이 없으면 모바일 카드를 버튼으로 노출하지 않는다', () => {
    renderTable();

    expect(screen.getByRole('table', { name: '데이터 목록' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('실제 desktop overflow에만 표 이름과 결속된 키보드 스크롤 영역을 제공한다', () => {
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const scrollWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset.slot === 'standard-data-table-scroll-region' ? 320 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset.slot === 'standard-data-table-scroll-region' ? 640 : 0;
      },
    });

    try {
      renderTable({ accessibleLabel: '사용자 목록' });

      const region = screen.getByRole('region', { name: '사용자 목록 스크롤 영역' });
      expect(region).toHaveAttribute('tabindex', '0');
      expect(region).toHaveClass('focus-visible:ring-2');
      region.focus();
      expect(region).toHaveFocus();
    } finally {
      if (clientWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
      }
      if (scrollWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollWidth', scrollWidthDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
      }
    }
  });

  it('중첩된 실제 table과 동적 셀 변경을 관찰해 스크롤 영역 상태를 즉시 갱신한다', async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    const observedTargets = new Set<Element>();
    const clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const scrollWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');

    class TrackingResizeObserver {
      observe(target: Element) {
        observedTargets.add(target);
      }
      unobserve() {}
      disconnect() {}
    }

    globalThis.ResizeObserver = TrackingResizeObserver as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset.slot === 'standard-data-table-scroll-region' ? 320 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).dataset.slot !== 'standard-data-table-scroll-region') return 0;
        return this.textContent?.includes('동적으로 길어진 셀 내용') ? 640 : 320;
      },
    });

    try {
      const { rerender } = renderTable({ accessibleLabel: '동적 사용자 목록' });
      const table = screen.getByRole('table', { name: '동적 사용자 목록' });

      expect(observedTargets).toContain(table);
      expect(screen.queryByRole('region', { name: '동적 사용자 목록 스크롤 영역' })).not.toBeInTheDocument();

      rerender(
        <StandardDataTable
          columns={columns}
          data={[{ ...rows[0]!, name: '동적으로 길어진 셀 내용' }, rows[1]!]}
          keyField="id"
          accessibleLabel="동적 사용자 목록"
        />,
      );

      await waitFor(() => {
        expect(screen.getByRole('region', { name: '동적 사용자 목록 스크롤 영역' }))
          .toHaveAttribute('tabindex', '0');
      });

      rerender(
        <StandardDataTable
          columns={columns}
          data={rows}
          keyField="id"
          accessibleLabel="동적 사용자 목록"
        />,
      );

      await waitFor(() => {
        expect(screen.queryByRole('region', { name: '동적 사용자 목록 스크롤 영역' }))
          .not.toBeInTheDocument();
      });
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
      if (clientWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
      }
      if (scrollWidthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollWidth', scrollWidthDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
      }
    }
  });

  it('행 작업은 호출부가 명시한 실제 intent로 표시하고 셀 내부 조작은 행 작업을 실행하지 않는다', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const actionColumns: Column<TestRow>[] = [
      ...columns,
      {
        header: '작업',
        accessor: () => <button type="button">행 메뉴</button>,
      },
    ];

    renderTable({
      columns: actionColumns,
      onRowClick,
      rowActionLabel: (row) => `${row.name} 계정 선택`,
    });

    expect(document.querySelector('button button')).toBeNull();
    const firstRowAction = screen.getAllByRole('button', { name: '행 메뉴' })[0];
    await user.click(firstRowAction!);
    expect(onRowClick).not.toHaveBeenCalled();

    const rowActions = screen.getAllByRole('button', { name: '홍길동 계정 선택' });
    expect(rowActions).toHaveLength(1);
    expect(rowActions[0]).toHaveTextContent('홍길동 계정 선택');
    rowActions[0]!.focus();
    await user.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenCalledOnce();
    expect(onRowClick).toHaveBeenCalledWith(rows[0]);
  });

  it('행 동작 단추는 짧은 글자를 그리고 접근 이름은 어느 행인지까지 말한다', () => {
    renderTable({
      onRowClick: vi.fn(),
      rowActionLabel: (row) => `${row.name} 상세 열기`,
      rowActionText: '상세 열기',
    });

    expect(screen.getByRole('button', { name: '홍길동 상세 열기' })).toHaveTextContent(/^상세 열기$/);
  });

  it('보이는 글자가 접근 이름에 들어 있지 않으면 이름 전체를 그린다', () => {
    renderTable({
      onRowClick: vi.fn(),
      rowActionLabel: (row) => `${row.name} 상세 열기`,
      rowActionText: () => '자세히',
    });

    expect(screen.getByRole('button', { name: '홍길동 상세 열기' })).toHaveTextContent(/^홍길동 상세 열기$/);
  });

  it('키 접근자와 함수 접근자를 데스크톱·모바일 뷰에 동일하게 렌더링한다', () => {
    const onRowClick = vi.fn();
    renderTable({
      onRowClick,
      rowActionLabel: (row) => `${row.name} 상세 열기`,
      rowTestId: 'desktop-row',
    });

    expect(screen.getAllByText('홍길동')).toHaveLength(1);
    expect(screen.getAllByText('활성-0')).toHaveLength(1);

    const desktopRow = screen.getAllByTestId('desktop-row')[0];
    expect(desktopRow).not.toHaveAttribute('tabindex');
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('행·전체 선택을 실제 항목 배열로 bulk action에 전달하고 전체 해제한다', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn();
    const onRowClick = vi.fn();
    renderTable({
      enableSelection: true,
      onRowClick,
      rowActionLabel: (row) => `${row.name} 상세 열기`,
      bulkActions: [{ label: '상태 변경', onClick: onBulkAction }],
    });

    const table = screen.getByRole('table');
    const checkboxes = within(table).getAllByRole('checkbox');
    await user.click(checkboxes[1]!);
    expect(onRowClick).not.toHaveBeenCalled();
    expect(screen.getByText('1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    expect(onBulkAction).toHaveBeenCalledWith([rows[0]]);

    await user.click(screen.getByRole('button', { name: '선택한 1개 항목 전체 해제' }));
    expect(screen.queryByRole('button', { name: '상태 변경' })).not.toBeInTheDocument();

    await user.click(checkboxes[0]!);
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    expect(onBulkAction).toHaveBeenLastCalledWith(rows);
  });

  it('bulk action pending 상태를 비활성화하고 보조기술에 안내한다', async () => {
    const user = userEvent.setup();
    const onBulkAction = vi.fn();
    renderTable({
      enableSelection: true,
      bulkActions: [{
        label: '삭제',
        pendingLabel: '삭제 처리 중…',
        disabled: true,
        ariaBusy: true,
        onClick: onBulkAction,
      }],
    });

    await user.click(within(screen.getByRole('table')).getAllByRole('checkbox')[1]!);

    const action = screen.getByRole('button', { name: '삭제 처리 중…' });
    expect(action).toBeDisabled();
    expect(action).toHaveAttribute('aria-busy', 'true');
    await user.click(action);
    expect(onBulkAction).not.toHaveBeenCalled();
  });

  it('행 작업 문구가 비어 있으면 상세 동작을 추측하지 않고 중립 문구로 축소한다', () => {
    renderTable({ onRowClick: vi.fn(), rowActionLabel: '   ' });

    expect(screen.getAllByRole('button', { name: '1번째 항목 작업' })).toHaveLength(1);
    expect(screen.queryByText('상세 보기')).not.toBeInTheDocument();
  });

  it('검색 제출·초기화와 페이지 탐색을 상위 콜백에 결속한다', async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const onClear = vi.fn();
    const onPageChange = vi.fn();
    renderTable({
      data: [],
      search: { placeholder: '이름 검색', onSearch, onClear },
      pagination: {
        currentPage: 3,
        totalPages: 8,
        totalCount: 71,
        pageSize: 10,
        onPageChange,
      },
    });

    const input = screen.getByRole('textbox', { name: '데이터 검색' });
    await user.type(input, 'alpha');
    await user.click(screen.getByRole('button', { name: '검색' }));
    expect(onSearch).toHaveBeenCalledWith('alpha');
    expect(screen.getAllByText('"alpha"에 대한 검색 결과가 없습니다.')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(onClear).toHaveBeenCalledOnce();
    expect(input).toHaveValue('');

    await user.click(screen.getByRole('button', { name: '이전 페이지' }));
    await user.click(screen.getByRole('button', { name: '4 페이지' }));
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(onPageChange.mock.calls).toEqual([[2], [4], [4]]);
    expect(screen.getByText((_, element) => (
      element?.tagName === 'P' && element.textContent?.includes('21–30번째') === true
    ))).toBeInTheDocument();
  });

  it('페이지 탐색은 순서 목록(ol/li) 시맨틱을 가진다 (KRDS/WCAG — breadcrumb 과 동일 규격)', () => {
    renderTable({
      pagination: { currentPage: 5, totalPages: 20, onPageChange: vi.fn() },
    });

    const nav = screen.getByRole('navigation', { name: '페이지 탐색' });
    const list = within(nav).getByRole('list');
    // 이전/다음 + 표시 페이지 번호들이 각각 listitem 이어야 스크린리더가
    // "몇 개 중 몇 번째"를 셈할 수 있다 (aria-hidden 인 말줄임 li 는 셈에서 제외됨).
    const items = within(list).getAllByRole('listitem');
    expect(items.length).toBeGreaterThanOrEqual(4);
    expect(within(list).getByRole('button', { name: '이전 페이지' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '다음 페이지' })).toBeInTheDocument();
  });

  it('페이지 범위가 바뀌는 즉시 이전 선택을 폐기한다', async () => {
    const user = userEvent.setup();
    const onPageChange = vi.fn();
    const { rerender } = renderTable({
      enableSelection: true,
      bulkActions: [{ label: '삭제', onClick: vi.fn() }],
      pagination: { currentPage: 1, totalPages: 2, onPageChange },
    });

    const firstRowCheckbox = within(screen.getByRole('table')).getAllByRole('checkbox')[1];
    await user.click(firstRowCheckbox!);
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();

    rerender(
      <StandardDataTable
        columns={columns}
        data={rows}
        keyField="id"
        enableSelection
        bulkActions={[{ label: '삭제', onClick: vi.fn() }]}
        pagination={{ currentPage: 2, totalPages: 2, onPageChange }}
      />,
    );

    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('checkbox')[0]).not.toBeChecked();
  });

  it('이전 쪽으로 돌아와도 버린 선택이 되살아나지 않는다', async () => {
    const user = userEvent.setup();
    const page = (currentPage: number) => (
      <StandardDataTable columns={columns} data={rows} keyField="id" enableSelection
        bulkActions={[{ label: '삭제', onClick: vi.fn() }]}
        pagination={{ currentPage, totalPages: 2, onPageChange: vi.fn() }} />
    );
    const { rerender } = render(page(1));
    await user.click(within(screen.getByRole('table')).getAllByRole('checkbox')[1]!);
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();

    rerender(page(2));
    rerender(page(1));
    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('checkbox')[1]).not.toBeChecked();
  });

  // [2026-10-23 ADR-0040 §5.4] 표 밖의 조회 조건이 바뀌면 같은 키의 행이 남아 있어도 선택을 풀고, 호출부가 그 수를 알린다.
  it('selectionScope 가 바뀌면 남은 행과 겹쳐도 선택을 풀고, 선택 수를 호출부에 알린다', async () => {
    const user = userEvent.setup();
    const onCount = vi.fn();
    const table = (scope?: string) => (
      <StandardDataTable columns={columns} data={rows} keyField="id" enableSelection selectionScope={scope}
        onSelectionCountChange={onCount} bulkActions={[{ label: '삭제', onClick: vi.fn() }]} />
    );
    const { rerender } = render(table('조건-1'));
    expect(onCount).toHaveBeenLastCalledWith(0);
    await user.click(within(screen.getByRole('table')).getAllByRole('checkbox')[0]!);
    expect(screen.getByRole('button', { name: '선택한 2개 항목 전체 해제' })).toBeInTheDocument();
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(2));

    // 같은 범위로 다시 그리면 선택은 그대로다.
    rerender(table('조건-1'));
    expect(screen.getByRole('button', { name: '선택한 2개 항목 전체 해제' })).toBeInTheDocument();

    // 범위가 바뀐 첫 렌더부터 비고(같은 행이 그대로 있어도), 선택 수 0 을 알린다.
    rerender(table('조건-2'));
    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('checkbox')[1]).not.toBeChecked();
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(0));
  });

  it('selectionScope 를 주지 않으면 같은 행이 남는 한 선택은 종전처럼 유지된다', async () => {
    const user = userEvent.setup();
    const table = () => (
      <StandardDataTable columns={columns} data={rows} keyField="id" enableSelection bulkActions={[{ label: '삭제', onClick: vi.fn() }]} />
    );
    const { rerender } = render(table());
    await user.click(within(screen.getByRole('table')).getAllByRole('checkbox')[1]!);
    rerender(table());
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getAllByRole('checkbox')[1]).toBeChecked();
  });

  it('데이터가 바뀌면 사라진 행의 선택을 세지 않고, 같은 키의 행이 돌아와도 선택된 채 돌아오지 않는다 (DIP C3)', async () => {
    // 일괄 삭제 뒤 목록을 다시 읽으면 지워진 행의 키가 선택 집합에 남아 '선택 항목 N개' 라 말했다.
    const user = userEvent.setup();
    const onDelete = vi.fn();
    const table = (data: TestRow[]) => (
      <StandardDataTable columns={columns} data={data} keyField="id" enableSelection bulkActions={[{ label: '삭제', onClick: onDelete }]} />
    );
    const { rerender } = render(table(rows));
    await user.click(within(screen.getByRole('table')).getAllByRole('checkbox')[0]!);
    expect(screen.getByRole('button', { name: '선택한 2개 항목 전체 해제' })).toBeInTheDocument();

    const replacement: TestRow[] = [{ id: 12, name: '김영희', state: '대기' }, { id: 13, name: '이순신', state: '활성' }];
    rerender(table(replacement));
    expect(screen.getByRole('button', { name: '선택한 1개 항목 전체 해제' })).toBeInTheDocument();
    const header = within(screen.getByRole('table')).getAllByRole('checkbox')[0];
    expect(header).toHaveAttribute('aria-checked', 'mixed');
    await user.click(screen.getByRole('button', { name: '삭제' }));
    expect(onDelete).toHaveBeenLastCalledWith([replacement[0]]);

    rerender(table(rows));
    expect(screen.getByRole('button', { name: '선택한 1개 항목 전체 해제' })).toBeInTheDocument();
    const [, returned, kept] = within(screen.getByRole('table')).getAllByRole('checkbox');
    expect(returned).not.toBeChecked();
    expect(kept).toBeChecked();
  });

  it('헤더 체크박스는 선택 수가 아니라 현재 행 전체가 선택됐는지로 켜진다 (DIP C3)', async () => {
    const user = userEvent.setup();
    const table = (data: TestRow[]) => (
      <StandardDataTable columns={columns} data={data} keyField="id" enableSelection bulkActions={[{ label: '삭제', onClick: vi.fn() }]} />
    );
    const { rerender } = render(table(rows));
    await user.click(within(screen.getByRole('table')).getAllByRole('checkbox')[1]!);
    expect(within(screen.getByRole('table')).getAllByRole('checkbox')[0]).toHaveAttribute('aria-checked', 'mixed');

    // 선택된 1건이 사라지고 다른 1건만 남으면 선택 수(과거 1)와 행 수(1)가 같아도 헤더는 켜지지 않는다.
    rerender(table([{ id: 99, name: '새 행', state: '활성' }]));
    const header = within(screen.getByRole('table')).getAllByRole('checkbox')[0];
    expect(header).not.toBeChecked();
    expect(header).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
  });

  it('오류·빈 상태를 구분하고 재시도 콜백을 제공한다', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = renderTable({ data: [], error: new Error('network down'), onRetry });

    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getAllByText('network down')).toHaveLength(1);
    await user.click(screen.getAllByRole('button', { name: '다시 시도 데이터 불러오기' })[0]!);
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(
      <StandardDataTable
        columns={columns}
        data={[]}
        keyField="id"
        emptyMessage="표시할 행이 없습니다."
      />,
    );
    expect(screen.getAllByText('표시할 행이 없습니다.')).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  /*
   * 검색 조건 안내는 이 표가 소유한 검색어가 적용됐을 때만 붙는다. 로딩 스켈레톤은
   * aria-hidden 이라 보조기술에는 빈 표로 읽혔으므로 진행 상태를 따로 알린다.
   */
  it('검색이 없는 빈 표에는 검색 조건 안내를 붙이지 않는다', () => {
    renderTable({ data: [], emptyMessage: '등록된 항목이 없습니다.' });

    expect(screen.getByText('등록된 항목이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/검색 조건을 변경하거나/)).toBeNull();
  });

  it('표가 소유한 검색어로 비었을 때만 G15 결과 없음 문구와 조건 안내를 함께 보인다', async () => {
    const user = userEvent.setup();
    renderTable({ data: [], search: { placeholder: '이름 검색', onSearch: vi.fn() } });

    await user.type(screen.getByRole('textbox', { name: '데이터 검색' }), 'alpha');
    await user.click(screen.getByRole('button', { name: '검색' }));

    expect(screen.getAllByText('"alpha"에 대한 검색 결과가 없습니다.')).toHaveLength(1);
    expect(screen.getByText('검색 조건을 변경하거나 초기화한 뒤 다시 확인해 주세요.')).toBeInTheDocument();
  });

  it('불러오는 동안 표를 busy 로 표시하고 보조기술에 진행 상태를 알린다', () => {
    const { container } = renderTable({ data: [], loading: true, accessibleLabel: '사용자 목록' });

    // 이름은 받침 유무가 섞인 동적 값이라 조사를 붙이지 않는다('을(를)' 병기 금지).
    expect(screen.getByRole('status')).toHaveTextContent('사용자 목록 불러오는 중…');
    expect(container.querySelector('table')).toHaveAttribute('aria-busy', 'true');
  });

  it('refreshing 중에는 이전 응답의 총 페이지로 현재 페이지를 되돌리지 않는다', () => {
    const onPageChange = vi.fn();
    const pagination = { currentPage: 2, totalPages: 1, onPageChange };
    const { rerender } = renderTable({ pagination, refreshing: true });

    expect(onPageChange).not.toHaveBeenCalled();

    rerender(
      <StandardDataTable
        columns={columns}
        data={rows}
        pagination={pagination}
        refreshing={false}
      />,
    );
    expect(onPageChange).toHaveBeenCalledOnce();
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  /*
    [2026-10-05] 남은 높이 채움(fillHeight)과 업무 표 행 밀도(rowDensity="work")는 opt-in 이다. 기본은 700px 상자·--cell-*
    패딩·넉넉한 페이저 그대로여야 하고(다른 목록 화면과 시각 회귀 기준선), opt-in 은 그 기본을 지우지 않고 조건 안에서만 덮는다.
  */
  describe('업무면 opt-in (fillHeight · rowDensity)', () => {
    const scrollRegion = (container: HTMLElement) =>
      container.querySelector<HTMLElement>('[data-slot="standard-data-table-scroll-region"]')!;
    const pagination = { currentPage: 1, totalPages: 2, onPageChange: vi.fn(), totalCount: 30, pageSize: 20 };

    it('기본은 700px 상자·--cell-* 패딩·기존 페이저 여백이고 fill·work 클래스가 없다', () => {
      const { container } = renderTable({ pagination, onRowClick: vi.fn(), rowActionLabel: '상세 열기' });
      const region = scrollRegion(container);

      expect(region).toHaveClass('relative', 'max-h-[700px]', 'overflow-auto');
      expect(region.className).not.toMatch(/work-fill:|print:/);
      expect(container.firstElementChild).toHaveClass('space-y-6');
      expect(container.firstElementChild!.className).not.toMatch(/work-fill:/);
      for (const cell of [...container.querySelectorAll('th'), ...container.querySelectorAll('td')]) {
        expect(cell.className).toContain('px-[var(--cell-px)] py-[var(--cell-py)]');
        expect(cell.className).not.toContain('--work-cell-');
      }
      expect(screen.getByRole('navigation', { name: '페이지 탐색' }).parentElement).toHaveClass('pt-8', 'pb-4');
    });

    it('fillHeight 는 조건 안에서 700px 상자 대신 부모의 남은 높이를 채우고 고정 머리글을 유지한다', () => {
      const { container } = renderTable({ fillHeight: true });
      const region = scrollRegion(container);

      expect(container.firstElementChild).toHaveClass('work-fill:flex', 'work-fill:flex-col', 'work-fill:flex-1', 'work-fill:min-h-0');
      expect(region).toHaveClass(
        'relative', 'overflow-auto', 'max-h-[700px]',
        'work-fill:max-h-[var(--work-fill-height)]', 'work-fill:min-h-[6rem]', 'work-fill:flex-1',
        'print:max-h-none', 'print:overflow-visible',
      );
      // 조건 안에서도 상한을 지우지 않는다 — 부모 사슬이 끊기면 내용 높이로 커져 안쪽 스크롤·고정 머리글이 사라진다.
      expect(region).not.toHaveClass('work-fill:max-h-none');
      expect(container.querySelector('table')).toHaveClass('table-sticky-header');
      // 고정 머리글 밑으로 포커스한 행이 숨지 않게 스크롤 여백을 둔다(WCAG 2.2 2.4.11). 업무 밀도는 머리글이 낮다.
      //   조건(work-fill) 안에서만 — 조건 밖은 기본 표와 같다.
      expect(region).toHaveClass('work-fill:scroll-pt-16');
      expect(region.className).not.toMatch(/(?:^|\s)scroll-pt-/);
    });

    it('fillHeight 업무 밀도는 낮은 머리글에 맞춘 스크롤 여백을 쓰고, 기본 표는 스크롤 여백을 두지 않는다', () => {
      const { container, unmount } = renderTable({ fillHeight: true, rowDensity: 'work' });
      expect(scrollRegion(container)).toHaveClass('work-fill:scroll-pt-10');
      expect(scrollRegion(container)).not.toHaveClass('work-fill:scroll-pt-16');
      unmount();

      const plain = renderTable();
      expect(scrollRegion(plain.container).className).not.toMatch(/scroll-pt-/);
    });

    it('fillHeight 는 stickyHeader 를 끈 표를 조건 안에서만 세로로 스크롤하게 하고, 조건 밖은 기본과 같다', () => {
      const { container } = renderTable({ fillHeight: true, stickyHeader: false });
      const region = scrollRegion(container);

      // 조건 밖: 기본 비고정 표와 같다(높이 제한 없이 페이지가 스크롤한다).
      expect(region).toHaveClass('overflow-x-auto', 'overflow-y-hidden');
      expect(region).not.toHaveClass('max-h-[700px]');
      // 조건 안: 세로 스크롤을 켜고 셸 높이 상한 안에서 남은 높이를 채운다.
      expect(region).toHaveClass('work-fill:overflow-y-auto', 'work-fill:flex-1', 'work-fill:max-h-[var(--work-fill-height)]');
    });

    it('rowDensity="work" 는 머리글·본문·선택·행 작업 칸 모두 업무 표 행 토큰을 쓰고 페이저 여백을 줄인다', () => {
      const { container } = renderTable({
        rowDensity: 'work',
        enableSelection: true,
        pagination,
        onRowClick: vi.fn(),
        rowActionLabel: '상세 열기',
      });

      const cells = [...container.querySelectorAll('th'), ...container.querySelectorAll('td')];
      expect(cells.length).toBeGreaterThan(6);
      for (const cell of cells) {
        expect(cell.className).toContain('px-[var(--work-cell-px)] py-[var(--work-cell-py)]');
        expect(cell.className).not.toContain('--cell-py');
      }
      expect(container.firstElementChild).toHaveClass('space-y-3');
      expect(screen.getByRole('navigation', { name: '페이지 탐색' }).parentElement).toHaveClass('pt-1');
      expect(screen.getByRole('navigation', { name: '페이지 탐색' }).parentElement).not.toHaveClass('pt-8');
    });

    it('rowDensity="work" 는 불러오는 동안의 자리표시 행도 같은 패딩을 쓴다', () => {
      const { container } = renderTable({ rowDensity: 'work', data: [], loading: true, enableSelection: true });

      const placeholders = container.querySelectorAll('td[role="presentation"]');
      expect(placeholders.length).toBeGreaterThan(0);
      for (const cell of placeholders) expect(cell.className).toContain('py-[var(--work-cell-py)]');
    });
  });
});
