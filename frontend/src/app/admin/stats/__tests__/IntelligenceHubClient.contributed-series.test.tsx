import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 기능이 넘기는 series 탭을 셸이 그리는 방식 — 합성 기여 둘(측정 축·미수집 축)로 본다.
 *
 * 미수집 축(uninstrumented)은 쓰는 쪽이 없는 집계다. 빈 결과를 '선택한 기간에 없다' 고 하면 기간을 바꾸면 나온다는 뜻이 되고, 요약에
 * 0 을 찍으면 측정하지 않은 값을 0 건으로 말한다. 지금 그 표시를 쓰는 제품 기여가 없어도 슬롯 계약에는 남아 있으므로, 셸이 그 표시를
 * 읽는 방식을 기능 기여와 무관하게 고정한다. 꺼진 기능 탭의 새로고침과 기능 탭 사이 이동도 탭이 둘 이상이어야 볼 수 있어 여기서 본다.
 * 본문(body) 탭의 반출 잠금은 합성 본문 기여 하나로 본다 — 셸이 그 탭의 조회 상태로 잠근다.
 *
 * 셸 전용 시험이다 — 기능 레지스트리를 합성 기여로 대역한다. 통계 셸은 로그인 주체로 기여의 노출 술어를 판정하므로 그 권한을 가진
 * 주체를 대역한다(대역이 없으면 탭이 조용히 숨는다 — 그래서 탭의 존재를 양성으로 단언한다).
 */
const loaders = vi.hoisted(() => ({ measured: vi.fn(), unmeasured: vi.fn(), body: vi.fn() }));
const core = vi.hoisted(() => ({ getUserStats: vi.fn(), getConnectStats: vi.fn() }));
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), params: new URLSearchParams() }));
// 주체 객체는 렌더마다 같아야 한다 — 셸이 주체로 보이는 탭을 메모한다.
const auth = vi.hoisted(() => ({ user: { permissions: ['STATS_ADMIN_READ'], authorizationVersion: 'test' }, loading: false }));
const exported = vi.hoisted(() => ({ props: undefined as Record<string, unknown> | undefined }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace, refresh: vi.fn() }),
  usePathname: () => '/admin/stats/unmeasured',
  useSearchParams: () => nav.params,
}));
vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contexts/AuthContext')>()),
  useOptionalAuth: () => auth,
}));
vi.mock('@/services/foundation/system/StatsAdminService', () => ({
  statsAdminService: { getUserStats: core.getUserStats, getConnectStats: core.getConnectStats },
}));
vi.mock('@/app/components/ui/data-export-excel', () => ({
  DataExportExcel: (props: Record<string, unknown>) => {
    exported.props = props;
    return <button type="button">엑셀 다운로드</button>;
  },
}));
vi.mock('@/app/components/ui/observability-charts', () => ({
  SafeResponsiveContainer: () => <div data-testid="chart" />,
}));
vi.mock('@/extensions/generated-stats-panels', async () => {
  const { Box } = await import('lucide-react');
  const series = {
    placement: 'hub-tab',
    kind: 'series',
    icon: Box,
    visibleWhen: { permissions: ['STATS_ADMIN_READ'] },
  } as const;
  return {
    statsPanels: [[
      {
        ...series,
        id: 'MEASURED',
        order: 30,
        href: '/admin/stats/measured',
        label: '측정 축',
        title: '측정 축 분석',
        basis: '집계 기준: 합성 측정 축',
        queryKey: ['test-stats-measured'],
        load: loaders.measured,
        uninstrumented: false,
      },
      {
        ...series,
        id: 'UNMEASURED',
        order: 50,
        href: '/admin/stats/unmeasured',
        label: '미수집 축',
        title: '미수집 축 분석',
        basis: '집계 기준: 합성 미수집 축',
        queryKey: ['test-stats-unmeasured'],
        load: loaders.unmeasured,
        uninstrumented: true,
      },
      {
        placement: 'hub-tab',
        kind: 'body',
        icon: Box,
        visibleWhen: { permissions: ['STATS_ADMIN_READ'] },
        id: 'BODY',
        order: 60,
        label: '본문 축',
        title: '본문 축 목록',
        basis: '집계 기준: 합성 본문 축',
        queryKey: ['test-stats-body'],
        load: loaders.body,
        Body: ({ query }: { query: { isError: boolean } }) => <p>{query.isError ? '합성 본문 조회 실패' : '합성 본문'}</p>,
        exportRows: (data: unknown) => (data as Record<string, unknown>[] | undefined) ?? [],
        exportHeaders: [{ label: '번호', key: 'id' }],
      },
    ]],
  };
});

