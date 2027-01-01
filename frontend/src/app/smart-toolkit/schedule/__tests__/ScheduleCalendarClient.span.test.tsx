import React from 'react';
import { fireEvent, render, screen, within, cleanup } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeptSchedule } from '@/types/business/schedule';

const mocks = vi.hoisted(() => ({
  rows: [] as DeptSchedule[],
  query: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: (options: unknown) => {
    mocks.query(options);
    return { data: mocks.rows, isLoading: false, isError: false, error: null, refetch: vi.fn() };
  },
}));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));
vi.mock('@/components/business/work-hub/work-hub-tabs', () => ({
  useWorkHubTabStrip: () => ({ strip: null, panel: (children: React.ReactNode) => children }),
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ data }: { data: DeptSchedule[] }) => (
    <ul aria-label="표시 일정">{data.map(row => <li key={row.schdlSn}>{row.schdlNm}</li>)}</ul>
  ),
}));
vi.mock('@/app/components/ui/standard-modal', () => ({ StandardModal: () => null }));
vi.mock('@/components/business/schedule/ScheduleCreateForm', () => ({ ScheduleCreateForm: () => null }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
// 등록 단추가 현재 사용자의 권한을 본다 — 이 스펙은 달력 표시만 보므로 권한 없는 주체로 둔다.
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { role: 'ROLE_USER', permissions: ['SCHEDULE_READ'] as string[], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  deptScheduleService: { getDeptScheduleByRange: vi.fn() },
  createDeptSchedule: vi.fn(),
  updateDeptSchedule: vi.fn(),
  deleteDeptSchedule: vi.fn(),
}));

// Calendar와 scheduleSpanDates는 실제 구현을 사용해 modifier가 실제 날짜 셀에 도달하는지 본다.
import ScheduleCalendarClient from '../ScheduleCalendarClient';

const markedDaysInMonth = (container: HTMLElement, month: string) =>
  Array.from(container.querySelectorAll<HTMLElement>(`[role="gridcell"][data-day^="${month}-"]`))
    .filter(cell => cell.classList.contains('underline'))
    .map(cell => cell.dataset.day);

