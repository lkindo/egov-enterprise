import React from 'react';
import { render, screen } from '@testing-library/react';
import type { LucideProps } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { HubHeader } from '../HubHeader';
import { HubSectionCard } from '../HubSectionCard';
import { HubMetricCard } from '../HubMetrics';
import { HubMetricSkeleton } from '../HubSkeleton';
import type { LucideIcon } from 'lucide-react';

// lucide-react 아이콘과 같은 forwardRef 객체다. 런타임 typeof가 `object`이므로
// 종전의 `typeof icon === 'function'` 구현에서는 렌더되지 않았다.
const ForwardIcon = React.forwardRef<SVGSVGElement, LucideProps>(({ size, ...props }, ref) => (
  <svg ref={ref} data-testid="forward-icon" data-size={String(size)} {...props} />
));
ForwardIcon.displayName = 'ForwardIcon';

describe('Hub 공통 컴포넌트', () => {
  it('forwardRef Lucide 컴포넌트를 HubHeader 아이콘으로 렌더링한다', () => {
    render(
      <HubHeader
        title="시스템"
        highlight="허브"
        subtitle="통합 관제"
        icon={ForwardIcon}
        headingLevel={1}
        actions={<button type="button">새로고침</button>}
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: '시스템 허브' })).toBeInTheDocument();
    expect(screen.getByTestId('forward-icon')).toHaveAttribute('data-size', '22');
    expect(screen.getByRole('button', { name: '새로고침' })).toBeInTheDocument();
  });

  it('섹션 헤더는 기본 h2이고 페이지 제목으로 명시한 경우에만 h1을 렌더링한다', () => {
    const { rerender } = render(
      <HubHeader title="하위 관제" icon={ForwardIcon} />,
    );

    expect(screen.getByRole('heading', { level: 2, name: '하위 관제' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();

    rerender(<HubHeader title="독립 관제 화면" icon={ForwardIcon} headingLevel={1} />);
    expect(screen.getByRole('heading', { level: 1, name: '독립 관제 화면' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });

  // 화면 제목은 목록 표준(20px 700)이다. 구획 h2 가 허브 제목 토큰(30px 900)이면 h1 보다 커져 위계가 뒤집힌다.
  it('허브 머리·구획 제목은 목록 표준 크기이고 동작 줄에 틀이 없다', () => {
    const DotIcon = (() => null) as unknown as LucideIcon;
    render(<HubHeader title="관리자" highlight="업무 현황" icon={ForwardIcon} headingLevel={1} actions={<button type="button">새로고침</button>} />);
    const title = screen.getByRole('heading', { level: 1, name: '관리자 업무 현황' });
    expect(title).toHaveClass('text-xl', 'font-bold', 'tracking-tight');
    expect(title.className).not.toMatch(/text-[2-5]xl/);
    const actions = screen.getByRole('button', { name: '새로고침' }).parentElement as HTMLElement;
    expect(actions.className.split(/\s+/).filter((token) => /^(bg-|border|shadow|rounded|p-)/.test(token))).toEqual([]);

    render(<HubSectionCard title="커뮤니티 소개" icon={DotIcon} />);
    const section = screen.getByRole('heading', { level: 2, name: '커뮤니티 소개' });
    expect(section).toHaveClass('text-xl', 'font-bold', 'tracking-tight');
    expect(section.className).not.toMatch(/hub-title|letter-spacing-hub/);
  });

  // 상태를 넘기지 않은 지표 카드에 근거 없는 'NOMINAL' 배지를 붙이지 않는다.
  it('지표 카드는 넘겨받은 상태만 배지로 그린다', () => {
    const DotIcon = (() => null) as unknown as LucideIcon;
    const { rerender } = render(<HubMetricCard title="처리 건수" value={3} icon={DotIcon} />);
    expect(screen.queryByText('NOMINAL')).toBeNull();

    rerender(<HubMetricCard title="처리 건수" value={3} icon={DotIcon} status="정적 예시" />);
    expect(screen.getByText('정적 예시')).toBeInTheDocument();
  });

  // 다크의 --hub-indigo 는 글자용 밝은 값이라 흰 아이콘을 얹으면 보이지 않는다 — 다크에서는 배경색을 얹는다.
  it('indigo 아이콘 칩은 다크에서 흰 아이콘 대신 배경색을 얹는다', () => {
    const DotIcon = (() => null) as unknown as LucideIcon;
    const { container } = render(<HubMetricCard title="처리 건수" value={3} icon={DotIcon} color="indigo" />);
    const chip = container.querySelector('.bg-hub-indigo');

    expect(chip).not.toBeNull();
    const tokens = (chip?.getAttribute('class') ?? '').split(/\s+/);
    expect(tokens).toEqual(expect.arrayContaining(['text-white', 'dark:text-background']));
  });

  // 라이트는 반투명 흰 면·블러를 그대로 두고, 흰색 고정 면이 흰 카드로 튀는 다크에서만 테마의 카드 면·경계 토큰을 얹는다.
  it('지표 골격 카드는 라이트 면을 보존하고 다크에서만 테마 카드 면을 쓴다', () => {
    const { container } = render(<HubMetricSkeleton />);
    const cards = container.querySelectorAll('[data-slot="card"]');

    expect(cards).toHaveLength(4);
    for (const card of cards) {
      const tokens = (card.getAttribute('class') ?? '').split(/\s+/);
      // 라이트 보존 — 무접두 면·경계·블러는 기존 값이고, 무접두 테마 면(bg-card)은 병합에서 밀려나 남지 않는다.
      expect(tokens).toEqual(expect.arrayContaining(['bg-white/60', 'backdrop-blur-xl', 'border-white/5']));
      expect(tokens).not.toContain('bg-card');
      expect(tokens).not.toContain('border-border');
      // 다크 보정 — 흰색 고정 면 대신 카드 면·경계 토큰.
      expect(tokens).toEqual(expect.arrayContaining(['dark:bg-card', 'dark:border-border']));
    }
  });
});
