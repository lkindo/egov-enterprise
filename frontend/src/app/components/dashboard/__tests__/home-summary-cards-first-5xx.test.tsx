import type { ReactElement } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';

/**
 * 업무 홈의 요약 카드는 보조 조회다. 앱 기본은 첫 조회의 5xx 를 오류 경계로 올리는데, 카드 하나가 그러면 업무 홈 전체가 오류 화면이
 * 된다. 카드마다 첫 5xx 도 카드 안의 '조회 실패'로 말하는지 앱의 실제 QueryClient 로 본다(UnreadNotesCard 와 같은 규칙).
 */
const api = vi.hoisted(() => ({ getSurveys: vi.fn(), getReceivedReports: vi.fn(), getDeptScheduleMonthList: vi.fn(), getDeptJobList: vi.fn() }));
vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({ surveyParticipationService: { getSurveys: api.getSurveys } }));
vi.mock('@/services/business/memoreport/memoReportService', () => ({ memoReportService: { getReceivedReports: api.getReceivedReports } }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({ getDeptScheduleMonthList: api.getDeptScheduleMonthList }));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({ deptJobUserService: { getDeptJobList: api.getDeptJobList } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', permissions: [], authorizationVersion: 'v1' } }) }));

const { SurveyToAnswerCard } = await import('../SurveyHome');
const { MemoReportReceivedCard } = await import('../MemoReportHome');
const { ScheduleTodayCard } = await import('../ScheduleHome');
const { DeptJobHomeCard } = await import('../DeptJobHomeCard');

const unavailable = () => Object.assign(new Error('HTTP 503'), { response: { status: 503 } });

describe('업무 홈 요약 카드의 첫 5xx', () => {
  beforeEach(() => {
    for (const fn of Object.values(api)) { fn.mockReset(); fn.mockRejectedValue(unavailable()); }
  });

  it.each<[string, () => ReactElement, string]>([
    ['참여할 설문', () => <SurveyToAnswerCard />, '참여할 설문'],
    ['받은 보고', () => <MemoReportReceivedCard />, '읽지 않은 받은 보고'],
    ['오늘 일정', () => <ScheduleTodayCard />, '오늘 일정'],
    ['내 담당 업무', () => <DeptJobHomeCard />, '내 담당 업무'],
  ])('%s 카드는 오류 경계로 올리지 않고 카드 안에서 조회 실패라고 말한다', async (_name, card, label) => {
    await act(async () => {
      render(
        <QueryClientProvider client={createAppQueryClient()}>
          <ul>{card()}</ul>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => expect(screen.getByText(label).closest('li')).toHaveTextContent('조회 실패'));
    expect(screen.queryByText('0건')).toBeNull();
  });
});
