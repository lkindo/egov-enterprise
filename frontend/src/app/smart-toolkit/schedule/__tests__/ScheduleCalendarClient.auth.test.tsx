import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ScheduleCalendarClient from '../ScheduleCalendarClient';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  loading: false,
  getDeptScheduleMonthList: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/smart-toolkit/schedule',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'ROLE_USER', permissions: mocks.permissions, authorizationVersion: 'v1' }, loading: mocks.loading }),
}));
vi.mock('@/components/business/work-hub/work-hub-tabs', () => ({
  useWorkHubTabStrip: () => ({ strip: null, panel: (children: React.ReactNode) => children }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/components/business/schedule/ScheduleCreateForm', () => ({ ScheduleCreateForm: () => null }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptScheduleMonthList: mocks.getDeptScheduleMonthList,
  createDeptSchedule: vi.fn(),
  updateDeptSchedule: vi.fn(),
  deleteDeptSchedule: vi.fn(),
}));

function renderCalendar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ScheduleCalendarClient initialYmd="20260901" />
    </QueryClientProvider>,
  );
}

describe('ScheduleCalendarClient 조회 권한 가드', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loading = false;
    mocks.getDeptScheduleMonthList.mockResolvedValue([]);
  });

  it('SCHEDULE_READ 가 없으면 월 일정 API 를 호출하지 않고 권한 안내를 보인다', async () => {
    mocks.permissions = [];
    renderCalendar();

    expect(await screen.findByText('일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(mocks.getDeptScheduleMonthList).not.toHaveBeenCalled();
  });

  it('SCHEDULE_READ 가 있으면 월 일정 API 를 호출한다', async () => {
    mocks.permissions = ['SCHEDULE_READ'];
    renderCalendar();

    await waitFor(() => expect(mocks.getDeptScheduleMonthList).toHaveBeenCalledWith({ yearMonth: '202609' }));
  });
});
