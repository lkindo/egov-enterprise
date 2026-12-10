import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StandardErrorBoundary } from '../standard-error-boundary';

function ThrowingChild(): never {
  throw new Error('Bearer private-token at https://internal.example/users/42');
}

describe('StandardErrorBoundary', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the safe recovery UI without rendering the underlying error', () => {
    // React reports caught render errors to the test console independently of the boundary source.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <StandardErrorBoundary>
        <ThrowingChild />
      </StandardErrorBoundary>,
    );

    expect(screen.getByRole('heading', { name: '일시적인 오류가 발생했습니다' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /다시 시도/u })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /홈으로 이동/u })).toBeInTheDocument();
    expect(screen.queryByText(/private-token|internal\.example/u)).not.toBeInTheDocument();
  });

  it('셸 전체를 대체하므로 본문 랜드마크·1단계 제목·알림을 직접 제공하고 단추는 제출하지 않는다', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <StandardErrorBoundary>
        <ThrowingChild />
      </StandardErrorBoundary>,
    );

    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('heading', { level: 1, name: '일시적인 오류가 발생했습니다' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('예상치 못한 문제가 발생하여 화면을 표시할 수 없습니다.');
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button).toHaveAttribute('type', 'button');
      // 오류 화면 단추도 공용 Button 이다 — 높이·모양이 다른 화면의 단추와 같다.
      expect(button).toHaveAttribute('data-slot', 'button');
    }
  });
});
