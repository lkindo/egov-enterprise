import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

/**
 * [2026-09-26 DIP V8] 비율의 분모를 말한다.
 *
 * 복수선택 문항은 항목 비율 합이 100% 를 넘는다. 무엇 대비 비율인지 밝히지 않으면 10명 중 6명이
 * 고른 60% 를 '전체 선택의 60%' 로 읽는다.
 */
const mocks = vi.hoisted(() => ({ getSurveyStats: vi.fn() }));
vi.mock('@/lib/api/survey', () => ({ getSurveyStats: mocks.getSurveyStats, downloadSurveyStatsXlsx: vi.fn() }));

import { SurveyStatsPanel } from '../SurveyStatsPanel';

describe('설문 통계 패널', () => {
  it('🚨 항목 비율 옆에 응답자 수 기준을 밝힌다', async () => {
    mocks.getSurveyStats.mockResolvedValue([
      { srvyQstnSn: 1, qstnCn: '관심 분야', qstnTypeCd: '1', srvyArtclSn: 11, artclCn: '교육', count: 6, percentage: 60, respondentCount: 10 },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SurveyStatsPanel srvySn={1} /></QueryClientProvider>);

    expect(await screen.findByText(/6 명 \(60%\) · 응답자 10명 기준/)).toBeInTheDocument();
  });

  it('진행 중이라 결과를 숨긴 거부(C012)는 오류가 아니라 언제 볼 수 있는지 알리는 안내로 보인다', async () => {
    const reason = '진행 중인 설문의 결과는 응답한 뒤나 설문이 끝난 뒤에 볼 수 있습니다.';
    mocks.getSurveyStats.mockRejectedValue({ response: { status: 400, data: { code: 'C012', message: reason } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SurveyStatsPanel srvySn={3} /></QueryClientProvider>);

    expect(await screen.findByRole('status')).toHaveTextContent(reason);
    expect(screen.queryByText(/오류 발생/)).toBeNull();
  });

  it('다른 조회 실패는 그대로 오류로 알린다', async () => {
    mocks.getSurveyStats.mockRejectedValue({ response: { status: 500, data: { code: 'C001', message: '서버 오류' } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SurveyStatsPanel srvySn={4} /></QueryClientProvider>);

    expect(await screen.findByText(/오류 발생/)).toBeInTheDocument();
  });

  it('같은 문항의 여러 항목을 카드 1개로 묶고 qstnTypeCd=2만 주관식으로 표시하며 응답 열람 경로를 안내한다', async () => {
    mocks.getSurveyStats.mockResolvedValue([
      { srvyQstnSn: 10, qstnCn: '선호 채널', qstnTypeCd: '3', srvyArtclSn: 101, artclCn: '모바일', count: 7, percentage: 70, respondentCount: 10 },
      { srvyQstnSn: 10, qstnCn: '선호 채널', qstnTypeCd: '3', srvyArtclSn: 102, artclCn: '웹', count: 5, percentage: 50, respondentCount: 10 },
      { srvyQstnSn: 20, qstnCn: '추가 의견', qstnTypeCd: '2', srvyArtclSn: 201, count: 4, percentage: 100, respondentCount: 4 },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}><SurveyStatsPanel srvySn={2} /></QueryClientProvider>,
    );

    expect(await screen.findAllByText('선호 채널')).toHaveLength(1);
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(2);
    expect(screen.getByText('모바일')).toBeInTheDocument();
    expect(screen.getByText('웹')).toBeInTheDocument();
    expect(screen.getByText('객관식')).toBeInTheDocument();
    expect(screen.getByText('주관식')).toBeInTheDocument();
    expect(screen.getByText('주관식 응답')).toBeInTheDocument();
    expect(screen.getByText(/설문 응답 관리에서 확인/)).toBeInTheDocument();
  });

  it('동명 항목은 순번으로 구별하고 이미 구별된 서버 라벨에는 중복 접미를 붙이지 않는다', async () => {
    mocks.getSurveyStats.mockResolvedValue([
      { srvyQstnSn: 10, qstnCn: '중복 항목 문항', qstnTypeCd: '1', srvyArtclSn: 101, artclCn: '기타', count: 1, percentage: 50, respondentCount: 2 },
      { srvyQstnSn: 10, qstnCn: '중복 항목 문항', qstnTypeCd: '1', srvyArtclSn: 102, artclCn: '기타', count: 1, percentage: 50, respondentCount: 2 },
      { srvyQstnSn: 20, qstnCn: '서버 구별 문항', qstnTypeCd: '1', srvyArtclSn: 201, artclCn: '기타 (항목 1)', count: 1, percentage: 50, respondentCount: 2 },
      { srvyQstnSn: 20, qstnCn: '서버 구별 문항', qstnTypeCd: '1', srvyArtclSn: 202, artclCn: '기타 (항목 2)', count: 1, percentage: 50, respondentCount: 2 },
    ]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SurveyStatsPanel srvySn={5} /></QueryClientProvider>);

    expect(await screen.findAllByText('기타 (항목 1)')).toHaveLength(2);
    expect(screen.getAllByText('기타 (항목 2)')).toHaveLength(2);
    expect(screen.queryByText(/\(항목 \d+\) \(항목/)).toBeNull();
  });
});
