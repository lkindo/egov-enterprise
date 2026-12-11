// Radix Select 상호작용에 필요한 PointerEvent 를 JSDOM 에 둔다(standard-data-table-sorting.test.tsx 와 같은 방식).
if (typeof window !== 'undefined' && !window.PointerEvent) {
  class PointerEvent extends MouseEvent {
    constructor(type: string, props: PointerEventInit = {}) {
      super(type, props);
    }
  }
  window.PointerEvent = PointerEvent as unknown as typeof window.PointerEvent;
}

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import type { EventInfo, PageResponse } from '@/services/foundation/operation/eventService';

/**
 * 행사 목록 — 조회 조건을 바꾸는 동안의 갱신 표시.
 *
 * 새 조건의 응답이 올 때까지 목록 조회는 직전 응답을 자리표시로 준다(앱 전역 keepPreviousPageData). 화면이 그 상태를 표에 넘겨야
 * 직전 행 위에서 '불러오는 중'을 알린다. 자리표시는 앱 조회 기본값에서 나오므로 실제 기본값(createAppQueryClient)으로 그린다.
 * 쪽 번호는 주소에 실려 가짜 라우터로는 바뀌지 않는다 — 화면 상태인 페이지당 건수로 조회 키를 바꾼다.
 */
const mocks = vi.hoisted(() => ({ getEvents: vi.fn() }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'operator', permissions: ['EVENT_READ'], authorizationVersion: 'v1' } }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/events',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/services/foundation/operation/eventService', () => ({
  eventService: { getEvents: mocks.getEvents, getEvent: vi.fn(), createEvent: vi.fn(), updateEvent: vi.fn(), deleteEvent: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { default: EventManagementClient } = await import('../EventManagementClient');

const BUSY_TEXT = '행사 목록 불러오는 중…';
const pageOf = (evntSn: number, evntNm: string): PageResponse<EventInfo> => ({
  list: [{ evntSn, evntNm, evntCn: '행사 상세', evntBgngYmd: '20261001', evntEndYmd: '20261002', evntUseCnt: 30 }],
  total: 25,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function renderList() {
  const client = createAppQueryClient();
  // 실패한 조회를 1초 뒤 다시 보내는 기본 재시도는 이 시험이 보는 순서와 무관하다.
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <EventManagementClient />
    </QueryClientProvider>,
  );
}

const listTable = () => screen.getByRole('table', { name: '행사 목록' });

describe('행사 목록 — 조회 조건을 바꾸는 동안의 갱신 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('페이지당 건수를 바꾼 뒤 응답을 기다리는 동안 직전 행 위에서 불러오는 중임을 알리고, 응답이 오면 거둔다', async () => {
    const resized = deferred<PageResponse<EventInfo>>();
    mocks.getEvents.mockImplementation(({ size }: { size: number }) => (
      size === 10 ? Promise.resolve(pageOf(1, '10건 쪽 행사')) : resized.promise
    ));
    renderList();
    expect(await screen.findByText('10건 쪽 행사')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');

    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '20개씩' }));

    await waitFor(() => expect(listTable()).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('10건 쪽 행사')).toBeInTheDocument();
    expect(screen.getByText((_, element) => element?.textContent === BUSY_TEXT)).not.toHaveClass('sr-only');

    resized.resolve(pageOf(2, '20건 쪽 행사'));
    expect(await screen.findByText('20건 쪽 행사')).toBeInTheDocument();
    expect(listTable()).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText((_, element) => element?.textContent === BUSY_TEXT)).not.toBeInTheDocument();
  });
});
