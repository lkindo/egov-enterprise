import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { operationKeys } from '@/queries/operation-keys';

const todayState = vi.hoisted(() => ({ value: '20261231' }));
const getEvents = vi.hoisted(() => vi.fn());

vi.mock('@/lib/hooks/use-korean-today', () => ({
  useKoreanToday: () => todayState.value,
}));
vi.mock('@/services/foundation/operation/eventService', () => ({
  eventService: { getEvents, getEvent: vi.fn(), createEvent: vi.fn(), updateEvent: vi.fn(), deleteEvent: vi.fn() },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'operator', permissions: ['EVENT_READ'], authorizationVersion: 'v1' } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/events',
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EventManagementClient from '../EventManagementClient';

describe('EventManagementClient 한국 날짜 기준 queryKey 갱신', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    todayState.value = '20261231';
    getEvents.mockResolvedValue({ list: [], total: 0 });
  });

  it('날짜가 바뀌면 새 queryKey 로 목록을 다시 조회한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const view = render(<QueryClientProvider client={client}><EventManagementClient /></QueryClientProvider>);

    await waitFor(() => expect(getEvents).toHaveBeenCalledTimes(1));
    expect(client.getQueryState([...operationKeys.eventsRoot, '', 1, 10, 'ALL', '20261231'])).toBeDefined();

    todayState.value = '20270101';
    view.rerender(<QueryClientProvider client={client}><EventManagementClient /></QueryClientProvider>);

    await waitFor(() => expect(getEvents).toHaveBeenCalledTimes(2));
    expect(client.getQueryState([...operationKeys.eventsRoot, '', 1, 10, 'ALL', '20270101'])).toBeDefined();
  });
});
