import { fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BoardListFilters } from '../BoardListFilters';
import { BoardListToolbar } from '../BoardListToolbar';

const props = {
  searchWrd: '',
  setSearchWrd: vi.fn(),
  searchCnd: '0',
  setSearchCnd: vi.fn(),
  setStartDate: vi.fn(),
  setEndDate: vi.fn(),
  onSearch: vi.fn(),
  onReset: vi.fn(),
};

describe('BoardListFilters SSR first DOM', () => {
  it('첫 화면에서 조회 조건과 목록 정렬을 구분한다', () => {
    render(<BoardListFilters {...props} />);

    expect(screen.getByRole('combobox', { name: '검색 조건 선택' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '기간 선택' })).toBeInTheDocument();
    expect(screen.queryByText('최신순')).not.toBeInTheDocument();
    render(<BoardListToolbar orderBy="date" onChange={vi.fn()} total={0} />);
    const sort = screen.getByRole('group', { name: '게시글 정렬' });
    expect(within(sort).getByRole('button', { name: '최신순', pressed: true })).toBeInTheDocument();
    expect(within(sort).getAllByRole('button')).toHaveLength(3);
  });

  // [2026-10-26 ADR-0043 UX-13] 캘린더는 달 이동이 곧 기간이다 — 기간 선택의 시작일이 보이는 달을 바꿔 두 조작이 서로 덮었다.
  it('기간 선택을 끄면(캘린더) 기간 단추가 없고 검색·정렬은 그대로다', () => {
    render(<>
      <BoardListFilters {...props} showPeriod={false} />
      <BoardListToolbar orderBy="comments" onChange={vi.fn()} total={3} isCalendar />
    </>);

    expect(screen.queryByRole('button', { name: '기간 선택' })).toBeNull();
    expect(screen.getByRole('combobox', { name: '검색 조건 선택' })).toBeInTheDocument();
    const tools = screen.getByRole('group', { name: '결과 도구' });
    expect(tools).toHaveTextContent('이 달의 일정 3건');
    expect(within(tools).getByRole('button', { name: '댓글순', pressed: true })).toBeInTheDocument();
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

  it('조회·초기화 단추는 다른 화면의 조회 막대와 같은 버튼 변형을 쓰고, 조회 단추의 이름은 보이는 글자 그대로다', () => {
    render(<BoardListFilters {...props} />);

    const search = screen.getByRole('button', { name: '조회' });
    expect(search).toHaveAttribute('type', 'submit');
    // 색·호버 면과 글자는 기본 변형이 짝으로 정한다 — 역면(어두운 면)·큰 그림자를 이 화면만 따로 칠하지 않는다.
    expect(search).toHaveClass('bg-primary', 'text-primary-foreground', 'hover:bg-primary-hover');
    expect(search).not.toHaveClass('bg-surface-inverse');
    expect(search).not.toHaveClass('shadow-xl');

    const reset = screen.getByRole('button', { name: '필터 초기화' });
    expect(reset).toHaveTextContent('초기화');
    expect(reset).not.toHaveClass('font-bold');
  });

  it('SSR 정적 마크업(첫 페인트)에 선택된 검색 조건과 정렬 방식 라벨이 비어 있지 않다', () => {
    const html = renderToStaticMarkup(<>
      <BoardListFilters {...props} searchCnd="1" />
      <BoardListToolbar orderBy="views" onChange={vi.fn()} total={3} />
    </>);
    expect(html).toContain('내용');
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>조회수순<\/button>/);
  });

  it('미적용 초안 배너·leading 슬롯·IME 조합 보호 Esc 초기화를 제공한다', () => {
    const onReset = vi.fn();
    render(
      <BoardListFilters
        {...props}
        onReset={onReset}
        hasPendingDraft
        leading={<button type="button">상단 고정만</button>}
      />,
    );

    expect(screen.getByRole('button', { name: '상단 고정만' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('변경된 조회 조건이 아직 적용되지 않았습니다.');

    const input = screen.getByRole('textbox', { name: '검색어 입력' });
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(onReset).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape', keyCode: 229 });
    expect(onReset).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
