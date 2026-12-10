import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/components/ui/standard-chart-wrapper', () => ({
  StandardChartWrapper: () => <div data-testid="connect-chart" />,
}));
// 셸 전용 — 기능이 넘기는 요약 칸이 없는 구성(core)과 같다. '전체 등록 건수' 칸은 게시판 기여 시험이 본다(허브 분해 H4).
vi.mock('@/extensions/generated-stats-panels', () => ({ statsPanels: [] }));

import AdminStatsClient from '../AdminStatsClient';

/** 셸이 늘 두는 요약 칸 제목. */
const SUMMARY_TITLES = ['누적 사용자', '금일 성공 로그인'];

/** 요약 칸은 제목 문단과 값 문단을 한 상자에 담는다. */
function summaryCard(title: string): HTMLElement {
  return screen.getByText(title).parentElement as HTMLElement;
}

/**
 * 표 하단 합계는 `총 <span>N</span>건` 으로 텍스트가 여러 노드에 나뉜다. getByText 는 요소의 직접
 * 텍스트만 비교해 이 문구를 잡지 못하므로 렌더 결과 전체 텍스트에서 공백을 무시하고 찾는다.
 */
function renderedTotal(container: HTMLElement): RegExpMatchArray | null {
  return (container.textContent ?? '').match(/총\s*(\d[\d,]*)\s*건/);
}

/** 실제 반출 부품의 단추. 전역 lucide 대역이 아이콘 이름을 글자로 그리므로 끝맺음으로 찾는다. */
const exportButton = () => screen.getByRole('button', { name: /엑셀 내보내기$/ });

/**
 * 통계 화면은 조회 실패와 읽을 수 없는 값을 0 으로 쓰지 않는다.
 *
 * 종전에는 서버 컴포넌트가 실패를 잡아 요약을 null 로 넘겼는데, 화면이 `?? 0` 으로 그려
 * "통계 데이터 조회 실패" 경고 바로 옆에 "누적 사용자 0" 이 보였다. 수집 일수와 표의 총 건수도
 * 같은 경로에서 "0일"·"총 0건" 을 말했다.
 */
describe('AdminStatsClient 요약 수치', () => {
  it('조회에 실패하면 요약 칸과 수집 일수에 0 대신 조회 실패를 말하고 총 0건을 그리지 않는다', () => {
    const { container } = render(
      <AdminStatsClient
        initialSummary={null}
        initialConnectData={[]}
        loadError="통계 데이터를 불러오지 못했습니다. 네트워크 상태를 확인한 뒤 새로고침해 주세요."
      />,
    );

    for (const title of SUMMARY_TITLES) {
      expect(within(summaryCard(title)).getByText('조회 실패')).toBeInTheDocument();
      expect(within(summaryCard(title)).queryByText('0')).toBeNull();
    }
    expect(screen.getByText(/집계 일수 조회 실패/)).toBeInTheDocument();
    expect(renderedTotal(container)).toBeNull();
    // 실패를 머리글만 있는 파일로 내보내지 않는다.
    expect(exportButton()).toBeDisabled();
  });

  // 확인된 0건은 실패가 아니다 — 반출을 잠그지 않는다.
  it.each([
    ['기록이 있으면', [{ date: '2026-09-15', value: 5 }]],
    ['확인된 0건이면', []],
  ])('조회에 성공했으면 %s 반출 단추가 열려 있다', (_label, initialConnectData) => {
    render(<AdminStatsClient initialSummary={null} initialConnectData={initialConnectData} />);

    expect(exportButton()).toBeEnabled();
  });

  it('값이 있으면 그 값을, 읽을 수 없는 값은 0 이 아니라 - 로 보인다', () => {
    const { container } = render(
      <AdminStatsClient
        initialSummary={{ totalUsers: 1234, todayConnects: null, totalPosts: 0 }}
        initialConnectData={[{ date: '2026-09-15', value: 5 }]}
      />,
    );

    expect(within(summaryCard('누적 사용자')).getByText('1,234')).toBeInTheDocument();
    expect(within(summaryCard('금일 성공 로그인')).getByText('-')).toBeInTheDocument();
    expect(screen.getByText(/성공 로그인만 집계/)).toBeInTheDocument();
    // 요약 응답에 게시물 수가 있어도 기능 기여가 없으면 그 칸을 그리지 않는다.
    expect(screen.queryByText('전체 등록 건수')).not.toBeInTheDocument();
    // [2026-10-20] 서버가 기간의 빈 날을 0 으로 채우므로 일수는 '기록이 있는 날' 이 아니라 집계한 날이다 — 그 뜻을 함께 말한다.
    expect(screen.getByText(/집계 일수 1일\(기록이 없는 날은 0\)/)).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '2026-09-15' })).toBeInTheDocument();
    // 양성 대조 — 합계 문구를 실제로 찾을 수 있어야 위 실패 단언이 의미가 있다.
    expect(renderedTotal(container)?.[1]).toBe('1');
  });

  // 이 화면은 메뉴 트리에 경로가 없어 이동 경로가 화면이 넘긴 항목 그대로 보인다 — 현재 메뉴 이름(관리 센터 > 통계)을 쓴다.
  it('이동 경로는 현재 메뉴 이름을 쓴다', () => {
    render(<AdminStatsClient initialSummary={null} initialConnectData={[]} />);

    // 전역 lucide 대역이 구분자 아이콘 이름을 글자로 그린다 — 항목은 끝맺음으로 본다.
    const trail = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(trail.slice(-2)).toEqual([expect.stringMatching(/관리 센터$/), expect.stringMatching(/통계$/)]);
    expect(trail.join(' ')).not.toMatch(/시스템관리|분석 대시보드/);
  });
});
