import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const render = (ui: React.ReactElement) => rtlRender(ui, {
  wrapper: ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  ),
});

const harness = vi.hoisted(() => ({
  getFaqs: vi.fn(),
  getFaqDetail: vi.fn(),
  getQnas: vi.fn(),
  getHelpGuides: vi.fn(),
  getOnlineManuals: vi.fn(),
  getManualDocuments: vi.fn(),
  toast: vi.fn(),
  openHelpChat: vi.fn(),
  user: null as { id: string; permissions?: string[] } | null,
}));

vi.mock('@/services/business/user/help/HelpUserService', () => ({
  helpUserService: {
    getFaqs: harness.getFaqs,
    getFaqDetail: harness.getFaqDetail,
    getQnas: harness.getQnas,
    getHelpGuides: harness.getHelpGuides,
    getOnlineManuals: harness.getOnlineManuals,
    getManualDocuments: harness.getManualDocuments,
  },
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => (harness.user ? { user: harness.user } : null),
}));

vi.mock('../chat/help-chat-channel', async (load) => ({
  ...(await load<typeof import('../chat/help-chat-channel')>()),
  openHelpChat: harness.openHelpChat,
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}));

import HelpClient from '../HelpClient';

const FAQ_LIST_ITEM = {
  faqId: 'faq-1',
  qstnTtl: '계정 잠금은 어떻게 해제하나요?',
  inqCnt: 0,
  mdfcnDt: '2026-08-21T00:00:00Z',
};

describe('HelpClient FAQ detail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // [2026-10-26 ADR-0043 UX-04] 화면이 탭·쪽·검색어를 세션에 기억한다 — 시험마다 새 탭에서 시작한다.
    window.sessionStorage.clear();
    harness.user = null;
    harness.getFaqs.mockResolvedValue({ list: [FAQ_LIST_ITEM] });
    harness.getQnas.mockResolvedValue({ list: [] });
    harness.getHelpGuides.mockResolvedValue({ list: [], total: 0 });
    harness.getOnlineManuals.mockResolvedValue({ list: [], total: 0 });
    harness.getManualDocuments.mockResolvedValue([]);
  });

  it('lazy-loads an answer on expand, exposes loading, and renders response text without markup injection', async () => {
    const user = userEvent.setup();
    let resolveDetail!: (value: { faqId: string; qstnTtl: string; ansCn: string }) => void;
    harness.getFaqDetail.mockReturnValueOnce(new Promise((resolve) => {
      resolveDetail = resolve;
    }));
    const { container } = render(<HelpClient />);

    const question = await screen.findByRole('button', { name: /계정 잠금은 어떻게 해제하나요/ });
    expect(screen.queryByText('안전한 상세 답변')).not.toBeInTheDocument();

    await user.click(question);

    expect(harness.getFaqDetail).toHaveBeenCalledTimes(1);
    expect(harness.getFaqDetail).toHaveBeenCalledWith('faq-1');
    expect(screen.getByRole('status')).toHaveTextContent('답변을 불러오는 중입니다.');

    resolveDetail({
      faqId: 'faq-1',
      qstnTtl: FAQ_LIST_ITEM.qstnTtl,
      ansCn: '안전한 상세 답변 <img src=x onerror=alert(1)>',
    });

    expect(await screen.findByText('안전한 상세 답변 <img src=x onerror=alert(1)>')).toBeVisible();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });

  it('shows an inline error, retries only the failed detail, and preserves the search value', async () => {
    const user = userEvent.setup();
    harness.getFaqDetail
      .mockRejectedValueOnce(new Error('synthetic detail failure'))
      .mockResolvedValueOnce({
        faqId: 'faq-1',
        qstnTtl: FAQ_LIST_ITEM.qstnTtl,
        ansCn: '재시도 후 상세 답변',
      });
    render(<HelpClient />);

    const search = screen.getByRole('textbox', { name: '도움말 키워드 검색' });
    expect(search).toHaveAccessibleDescription('제목에서 대소문자 구분 없이 검색합니다.');
    expect(search).toHaveAttribute('placeholder', '제목 검색');
    await user.type(search, '계정');
    await user.click(await screen.findByRole('button', { name: /계정 잠금은 어떻게 해제하나요/ }));

    /*
      화면에 폼(1:1 문의)이 생기면서 useAppForm 이 document.body 에 sr-only 오류 알림
      영역(role="alert")을 하나 더 붙인다. 그래서 role 만으로는 더 이상 유일하지 않다 —
      이 테스트가 확인하려는 것은 FAQ 상세 오류이므로 그 문단으로 범위를 좁힌다.
    */
    const faqError = await screen.findByText('답변을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    expect(faqError).toHaveAttribute('role', 'alert');
    expect(search).toHaveValue('계정');

    await user.click(screen.getByRole('button', { name: '답변 다시 불러오기' }));

    expect(await screen.findByText('재시도 후 상세 답변')).toBeVisible();
    expect(harness.getFaqDetail).toHaveBeenCalledTimes(2);
    expect(search).toHaveValue('계정');
    await waitFor(() => {
      expect(harness.getFaqs).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '계정' });
    });
  });

  it('탭마다 실제 검색 방식에 맞는 대소문자 안내 문구를 바꾸고 로그인 시 모바일 매뉴얼 도우미 버튼을 연다', async () => {
    harness.user = { id: 'USR_1', permissions: [] };
    const user = userEvent.setup();
    render(<HelpClient />);

    const search = screen.getByRole('textbox', { name: '도움말 키워드 검색' });
    expect(search).toHaveAccessibleDescription('제목에서 대소문자 구분 없이 검색합니다.');
    expect(search).toHaveAttribute('placeholder', '제목 검색');

    await user.click(screen.getByRole('tab', { name: /1:1 Q&A 문의/ }));
    expect(search).toHaveAccessibleDescription('제목에서 대소문자 구분 없이 검색합니다.');
    expect(search).toHaveAttribute('placeholder', '제목 검색');

    await user.click(screen.getByRole('tab', { name: /^도움말$/ }));
    expect(search).toHaveAccessibleDescription('제목에서 대소문자를 구분해 검색합니다.');
    expect(search).toHaveAttribute('placeholder', '제목 검색(대소문자 구분)');

    await user.click(screen.getByRole('tab', { name: /온라인 매뉴얼/ }));
    expect(search).toHaveAccessibleDescription('제목에서 대소문자를 구분해 검색합니다.');
    expect(search).toHaveAttribute('placeholder', '제목 검색(대소문자 구분)');

    const launcher = screen.getByRole('button', { name: '매뉴얼 도우미' });
    expect(launcher).toHaveClass('md:hidden');
    expect(launcher).toHaveAttribute('aria-haspopup', 'dialog');
    expect(launcher).not.toHaveAttribute('aria-controls');
    await user.click(launcher);
    expect(harness.openHelpChat).toHaveBeenCalledTimes(1);
    expect(harness.openHelpChat).toHaveBeenCalledWith(launcher);
  });
});
