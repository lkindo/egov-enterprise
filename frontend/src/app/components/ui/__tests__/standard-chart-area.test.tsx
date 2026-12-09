import type React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/app/components/ui/observability-charts', () => ({
  SafeResponsiveContainer: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="chart">{children}</div>
  ),
}));

import { StandardChartArea } from '../standard-chart-area';

describe('StandardChartArea', () => {
  it('X축 순서를 보존하고 시리즈 경로와 툴팁을 렌더링한다', () => {
    const { container } = render(
      <StandardChartArea
        data={[
          { name: '09-30', 방문수: 12 },
          { name: '10-01', 방문수: 0 },
          { name: '10-02', 방문수: 24 },
        ]}
        dataKeys={['방문수']}
      />,
    );

    const axis = screen.getByRole('list', { name: '차트 X축 순서' });
    expect(within(axis).getAllByRole('listitem').map((el) => el.textContent)).toEqual([
      '09-30',
      '10-01',
      '10-02',
    ]);

    expect(container.querySelectorAll('svg path').length).toBeGreaterThanOrEqual(2);

    const hitTarget = screen.getByLabelText('10-02: 방문수 24');
    fireEvent.mouseEnter(hitTarget);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('10-02');
    expect(status).toHaveTextContent('방문수');
    expect(status).toHaveTextContent('24');
  });

  it('단일 데이터 포인트와 모두 0인 계열도 예외 없이 그린다', () => {
    const { container } = render(
      <StandardChartArea
        data={[{ name: '10-01', 방문수: 0 }]}
        dataKeys={['방문수']}
      />,
    );

    expect(screen.getByRole('group', { name: '일자별 추이 영역 차트' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '10-01: 방문수 0' })).toHaveAttribute('tabindex', '0');
    // 축 눈금 숫자는 낭독 트리에 드러나지 않는다 — 값은 점의 이름과 표가 전한다.
    expect(container.querySelectorAll('svg text:not([aria-hidden="true"])')).toHaveLength(0);
    expect(container.querySelectorAll('svg circle')).toHaveLength(1);
  });

  it('포인터가 차트를 벗어나도 키보드 초점이 있는 점의 표시와 정지점을 유지한다', () => {
    render(
      <StandardChartArea
        data={[
          { name: '09-30', 방문수: 12 },
          { name: '10-01', 방문수: 0 },
          { name: '10-02', 방문수: 24 },
        ]}
        dataKeys={['방문수']}
      />,
    );

    const chart = screen.getByRole('group', { name: '일자별 추이 영역 차트' });
    const hovered = screen.getByRole('img', { name: '10-01: 방문수 0' });
    const focused = screen.getByRole('img', { name: '10-02: 방문수 24' });

    fireEvent.mouseEnter(hovered);
    fireEvent.mouseLeave(chart);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    act(() => {
      focused.focus();
    });
    expect(focused).toHaveFocus();
    fireEvent.mouseEnter(hovered);
    expect(screen.getByRole('status')).toHaveTextContent('10-01');

    fireEvent.mouseLeave(chart);
    expect(screen.getByRole('status')).toHaveTextContent('10-02');
    expect(focused).toHaveAttribute('tabindex', '0');
    expect(hovered).toHaveAttribute('tabindex', '-1');
  });
});
