import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StandardDataTable, nextServerSort, type Column, type ServerSortState } from '../standard-data-table';

/**
 * [Wave 4 GAP-UI-001] 서버 정렬 계약. serverSortKey 열은 serverSort 를 주는 표에서 서버에 정렬을 맡긴다 — 머리글은 상태를 그리기만
 * 하고(aria-sort), 누르면 다음 정렬을 onSortChange 로 알린다. 서버 정렬은 목록 전체에 걸리므로 '현재 페이지 안에서만' 고지를 하지
 * 않는다. serverSort 를 주지 않는 표에서 같은 열은 종전 현재 페이지 정렬이다.
 */
interface Row { id: number; name: string }

const rows: Row[] = [
  { id: 1, name: '나' },
  { id: 2, name: '가' },
];
const columns: Column<Row>[] = [
  { header: '이름', accessor: (item) => item.name, sortKey: 'name', serverSortKey: 'userNm' },
  { header: '번호', accessor: (item) => String(item.id) },
];
const NOTICE = '정렬은 현재 페이지 안에서만 적용됩니다';
const pagination = { currentPage: 1, totalPages: 3, onPageChange: () => {} };

function renderTable(serverSort?: ServerSortState & { onSortChange: (next: ServerSortState) => void }) {
  return render(
    <StandardDataTable<Row> columns={columns} data={rows} keyField="id" pagination={pagination} serverSort={serverSort} />,
  );
}

describe('서버 정렬', () => {
  it('머리글은 기본 → 오름차순 → 내림차순 → 기본으로 다음 정렬을 알리고, 행은 서버가 준 순서대로 둔다', () => {
    const onSortChange = vi.fn();
    const { rerender } = renderTable({ onSortChange });
    const header = screen.getByRole('columnheader', { name: '이름' });
    expect(header).toHaveAttribute('aria-sort', 'none');
    fireEvent.click(screen.getByRole('button', { name: /이름/ }));
    expect(onSortChange).toHaveBeenLastCalledWith({ sortBy: 'userNm', sortDir: 'asc' });
    // 표는 스스로 재배열하지 않는다 — 서버가 다시 준 행이 순서다.
    expect(screen.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['나1', '가2']);

    rerender(<StandardDataTable<Row> columns={columns} data={rows} keyField="id" pagination={pagination}
      serverSort={{ sortBy: 'userNm', sortDir: 'asc', onSortChange }} />);
    expect(screen.getByRole('columnheader', { name: '이름' })).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(screen.getByRole('button', { name: /이름/ }));
    expect(onSortChange).toHaveBeenLastCalledWith({ sortBy: 'userNm', sortDir: 'desc' });

    expect(nextServerSort({ sortBy: 'userNm', sortDir: 'desc' }, 'userNm')).toEqual({});
    expect(nextServerSort({ sortBy: 'crtDt', sortDir: 'desc' }, 'userNm')).toEqual({ sortBy: 'userNm', sortDir: 'asc' });
  });

  it('서버 정렬 열만 있으면 현재 페이지 고지를 하지 않고, 단추는 목록 전체 정렬이라고 말한다', () => {
    renderTable({ onSortChange: vi.fn() });
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /이름/ })).toHaveAttribute('title', '목록 전체를 정렬합니다');
  });

  it('서버 정렬 중에 현재 페이지 정렬 열을 누르면 서버 정렬을 푼다(두 정렬 표시가 함께 남지 않는다)', () => {
    const onSortChange = vi.fn();
    const mixed: Column<Row>[] = [
      { header: '이름', accessor: (item) => item.name, serverSortKey: 'userNm' },
      { header: '번호', accessor: (item) => String(item.id), sortKey: 'id' },
    ];
    render(<StandardDataTable<Row> columns={mixed} data={rows} keyField="id" pagination={pagination}
      serverSort={{ sortBy: 'userNm', sortDir: 'asc', onSortChange }} />);
    // 서버 정렬 열로 목록 전체를 정렬하는 동안에는 현재 페이지 고지를 하지 않는다(머리글 title 과 같은 사실).
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /번호/ }));
    expect(onSortChange).toHaveBeenLastCalledWith({});
    expect(screen.getByRole('columnheader', { name: '번호' })).toHaveAttribute('aria-sort', 'ascending');
    // 보이는 순서가 현재 페이지 정렬이면 부모가 sortBy 를 아직 비우지 않았어도 고지한다.
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it('serverSort 를 주지 않는 표에서 같은 열은 종전 현재 페이지 정렬이고 고지를 한다', () => {
    renderTable(undefined);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /이름/ }));
    expect(screen.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['가2', '나1']);
  });
});
