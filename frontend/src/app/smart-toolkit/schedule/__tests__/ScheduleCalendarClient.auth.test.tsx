import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ScheduleCalendarClient from '../ScheduleCalendarClient';
import { SCHEDULE_LIST_ROOT } from '../schedule-query-keys';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  version: 'v1',
  loading: false,
  getDeptScheduleMonthList: vi.fn(),
  getDeptSchedule: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/smart-toolkit/schedule',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'user-1', role: 'ROLE_USER', permissions: mocks.permissions, authorizationVersion: mocks.version }, loading: mocks.loading });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/components/business/work-hub/work-hub-tabs', () => ({
  useWorkHubTabStrip: () => ({ strip: null, panel: (children: React.ReactNode) => children }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/components/business/schedule/ScheduleCreateForm', () => ({ ScheduleCreateForm: () => null }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptScheduleMonthList: mocks.getDeptScheduleMonthList,
  getDeptSchedule: mocks.getDeptSchedule,
  createDeptSchedule: vi.fn(),
  updateDeptSchedule: vi.fn(),
  deleteDeptSchedule: vi.fn(),
}));

function renderCalendar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ScheduleCalendarClient initialYmd="20260901" />
    </QueryClientProvider>,
  );
  return client;
}

describe('ScheduleCalendarClient 조회 권한 가드', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.version = 'v1';
    mocks.loading = false;
    mocks.getDeptScheduleMonthList.mockResolvedValue([]);
    mocks.getDeptSchedule.mockReturnValue(new Promise(() => {}));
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

  it('목록을 읽은 뒤 볼 수 없게 된 일정을 열면 상세 창의 제목과 수정 단추도 거둔다', async () => {
    mocks.permissions = ['SCHEDULE_READ', 'SCHEDULE_UPDATE'];
    mocks.getDeptScheduleMonthList.mockResolvedValue([
      { schdlSn: 1, schdlNm: '비밀 일정', schdlCn: '상세 내용', schdlBgngYmd: '20260909', schdlEndYmd: '20260909', editable: true },
    ]);
    let rejectDetail!: (reason: unknown) => void;
    mocks.getDeptSchedule.mockReturnValue(new Promise((_, reject) => { rejectDetail = reject; }));
    renderCalendar();
    fireEvent.click(await screen.findByRole('button', { name: '비밀 일정 일정 상세 보기' }));
    expect(within(await screen.findByRole('dialog', { name: '비밀 일정' })).getByRole('button', { name: '일정 수정' })).toBeVisible();

    rejectDetail(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 403 } }));

    const dialog = within(await screen.findByRole('dialog', { name: '일정 상세 정보' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    expect(dialog.queryByText('비밀 일정')).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: '일정 수정' })).not.toBeInTheDocument();
  });

  it('상세를 읽은 뒤 목록이 더 새로워졌으면 창의 제목과 수정 단추는 목록을 따른다', async () => {
    mocks.permissions = ['SCHEDULE_READ', 'SCHEDULE_UPDATE'];
    const row = { schdlSn: 1, version: 1, schdlNm: '옛 이름', schdlBgngYmd: '20260909', schdlEndYmd: '20260909', editable: true };
    mocks.getDeptScheduleMonthList.mockResolvedValue([row]);
    mocks.getDeptSchedule.mockResolvedValueOnce(row);
    const client = renderCalendar();
    fireEvent.click(await screen.findByRole('button', { name: '옛 이름 일정 상세 보기' }));
    const opened = within(await screen.findByRole('dialog', { name: '옛 이름' }));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    fireEvent.click(opened.getAllByRole('button', { name: '닫기' }).at(-1)!);

    mocks.getDeptScheduleMonthList.mockResolvedValue([{ ...row, version: 2, schdlNm: '새 이름', editable: false }]);
    await act(() => client.invalidateQueries({ queryKey: SCHEDULE_LIST_ROOT }));
    fireEvent.click(await screen.findByRole('button', { name: '새 이름 일정 상세 보기' }));

    const dialog = within(await screen.findByRole('dialog', { name: '새 이름' }));
    expect(dialog.queryByRole('button', { name: '일정 수정' })).not.toBeInTheDocument();
  });

  it('상세 창을 연 뒤 SCHEDULE_READ 가 회수되면 목록과 상세 창을 즉시 닫는다', async () => {
    mocks.permissions = ['SCHEDULE_READ'];
    mocks.getDeptScheduleMonthList.mockResolvedValue([
      { schdlSn: 1, schdlNm: '비밀 일정', schdlCn: '상세 내용', schdlBgngYmd: '20260909', schdlEndYmd: '20260909', editable: true },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <ScheduleCalendarClient initialYmd="20260901" />
      </QueryClientProvider>,
    );

    const detailBtn = await screen.findByRole('button', { name: '비밀 일정 일정 상세 보기' });
    detailBtn.click();
    expect(await screen.findByText('상세 내용')).toBeInTheDocument();

    mocks.permissions = [];
    mocks.version = 'v2';
    view.rerender(
      <QueryClientProvider client={client}>
        <ScheduleCalendarClient initialYmd="20260901" />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('상세 내용')).not.toBeInTheDocument();
    expect(screen.queryByText('비밀 일정')).not.toBeInTheDocument();
  });
});