import IntelligenceHubClient from '../IntelligenceHubClient';

const PERIOD_EMPTY = '선택한 기간에 집계된 통계가 없습니다.';
const UNINSTRUMENTED_EMPTY = '이 지표는 아직 수집되지 않습니다. 기간을 바꿔도 결과는 달라지지 않습니다.';

function renderHub(defaultTab: 'MEASURED' | 'UNMEASURED') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><IntelligenceHubClient defaultTab={defaultTab} /></QueryClientProvider>);
}

/** 전역 lucide 모킹이 아이콘 이름을 글자로 그리므로 아이콘을 뺀 글자만 읽는다. */
function visibleLabel(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-testid^="icon-"]').forEach((icon) => icon.remove());
  return clone.textContent?.trim() ?? '';
}

function navButton(label: string): HTMLElement {
  const buttons = within(screen.getByRole('navigation', { name: '통계 분석 뷰' })).getAllByRole('button');
  const match = buttons.find((button) => visibleLabel(button) === label);
  if (!match) throw new Error(`내비게이션 항목이 없습니다: ${label}`);
  return match;
}

/** 요약 칸(제목 문단 + 값 문단) 안의 값. */
function summaryValue(title: string): string {
  const summary = screen.getByTestId('report-summary');
  return (within(summary).getByText(title).nextElementSibling as HTMLElement).textContent ?? '';
}

