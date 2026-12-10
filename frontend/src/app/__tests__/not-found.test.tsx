import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NotFound from '../not-found';

/** [2026-10-01] 404 의 '이전으로' 는 돌아갈 기록이 있을 때만 둔다 — 새 탭에서는 눌러도 아무 일이 없었다. */
describe('404 화면', () => {
  afterEach(() => vi.restoreAllMocks());

  it('기록이 없으면 이전으로를 두지 않고 홈 이동만 둔다, 영문 장식 문구도 없다', () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    render(<NotFound />);
    expect(screen.queryByRole('button', { name: /이전으로/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /홈으로 이동/ })).toHaveAttribute('href', '/');
    expect(screen.queryByText(/Electronic Government/)).not.toBeInTheDocument();
  });

  it('기록이 있으면 이전으로를 둔다', () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(3);
    render(<NotFound />);
    expect(screen.getByRole('button', { name: /이전으로/ })).toBeInTheDocument();
  });

  it('이전으로·홈 이동은 같은 공용 Button 기본 높이이고 404 표지는 위험 짝 토큰 글자다', () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(3);
    render(<NotFound />);
    const back = screen.getByRole('button', { name: /이전으로/ });
    const home = screen.getByRole('link', { name: /홈으로 이동/ });

    expect(back).toHaveAttribute('data-slot', 'button');
    for (const action of [back, home]) expect(action).toHaveClass('h-[var(--control-h)]');
    expect(home).not.toHaveClass('h-11');
    expect(screen.getByText('404')).toHaveClass('text-destructive-foreground');
    expect(screen.getByText('404')).not.toHaveClass('text-white');
    // 장식 아이콘은 기울이거나 호버로 돌리지 않는다.
    expect(screen.getByTestId('icon-search').closest('div')?.className).not.toMatch(/rotate-/);
  });
});
