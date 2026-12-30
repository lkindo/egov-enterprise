import { act, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { visibleEntries } from '@/extensions/slots';
import scheduleSections from '@/extensions/schedule/home-sections';
import { HOME_SECTION_PERMISSIONS, expectedVisibleWhen } from '@/__tests__/cross-stack/home-section-permissions';

/**
 * [2026-10-20] 업무 홈의 '오늘 일정' 카드(일정 기여). 일정 디렉터리에 두어 일정과 함께 빠진다 — 업무 홈 레지스트리는 import 하지
 * 않는다(소비자 표).
 *
 * - 노출: 카드가 부르는 월별 일정 API 의 권한(SCHEDULE_READ)이 있는 주체에게만 보인다. 권한 상태를 모르면 보이지 않는다. 그 권한이
 *   서버 바인딩·기본 그룹과 같은지는 cross-stack/home-section-permission-bindings.test.ts 가 본다(같은 기대값).
 * - 내용: 달력과 같은 월별 조회에서 오늘이 기간 안에 드는 일정만 센다(종료일이 없으면 시작일 하루). 기간 조회(/schedules/range)는
 *   부르지 않는다. 조회에 실패하면 0건이 아니라 '조회 실패' 다.
 */
const api = vi.hoisted(() => ({ getDeptScheduleMonthList: vi.fn(), getDeptScheduleByRange: vi.fn() }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptScheduleMonthList: api.getDeptScheduleMonthList,
  deptScheduleService: { getDeptScheduleByRange: api.getDeptScheduleByRange },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user' } }) }));

const { ScheduleTodayCard } = await import('@/app/components/dashboard/ScheduleHome');

type Subject = null | { id: string; permissions: string[]; authorizationVersion?: string };
const SUBJECTS = {
  granted: { id: 'user', permissions: ['DASHBOARD_READ', 'SCHEDULE_READ'], authorizationVersion: 'v1' },
  // 근접 오답: 업무 홈은 보지만 일정 조회 권한이 없다(쓰기 권한만 있다).
  writeOnly: { id: 'user', permissions: ['DASHBOARD_READ', 'SCHEDULE_CREATE'], authorizationVersion: 'v1' },
  signedOut: null,
  noVersion: { id: 'user', permissions: ['SCHEDULE_READ'] },
} satisfies Record<string, Subject>;

describe('업무 홈 오늘 일정 카드의 노출(일정 기여)', () => {
  it.each(Object.keys(SUBJECTS) as (keyof typeof SUBJECTS)[])('노출 행렬 — 주체 %s', (subject) => {
    expect(visibleEntries(SUBJECTS[subject], [scheduleSections]).map(entry => entry.id))
      .toEqual(subject === 'granted' ? ['schedule-today'] : []);
  });

  it('술어는 월별 일정 API 의 권한(서버 바인딩 대조와 같은 기대값)이고, 요약 카드 줄에 놓인다', () => {
    expect(scheduleSections.map(entry => [entry.id, entry.visibleWhen]))
      .toEqual(expectedVisibleWhen(HOME_SECTION_PERMISSIONS.schedule.sections));
    expect(scheduleSections.map(entry => [entry.placement, entry.order])).toEqual([['cards', 24]]);
  });
});

describe('오늘 일정 카드의 내용', () => {
  const renderCard = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ul><ScheduleTodayCard /></ul>
    </QueryClientProvider>,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 20, 9, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  it('한국 연말 자정에는 새 달을 한 번 조회하고 탭 복귀 시 같은 달의 오늘 목록을 갱신한다', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T14:59:59Z'));
    api.getDeptScheduleMonthList.mockResolvedValue([
      { schdlSn: 1, schdlNm: '신년 회의', schdlBgngYmd: '20270101' },
      { schdlSn: 2, schdlNm: '둘째 날 회의', schdlBgngYmd: '20270102' },
    ]);
    renderCard();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(api.getDeptScheduleMonthList).toHaveBeenCalledWith({ yearMonth: '202612' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(api.getDeptScheduleMonthList).toHaveBeenLastCalledWith({ yearMonth: '202701' });
    expect(screen.getByText(/신년 회의/)).toBeVisible();
    vi.setSystemTime(new Date('2027-01-01T15:00:01Z'));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByText(/둘째 날 회의/)).toBeVisible();
    expect(screen.queryByText(/신년 회의/)).toBeNull();
    expect(api.getDeptScheduleMonthList).toHaveBeenCalledTimes(2);
  });

  it('이번 달 월별 조회에서 오늘이 기간 안에 드는 일정만 세고 제목 두 건을 덧붙인다', async () => {
    api.getDeptScheduleMonthList.mockResolvedValue([
      { schdlSn: 1, schdlNm: '주간 회의', schdlBgngYmd: '20261020', schdlEndYmd: '20261020' },
      { schdlSn: 2, schdlNm: '출장', schdlBgngYmd: '20261018', schdlEndYmd: '20261022' },
      { schdlSn: 3, schdlNm: '하루 일정', schdlBgngYmd: '20261020', schdlEndYmd: '' },
      { schdlSn: 4, schdlNm: '지난 일정', schdlBgngYmd: '20261001', schdlEndYmd: '20261002' },
      { schdlSn: 5, schdlNm: '다음 일정', schdlBgngYmd: '20261021', schdlEndYmd: '20261021' },
    ]);
    renderCard();

    const link = await screen.findByRole('link', { name: /^오늘 일정/ });
    await waitFor(() => expect(link).toHaveTextContent('오늘 일정3건'));
    expect(link).toHaveAttribute('href', '/smart-toolkit/schedule');
    expect(api.getDeptScheduleMonthList).toHaveBeenCalledWith({ yearMonth: '202610' });
    expect(api.getDeptScheduleByRange).not.toHaveBeenCalled();
    const items = within(screen.getByRole('list', { name: '오늘 일정 최근 항목' })).getAllByRole('listitem').map(item => item.textContent);
    expect(items).toEqual(['주간 회의', '출장']);
  });

  it('불참한다고 답한 일정은 빼고, 오늘 시작하는 일정에만 시각을 붙인다', async () => {
    api.getDeptScheduleMonthList.mockResolvedValue([
      { schdlSn: 1, schdlNm: '어제부터 하는 점검', schdlBgngYmd: '20261019', schdlEndYmd: '20261020', schdlBgngHm: '2200', schdlEndHm: '0200' },
      { schdlSn: 2, schdlNm: '안 가는 회의', schdlBgngYmd: '20261020', schdlEndYmd: '20261020', schdlBgngHm: '0800', schdlEndHm: '0900', myAtndRspnsCd: 'DECLINE' },
      { schdlSn: 3, schdlNm: '주간 회의', schdlBgngYmd: '20261020', schdlEndYmd: '20261020', schdlBgngHm: '0930', schdlEndHm: '1000', myAtndRspnsCd: 'WAIT' },
    ]);
    renderCard();

    const link = await screen.findByRole('link', { name: /^오늘 일정/ });
    await waitFor(() => expect(link).toHaveTextContent('오늘 일정2건'));
    const items = within(screen.getByRole('list', { name: '오늘 일정 최근 항목' })).getAllByRole('listitem').map(item => item.textContent);
    expect(items).toEqual(['어제부터 하는 점검', '09:30 주간 회의']);
  });

  it('내 일정과 참고용 부서 공유를 구별하고 겹치는 회차를 한 번만 센다', async () => {
    const shared = { schdlSn: 1, schdlNm: '팀 점검', schdlBgngYmd: '20261020', schdlSeCd: '1', schdlPicId: 'other' };
    api.getDeptScheduleMonthList.mockResolvedValue([
      shared, shared, { ...shared, schdlSn: 2, schdlNm: '내 출장', schdlPicId: 'user' },
    ]);
    renderCard();
    await waitFor(() => expect(screen.getByRole('link', { name: /^오늘 일정/ })).toHaveTextContent('오늘 일정2건'));
    expect(screen.getByText('부서 공유 · 팀 점검')).toBeVisible();
    expect(screen.getByText('내 출장')).toBeVisible();
  });

  it('참석하지 않는 공식 일정은 개인이 공유한 일정과 구분해 보여 준다', async () => {
    api.getDeptScheduleMonthList.mockResolvedValue([
      { schdlSn: 1, schdlNm: '팀 점검', schdlBgngYmd: '20261020', schdlSeCd: '1', psnSeCd: '2', schdlPicId: 'user' },
      { schdlSn: 2, schdlNm: '정기 행사', schdlBgngYmd: '20261020', schdlSeCd: '3', psnSeCd: '3' },
    ]);
    renderCard();
    expect(await screen.findByText('부서 공식 일정 · 팀 점검')).toBeVisible();
    expect(screen.getByText('전사 공식 일정 · 정기 행사')).toBeVisible();
  });

  it('오늘 일정이 없으면 0건이고 항목 목록을 두지 않는다', async () => {
    api.getDeptScheduleMonthList.mockResolvedValue([]);
    renderCard();

    const link = await screen.findByRole('link', { name: /^오늘 일정/ });
    await waitFor(() => expect(link).toHaveTextContent('오늘 일정0건'));
    expect(screen.queryByRole('list', { name: '오늘 일정 최근 항목' })).toBeNull();
  });

  it('조회에 실패하면 0건이 아니라 조회 실패라고 말한다', async () => {
    api.getDeptScheduleMonthList.mockRejectedValue(new Error('down'));
    renderCard();

    const link = await screen.findByRole('link', { name: /^오늘 일정/ });
    await waitFor(() => expect(link).toHaveTextContent('오늘 일정조회 실패'));
    expect(screen.queryByText('0건')).toBeNull();
  });
});