const daysInMonth = (month: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
const scheduleFields = { schdlSeCd: '2', schdlDeptId: 'TEST_DEPT', schdlCn: '' };

describe('ScheduleCalendarClient 장기 일정 표시', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.rows = [];
  });

  it.each(['20281231', '20991231'])('2026년에 시작해 %s에 끝나는 일정의 2027년 2월 마커와 선택일 목록이 일치한다', (end) => {
    mocks.rows = [
      { ...scheduleFields, schdlSn: 1, schdlNm: '장기 점검', schdlBgngYmd: '20260101', schdlEndYmd: end },
      { ...scheduleFields, schdlSn: 2, schdlNm: '16일 회의', schdlBgngYmd: '20270216', schdlEndYmd: '20270216' },
    ];
    const { container } = render(<ScheduleCalendarClient initialYmd="20270201" />);

    expect(markedDaysInMonth(container, '2027-02')).toEqual(daysInMonth('2027-02', 28));
    const selectedCell = container.querySelector<HTMLElement>('[role="gridcell"][data-day="2027-02-15"]');
    expect(selectedCell).not.toBeNull();
    fireEvent.click(within(selectedCell!).getByRole('button'));

    expect(screen.getByRole('heading', { level: 2, name: /2027년 2월 15일/ })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: '표시 일정' })).getAllByRole('listitem')
      .map(row => row.textContent)).toEqual(['장기 점검']);
  });

  it('날짜 이름으로 일정이 있는 날을 구분하고 선택한 뒤에도 표시한다', () => {
    mocks.rows = [{ ...scheduleFields, schdlSn: 1, schdlNm: '회의', schdlBgngYmd: '20270204', schdlEndYmd: '20270204' }];
    const { container } = render(<ScheduleCalendarClient initialYmd="20270201" />);
    const day = (date: string) => within(container.querySelector<HTMLElement>(`[data-day="${date}"]`)!).getByRole('button');
    expect(day('2027-02-04')).toHaveAccessibleName(/^4 ?일 목요일, 2027년 2월.*일정 있음/);
    expect(day('2027-02-05')).not.toHaveAccessibleName(/일정 있음/);
    fireEvent.click(day('2027-02-04'));
    expect(day('2027-02-04')).toHaveAccessibleName(/선택됨, 일정 있음/);
  });

  it('같은 일정 배열을 재사용해도 월을 이동하면 새 표시월의 마커를 다시 계산한다', () => {
    mocks.rows = [{ ...scheduleFields, schdlSn: 1, schdlNm: '장기 점검', schdlBgngYmd: '20260101', schdlEndYmd: '20281231' }];
    const { container } = render(<ScheduleCalendarClient initialYmd="20270201" />);
    expect(markedDaysInMonth(container, '2027-02')).toEqual(daysInMonth('2027-02', 28));

    fireEvent.click(screen.getByRole('button', { name: '다음 달' }));

    expect(screen.getByRole('heading', { level: 2, name: '2027년 3월 전체 일정' })).toBeInTheDocument();
    expect(markedDaysInMonth(container, '2027-03')).toEqual(daysInMonth('2027-03', 31));
    expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ queryKey: ['work-schedules', '202703'] }));
  });

  it('실제 42칸 전체와 앞뒤 달 선택일 목록의 일정 표시가 일치한다', () => {
    mocks.rows = [
      { ...scheduleFields, schdlSn: 1, schdlNm: '장기 점검', schdlBgngYmd: '20260101', schdlEndYmd: '20281231' },
      { ...scheduleFields, schdlSn: 2, schdlNm: '전달 경계 점검', schdlBgngYmd: '20270130', schdlEndYmd: '20270201' },
      { ...scheduleFields, schdlSn: 3, schdlNm: '다음 달 경계 점검', schdlBgngYmd: '20270228', schdlEndYmd: '20270303' },
    ];
    const { container } = render(<ScheduleCalendarClient initialYmd="20270201" />);
    const cells = Array.from(container.querySelectorAll<HTMLElement>('[role="gridcell"][data-day]'));

    expect(cells.map(cell => cell.dataset.day))
      .toEqual(['2027-01-31', ...daysInMonth('2027-02', 28), ...daysInMonth('2027-03', 13)]);
    expect(cells.filter(cell => cell.classList.contains('underline'))).toHaveLength(42);
    expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ queryKey: ['work-schedules', '202702'] }));
    cleanup();

    // 앞뒤 달 칸을 고르면 그 달로 넘어가 그 달의 일정을 받는다 — 표시된 마커와 선택일 목록이 같다.
    for (const [day, month, expected] of [
      ['2027-01-31', '202701', ['장기 점검', '전달 경계 점검']],
      ['2027-03-01', '202703', ['장기 점검', '다음 달 경계 점검']],
    ] as const) {
      window.sessionStorage.clear();
      const view = render(<ScheduleCalendarClient initialYmd="20270201" />);
      const cell = view.container.querySelector<HTMLElement>(`[role="gridcell"][data-day="${day}"]`);
      expect(cell).not.toBeNull();
      expect(cell).toHaveClass('underline');
      fireEvent.click(within(cell!).getByRole('button'));
      expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ queryKey: ['work-schedules', month] }));
      expect(within(screen.getByRole('list', { name: '표시 일정' })).getAllByRole('listitem')
        .map(row => row.textContent)).toEqual(expected);
      view.unmount();
    }
  });

  it('다음 달에만 있는 일정은 선택 전에도 표시하고 선택하면 목록에 넣는다', () => {
    mocks.rows = [{ ...scheduleFields, schdlSn: 9, schdlNm: '3월 5일 회의', schdlBgngYmd: '20270305', schdlEndYmd: '20270305' }];
    const { container } = render(<ScheduleCalendarClient initialYmd="20270201" />);

    expect(markedDaysInMonth(container, '2027-03')).toEqual(['2027-03-05']);
    expect(screen.queryByText('3월 5일 회의')).not.toBeInTheDocument();
    fireEvent.click(within(container.querySelector<HTMLElement>('[role="gridcell"][data-day="2027-03-05"]')!).getByRole('button'));
    expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ queryKey: ['work-schedules', '202703'] }));

    expect(within(screen.getByRole('list', { name: '표시 일정' })).getAllByRole('listitem')
      .map(row => row.textContent)).toEqual(['3월 5일 회의']);
  });

  it('윤년 2월 말에서 다음 달로 이어지는 일정도 실제 해당 셀과 선택일 목록에 표시한다', () => {
    mocks.rows = [{ ...scheduleFields, schdlSn: 1, schdlNm: '윤년 점검', schdlBgngYmd: '20280228', schdlEndYmd: '20280301' }];
    const { container } = render(<ScheduleCalendarClient initialYmd="20280201" />);

    expect(markedDaysInMonth(container, '2028-02')).toEqual(['2028-02-28', '2028-02-29']);
    fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
    expect(markedDaysInMonth(container, '2028-03')).toEqual(['2028-03-01']);
    const selectedCell = container.querySelector<HTMLElement>('[role="gridcell"][data-day="2028-03-01"]');
    expect(selectedCell).not.toBeNull();
    fireEvent.click(within(selectedCell!).getByRole('button'));
    expect(within(screen.getByRole('list', { name: '표시 일정' })).getAllByRole('listitem')
      .map(row => row.textContent)).toEqual(['윤년 점검']);
  });

  // 날짜 칸은 줄지 않는 고정 폭이다. sm 미만에서 카드 테두리 2 + 카드 여백 8×2 + 달력 여백 0 + 36×7 = 270px 라
  //   320 폭(가용 272px)에서도 가로로 넘치지 않는다. jsdom 은 배치를 재지 않으므로 그 계산의 입력인 클래스를 고정한다.
  it('좁은 폭에서는 36px 칸과 작은 여백으로 달력을 두고 sm 부터 월간 크기로 키운다', () => {
    const { container } = render(<ScheduleCalendarClient initialYmd="20270201" />);
    const tokens = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);

    const cell = container.querySelector<HTMLElement>('[role="gridcell"][data-day="2027-02-15"]');
    expect(tokens(cell)).toEqual(expect.arrayContaining(['size-9', 'sm:size-12']));
    expect(tokens(cell?.querySelector('button'))).toEqual(expect.arrayContaining(['e2e-day-button', 'size-9', 'sm:size-12']));
    expect(tokens(container.querySelector('th[scope="col"]'))).toEqual(expect.arrayContaining(['w-9', 'sm:w-12']));

    const card = container.querySelector('[role="grid"]')?.closest('.rounded-md.border');
    expect(tokens(card)).toEqual(expect.arrayContaining(['p-2', 'sm:p-[var(--filter-pad)]']));
    // 달력 루트의 기본 p-3 은 sm 부터만 둔다(twMerge 가 호출부 여백으로 바꾼다).
    const calendarRoot = card?.firstElementChild;
    expect(tokens(calendarRoot)).toEqual(expect.arrayContaining(['p-0', 'sm:p-3']));
    expect(tokens(calendarRoot)).not.toContain('p-3');
    // 바깥 격자의 기본 열이 auto 면 카드와 아래 목록이 내용 폭만큼 넓어진다 — 1280px 에서도 목록 표가 전체 폭을 쓰도록 2xl 부터 나란히 둔다.
    expect(tokens(card?.parentElement)).toEqual(expect.arrayContaining(['grid-cols-[minmax(0,1fr)]', '2xl:grid-cols-[auto_minmax(0,1fr)]']));
  });
});
