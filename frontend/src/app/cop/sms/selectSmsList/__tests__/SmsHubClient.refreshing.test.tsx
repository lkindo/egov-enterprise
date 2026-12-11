import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { SmsDto } from '@/services/foundation/operation/SmsAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 문자 발송 내역 — 쪽을 옮기는 동안의 갱신 표시.
 *
 * 새 쪽의 응답이 올 때까지 목록 조회는 직전 쪽 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 쪽 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 */
const mocks = vi.hoisted(() => ({ getSmsList: vi.fn() }));

vi.mock('@/services/foundation/operation/SmsAdminService', () => ({
  smsAdminService: { getSmsList: mocks.getSmsList, sendSms: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/layout/page-header', () => ({ PageHeader: () => null }));
vi.mock('@/components/ui/hub/HubHeader', () => ({ HubHeader: () => null }));
vi.mock('@/components/ui/hub/HubSectionCard', () => ({
  HubSectionCard: ({ children }: React.PropsWithChildren) => <section>{children}</section>,
}));

const { default: SmsHubClient } = await import('../SmsHubClient');

const BUSY_TEXT = '문자 발송 내역 불러오는 중…';
const pageOf = (page: number, sndngTelno: string): PageResponse<SmsDto> => ({
  list: [{ smsTrsmSn: page, sndngTelno, sndngCn: `${page}쪽 문자`, recptnCnt: 1, crtDt: '2026-12-11 10:00' }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function renderHub() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <SmsHubClient initialData={pageOf(1, '02-111-0001')} />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '문자 발송 내역' });

describe('문자 발송 내역 — 쪽을 옮기는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('다음 쪽 응답을 기다리는 동안 직전 쪽 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const user = userEvent.setup();
    const nextPage = deferred<PageResponse<SmsDto>>();
    mocks.getSmsList.mockImplementation(({ page }: { page: number }) => (
      page === 1 ? Promise.resolve(pageOf(1, '02-111-0001')) : nextPage.promise
    ));
    renderHub();
    expect(await screen.findByText('02-111-0001')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    await user.click(screen.getByRole('button', { name: '다음 페이지' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('02-111-0001')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    nextPage.resolve(pageOf(2, '02-222-0002'));
    expect(await screen.findByText('02-222-0002')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