describe('통계 허브 기능 series 탭 — 측정 축과 미수집 축', () => {
  beforeEach(() => {
    exported.props = undefined;
    nav.params = new URLSearchParams();
    nav.push.mockReset();
    nav.replace.mockReset();
    loaders.measured.mockReset().mockResolvedValue([]);
    loaders.unmeasured.mockReset().mockResolvedValue([]);
    loaders.body.mockReset().mockResolvedValue([]);
    core.getUserStats.mockReset().mockResolvedValue({ inqCnt: [], crtCnt: [], mdfcnCnt: [], delCnt: [] });
    core.getConnectStats.mockReset().mockResolvedValue([]);
  });

  it('미수집 축의 빈 결과는 기간이 아니라 미수집을 말하고, 요약에 0 을 찍지 않으며, 반출 단추를 두지 않는다', async () => {
    renderHub('UNMEASURED');

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('미수집 축 분석');
    expect(navButton('미수집 축')).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText(UNINSTRUMENTED_EMPTY)).toBeInTheDocument();
    expect(screen.queryByText(PERIOD_EMPTY)).not.toBeInTheDocument();
    for (const title of ['기간 합계', '일 평균', '가장 많은 날']) expect(summaryValue(title)).toBe('미수집');
    expect(within(screen.getByTestId('report-summary')).queryByText('0')).not.toBeInTheDocument();
    expect(exported.props).toBeUndefined();
    expect(screen.getByTestId('report-basis')).toHaveTextContent('합성 미수집 축');
    // 그 탭의 조회만, 한 번 부른다 — 다른 기능 탭과 셸 탭(사용자·접속)의 조회는 부르지 않는다.
    expect(loaders.unmeasured).toHaveBeenCalledTimes(1);
    expect(loaders.unmeasured).toHaveBeenCalledWith(undefined);
    expect(loaders.measured).not.toHaveBeenCalled();
    expect(core.getUserStats).not.toHaveBeenCalled();
    expect(core.getConnectStats).not.toHaveBeenCalled();
  });

  it('미수집 축에 기록이 오면 표·반출은 받은 값을 그대로 쓰고, 요약은 값과 무관하게 미수집이다', async () => {
    loaders.unmeasured.mockResolvedValue([{ date: '2026-10-01', value: 99 }]);
    renderHub('UNMEASURED');

    await waitFor(() => expect(exported.props?.data).toEqual([{ date: '2026-10-01', value: 99 }]));
    expect(exported.props).toMatchObject({ scope: 'loaded', filename: 'stats_unmeasured' });
    const table = screen.getByRole('table');
    expect(within(table).getByText('2026-10-01')).toBeInTheDocument();
    expect(within(table).getByText('99')).toBeInTheDocument();
    for (const title of ['기간 합계', '일 평균', '가장 많은 날']) expect(summaryValue(title)).toBe('미수집');
    expect(within(screen.getByTestId('report-summary')).queryByText('99')).not.toBeInTheDocument();
    expect(screen.queryByText(UNINSTRUMENTED_EMPTY)).not.toBeInTheDocument();
  });

  it('미수집 축의 조회가 실패해도 요약은 조회 실패가 아니라 미수집이다 — 측정하지 않는 축이다', async () => {
    loaders.unmeasured.mockRejectedValue(new Error('조회 실패'));
    renderHub('UNMEASURED');

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(summaryValue('기간 합계')).toBe('미수집');
    expect(exported.props).toBeUndefined();
  });

  it('측정 축은 같은 빈 결과에서 기간 문구를 쓰고 요약을 센다', async () => {
    renderHub('MEASURED');

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('측정 축 분석');
    expect(await screen.findByText(PERIOD_EMPTY)).toBeInTheDocument();
    expect(screen.queryByText(UNINSTRUMENTED_EMPTY)).not.toBeInTheDocument();
    expect(summaryValue('기간 합계')).toBe('0');
    expect(exported.props).toMatchObject({ scope: 'loaded', filename: 'stats_measured' });
  });

  it('통계 새로고침은 꺼진 기능 탭의 조회까지 다시 부른다', async () => {
    renderHub('MEASURED');
    await screen.findByText(PERIOD_EMPTY);
    expect(loaders.measured).toHaveBeenCalledTimes(1);
    expect(loaders.unmeasured).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /통계 새로고침$/ }));

    await waitFor(() => expect(loaders.unmeasured).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(loaders.measured).toHaveBeenCalledTimes(2));
  });

  it('현재 항목을 다시 누르면 이동하지 않고, 다른 기능 탭은 그 탭의 라우트로 이동한다', async () => {
    renderHub('UNMEASURED');
    await screen.findByText(UNINSTRUMENTED_EMPTY);

    fireEvent.click(navButton('미수집 축'));
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.replace).not.toHaveBeenCalled();

    fireEvent.click(navButton('측정 축'));
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push).toHaveBeenCalledWith('/admin/stats/measured', { scroll: false });
    expect(nav.replace).not.toHaveBeenCalled();
  });

  // 반출은 지금 조회 결과의 행만 낸다 — 첫 응답 전의 빈 행·다시 읽기에 실패한 뒤 남은 행을 내보내지 않는다.
  it('본문 탭의 반출은 첫 응답 전에 잠기고 응답 뒤 풀리며, 다시 읽기에 실패하면 남은 행이 있어도 잠긴다', async () => {
    let release!: (rows: unknown) => void;
    loaders.body.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    nav.params = new URLSearchParams('tab=BODY');
    renderHub('MEASURED');

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('본문 축 목록');
    await waitFor(() => expect(loaders.body).toHaveBeenCalledTimes(1));
    expect(exported.props).toMatchObject({ disabled: true, data: [] });

    await act(async () => release([{ id: 7 }]));
    await waitFor(() => expect(exported.props).toMatchObject({ disabled: false, data: [{ id: 7 }] }));

    loaders.body.mockRejectedValueOnce(new Error('조회 실패'));
    fireEvent.click(screen.getByRole('button', { name: /통계 새로고침$/ }));

    await waitFor(() => expect(exported.props?.disabled).toBe(true));
    expect(exported.props?.data).toEqual([{ id: 7 }]);
  });

  it.each([
    ['첫 조회가 실패하면 잠긴다', () => loaders.body.mockRejectedValue(new Error('조회 실패')), true],
    ['확인된 0건이면 열려 있다', () => loaders.body.mockResolvedValue([]), false],
  ] as const)('본문 탭의 반출은 %s', async (_label, arrange, disabled) => {
    arrange();
    nav.params = new URLSearchParams('tab=BODY');
    renderHub('MEASURED');

    await waitFor(() => expect(loaders.body).toHaveBeenCalledTimes(1));
    if (disabled) expect(await screen.findByText('합성 본문 조회 실패')).toBeInTheDocument();
    await waitFor(() => expect(exported.props).toMatchObject({ disabled, data: [] }));
  });
});
