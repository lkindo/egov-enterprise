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

import { render, screen } from '@testing-library/react';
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
});
