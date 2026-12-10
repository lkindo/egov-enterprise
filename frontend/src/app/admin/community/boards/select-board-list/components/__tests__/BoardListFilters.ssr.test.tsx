import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardListFilters } from '../BoardListFilters';

const props = {
  searchWrd: '',
  setSearchWrd: vi.fn(),
  searchCnd: '0',
  setSearchCnd: vi.fn(),
  orderBy: 'date',
  setOrderBy: vi.fn(),
  setStartDate: vi.fn(),
  setEndDate: vi.fn(),
  onSearch: vi.fn(),
  onReset: vi.fn(),
};

const ymd = (date: Date | undefined) => (date ? [date.getFullYear(), date.getMonth() + 1, date.getDate()] : undefined);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BoardListFilters SSR first DOM', () => {
  it('mount effect를 기다리지 않고 검색·기간·정렬 제어를 모두 제공한다', () => {
    render(<BoardListFilters {...props} />);

    expect(screen.getByRole('combobox', { name: '검색 조건 선택' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '기간' })).toBeInTheDocument();
    expect(screen.getByLabelText('시작일')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('종료일')).toHaveAttribute('type', 'date');
    expect(screen.getByRole('combobox', { name: '정렬 방식 선택' })).toBeInTheDocument();
  });

  // 캘린더 템플릿은 달 이동이 곧 기간이다 — 기간 조건의 시작일이 보이는 달을 바꿔 두 조작이 서로 덮는다.
  it('기간 조건을 끄면(캘린더) 날짜 칸이 없고 검색·정렬은 그대로다', () => {
    render(<BoardListFilters {...props} showPeriod={false} />);

    expect(screen.queryByRole('group', { name: '기간' })).toBeNull();
    expect(screen.queryByLabelText('시작일')).toBeNull();
    expect(screen.queryByLabelText('종료일')).toBeNull();
    expect(screen.getByRole('combobox', { name: '검색 조건 선택' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '정렬 방식 선택' })).toBeInTheDocument();
  });
});

describe('BoardListFilters 기간 날짜 칸', () => {
  it('온전한 날짜를 넣으면 그 날의 로컬 자정을 올린다', () => {
    render(<BoardListFilters {...props} />);

    fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-09-01' } });

    expect(ymd(props.setStartDate.mock.calls.at(-1)![0])).toEqual([2026, 9, 1]);
    expect(props.setEndDate).not.toHaveBeenCalled();
  });

  // 한쪽만 고른 기간('그 날짜 이후 전부'·'그 날짜까지 전부')을 계속 받는다 — 두 칸이 서로를 묶지 않는다.
  it('종료일만 넣어도 되고 두 칸은 서로의 범위를 제한하지 않는다', () => {
    render(<BoardListFilters {...props} startDate={new Date(2026, 8, 10)} />);

    const start = screen.getByLabelText('시작일');
    const end = screen.getByLabelText('종료일');
    fireEvent.change(end, { target: { value: '2026-09-05' } });

    expect(ymd(props.setEndDate.mock.calls.at(-1)![0])).toEqual([2026, 9, 5]);
    expect(start).toHaveValue('2026-09-10');
    for (const input of [start, end]) {
      expect(input).not.toHaveAttribute('min');
      expect(input).not.toHaveAttribute('max');
      expect(input).not.toBeRequired();
    }
  });

  // 브라우저는 연도를 한 자리씩 칠 때 '0202-09-01' 같은 값을 낸다. 그 값을 날짜로 바꿨다 되돌려 쓰면 칸이 지워진다.
  it('연도를 다 치기 전의 값은 칸에 그대로 두고 날짜로 올리지 않는다', () => {
    render(<BoardListFilters {...props} />);
    const start = screen.getByLabelText('시작일');

    fireEvent.change(start, { target: { value: '0202-09-01' } });
    expect(start).toHaveValue('0202-09-01');
    expect(props.setStartDate.mock.calls.at(-1)![0]).toBeUndefined();

    fireEvent.change(start, { target: { value: '2026-09-01' } });
    expect(start).toHaveValue('2026-09-01');
    expect(ymd(props.setStartDate.mock.calls.at(-1)![0])).toEqual([2026, 9, 1]);
  });

  it('칸을 비우면 날짜 없음을 올린다', () => {
    render(<BoardListFilters {...props} endDate={new Date(2026, 8, 30)} />);
    const end = screen.getByLabelText('종료일');
    expect(end).toHaveValue('2026-09-30');

    fireEvent.change(end, { target: { value: '' } });

    expect(end).toHaveValue('');
    expect(props.setEndDate.mock.calls.at(-1)![0]).toBeUndefined();
  });

  it('부모 값이 밖에서 바뀌면(주소 이동) 칸이 그 값을 따른다', () => {
    const { rerender } = render(<BoardListFilters {...props} startDate={new Date(2026, 8, 1)} />);
    const start = screen.getByLabelText('시작일');
    expect(start).toHaveValue('2026-09-01');

    rerender(<BoardListFilters {...props} startDate={new Date(2026, 9, 15)} />);
    expect(start).toHaveValue('2026-10-15');

    rerender(<BoardListFilters {...props} />);
    expect(start).toHaveValue('');
  });

  // 다 치지 않은 날짜는 부모 상태에 없다(없음으로 올라가 있다) — 초기화가 부모 값만 바꾸면 칸의 글자가 남는다.
  it('초기화는 다 치지 않은 날짜 글자도 비우고 부모의 초기화를 부른다', () => {
    render(<BoardListFilters {...props} />);
    const start = screen.getByLabelText('시작일');
    fireEvent.change(start, { target: { value: '0202-09-01' } });
    expect(start).toHaveValue('0202-09-01');

    fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));

    expect(start).toHaveValue('');
    expect(props.onReset).toHaveBeenCalledTimes(1);
  });
});
