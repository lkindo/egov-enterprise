import type React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
// 기본은 자식을 곧바로 그리는 흉내다. realContainer.on 이면 실제 컨테이너(자기 크기를 잰 뒤에야 자식을 그린다)를 쓴다.
const realContainer = vi.hoisted(() => ({ on: false }));
vi.mock('@/app/components/ui/observability-charts', async () => {
  const actual = await vi.importActual<typeof import('@/app/components/ui/observability-charts')>('@/app/components/ui/observability-charts');
  return {
    SafeResponsiveContainer: (props: { children?: React.ReactNode }) => (realContainer.on
      ? <actual.SafeResponsiveContainer {...props} />
      : <div data-testid="chart">{props.children}</div>),
  };
});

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

describe('StandardChartArea — 칸 폭', () => {
  // 공용 setup 의 관찰기 흉내는 콜백을 부르지 않는다 — 이 묶음에서만 폭을 알리는 관찰기로 바꾼다.
  const originalResizeObserver = global.ResizeObserver;
  let notifyWidth: Array<(width: number) => void> = [];
  beforeEach(() => {
    notifyWidth = [];
    global.ResizeObserver = class {
      private readonly callback: ResizeObserverCallback;
      private readonly targets = new Set<Element>();
      constructor(callback: ResizeObserverCallback) { this.callback = callback; }
      observe(target: Element) {
        this.targets.add(target);
        // 관찰을 끊은 대상에는 알리지 않는다 — 실제 관찰기와 같아야 "한 번 재고 끊는" 실수가 붉어진다.
        notifyWidth.push((width) => {
          if (!this.targets.has(target)) return;
          this.callback(
            [{ target, contentRect: { width, height: 350 } } as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        });
      }
      unobserve(target: Element) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    } as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    global.ResizeObserver = originalResizeObserver;
    realContainer.on = false;
  });

  const month = Array.from({ length: 31 }, (_, idx) => ({ name: `10-${String(idx + 1).padStart(2, '0')}`, 방문수: idx }));
  const xTickLabels = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg text[text-anchor="middle"]')).map((el) => el.textContent);

  it('재기 전과 기준 폭 이상의 칸은 기준 좌표계(640)와 종전 눈금을 그대로 쓴다', () => {
    const { container } = render(<StandardChartArea data={month} dataKeys={['방문수']} />);
    const chart = screen.getByRole('group', { name: '일자별 추이 영역 차트' });
    const wide = ['10-01', '10-05', '10-09', '10-13', '10-17', '10-21', '10-25', '10-29', '10-31'];

    expect(chart).toHaveAttribute('viewBox', '0 0 640 280');
    expect(xTickLabels(container)).toEqual(wide);
    act(() => { notifyWidth.forEach((notify) => notify(900)); });
    expect(chart).toHaveAttribute('viewBox', '0 0 640 280');
    expect(xTickLabels(container)).toEqual(wide);
  });

  it('기준 폭보다 좁은 칸은 잰 폭을 좌표 폭으로 써 축 글자를 10px 로 두고, 눈금 간격을 벌려 처음과 끝을 남긴다', () => {
    const { container } = render(<StandardChartArea data={month} dataKeys={['방문수']} />);
    act(() => { notifyWidth.forEach((notify) => notify(300)); });

    expect(screen.getByRole('group', { name: '일자별 추이 영역 차트' })).toHaveAttribute('viewBox', '0 0 300 280');
    expect(xTickLabels(container)).toEqual(['10-01', '10-09', '10-17', '10-25', '10-31']);
    for (const text of Array.from(container.querySelectorAll('svg text'))) expect(text).toHaveAttribute('font-size', '10');
    // 눈금을 간추려도 값은 점마다 이름으로 남는다.
    expect(screen.getAllByRole('img')).toHaveLength(31);
  });

  // 창을 좁혔다가 다시 넓히면 같은 차트가 좁은 좌표계에 머무르지 않고 기준 좌표계와 눈금으로 돌아와야 한다.
  it('같은 차트에 좁은 폭 뒤 넓은 폭을 알리면 좌표 폭과 눈금이 기준으로 돌아온다', () => {
    const { container } = render(<StandardChartArea data={month} dataKeys={['방문수']} />);
    const chart = screen.getByRole('group', { name: '일자별 추이 영역 차트' });

    act(() => { notifyWidth.forEach((notify) => notify(300)); });
    expect(chart).toHaveAttribute('viewBox', '0 0 300 280');
    expect(xTickLabels(container)).toEqual(['10-01', '10-09', '10-17', '10-25', '10-31']);

    act(() => { notifyWidth.forEach((notify) => notify(900)); });
    expect(chart).toHaveAttribute('viewBox', '0 0 640 280');
    expect(xTickLabels(container)).toEqual(['10-01', '10-05', '10-09', '10-13', '10-17', '10-21', '10-25', '10-29', '10-31']);
  });

  // 30일치는 기준 폭에서 29일 눈금과 30일 눈금의 간격이 약 19.7 이라 글자가 겹친다 — 마지막 앞 눈금만 빼고 처음과 끝은 남긴다.
  it('30일치는 기준 폭에서 첫날과 30일을 남기고 마지막에 붙은 29일 눈금을 뺀다', () => {
    const thirtyDays = Array.from({ length: 30 }, (_, idx) => ({ name: `11-${String(idx + 1).padStart(2, '0')}`, 방문수: idx }));
    const { container } = render(<StandardChartArea data={thirtyDays} dataKeys={['방문수']} />);

    expect(screen.getByRole('group', { name: '일자별 추이 영역 차트' })).toHaveAttribute('viewBox', '0 0 640 280');
    const labels = xTickLabels(container);
    expect(labels[0]).toBe('11-01');
    expect(labels[labels.length - 1]).toBe('11-30');
    expect(labels).not.toContain('11-29');
    expect(labels).toEqual(['11-01', '11-05', '11-09', '11-13', '11-17', '11-21', '11-25', '11-30']);
  });

  // 실제 컨테이너는 자기 크기를 잰 뒤에야 차트를 그린다 — 차트의 관찰은 그때 생기는 칸에 붙어야 한다(첫 커밋에는 칸이 없다).
  it('컨테이너가 크기를 잰 뒤 늦게 그려져도 칸 폭을 잰다', () => {
    realContainer.on = true;
    render(<StandardChartArea data={month} dataKeys={['방문수']} />);
    expect(screen.queryByRole('group', { name: '일자별 추이 영역 차트' })).toBeNull();

    act(() => { notifyWidth.forEach((notify) => notify(300)); });
    expect(screen.getByRole('group', { name: '일자별 추이 영역 차트' })).toHaveAttribute('viewBox', '0 0 640 280');
    act(() => { notifyWidth.forEach((notify) => notify(300)); });

    expect(screen.getByRole('group', { name: '일자별 추이 영역 차트' })).toHaveAttribute('viewBox', '0 0 300 280');
  });
});
