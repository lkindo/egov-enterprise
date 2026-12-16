import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SmartOnboardingHub } from '../smart-onboarding-hub';
import { requestOnboarding } from '@/lib/navigation/onboarding-bridge';

const navigation = vi.hoisted(() => ({ pathname: '/admin/work-hub' }));

vi.unmock('@/components/ui/dialog');

vi.mock('next/navigation', () => ({
  usePathname: () => navigation.pathname,
}));

/**
 * [2026-10-01] 사용 안내는 저절로 모달로 열리지 않는다 — 종전에는 첫 방문 2초 뒤 모달이 하던 일의 포커스를 가져갔다.
 * 처음 온 사용자에게는 포커스를 가져가지 않는 배너만 보이고, 안내는 배너나 계정 메뉴의 '사용 안내' 로 연다.
 */
async function openFromBanner() {
  fireEvent.click(screen.getByRole('button', { name: '사용 안내 보기' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  return screen.getByRole('dialog', { name: '업무 포털 둘러보기' });
}

describe('SmartOnboardingHub', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    navigation.pathname = '/admin/work-hub';
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  // [2026-11-08] 주소의 시험 플래그로는 숨지 않는다 — 운영 코드의 시험 전용 우회를 걷었다. 숨기는 것은 본 표시뿐이다.
  it('주소에 e2e=true 를 붙여도 배너가 숨지 않고, 본 표시가 있을 때만 숨는다', async () => {
    window.history.replaceState(null, '', '/admin/work-hub?e2e=true');
    try {
      const first = render(<SmartOnboardingHub />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByRole('region', { name: '사용 안내' })).toBeInTheDocument();
      first.unmount();

      localStorage.setItem('egov_smart_tour_v1', 'true');
      render(<SmartOnboardingHub />);
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.queryByRole('region', { name: '사용 안내' })).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('첫 방문에도 모달을 저절로 열지 않고 포커스를 가져가지 않는 배너만 보인다', async () => {
    render(
      <>
        <button type="button">배경 작업</button>
        <SmartOnboardingHub />
      </>,
    );
    const backgroundAction = screen.getByRole('button', { name: '배경 작업' });
    backgroundAction.focus();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '사용 안내' })).toBeInTheDocument();
    expect(backgroundAction).toHaveFocus();
  });

  it('배너에서 연 안내는 정직한 이름의 모달이고, 축소 프로필에 없는 고객지원을 안내하지 않는다', async () => {
    render(
      <>
        <button type="button">배경 작업</button>
        <SmartOnboardingHub />
      </>,
    );
    const dialog = await openFromBanner();

    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription();
    // 설명 연결의 id 는 하나도 빠짐없이 글이 있는 요소를 가리켜야 한다 — 접근 가능한 설명은 남은 id 로도 계산돼 위 단언만으로는
    //   끊긴 id 를 놓친다(UI 품질 측정기의 onboarding-description-bound 와 같은 판정).
    const describedBy = dialog.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
    expect(describedBy.length).toBeGreaterThan(0);
    for (const id of describedBy) expect(document.getElementById(id)?.textContent?.trim(), id).toBeTruthy();
    expect(dialog).not.toHaveTextContent(/AI|Intelligence|실시간 시스템 관측|고객지원/);
    // 기능 이름은 '사용 안내' 하나다 — 닫기도 같은 이름으로 부르고 다른 이름을 보이지 않는다.
    expect(within(dialog).getByRole('button', { name: '사용 안내 닫기' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/온보딩|플랫폼|스포트라이트/);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(dialog.className).toContain('overflow-y-auto');
  });

  it('Escape 로 닫으면 완료를 기록하고 원래 포커스로 돌아가며, 배너도 다시 보이지 않는다', async () => {
    render(
      <>
        <button type="button">원래 작업</button>
        <SmartOnboardingHub />
      </>,
    );
    const originalAction = screen.getByRole('button', { name: '원래 작업' });
    originalAction.focus();
    await openFromBanner();

    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage.getItem('egov_smart_tour_v1')).toBe('true');
    expect(originalAction).toHaveFocus();
    expect(screen.queryByRole('region', { name: '사용 안내' })).not.toBeInTheDocument();
  });

  it('남색 창 위 단추의 호버 면은 기본 변형의 면(연회색·primary)이 아니라 창에 맞춘 면만 남는다', async () => {
    render(<SmartOnboardingHub />);
    const dialog = await openFromBanner();
    const hoverSurfaces = (element: HTMLElement) => element.className.split(/\s+/).filter((name) => name.startsWith('hover:bg-'));

    for (const next of [/둘러보기 시작/, /다음 기능/, /다음 기능/, /다음 기능/]) {
      fireEvent.click(within(dialog).getByRole('button', { name: next }));
    }

    // ghost 의 hover:bg-muted 가 남으면 라이트에서 연회색 칸 위 흰 글자(1.05:1)가 된다.
    expect(hoverSurfaces(within(dialog).getByRole('button', { name: /이전/ }))).toEqual(['hover:bg-surface-inverse-foreground/5']);
    // 기본 변형의 primary 호버 면이 남으면 호버 때 초록이 파랑으로 바뀌고 다크에서 글자 대비가 4.5:1 아래다.
    expect(hoverSurfaces(within(dialog).getByRole('button', { name: /시작하기/ }))).toEqual(['hover:bg-success/90']);
  });

  it('남색 창의 다음·시작 단추는 호버·누름 때 크기를 바꾸지 않는다', async () => {
    render(<SmartOnboardingHub />);
    const dialog = await openFromBanner();
    const scaleTokens = (element: HTMLElement) => element.className.split(/\s+/).filter((name) => /(^|:)scale-/.test(name));

    const start = within(dialog).getByRole('button', { name: /둘러보기 시작/ });
    expect(scaleTokens(start)).toEqual([]);
    fireEvent.click(start);
    for (const next of [/다음 기능/, /다음 기능/, /다음 기능/]) {
      fireEvent.click(within(dialog).getByRole('button', { name: next }));
    }
    expect(scaleTokens(within(dialog).getByRole('button', { name: /시작하기/ }))).toEqual([]);
  });

  it('계정 메뉴의 사용 안내 요청으로 이미 본 사용자도 다시 연다', async () => {
    localStorage.setItem('egov_smart_tour_v1', 'true');
    render(<SmartOnboardingHub />);
    expect(screen.queryByRole('region', { name: '사용 안내' })).not.toBeInTheDocument();

    act(() => requestOnboarding());
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(screen.getByRole('dialog', { name: '업무 포털 둘러보기' })).toBeInTheDocument();
  });

  it('인증 화면에서는 배너도 두지 않는다', async () => {
    navigation.pathname = '/login';
    render(<SmartOnboardingHub />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '사용 안내' })).not.toBeInTheDocument();
  });
});
