vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { render, screen, fireEvent } from '@testing-library/react';
import { Button } from '../button';
import { describe, it, expect, vi } from 'vitest';

describe('Button', () => {
  it('renders correctly', () => {
    render(<Button>Click me</Button>);
    expect(screen.getByRole('button', { name: /click me/i })).toBeInTheDocument();
  });

  it('handles click events', () => {
    const handleClick = vi.fn();
    render(<Button onClick={handleClick}>Click me</Button>);
    fireEvent.click(screen.getByText('Click me'));
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('renders with different variants', () => {
    const { rerender } = render(<Button variant="destructive">Destructive</Button>);
    expect(screen.getByRole('button')).toHaveClass('bg-destructive');

    rerender(<Button variant="outline">아웃라인</Button>);
    expect(screen.getByRole('button')).toHaveClass('border');
  });

  it('renders as disabled', () => {
    render(<Button disabled>비활성화</Button>);
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('shows loading state', () => {
    render(<Button isLoading>로딩 중</Button>);
    expect(screen.getByRole('button')).toBeDisabled();
    expect(screen.getByTestId('icon-loader2')).toBeInTheDocument();
  });

  it('keeps the loading lock even when disabled={false} is passed explicitly', () => {
    render(<Button isLoading disabled={false}>로딩 중</Button>);
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('모든 변형이 같은 ring 초점 고리를 쓰고, 강제 색상 모드용 윤곽선은 초점일 때만 남긴다', () => {
    const variants = ['default', 'destructive', 'outline', 'secondary', 'ghost', 'link'] as const;
    const { rerender } = render(<Button>단추</Button>);
    for (const variant of variants) {
      rerender(<Button variant={variant}>단추</Button>);
      const tokens = screen.getByRole('button').className.split(/\s+/);
      expect(tokens, variant).toEqual(expect.arrayContaining(['focus-visible:outline-hidden', 'focus-visible:ring-ring']));
      // 접두 없는 outline-none 은 강제 색상 모드에서 고리(box-shadow)가 사라질 때 윤곽선까지 지운다.
      expect(tokens.filter((token) => token.split(':').pop() === 'outline-none'), variant).toEqual([]);
      expect(tokens.filter((token) => token.startsWith('outline-hidden')), variant).toEqual([]);
      // 위험 단추의 옅은 destructive 고리는 흰 면 위 약 1.4:1 이라 보이지 않는다.
      expect(tokens.filter((token) => /ring-destructive/.test(token) && token.includes('focus-visible:')), variant).toEqual([]);
    }
  });

  it('기본·위험 단추의 호버 면은 아래 면이 비치는 반투명이 아니라 전경색을 섞은 불투명 색이다', () => {
    const { rerender } = render(<Button>저장</Button>);
    expect(screen.getByRole('button')).toHaveClass(
      'hover:bg-[color-mix(in_oklab,var(--color-primary)_90%,var(--color-foreground))]',
    );
    expect(screen.getByRole('button')).not.toHaveClass('hover:bg-primary/90');

    rerender(<Button variant="destructive">삭제</Button>);
    expect(screen.getByRole('button')).toHaveClass(
      'hover:bg-[color-mix(in_oklab,var(--color-destructive)_90%,var(--color-foreground))]',
    );
    expect(screen.getByRole('button')).not.toHaveClass('hover:bg-destructive/90');
  });
});
