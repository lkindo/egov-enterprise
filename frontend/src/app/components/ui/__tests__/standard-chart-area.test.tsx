import type React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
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

    expect(screen.getByRole('img', { name: '일자별 추이 영역 차트' })).toBeInTheDocument();
    expect(container.querySelectorAll('svg circle')).toHaveLength(1);
  });
});
