import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render as rtlRender, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectNoAxeViolations } from '@/test-utils/axe';

const render = (ui: React.ReactElement) => rtlRender(ui, {
  wrapper: ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  ),
});

const harness = vi.hoisted(() => ({
  getFaqs: vi.fn().mockResolvedValue({
    list: [{ faqId: 'faq-1', qstnTtl: '합성 접근성 질문' }],
  }),
  getFaqDetail: vi.fn().mockResolvedValue({
    faqId: 'faq-1',
    qstnTtl: '합성 접근성 질문',
    ansCn: '합성 접근성 답변',
  }),
  getQnas: vi.fn().mockResolvedValue({ list: [] }),
  toast: vi.fn(),
}));

vi.mock('@/services/business/user/help/HelpUserService', () => ({
  helpUserService: {
    getFaqs: harness.getFaqs,
    getFaqDetail: harness.getFaqDetail,
    getQnas: harness.getQnas,
  },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}));

import HelpClient from '../HelpClient';

describe('HelpClient accessibility semantics', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  /*
    좁은 폭에서 탭 글자가 음절마다 꺾이지 않게 탭은 줄바꿈하지 않고(nowrap·shrink-0), 대신 목록이 줄을 바꾼다(flex-wrap).
    둘은 함께여야 한다 — 탭만 nowrap 이면 네 탭 합이 머리글 행을 밀어 640~880px 에서 가로로 넘친다.
  */
  it('도움말 구분 탭 목록은 줄을 바꾸고 탭 글자는 꺾이지 않는다', () => {
    render(<HelpClient />);

    const tablist = screen.getByRole('tablist', { name: '도움말 구분' });
    expect(tablist).toHaveClass('flex-wrap');
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    for (const tab of tabs) {
      expect(tab).toHaveClass('whitespace-nowrap', 'shrink-0');
    }
  });

  // 화면 이름은 정본 이름 '도움말'이다 — /help 로 가는 셸 링크 이름이 여기서 나온다. 브레드크럼 현재 위치도 같은 이름이다.
  it('화면 제목과 브레드크럼의 현재 위치는 정본 이름 도움말이다', () => {
    render(<HelpClient />);

    expect(screen.getByRole('heading', { level: 1, name: '도움말' })).toBeInTheDocument();
    const breadcrumb = screen.getByRole('navigation', { name: '현재 위치' });
    expect(within(breadcrumb).getByText('도움말')).toHaveAttribute('aria-current', 'page');
  });

  it('도움말에서 개인정보 처리 방침과 저작권 정책을 열 수 있다', () => {
    render(<HelpClient />);

    expect(screen.getByRole('link', { name: '개인정보 처리 방침' })).toHaveAttribute('href', '/help/policies/PRIVACY');
    expect(screen.getByRole('link', { name: '저작권 정책' })).toHaveAttribute('href', '/help/policies/COPYRIGHT');
  });

  it('uses a contrast-safe large-text marker when an FAQ answer is expanded', async () => {
    // Drive the actual 300ms search debounce; wall-clock scheduling under coverage is unrelated to contrast.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let container: HTMLElement;
    try {
      ({ container } = render(<HelpClient />));
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(harness.getFaqs).toHaveBeenCalledWith({ page: 1, size: 10, keyword: '' });
      // React Query v5 notifyManager schedules observer notification on setTimeout(..., 0);
      // flush it before vi.useRealTimers() clears fake timers.
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    } finally {
      vi.useRealTimers();
    }
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /합성 접근성 질문/ }));
    await screen.findByText('합성 접근성 답변');

    expect(screen.getByText('A.')).toHaveClass('text-primary');
    expect(screen.getByText('A.')).not.toHaveClass('text-primary/20');
    expect(screen.getByText('합성 접근성 답변')).toBeVisible();
    // [2026-10-28 D6-2] 펼친 질문 단추·답변 영역(aria-controls·aria-labelledby)을 axe 로도 본다.
    await expectNoAxeViolations(container);
  });
});
