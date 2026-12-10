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

  it('조회 단추는 평상 색을 바꾼 만큼 호버 면·호버 글자도 스스로 정한다 — 변형의 호버 면에 기대지 않는다', () => {
    render(<BoardListFilters {...props} />);

    const search = screen.getByRole('button', { name: '검색 수행' });
    // 라이트 평상은 역면 쌍이다 — 글자색을 빼면 변형의 글자(고른 브랜드 색의 전경)가 역면 위에 놓인다.
    expect(search).toHaveClass('bg-surface-inverse', 'text-surface-inverse-foreground');
    // 변형의 호버 면(--primary-hover)은 변형의 글자색과만 짝이 맞는다. 역면 글자를 쓰는 단추가 그 면을 받으면 다크에서 대비가 깨진다.
    expect(search).toHaveClass('hover:bg-primary', 'hover:text-primary-foreground');
    expect(search).toHaveClass('dark:bg-primary', 'dark:border-primary', 'dark:text-primary-foreground');
    expect(search).not.toHaveClass('hover:bg-primary-hover');
    // 라이트 호버의 테두리는 역면 테두리 그대로다 — 고른 브랜드 색으로 바꾸면 밝은 색에서 단추의 경계가 필터 바탕에 묻힌다.
    expect(search).toHaveClass('border-surface-inverse-border');
    expect(search).not.toHaveClass('hover:border-primary');
  });
});
