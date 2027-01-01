import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageInProjection } from '@/test-utils/projection';
import { SITE_IDENTITY } from '@/config/site-identity';

/**
 * 일정 화면 동등성 그물(업무 허브 분해 W0). 업무 허브를 core 셸과 링크 기여로 나누기 전의 화면을 고정한다 — 이후 변경은 이 기대값을
 * 사유와 함께 바꿀 때만 화면을 바꿀 수 있다.
 *
 * 고정하는 것: 문서 제목, h1·설명·현재 위치, 탭 줄(이름·순서·id·aria-selected·aria-controls)과 tabpanel 의 aria-labelledby,
 * 탭을 눌렀을 때의 목적지, '일정 등록'·도구 막대의 기준 월, 검색 없음, 이 달 일정 목록. 이 시험은 일정 기능의 디렉터리에 있고
 * 다른 기능의 화면을 import 하지 않는다. 업무 보고 탭은 그 화면이 투영으로 빠진 생성물에서 기대값에서 뺀다.
 */

const WORK_REPORT = '/smart-toolkit/work-report';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  getRange: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  usePathname: () => '/smart-toolkit/schedule',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('next/server', () => ({ connection: async () => {} }));
// 오늘 날짜 문자열만 고정한다 — 달력이 쓰는 나머지 날짜 함수는 실제 구현을 둔다.
vi.mock('@/lib/date/today-ymd', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/date/today-ymd')>()),
  getTodayYmd: () => '20260906',
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({
    user: { id: 'writer', role: 'ROLE_USER', permissions: ['SCHEDULE_READ', 'SCHEDULE_CREATE', 'MEMO_RPT_READ', 'DEPT_BOX_READ'], authorizationVersion: 'v1' },
  });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  deptScheduleService: { getDeptScheduleByRange: mocks.getRange },
  createDeptSchedule: vi.fn(),
  updateDeptSchedule: vi.fn(),
  deleteDeptSchedule: vi.fn(),
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), success: vi.fn(), error: vi.fn(), removeToast: () => {} }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));

import SchedulePage, { metadata } from '../page';

async function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{await SchedulePage()}</QueryClientProvider>);
}

function expectedTabs() {
  return [
    ['업무 관리', 'false'],
    ...(pageInProjection(WORK_REPORT) ? [['업무 보고', 'false']] : []),
    ['일정', 'true'],
  ];
}

/** 아이콘(시험 대역은 이름을 글자로 그린다)을 뺀 글자. */
const textWithoutIcons = (element: Element) => {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll('[data-testid^="icon-"]').forEach(icon => icon.remove());
  return copy.textContent?.trim();
};
const crumbs = () => within(screen.getByRole('navigation', { name: '현재 위치' })).getAllByRole('listitem').map(textWithoutIcons);
const tabs = () => within(screen.getByRole('tablist', { name: '업무 영역 선택' })).getAllByRole('tab');

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  mocks.getRange.mockResolvedValue([
    { schdlSn: 7, schdlNm: '분기 점검 회의', schdlBgngYmd: '20260910', schdlEndYmd: '20260910', editable: true, deletable: true },
  ]);
});

