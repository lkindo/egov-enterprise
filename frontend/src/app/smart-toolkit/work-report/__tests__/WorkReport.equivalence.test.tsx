import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageInProjection } from '@/test-utils/projection';
import { SITE_IDENTITY } from '@/config/site-identity';

/**
 * 업무 보고 화면 동등성 그물(업무 허브 분해 W0). 업무 허브를 core 셸과 링크 기여로 나누기 전의 화면을 고정한다 — 이후 변경은 이
 * 기대값을 사유와 함께 바꿀 때만 화면을 바꿀 수 있다. W1 에서 바뀐 기대값은 메모 보고 화면에 들어갈 수 없는 사람의 안내 문장 하나다
 * (사유는 그 시험 옆).
 *
 * 고정하는 것: 문서 제목, h1·설명·현재 위치, 탭 줄(이름·순서·id·aria-selected·aria-controls)과 tabpanel 의 aria-labelledby,
 * 탭을 눌렀을 때의 목적지, '보고 등록'·검색 라벨·도구 막대 문구, '메모보고 관리' 링크(목적지 진입 권한 MEMO_RPT_READ 있음·없음).
 * 이 시험은 업무 보고 기능의 디렉터리에 있고 다른 기능의 화면을 import 하지 않는다(정밀 점검의 소스 생존 검사). 다른 기능의 탭과
 * 링크는 그 화면이 투영으로 빠진 생성물에서 기대값에서 뺀다.
 */

const SCHEDULE = '/smart-toolkit/schedule';
const MEMO_REPORTS = '/admin/operation/memo-reports';
const BASE_PERMISSIONS = ['WORK_RPT_READ', 'WORK_RPT_CREATE', 'WORK_RPT_UPDATE', 'WORK_RPT_DELETE'];

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  permissions: [] as string[],
  getReports: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  usePathname: () => '/smart-toolkit/work-report',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('@/lib/date/today-ymd', () => ({ getTodayYmd: () => '20260906' }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'writer', role: 'ROLE_USER', permissions: mocks.permissions, authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/services/business/user/ReportService', () => ({
  reportService: { getReports: mocks.getReports, createReport: vi.fn(), updateReport: vi.fn(), deleteReport: vi.fn() },
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), success: vi.fn(), error: vi.fn(), removeToast: () => {} }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));

import WorkReportPage, { metadata } from '../page';

async function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{await WorkReportPage()}</QueryClientProvider>);
}

/** 보이는 탭(이름·선택). 원본은 셋이고, 생성물에서는 남은 기능의 탭만 있다. */
function expectedTabs() {
  return [
    ['업무 관리', 'false'],
    ['업무 보고', 'true'],
    ...(pageInProjection(SCHEDULE) ? [['일정', 'false']] : []),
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
  mocks.permissions = [...BASE_PERMISSIONS, 'MEMO_RPT_READ'];
  mocks.getReports.mockResolvedValue({
    list: [{ rptpSn: 31, rptTtl: '주간 업무 정리', rptYmd: '20260905', userId: 'writer', userNm: '홍길동' }],
    total: 1,
    totalPage: 1,
  });
});

