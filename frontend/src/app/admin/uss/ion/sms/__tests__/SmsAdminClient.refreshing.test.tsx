import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { SmsDto } from '@/services/foundation/operation/SmsAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 문자 발송 이력 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 첫 쪽은 서버가 미리 채운 값(initialSmsList)이고, 쪽 번호는 화면 상태라 페이저로 옮긴다. 이 화면의 세 조회 가운데 표의 행을 주는 것은
 * 발송 이력 목록 조회다(전달 설정 조회·수신자 결과 조회는 표와 무관하다).
 */
const mocks = vi.hoisted(() => ({ getSmsList: vi.fn(), getDeliveryStatus: vi.fn() }));

vi.mock('@/services/foundation/operation/SmsAdminService', () => ({
  smsAdminService: {
    getSmsList: mocks.getSmsList,
    getDeliveryStatus: mocks.getDeliveryStatus,
    getSmsRecipients: vi.fn(),
    sendSms: vi.fn(),
  },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/uss/ion/sms',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/contexts/AuthContext', () => {
  const current = () => ({ user: { permissions: ['SMS_READ'], authorizationVersion: 'v1' } });
  return { useAuth: current, useOptionalAuth: current };
});
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { default: SmsAdminClient } = await import('../SmsAdminClient');

const BUSY_TEXT = '문자 발송 이력 불러오는 중…';
const pageOf = (page: number, sndngCn: string): PageResponse<SmsDto> => ({
  list: [{
    smsTrsmSn: page, sndngTelno: '02-0000-0000', sndngCn, recptnCnt: 1, successCnt: 0, failureCnt: 1, pendingCnt: 0,
    frstRgtrId: 'admin', crtDt: '2026-12-01T09:00:00',
  }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderList(initialSmsList: PageResponse<SmsDto>) {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <SmsAdminClient initialSmsList={initialSmsList} />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '문자 발송 이력' });

describe('문자 발송 이력 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
    mocks.getDeliveryStatus.mockResolvedValue({ deliveryConfigured: false, defaultSenderTelno: null });
  });

  it('다음 쪽 응답을 기다리는 동안 서버가 미리 채운 첫 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<SmsDto>>();
    mocks.getSmsList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '첫 쪽 문자')) : nextPage.promise
    ));
    renderList(pageOf(1, '첫 쪽 문자'));
    expect(await screen.findByText('첫 쪽 문자')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('첫 쪽 문자')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '둘째 쪽 문자'));
    expect(await screen.findByText('둘째 쪽 문자')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
