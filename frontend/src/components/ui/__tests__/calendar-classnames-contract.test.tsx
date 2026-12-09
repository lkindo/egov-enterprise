/**
 * `Calendar` 래퍼의 `classNames` 어휘가 실제로 적용되는지 고정한다.
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 우리 래퍼는 react-day-picker 의 **v9 classNames 키**(`month_caption`·`button_previous`·
 * `month_grid`·`weekday`·`day_button`·`selected`…)에 전면 의존한다. 그런데 이 라이브러리는
 * 메이저마다 그 어휘를 바꿔 왔다(v8→v9 에서 이미 한 번 전면 개명).
 *
 * ⚠ **키가 바뀌어도 아무것도 실패하지 않는다** — 라이브러리는 모르는 키를 조용히 무시하고,
 *   우리 클래스는 어디에도 붙지 않은 채 달력이 무스타일로 렌더된다. 타입 검사도 통과한다
 *   (`ComponentProps<typeof DayPicker>` 의 classNames 는 느슨한 레코드다).
 *
 * 그래서 "키가 선언돼 있다" 가 아니라 **"그 클래스가 DOM 에 실제로 붙는다"** 를 본다.
 * 메이저 승급에서 어휘가 바뀌면 이 계약이 먼저 red 가 된다.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Calendar } from '../calendar';

describe('Calendar classNames 어휘가 실제로 적용된다', () => {
  it('날짜 버튼에 우리 클래스가 붙는다 — e2e 선택자가 여기에 의존한다', () => {
    const { container } = render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} />);

    // `day_button` 키가 살아 있어야 이 클래스가 붙는다. e2e 의 날짜 선택이 이걸 쓴다.
    expect(container.querySelectorAll('.e2e-day-button').length).toBeGreaterThan(0);
  });

  it('이전·다음 달 버튼에 우리 클래스가 붙는다', () => {
    const { container } = render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} />);

    // `button_previous` / `button_next` 키가 바뀌면 절대 배치(absolute left-1/right-1)가 사라진다.
    expect(container.querySelector('.absolute.left-1')).not.toBeNull();
    expect(container.querySelector('.absolute.right-1')).not.toBeNull();
  });

  it('요일 헤더와 주 행에 우리 클래스가 붙는다', () => {
    const { container } = render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} />);

    // `weekday` / `week` 키 — 표 골격의 간격과 정렬을 이 클래스가 만든다.
    expect(container.querySelector('.text-\\[0\\.8rem\\]')).not.toBeNull();
    expect(container.querySelectorAll('.flex.w-full.mt-2').length).toBeGreaterThan(0);
  });

  it('월 제목이 렌더된다 — month_caption/caption_label 경로', () => {
    render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} />);

    // 라이브러리가 주는 기본 캡션 텍스트. 구조가 바뀌면 여기서 먼저 드러난다.
    //   글자 전체를 맞춘다 — 날짜 단추의 숨김 보충 글자("…, 2026년 8월")도 '2026' 을 담는다.
    expect(screen.getByText(/^(August 2026|2026년 8월)$/)).toBeInTheDocument();
  });

  it('[2026-11-14] 날짜 단추의 이름은 보이는 숫자로 시작한다 — WCAG 2.5.3(label-content-name-mismatch)', () => {
    render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} selected={new Date(2026, 7, 14)} />);

    // 이름을 aria-label 이 아니라 내용(보이는 숫자 + 숨김 보충 글자)에서 얻는다. 종전 이름("Friday, August 14th, 2026" 꼴)에는
    //   보이는 "14" 가 낱말로 없어 axe 가 일정 화면에서 날짜마다 붉었다.
    //   jsdom 은 숨김 글자 앞에 공백을 넣지 않는다(브라우저는 "14 일 …") — 둘 다 받는다. 브라우저 값은 route-accessibility E2E 가 본다.
    const selected = screen.getByRole('button', { name: /^14 ?일 금요일, 2026년 8월, 선택됨$/ });
    expect(selected).not.toHaveAttribute('aria-label');
    expect(screen.getByRole('button', { name: /^1 ?일 토요일, 2026년 8월$/ })).toBeInTheDocument();
  });

  it('[2026-11-14] 호출자가 날짜 이름·서식·시간대를 직접 주면 라이브러리 이름을 그대로 둔다', () => {
    const { unmount } = render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} labels={{ labelDayButton: () => '호출자 라벨' }} />);
    expect(screen.getAllByRole('button', { name: '호출자 라벨' }).length).toBeGreaterThan(27);
    unmount();

    render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} formatters={{ formatDay: (date) => `${date.getDate()}일` }} />);
    // 보충 글자를 붙이면 "14일일 금요일" 이 된다 — 라이브러리의 aria-label 을 그대로 쓴다.
    expect(screen.getByText('14일').closest('button')).toHaveAttribute('aria-label');
  });

  it('달 이동 단추의 이름은 한국어이고, 호출자가 준 이름이 있으면 그것을 쓴다', () => {
    const { unmount } = render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} />);
    expect(screen.getByRole('button', { name: '이전 달' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음 달' })).toBeInTheDocument();
    unmount();

    render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} labels={{ labelPrevious: () => '지난달로', labelNext: () => '다음달로' }} />);
    expect(screen.getByRole('button', { name: '지난달로' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다음달로' })).toBeInTheDocument();
  });

  // 한국 자정~09시에는 UTC 날짜가 하루 늦다 — 브라우저 시간대의 오늘을 쓰면 그 시간대에서 어제 칸이 오늘로 표시된다.
  it('오늘 표시와 처음 보이는 달은 브라우저 시간대가 아니라 한국 날짜를 따른다', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-30T16:00:00Z'));
    try {
      render(<Calendar mode="single" />);

      expect(screen.getByText('2026년 10월')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^1 ?일 목요일, 2026년 10월, 오늘$/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('호출부가 넘긴 classNames 가 래퍼 기본값을 덮어쓴다', () => {
    const { container } = render(
      <Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} classNames={{ month: 'overridden-month' }} />,
    );

    // `...classNames` 전개가 살아 있어야 소비자가 조정할 수 있다.
    expect(container.querySelector('.overridden-month')).not.toBeNull();
  });

  it('달 이동 단추와 인접 월 날짜를 투명도로 흐리지 않는다 — 비텍스트 3:1·글자 4.5:1 대비', () => {
    const { container } = render(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} />);
    const tokens = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

    for (const name of ['이전 달', '다음 달']) {
      expect(tokens(screen.getByRole('button', { name }))).not.toContain('opacity-50');
    }
    // 2026년 8월 1일은 토요일이라 첫 주에 7월 26~31일이 인접 월로 보인다. td·button 이 같은 클래스를 받아 투명도가 겹쳤다.
    const outsideCell = container.querySelector('[data-day="2026-07-31"]');
    const outsideButton = outsideCell?.querySelector('button') ?? null;
    for (const el of [outsideCell, outsideButton]) {
      expect(tokens(el)).toContain('text-muted-foreground');
      expect(tokens(el)).not.toContain('opacity-50');
      expect(tokens(el)).not.toContain('aria-selected:opacity-30');
    }
  });

  it('선택한 날의 글자색은 호출부 modifier·인접 월 글자색보다 뒤에 와서 선택 칩 위에서 읽힌다', () => {
    const { container, rerender } = render(
      <Calendar
        mode="single"
        defaultMonth={new Date(2026, 7, 1)}
        selected={new Date(2026, 7, 14)}
        modifiers={{ hasSchedule: [new Date(2026, 7, 14)] }}
        modifiersClassNames={{ hasSchedule: 'font-bold text-primary underline' }}
      />,
    );
    const tokens = (iso: string) =>
      (container.querySelector(`[data-day="${iso}"] button`)?.getAttribute('class') ?? '').split(/\s+/);

    // 선택 칩은 bg-primary 다 — modifier 의 text-primary 가 이기면 글자가 배경과 같은 색이 된다.
    expect(tokens('2026-08-14')).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground', 'underline']));
    expect(tokens('2026-08-14')).not.toContain('text-primary');

    rerender(<Calendar mode="single" defaultMonth={new Date(2026, 7, 1)} selected={new Date(2026, 6, 31)} />);
    expect(tokens('2026-07-31')).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']));
    expect(tokens('2026-07-31')).not.toContain('text-muted-foreground');
  });

  it('PageDown·PageUp 은 대상 달에 같은 날이 없으면 그 달 말일로 간다 — 한 달을 건너뛰지 않는다', async () => {
    const { container, unmount } = render(
      <Calendar mode="single" defaultMonth={new Date(2026, 0, 1)} selected={new Date(2026, 0, 31)} />,
    );
    fireEvent.keyDown(container.querySelector('[data-day="2026-01-31"] button')!, { key: 'PageDown' });

    expect(screen.getByText('2026년 2월')).toBeInTheDocument();
    const feb28 = container.querySelector<HTMLButtonElement>('[data-day="2026-02-28"] button')!;
    expect(feb28.tabIndex).toBe(0);
    await waitFor(() => expect(feb28).toHaveFocus());
    unmount();

    const view = render(
      <Calendar mode="single" defaultMonth={new Date(2026, 2, 1)} selected={new Date(2026, 2, 31)} />,
    );
    fireEvent.keyDown(view.container.querySelector('[data-day="2026-03-31"] button')!, { key: 'PageUp' });

    expect(screen.getByText('2026년 2월')).toBeInTheDocument();
    expect(view.container.querySelector<HTMLButtonElement>('[data-day="2026-02-28"] button')!.tabIndex).toBe(0);
  });
});