describe('업무 보고 화면 동등성', () => {
  it('문서 제목과 h1·현재 위치·도구 막대 문구를 고정한다', async () => {
    expect(metadata.title).toBe(`업무 보고 | ${SITE_IDENTITY.frameworkName}`);
    await renderScreen();
    expect(screen.getByRole('heading', { level: 1, name: '업무 보고' })).toBeInTheDocument();
    expect(crumbs()).toEqual(['홈', '나의 업무', '업무 보고']);
    expect(screen.getByText('내가 작성한 보고(관리자는 전체)')).toBeInTheDocument();
    expect(await screen.findByText('주간 업무 정리')).toBeInTheDocument();
  });

  it('탭 줄: 이름·순서·선택, 탭 id 와 aria-controls, tabpanel 의 aria-labelledby', async () => {
    await renderScreen();
    expect(tabs().map(tab => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual(expectedTabs());
    const ids = tabs().map(tab => tab.id);
    expect(ids[0]).toBe('work-hub-tab-job');
    expect(ids[1]).toBe('work-hub-tab-report');
    if (pageInProjection(SCHEDULE)) expect(ids[2]).toBe('work-hub-tab-calendar');
    for (const tab of tabs()) expect(tab).toHaveAttribute('aria-controls', 'work-hub-tabpanel');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'work-hub-tabpanel');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'work-hub-tab-report');
  });

  it('탭을 누르면 그 탭의 화면 경로로 간다', async () => {
    await renderScreen();
    fireEvent.click(screen.getByRole('tab', { name: '업무 관리' }));
    expect(mocks.push).toHaveBeenLastCalledWith('/smart-toolkit/dept-job', { scroll: false });
    if (pageInProjection(SCHEDULE)) {
      fireEvent.click(screen.getByRole('tab', { name: '일정' }));
      expect(mocks.push).toHaveBeenLastCalledWith(SCHEDULE, { scroll: false });
    }
  });

  it('머리 동작과 검색: 보고 등록·보고 제목 검색, 업무함 관리·일정 등록은 없다', async () => {
    await renderScreen();
    expect(screen.getByRole('button', { name: '보고 등록' })).toBeInTheDocument();
    expect(within(screen.getByTestId('work-list-filter')).getByLabelText('보고 제목')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '업무함 관리' })).toBeNull();
    expect(screen.queryByRole('button', { name: '일정 등록' })).toBeNull();
  });

  if (pageInProjection(MEMO_REPORTS)) it('메모 보고 화면에 들어갈 수 있으면 링크와 안내 문장을 보인다', async () => {
    await renderScreen();
    expect(screen.getByRole('link', { name: '메모보고 관리' })).toHaveAttribute('href', MEMO_REPORTS);
    expect(screen.getByText('받는 사람을 정하면 그 사람의 보고함으로 가고, 정하지 않으면 업무 기록으로 남습니다. 한 사람에게 보내 지시를 받을 보고는 메모 보고로도 쓸 수 있습니다. 관리자 권한이면 전체 보고가 조회됩니다.'))
      .toBeInTheDocument();
  });

  /*
   * [W1 — 의도한 변화] 메모 보고를 안내하는 문장은 링크와 함께 숨는다. 종전에는 링크만 숨고 문장은 남아, 들어갈 수 없는 화면을
   * 안내했다. 메모 보고 화면의 진입 권한(MEMO_RPT_READ)은 기본 그룹 셋이 모두 가져 기본 그룹의 화면은 같다(사용자 확인 B2).
   */
  it('메모 보고 화면에 들어갈 수 없으면 링크와 안내 문장을 보이지 않는다', async () => {
    mocks.permissions = BASE_PERMISSIONS;
    await renderScreen();
    expect(screen.queryByRole('link', { name: '메모보고 관리' })).toBeNull();
    expect(screen.getByText('받는 사람을 정하면 그 사람의 보고함으로 가고, 정하지 않으면 업무 기록으로 남습니다. 관리자 권한이면 전체 보고가 조회됩니다.')).toBeInTheDocument();
  });

  /*
   * [2026-11-24] 쓰기 단추는 그 동작의 권한으로 보인다. 등록은 기능 권한, 수정·삭제는 서버가 행마다 싣는 힌트다 —
   * 전체 열람 권한으로 남의 보고를 보는 사람에게 403 을 낼 단추를 그리지 않는다.
   */
  it('등록 기능 권한이 없으면 보고 등록 단추가 없다', async () => {
    mocks.permissions = ['WORK_RPT_READ', 'WORK_RPT_UPDATE', 'WORK_RPT_DELETE'];
    await renderScreen();
    expect(await screen.findByText('주간 업무 정리')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '보고 등록' })).toBeNull();
  });

  it('수정·삭제 단추와 상세의 보고 수정은 서버 힌트가 참인 행에만 있다', async () => {
    mocks.getReports.mockResolvedValue({
      list: [
        { rptpSn: 31, rptTtl: '내 보고', rptYmd: '20260905', userId: 'writer', editable: true, deletable: true },
        { rptpSn: 32, rptTtl: '남의 보고', rptYmd: '20260905', userId: 'other', editable: false, deletable: false },
      ],
      total: 2,
      totalPage: 1,
    });
    await renderScreen();
    expect(await screen.findByRole('button', { name: '내 보고 보고 수정' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '내 보고 보고 삭제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '남의 보고 보고 수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '남의 보고 보고 삭제' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '남의 보고 업무 보고 상세 보기' }));
    const detail = await screen.findByRole('dialog', { name: '남의 보고' });
    expect(within(detail).queryByRole('button', { name: '보고 수정' })).toBeNull();
  });

  it('열어 둔 상세의 보고 수정은 지금 목록의 힌트를 따른다 — 목록을 다시 읽어 힌트가 꺼지면 단추가 사라진다', async () => {
    const own = { rptpSn: 31, rptTtl: '내 보고', rptYmd: '20260905', userId: 'writer' };
    mocks.getReports.mockResolvedValue({ list: [{ ...own, editable: true, deletable: true }], total: 1, totalPage: 1 });
    await renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: '내 보고 업무 보고 상세 보기' }));
    const detail = await screen.findByRole('dialog', { name: '내 보고' });
    expect(within(detail).getByRole('button', { name: '보고 수정' })).toBeInTheDocument();

    // 권한이 회수돼 목록을 다시 읽으면 같은 행의 힌트가 꺼진다(여기서는 조회로 다시 읽힌다).
    mocks.getReports.mockResolvedValue({ list: [{ ...own, editable: false, deletable: false }], total: 1, totalPage: 1 });
    const keyword = within(screen.getByTestId('work-list-filter')).getByLabelText('보고 제목');
    fireEvent.change(keyword, { target: { value: '내 보고' } });
    fireEvent.submit(keyword.closest('form')!);

    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(expect.objectContaining({ searchWrd: '내 보고' })));
    await waitFor(() => expect(within(detail).queryByRole('button', { name: '보고 수정' })).toBeNull());
  });

  it('검색 기준(제목/내용/제목+내용)을 선택해 조회하고, 0건이면 원클릭 복구 막대를 제공한다', async () => {
    await renderScreen();
    await screen.findByText('주간 업무 정리');
    expect(screen.queryByRole('group', { name: '조회 범위' })).toBeNull();

    const filter = screen.getByTestId('work-list-filter');
    fireEvent.change(within(filter).getByRole('combobox', { name: '검색 기준' }), { target: { value: '1' } });
    expect(within(filter).getByRole('status')).toHaveTextContent('아직 적용하지 않은 조건이 있습니다.');

    const keyword = within(filter).getByLabelText('보고 내용');
    fireEvent.change(keyword, { target: { value: '없는 키워드' } });
    mocks.getReports.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    fireEvent.submit(keyword.closest('form')!);

    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchCondition: '1', searchWrd: '없는 키워드', page: 1 }),
    ));
    const recovery = await screen.findByTestId('empty-recovery-bar');
    expect(within(recovery).getByRole('button', { name: '제목+내용으로 찾기' })).toBeInTheDocument();
    expect(within(recovery).queryByRole('button', { name: '보고 내용으로 찾기' })).toBeNull();

    fireEvent.click(within(recovery).getByRole('button', { name: '제목+내용으로 찾기' }));
    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ searchCondition: '2', searchWrd: '없는 키워드', page: 1 }),
    ));
  });

  it('WORK_RPT_READ_ALL 권한자는 전체/내 보고 범위를 즉시 전환할 수 있고 0건에서 전체 보고로 복구한다', async () => {
    mocks.permissions = [...BASE_PERMISSIONS, 'WORK_RPT_READ_ALL'];
    await renderScreen();
    await screen.findByText('주간 업무 정리');

    const scopeGroup = screen.getByRole('group', { name: '조회 범위' });
    mocks.getReports.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    fireEvent.click(within(scopeGroup).getByRole('button', { name: '내 보고' }));

    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: 'mine', page: 1 }),
    ));
    expect(await screen.findByText('내가 작성한 업무 보고가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('내가 작성한 보고')).toBeInTheDocument();

    const recovery = await screen.findByTestId('empty-recovery-bar');
    fireEvent.click(within(recovery).getByRole('button', { name: '전체 보고에서 찾기' }));
    await waitFor(() => expect(mocks.getReports).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: 'all', page: 1 }),
    ));
  });

  // 메모 보고가 없는 구성에서도 같다 — 링크 기여가 기능과 함께 지워진다.
  if (!pageInProjection(MEMO_REPORTS)) it('메모 보고가 없는 구성에서는 링크와 안내 문장이 없다', async () => {
    await renderScreen();
    expect(screen.queryByRole('link', { name: '메모보고 관리' })).toBeNull();
    expect(screen.getByText('받는 사람을 정하면 그 사람의 보고함으로 가고, 정하지 않으면 업무 기록으로 남습니다. 관리자 권한이면 전체 보고가 조회됩니다.')).toBeInTheDocument();
  });
});
