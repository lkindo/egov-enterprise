import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { visibleEntries } from '@/extensions/slots';
import surveySections from '@/extensions/survey/home-sections';
import { HOME_SECTION_PERMISSIONS, expectedVisibleWhen } from '@/__tests__/cross-stack/home-section-permissions';

/**
 * 업무 홈의 '미응답 설문' 카드(설문 기여). 설문 디렉터리에 두어 설문과 함께 빠진다.
 *
 * - 노출: 카드가 부르는 설문 목록 API 의 권한(SURVEY_READ)이 있는 주체에게만 보인다. 서버 바인딩 대조는
 *   cross-stack/home-section-permission-bindings.test.ts 가 같은 기대값으로 본다.
 * - 내용: 설문 참여 화면과 같은 진행 중·미응답 조건을 보내고, 제목 수와 무관하게 전체 건수를 보인다.
 */
const api = vi.hoisted(() => ({ getSurveys: vi.fn(), permissions: ['SURVEY_READ', 'SURVEY_SUBMIT'] }));
vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({
  surveyParticipationService: { getSurveys: api.getSurveys },
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'user', permissions: api.permissions, authorizationVersion: 'v1' } }) }));

const { SurveyToAnswerCard } = await import('@/app/components/dashboard/SurveyHome');

type Subject = null | { id: string; permissions: string[]; authorizationVersion?: string };
const SUBJECTS = {
  granted: { id: 'user', permissions: ['DASHBOARD_READ', 'SURVEY_READ'], authorizationVersion: 'v1' },
  // 근접 오답: 관리 목록 권한만 있다 — 카드가 부르는 사용자 목록 API 의 권한이 아니다.
  adminListOnly: { id: 'user', permissions: ['DASHBOARD_READ', 'SURVEY_READ_ALL'], authorizationVersion: 'v1' },
  signedOut: null,
  emptyVersion: { id: 'user', permissions: ['SURVEY_READ'], authorizationVersion: '' },
} satisfies Record<string, Subject>;

describe('업무 홈 미응답 설문 카드의 노출(설문 기여)', () => {
  it.each(Object.keys(SUBJECTS) as (keyof typeof SUBJECTS)[])('노출 행렬 — 주체 %s', (subject) => {
    expect(visibleEntries(SUBJECTS[subject], [surveySections]).map(entry => entry.id))
      .toEqual(subject === 'granted' ? ['surveys-to-answer'] : []);
  });

  it('술어는 설문 목록 API 의 권한(서버 바인딩 대조와 같은 기대값)이고, 요약 카드 줄에 놓인다', () => {
    expect(surveySections.map(entry => [entry.id, entry.visibleWhen]))
      .toEqual(expectedVisibleWhen(HOME_SECTION_PERMISSIONS.survey.sections));
    expect(surveySections.map(entry => [entry.placement, entry.order])).toEqual([['cards', 26]]);
  });
});

describe('미응답 설문 카드의 내용', () => {
  const renderCard = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ul><SurveyToAnswerCard /></ul>
    </QueryClientProvider>,
  );
  const survey = (srvySn: number, srvyTtl: string, extra: Record<string, unknown> = {}) => ({
    srvySn, srvyTtl, srvyBgngYmd: '20261001', srvyEndYmd: '20261031', ...extra,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    api.permissions = ['SURVEY_READ', 'SURVEY_SUBMIT'];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T09:00:00+09:00'));
  });
  afterEach(() => vi.useRealTimers());

  it('조회 전용 사용자에게는 참여를 권하지 않고 미응답 건수를 보여 준다', async () => {
    api.permissions = ['SURVEY_READ'];
    api.getSurveys.mockResolvedValue({ list: [survey(1, '만족도 조사')], total: 1 });
    renderCard();
    const link = await screen.findByRole('link', { name: /^미응답 설문/ });
    await waitFor(() => expect(link).toHaveTextContent('미응답 설문1건'));
  });

  it('진행 중이고 응답하지 않은 공개 설문만 세어 설문 화면으로 잇는다', async () => {
    const open = [survey(1, '만족도 조사', { responded: false, rlsYn: 'Y' }), survey(3, '응답 여부 미상 조사')];
    const excluded = [
      survey(2, '이미 응답한 조사', { responded: true, rlsYn: 'Y' }),
      survey(4, '작성 중 조사', { responded: false, rlsYn: 'N' }),
      survey(6, '예정 조사', { srvyBgngYmd: '20261021', responded: false }),
      ...Array.from({ length: 100 }, (_, i) => survey(i + 7, '종료된 조사', { srvyEndYmd: '20261019' })),
    ];
    api.getSurveys.mockImplementation(async ({ status, responded, size }) => {
      const matches = status === 'ACTIVE' && responded === false ? open : [...excluded, ...open];
      return { list: matches.slice(0, size), total: matches.length };
    });
    renderCard();

    const link = await screen.findByRole('link', { name: /^미응답 설문/ });
    await waitFor(() => expect(link).toHaveTextContent('미응답 설문2건'));
    expect(link).toHaveAttribute('href', '/survey');
    expect(api.getSurveys).toHaveBeenCalledWith({ page: 1, size: 2, status: 'ACTIVE', responded: false });
    const items = within(screen.getByRole('list', { name: '미응답 설문 최근 항목' })).getAllByRole('listitem');
    expect(items.map(item => item.textContent)).toEqual(['만족도 조사', '응답 여부 미상 조사']);
  });

  it('미응답 설문이 100건을 넘어도 최근 제목 두 건과 전체 건수를 보인다', async () => {
    api.getSurveys.mockResolvedValue({ list: [survey(2, '두 번째 조사'), survey(1, '첫 조사')], total: 140 });
    renderCard();

    expect(await screen.findByText('140건')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: '미응답 설문 최근 항목' })).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText(/건에서 셌습니다/)).not.toBeInTheDocument();
  });

  it('한국 날짜가 바뀐 뒤 탭으로 돌아오면 진행 중인 미응답 설문을 다시 센다', async () => {
    api.getSurveys.mockResolvedValueOnce({ list: [survey(1, '어제 마감', { srvyEndYmd: '20261020' })], total: 1 })
      .mockResolvedValue({ list: [], total: 0 });
    renderCard();
    expect(await screen.findByText('어제 마감')).toBeInTheDocument();
    vi.setSystemTime(new Date('2026-10-21T00:01:00+09:00'));
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('0건')).toBeInTheDocument();
    expect(api.getSurveys).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('어제 마감')).not.toBeInTheDocument();
  });

  it('조회에 실패하면 0건이 아니라 조회 실패라고 말한다', async () => {
    api.getSurveys.mockRejectedValue(new Error('down'));
    renderCard();

    const link = await screen.findByRole('link', { name: /^미응답 설문/ });
    await waitFor(() => expect(link).toHaveTextContent('조회 실패'));
    expect(screen.queryByText('0건')).toBeNull();
  });
});
