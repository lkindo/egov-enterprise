import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

describe('BoardListFilters SSR first DOM', () => {
  it('mount effect를 기다리지 않고 검색·기간·정렬 제어를 모두 제공한다', () => {
    render(<BoardListFilters {...props} />);

    expect(screen.getByRole('combobox', { name: '검색 조건 선택' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '기간 선택' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '정렬 방식 선택' })).toBeInTheDocument();
  });

  // [2026-10-26 ADR-0043 UX-13] 캘린더는 달 이동이 곧 기간이다 — 기간 선택의 시작일이 보이는 달을 바꿔 두 조작이 서로 덮었다.
  it('기간 선택을 끄면(캘린더) 기간 단추가 없고 검색·정렬은 그대로다', () => {
    render(<BoardListFilters {...props} showPeriod={false} />);

    expect(screen.queryByRole('button', { name: '기간 선택' })).toBeNull();
    expect(screen.getByRole('combobox', { name: '검색 조건 선택' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '정렬 방식 선택' })).toBeInTheDocument();
  });

  // 조회 단추는 평상 면·글자를 역면 쌍으로 재정의한다. 호버 면은 단추 변형의 호버 토큰이므로 글자도 그 토큰과 짝인
  //   primary 전경이어야 한다 — 역면 글자가 남으면 다크의 밝은 호버 면 위에서 대비가 3:1 밑으로 떨어진다.
  it('조회 단추는 호버에서 면과 글자를 primary 호버 쌍으로 함께 바꾼다', () => {
    render(<BoardListFilters {...props} />);

    const submit = screen.getByRole('button', { name: '검색 수행' });
    expect(submit).toHaveClass('bg-surface-inverse', 'text-surface-inverse-foreground');
    expect(submit).toHaveClass('hover:bg-primary-hover', 'hover:text-primary-foreground');
  });

  // [2026-10-26 ADR-0043 UX-15] 이름 없이 나란히 놓인 두 달력은 어느 쪽이 시작일인지 알 수 없었다.
  it('기간 설정의 두 달력에 시작일·종료일 이름이 있고 처음 초점은 시작일 달력에만 둔다', async () => {
    render(<BoardListFilters {...props} />);
    fireEvent.click(screen.getByRole('button', { name: '기간 선택' }));

    const start = await screen.findByRole('group', { name: '시작일' });
    const end = screen.getByRole('group', { name: '종료일' });
    // 달력은 지연 로드된다 — 이름 붙은 그룹이 먼저 서고 달력은 그 뒤에 뜬다.
    expect(await within(start).findAllByRole('grid')).toHaveLength(1);
    expect(await within(end).findAllByRole('grid')).toHaveLength(1);
    expect(end.contains(document.activeElement)).toBe(false);
  });
});