describe('일정 화면 동등성', () => {
  it('문서 제목과 h1·설명·현재 위치·기준 월을 고정한다', async () => {
    expect(metadata.title).toBe(`일정 관리 | ${SITE_IDENTITY.frameworkName}`);
    await renderScreen();
    expect(screen.getByRole('heading', { level: 1, name: '일정' })).toBeInTheDocument();
    expect(screen.getByText('월간 일정을 조회합니다. 날짜를 선택하면 그 날짜의 일정만 표시합니다.')).toBeInTheDocument();
    expect(crumbs()).toEqual(['홈', '나의 업무', '일정']);
    expect(screen.getByText('2026년 9월 기준')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '2026년 9월 전체 일정' })).toBeInTheDocument();
    expect(await screen.findByText('분기 점검 회의')).toBeInTheDocument();
    expect(mocks.getRange).toHaveBeenCalledWith('20260830', '20261010');
  });

  it('탭 줄: 이름·순서·선택, 탭 id 와 aria-controls, tabpanel 의 aria-labelledby', async () => {
    await renderScreen();
    expect(tabs().map(tab => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual(expectedTabs());
    expect(tabs().map(tab => tab.id)).toEqual([
      'work-hub-tab-job',
      ...(pageInProjection(WORK_REPORT) ? ['work-hub-tab-report'] : []),
      'work-hub-tab-calendar',
    ]);
    for (const tab of tabs()) expect(tab).toHaveAttribute('aria-controls', 'work-hub-tabpanel');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'work-hub-tabpanel');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'work-hub-tab-calendar');
  });

  it('탭을 누르면 그 탭의 화면 경로로 간다', async () => {
    await renderScreen();
    fireEvent.click(screen.getByRole('tab', { name: '업무 관리' }));
    expect(mocks.push).toHaveBeenLastCalledWith('/smart-toolkit/dept-job', { scroll: false });
    if (pageInProjection(WORK_REPORT)) {
      fireEvent.click(screen.getByRole('tab', { name: '업무 보고' }));
      expect(mocks.push).toHaveBeenLastCalledWith(WORK_REPORT, { scroll: false });
    }
  });

  it('머리 동작: 일정 등록과 월간 클라이언트 필터가 있고 보고 등록·메모보고 관리·업무함 관리는 없다', async () => {
    await renderScreen();
    expect(screen.getByRole('button', { name: '일정 등록' })).toBeInTheDocument();
    const filter = screen.getByTestId('work-list-filter');
    expect(within(filter).getByRole('group', { name: '일정 구분' })).toBeInTheDocument();
    expect(within(filter).getByRole('button', { name: '참석 요청' })).toBeInTheDocument();
    const input = within(filter).getByRole('textbox', { name: '일정명·장소·작성자·담당자' });
    expect(input).toHaveAttribute('placeholder', '일정명, 장소, 작성자 또는 담당자');
    fireEvent.click(within(filter).getByRole('button', { name: '검색 범위 안내' }));
    expect(await screen.findByRole('dialog', { name: '검색 범위' }))
      .toHaveTextContent('선택한 달의 일정명, 장소, 작성자와 공식 일정 담당자를 함께 검색합니다.');
    expect(screen.queryByRole('button', { name: '보고 등록' })).toBeNull();
    expect(screen.queryByRole('link', { name: '메모보고 관리' })).toBeNull();
    expect(screen.queryByRole('button', { name: '업무함 관리' })).toBeNull();
  });

  it('내가 주관하거나 초대받은 일정은 공유 범위와 무관하게 한 번씩 남고 함께 보기는 타인의 공유만 바꾼다', async () => {
    const base = { schdlBgngYmd: '20260910', schdlEndYmd: '20260910', schdlSeCd: '1' };
    const trip = { ...base, schdlSn: 1, schdlNm: '공유한 출장', schdlPicId: 'writer', reptSchdlSn: 1 };
    mocks.getRange.mockResolvedValue([
      trip, trip,
      { ...trip, schdlSn: 2, schdlNm: '다음 출장', schdlSeCd: '3' },
      { ...base, schdlSn: 3, schdlNm: '팀 공지', schdlPicId: 'other', editable: true },
      { ...base, schdlSn: 4, schdlNm: '회사 공지', schdlSeCd: '3' },
      { ...base, schdlSn: 5, schdlNm: '초대 회의', myAtndRspnsCd: 'WAIT' },
      { ...base, schdlSn: 6, schdlNm: '거절한 초대', myAtndRspnsCd: 'DECLINE' },
      { ...base, schdlSn: 7, schdlNm: '옛 일정', schdlSeCd: null, frstRgtrId: 'writer' },
    ]);
    const view = await renderScreen();
    expect(await screen.findAllByText('공유한 출장')).toHaveLength(1);
    const toggle = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    toggle('내 일정만');
    for (const name of ['공유한 출장', '다음 출장', '초대 회의', '거절한 초대', '옛 일정']) {
      expect(screen.getByText(name)).toBeVisible();
    }
    expect(screen.queryByText('팀 공지')).toBeNull();
    expect(screen.queryByText('회사 공지')).toBeNull();
    expect(screen.getByText('2026년 9월 기준 (전체 7건 중 5건)')).toBeVisible();
    const scope = within(screen.getByRole('group', { name: '일정 구분' }));
    fireEvent.click(scope.getByRole('button', { name: '부서' }));
    expect(screen.getByText('공유한 출장')).toBeVisible();
    expect(screen.queryByText('다음 출장')).toBeNull();
    expect(screen.queryByText('팀 공지')).toBeNull();
    expect(screen.getByText(/다른 사람의 부서 일정도 보려면/)).toBeVisible();
    fireEvent.click(scope.getByRole('button', { name: '전체' }));
    toggle('부서 함께 보기');
    expect(screen.getByText('팀 공지')).toBeVisible();
    expect(screen.queryByText('회사 공지')).toBeNull();
    expect(mocks.getRange).toHaveBeenCalledTimes(1);
    view.unmount();
    await renderScreen();
    expect(await screen.findByText('팀 공지')).toBeVisible();
    expect(screen.queryByText('회사 공지')).toBeNull();
    toggle('전사 함께 보기');
    expect(screen.getByText('회사 공지')).toBeVisible();
    toggle('참석 요청');
    expect(screen.getByText('초대 회의')).toBeVisible();
    expect(screen.queryByText('공유한 출장')).toBeNull();
  });

  it('대신 등록한 공식 일정은 초대받아야 내 일정에 남고 내가 등록에서 찾을 수 있다', async () => {
    const official = { schdlBgngYmd: '20260910', schdlEndYmd: '20260910', schdlSeCd: '1',
      psnSeCd: '2', schdlPicId: 'writer', frstRgtrId: 'writer' };
    mocks.getRange.mockResolvedValue([
      { ...official, schdlSn: 1, schdlNm: '대신 등록' },
      { ...official, schdlSn: 2, schdlNm: '나도 참석', myAtndRspnsCd: 'ACCEPT' },
    ]);
    await renderScreen();
    expect(await screen.findByText('대신 등록')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '내 일정만' }));
    expect(screen.queryByText('대신 등록')).toBeNull();
    expect(screen.getByText('나도 참석')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '내가 등록' }));
    expect(screen.getByText('대신 등록')).toBeVisible();
  });

  it('인수한 공식 일정을 내 참석이나 최초 등록으로 세지 않고 담당자와 이름으로 찾는다', async () => {
    const base = { schdlBgngYmd: '20260910', schdlEndYmd: '20260910', schdlSeCd: '1',
      psnSeCd: '2', frstRgtrId: 'other', authorNm: '전임자' };
    mocks.getRange.mockResolvedValue([
      { ...base, schdlSn: 1, schdlNm: '인수한 교육', schdlPicId: 'writer', managerNm: '후임자' },
      { ...base, schdlSn: 3, schdlNm: '내 출장', psnSeCd: '1', frstRgtrId: 'writer', schdlPicId: 'writer' },
      { ...base, schdlSn: 2, schdlNm: '다른 교육', schdlPicId: 'other', managerNm: '전임자' },
    ]);
    await renderScreen();
    await screen.findByText('인수한 교육');
    fireEvent.click(screen.getByRole('button', { name: '내 일정만' }));
    expect(screen.queryByText('인수한 교육')).toBeNull();
    expect(screen.getByText('내 출장')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '내가 담당' }));
    expect(screen.getByText('인수한 교육')).toBeVisible();
    expect(screen.queryByText('내 출장')).toBeNull();
    expect(screen.queryByText('다른 교육')).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: '일정 구분' })).getByRole('button', { name: '전체' }));
    const input = screen.getByRole('textbox', { name: '일정명·장소·작성자·담당자' });
    fireEvent.change(input, { target: { value: '후임자' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText('인수한 교육')).toBeVisible();
    expect(screen.queryByText('다른 교육')).toBeNull();
  });

  it('월간 클라이언트 구분·검색 필터와 선택 날짜 0건 빈 상태 복구가 동작한다', async () => {
    mocks.getRange.mockResolvedValue([
      { schdlSn: 7, schdlNm: '개인 회의', schdlSeCd: '2', schdlPlcNm: '소회의실', authorNm: '홍길동', schdlBgngYmd: '20260910', schdlEndYmd: '20260910', editable: true, deletable: true },
      { schdlSn: 8, schdlNm: '부서 워크숍', schdlSeCd: '1', schdlPlcNm: '대회의실', authorNm: '김철수', schdlBgngYmd: '20260911', schdlEndYmd: '20260911', editable: false, deletable: false },
    ]);
    await renderScreen();
    expect(await screen.findByText('개인 회의')).toBeInTheDocument();
    expect(screen.getByText('부서 워크숍')).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('group', { name: '일정 구분' })).getByRole('button', { name: '부서' }));
    expect(screen.queryByText('개인 회의')).toBeNull();
    expect(screen.getByText('부서 워크숍')).toBeInTheDocument();
    expect(screen.getByText('2026년 9월 기준 (전체 2건 중 1건)')).toBeInTheDocument();

    // 일정이 없는 날짜(2026-09-15) 선택 시 날짜 인지 빈 상태 + 월 전체 일정 보기 복구
    fireEvent.click(screen.getByRole('button', { name: /^15 ?일 .*2026년 9월/ }));
    expect(screen.getByText('2026년 9월 15일 (화)에 조건에 맞는 일정이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('2026년 9월 기준 (전체 2건 중 0건)')).toBeInTheDocument();
    const recovery = screen.getByTestId('empty-recovery-bar');
    fireEvent.click(within(recovery).getByRole('button', { name: '월 전체 일정 보기' }));
    expect(screen.getByText('부서 워크숍')).toBeInTheDocument();

    // 키워드 필터 0건 복구
    const input = screen.getByRole('textbox', { name: '일정명·장소·작성자·담당자' });
    fireEvent.change(input, { target: { value: '없는 일정' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByText('"없는 일정"에 대한 검색 결과가 없습니다.')).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('empty-recovery-bar')).getByRole('button', { name: '조건 모두 지우기' }));
    expect(screen.getByText('개인 회의')).toBeInTheDocument();
    expect(screen.getByText('부서 워크숍')).toBeInTheDocument();
  });
});
