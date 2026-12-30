import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StandardDataTablePagination, type StandardDataTablePaginationOptions } from '../standard-data-table-pagination';

function renderPager(pagination: Partial<StandardDataTablePaginationOptions>, sortScopeIsPageOnly = false) {
  const onPageChange = vi.fn();
  const view = render(
    <StandardDataTablePagination
      pagination={{ currentPage: 1, totalPages: 1, onPageChange, ...pagination }}
      compact={false}
      sortScopeIsPageOnly={sortScopeIsPageOnly}
    />,
  );
  return { ...view, onPageChange: pagination.onPageChange ?? onPageChange };
}

/** 번호 단추의 이름(이전·다음 제외)과 생략부호 수. */
function pageButtons() {
  const list = within(screen.getByRole('navigation', { name: '페이지 탐색' })).getByRole('list');
  const names = within(list).getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? '')
    .filter((name) => /^\d+ 페이지$/.test(name));
  const ellipses = [...list.querySelectorAll('li[aria-hidden="true"]')].filter((item) => item.textContent === '…').length;
  return { names, ellipses };
}

describe('StandardDataTablePagination', () => {
  it('번호 창은 현재 쪽을 가운데 둔 최대 5개이고, 창 밖의 처음·끝 쪽은 생략부호와 함께 따로 둔다', () => {
    renderPager({ currentPage: 10, totalPages: 20 });
    expect(pageButtons()).toEqual({
      names: ['1 페이지', '8 페이지', '9 페이지', '10 페이지', '11 페이지', '12 페이지', '20 페이지'],
      ellipses: 2,
    });
    expect(screen.getByRole('button', { name: '10 페이지' })).toHaveAttribute('aria-current', 'page');
  });

  it('좁은 폭에서는 번호 줄이 단추 크기를 줄이지 않고 줄을 바꿔 감싼 폭을 넘지 않는다', () => {
    renderPager({ currentPage: 10, totalPages: 20 });
    const nav = screen.getByRole('navigation', { name: '페이지 탐색' });
    expect(nav).toHaveClass('max-w-full');
    expect(within(nav).getByRole('list')).toHaveClass('flex-wrap', 'justify-center');
  });

  it('현재 쪽은 다크에서도 outline 변형의 채움·테두리 대신 주색 테두리를 쓰고 글자를 면에 바로 놓는다', () => {
    renderPager({ currentPage: 2, totalPages: 3 });
    const current = screen.getByRole('button', { name: '2 페이지' });
    // outline 변형의 dark:bg-input-fill/30 위에서는 주색 글자 대비가 모자란다 — 병합에서 덮여야 한다.
    expect(current).toHaveClass('text-primary', 'border-primary', 'dark:border-primary', 'dark:bg-transparent');
    expect(current).not.toHaveClass('dark:bg-input-fill/30');
    expect(current).not.toHaveClass('dark:border-input-fill');
  });

  it('창이 처음·끝에 닿으면 5개를 채우고, 창에 붙은 쪽에는 생략부호를 두지 않는다', () => {
    const { unmount } = renderPager({ currentPage: 1, totalPages: 20 });
    expect(pageButtons()).toEqual({
      names: ['1 페이지', '2 페이지', '3 페이지', '4 페이지', '5 페이지', '20 페이지'],
      ellipses: 1,
    });
    unmount();

    renderPager({ currentPage: 19, totalPages: 20 });
    expect(pageButtons()).toEqual({
      names: ['1 페이지', '16 페이지', '17 페이지', '18 페이지', '19 페이지', '20 페이지'],
      ellipses: 1,
    });
  });

  it('창 바로 옆의 처음·끝 쪽은 생략부호 없이 잇는다', () => {
    renderPager({ currentPage: 4, totalPages: 7 });
    expect(pageButtons()).toEqual({
      names: ['1 페이지', '2 페이지', '3 페이지', '4 페이지', '5 페이지', '6 페이지', '7 페이지'],
      ellipses: 0,
    });
  });

  it('첫·끝 쪽의 이전·다음 단추는 포커스를 잃지 않게 aria-disabled 로 막고 누르면 아무것도 하지 않는다', async () => {
    const user = userEvent.setup();
    const onPageChange = vi.fn();
    const { unmount } = renderPager({ currentPage: 1, totalPages: 3, onPageChange });
    const previous = screen.getByRole('button', { name: '이전 페이지' });
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(previous).not.toBeDisabled();
    await user.click(previous);
    expect(screen.getByRole('button', { name: '다음 페이지' })).not.toHaveAttribute('aria-disabled');
    unmount();

    renderPager({ currentPage: 3, totalPages: 3, onPageChange });
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(screen.getByRole('button', { name: '다음 페이지' })).toHaveAttribute('aria-disabled', 'true');
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it('요약은 총 건수·지금 보이는 구간·현재/전체 쪽을 말하고, 쪽 안 정렬이면 그 범위를 먼저 말한다', () => {
    renderPager({ currentPage: 3, totalPages: 3, totalCount: 45, pageSize: 20 }, true);
    const summary = screen.getByText((_, element) => element?.tagName === 'P' && element.getAttribute('aria-live') === 'polite');
    expect(summary.textContent?.replace(/\s+/g, ' ')).toBe('정렬은 현재 페이지 안에서만 적용됩니다·총 45건·41–45번째·3 / 3 페이지');
  });

  it('쪽이 하나뿐이고 총 건수·크기 선택이 없으면 그리지 않고, 총 건수만 있으면 요약만 그린다', () => {
    const { container, unmount } = renderPager({ currentPage: 1, totalPages: 1 });
    expect(container).toBeEmptyDOMElement();
    unmount();

    renderPager({ currentPage: 1, totalPages: 1, totalCount: 3 });
    expect(screen.queryByRole('navigation', { name: '페이지 탐색' })).not.toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.tagName === 'P' && element.textContent?.includes('총 3건') === true))
      .toBeInTheDocument();
  });

  it('갱신 중 문장은 요약 줄(aria-live) 안에 두되 흐름 밖에 놓아 요약 줄·크기 선택을 밀지 않고, 없을 때는 DOM 이 그대로다', () => {
    const pagination = { currentPage: 2, totalPages: 3, pageSize: 10, onPageChange: vi.fn(), onPageSizeChange: vi.fn() };
    const summaryLine = () => screen.getByText((_, element) => element?.tagName === 'P' && element.getAttribute('aria-live') === 'polite');
    const pagerRoot = () => screen.getByRole('navigation', { name: '페이지 탐색' }).parentElement!;
    const view = render(<StandardDataTablePagination pagination={pagination} compact={false} sortScopeIsPageOnly={false} />);
    const idleSummary = summaryLine().innerHTML;
    expect(pagerRoot()).not.toHaveClass('relative');

    view.rerender(
      <StandardDataTablePagination pagination={pagination} compact={false} sortScopeIsPageOnly={false} busySubject="부서 목록" />,
    );
    const status = screen.getByText((_, element) => element?.textContent === '부서 목록 불러오는 중…');
    expect(summaryLine()).toContainElement(status);
    // 흐름 밖(absolute)이라 켜고 꺼도 요약 줄의 폭·높이·줄 수가 바뀌지 않는다. 기준 상자는 페이저 루트다.
    expect(status).toHaveClass('absolute');
    expect(status.className).not.toMatch(/animate-/);
    expect(pagerRoot()).toHaveClass('relative', 'pt-8');
    // 폭이 모자라면 표 이름만 줄어들며 말줄임하고(min-w-0 truncate), 상태어는 줄어들지 않아(shrink-0) 늘 다 보인다.
    expect(status).toHaveClass('flex');
    expect(within(status).getByText('부서 목록')).toHaveClass('min-w-0', 'truncate');
    const word = within(status).getByText('불러오는 중…');
    expect(word).toHaveClass('shrink-0');
    expect(word).not.toHaveClass('truncate');

    view.rerender(<StandardDataTablePagination pagination={pagination} compact={false} sortScopeIsPageOnly={false} />);
    expect(summaryLine().innerHTML).toBe(idleSummary);
    expect(pagerRoot()).not.toHaveClass('relative');
  });

  it('갱신 중 문장의 두 조각은 한 낭독 단위다 — 갱신 중에 표 이름만 바뀌어도 이름과 상태어가 한 문장으로 읽히고, 이름이 비어도 상태어는 남는다', () => {
    const pagination = { currentPage: 2, totalPages: 3, pageSize: 10, onPageChange: vi.fn(), onPageSizeChange: vi.fn() };
    const sentence = (text: string) => screen.getByText((_, element) => element?.textContent === text);
    const summaryLine = () => screen.getByText((_, element) => element?.tagName === 'P' && element.getAttribute('aria-live') === 'polite');
    const view = render(
      <StandardDataTablePagination pagination={pagination} compact={false} sortScopeIsPageOnly={false} busySubject="시스템 로그 목록" />,
    );
    const first = sentence('시스템 로그 목록 불러오는 중…');
    expect(first).toHaveAttribute('aria-atomic', 'true');
    expect(summaryLine()).toContainElement(first);

    // 이름만 바뀐다 — 낭독 단위는 바뀐 글자에서 가장 가까운 aria-atomic 선언이 정한다(값이 false 여도 거기서 멈춘다).
    //   그 선언이 문장 전체를 감싼 상자이고 값이 true 여야 보조기술이 상태어까지 함께 읽는다.
    view.rerender(
      <StandardDataTablePagination pagination={pagination} compact={false} sortScopeIsPageOnly={false} busySubject="웹 로그 목록" />,
    );
    const unit = within(summaryLine()).getByText('웹 로그 목록').closest('[aria-atomic]');
    expect(unit).toHaveAttribute('aria-atomic', 'true');
    expect(unit?.textContent).toBe('웹 로그 목록 불러오는 중…');
    // 요약 줄 자체는 원자 단위가 아니다 — 쪽 번호가 바뀔 때 갱신 문장까지 다시 읽지 않는다.
    expect(summaryLine()).not.toHaveAttribute('aria-atomic');

    view.rerender(
      <StandardDataTablePagination pagination={pagination} compact={false} sortScopeIsPageOnly={false} busySubject="" />,
    );
    const wordUnit = within(summaryLine()).getByText('불러오는 중…').closest('[aria-atomic]');
    expect(wordUnit).toHaveAttribute('aria-atomic', 'true');
    expect(wordUnit?.textContent).toBe(' 불러오는 중…');
    expect(screen.getByRole('navigation', { name: '페이지 탐색' }).parentElement).toHaveClass('relative');
  });

  it('페이지당 건수 선택은 onPageSizeChange 를 줄 때만 그리고, 쪽이 하나뿐이고 총 건수가 없어도 그 선택만으로 페이저를 그린다', () => {
    const { unmount } = renderPager({ currentPage: 1, totalPages: 2 });
    expect(screen.queryByRole('combobox', { name: '페이지당 항목 수' })).not.toBeInTheDocument();
    unmount();

    renderPager({ currentPage: 1, totalPages: 1, pageSize: 20, onPageSizeChange: vi.fn() });
    expect(screen.getByRole('combobox', { name: '페이지당 항목 수' })).toHaveTextContent('20개씩');
    expect(screen.queryByRole('navigation', { name: '페이지 탐색' })).not.toBeInTheDocument();
  });

  it('현재 쪽이 전체 쪽을 넘으면 탐색 nav 를 유지하고 이전·1 페이지 클릭으로 마지막 유효 쪽에 복귀하며 역전 구간을 숨긴다', async () => {
    const user = userEvent.setup();
    const onPageChange = vi.fn();
    const { unmount } = renderPager({ currentPage: 2, totalPages: 1, totalCount: 5, pageSize: 10, onPageChange });
    expect(screen.getByRole('navigation', { name: '페이지 탐색' })).toBeInTheDocument();
    expect(screen.queryByText(/번째/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '이전 페이지' }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);
    await user.click(screen.getByRole('button', { name: '1 페이지' }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);
    unmount();

    onPageChange.mockClear();
    renderPager({ currentPage: 3, totalPages: 0, onPageChange });
    expect(screen.getByRole('navigation', { name: '페이지 탐색' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '이전 페이지' }));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });
});
