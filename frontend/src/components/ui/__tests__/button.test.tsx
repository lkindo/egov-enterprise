vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    expect(screen.getByRole('button')).toHaveClass('bg-destructive', 'text-destructive-foreground');
    // 위험 면은 다크에서도 불투명이다 — 반투명 면은 카드와 1.31:1 로 붙어 보인다.
    expect(screen.getByRole('button')).not.toHaveClass('dark:bg-destructive/60');
    expect(screen.getByRole('button')).not.toHaveClass('text-white');

    rerender(<Button variant="outline">아웃라인</Button>);
    // 보조 단추의 호버는 중립 면이다 — 남색 반전이면 옆의 주 동작 단추와 같은 면이 된다.
    expect(screen.getByRole('button')).toHaveClass('border', 'hover:bg-muted', 'hover:text-foreground');
    expect(screen.getByRole('button')).not.toHaveClass('hover:bg-surface-inverse');
    expect(screen.getByRole('button')).not.toHaveClass('hover:text-surface-inverse-foreground');
  });

  it('기본·위험 단추의 호버 면은 불투명 호버 토큰이다', () => {
    // 반투명(/90) 호버는 아래 면과 섞여 흰 글자 대비가 4.5:1 밑으로 떨어지는 조합이 있다(krds 라이트 위험 단추 4.05:1).
    const { rerender } = render(<Button>기본</Button>);
    expect(screen.getByRole('button')).toHaveClass('hover:bg-primary-hover');
    rerender(<Button variant="destructive">위험</Button>);
    expect(screen.getByRole('button')).toHaveClass('hover:bg-destructive-hover');

    // 클래스 이름만으로는 면이 생기지 않는다 — @theme 블록에 색 매핑이 없으면 그 클래스의 CSS 가 만들어지지 않아 호버 면이 조용히 사라진다.
    //   블록 밖(:root 등)에 같은 선언이 있어도 유틸리티는 생기지 않으므로 블록 안의 선언만 센다.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'app', 'globals.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const themeStart = css.indexOf('@theme {');
    expect(themeStart, 'globals.css 의 @theme 블록').toBeGreaterThanOrEqual(0);
    // 블록을 닫는 중괄호는 줄 처음에 온다(안쪽 선언과 중첩 블록은 들여 쓴다).
    const theme = css.slice(themeStart, css.indexOf('\n}', themeStart));
    for (const tone of ['primary', 'destructive']) {
      expect(theme.split(`--color-${tone}-hover: hsl(var(--${tone}-hover));`), `@theme 의 --color-${tone}-hover 매핑`).toHaveLength(2);
    }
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
});
