import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { operationKeys } from '@/queries/operation-keys';

const todayState = vi.hoisted(() => ({ value: '20261231' }));
const getOpenEvents = vi.hoisted(() => vi.fn());

vi.mock('@/lib/hooks/use-korean-today', () => ({
  useKoreanToday: () => todayState.value,
}));
vi.mock('@/services/foundation/operation/eventParticipationService', async () => {
  const actual = await vi.importActual<typeof import('@/services/foundation/operation/eventParticipationService')>(
    '@/services/foundation/operation/eventParticipationService',
  );
  return {
    ...actual,
    eventParticipationService: { getOpenEvents, apply: vi.fn(), cancel: vi.fn() },
  };
});
vi.mock('@/app/components/layout/page-header', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EventParticipationClient from '../EventParticipationClient';

describe('EventParticipationClient 한국 날짜 기준 queryKey 갱신', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    todayState.value = '20261231';
    getOpenEvents.mockResolvedValue({ list: [], total: 0 });
  });

  it('날짜가 바뀌면 이전 날짜 placeholderData 를 버리고 다시 조회한다', async () => {
    const oldEvent = {
      evntSn: 1, evntNm: '어제 행사', evntBgngYmd: '20261231', evntEndYmd: '20261231',
      pscpNope: 5, seatsTaken: 1, aplyDdlnYmd: '20261231', myStatus: null, acceptingApplications: true,
    };
    let resolveNext!: (value: { list: []; total: number }) => void;
    getOpenEvents
      .mockResolvedValueOnce({ list: [oldEvent], total: 1 })
      .mockReturnValueOnce(new Promise((resolve) => { resolveNext = resolve; }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const view = render(<QueryClientProvider client={client}><EventParticipationClient /></QueryClientProvider>);

    await waitFor(() => expect(view.getByRole('listitem', { name: '어제 행사' })).toBeInTheDocument());
    expect(client.getQueryState([...operationKeys.openEvents, 1, '', 'ALL', '20261231'])).toBeDefined();

    todayState.value = '20270101';
    view.rerender(<QueryClientProvider client={client}><EventParticipationClient /></QueryClientProvider>);

    await waitFor(() => expect(getOpenEvents).toHaveBeenCalledTimes(2));
    expect(view.queryByRole('listitem', { name: '어제 행사' })).toBeNull();
    resolveNext({ list: [], total: 0 });
    await waitFor(() => expect(client.getQueryState([...operationKeys.openEvents, 1, '', 'ALL', '20270101'])?.status).toBe('success'));
  });
});
