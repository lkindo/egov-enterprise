import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { surveyKeys } from '@/queries/survey-keys';
import type { UserInfo } from '@/services/foundation/auth/authService';
import type { Survey, SurveyQuestion } from '@/types/business/survey';

/**
 * 설문 응답 화면 — 화면이 떠 있는 채 계정이 바뀌면 서버가 처음 그린 설문 정보를 다시 쓰지 않는다.
 *
 * 설문 정보의 '이미 응답함'(responded)은 서버가 로그인 ID 로 계산한다. 다른 탭의 로그인으로 계정이 바뀌면 AuthContext 가 조회 캐시를
 * 비우는데, 화면은 마운트된 채 다시 그려지므로 그 첫 자료로 캐시를 다시 만들면 다음 계정에게 이전 계정의 응답 여부가 신선한 값으로
 * 남는다. 문항은 볼 수 있는 사람에게 같은 자료라 첫 자료를 그대로 쓴다. 실제 AuthProvider·앱 조회 클라이언트로 본다.
 */
const mocks = vi.hoisted(() => ({
  getQuestions: vi.fn(),
  getSurvey: vi.fn(),
  getCurrentUser: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), getCurrentUser: mocks.getCurrentUser },
}));
vi.mock('@/lib/auth/session-broadcast', () => ({
  announceSession: vi.fn(),
  listenSession: (handler: (message: { type: 'signed-in' } | { type: 'signed-out' }) => void) => {
    mocks.sessionHandler = handler;
    return () => { mocks.sessionHandler = null; };
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({
  surveyParticipationService: { getQuestions: mocks.getQuestions, getSurvey: mocks.getSurvey, submitAnswers: vi.fn() },
}));
vi.mock('../components/SurveyStatsPanel', () => ({ SurveyStatsPanel: () => <div data-testid="survey-stats-panel" /> }));

import { AuthProvider } from '@/contexts/AuthContext';
import SurveyDetailClient from '../[id]/SurveyDetailClient';

const userOf = (id: string) => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions: ['SURVEY_READ', 'SURVEY_SUBMIT'], authorizationVersion: 'v1',
}) as unknown as UserInfo;
const alice = userOf('alice');

const OPEN_SURVEY: Survey = {
  srvySn: 1,
  srvyTtl: '서비스 만족도 조사',
  srvyBgngYmd: '20000101',
  srvyEndYmd: '29991231',
  srvyTmpltSn: 1,
  srvyPrps: '',
  srvyWrtGdCn: '',
  srvyTrgt: '',
  crtDt: '2026-08-28',
};
const QUESTIONS: SurveyQuestion[] = [
  {
    srvyQstnSn: 11,
    srvySn: 1,
    qstnSn: 1,
    qstnTypeCd: 'SINGLE',
    qstnCn: '서비스에 만족하십니까?',
    maxChcCnt: 1,
    srvyTmpltSn: 1,
    frstRgtrId: 'admin',
    crtDt: '2026-08-28',
    items: [
      { srvyArtclSn: 101, srvyQstnSn: 11, srvySn: 1, artclSn: 1, artclCn: '만족', etcAnsYn: 'N', srvyTmpltSn: 1, frstRgtrId: 'admin', crtDt: '2026-08-28', srvyVersion: 0 },
    ],
    srvyVersion: 0,
  },
];
const RESPONDED_NOTICE = /이미 응답한 설문입니다/;

function renderScreen() {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider initialUser={alice}>
        <SurveyDetailClient
          srvySn={1}
          initialSurvey={{ ...OPEN_SURVEY, responded: true }}
          initialQuestions={QUESTIONS}
          initialTodayYmd="20261001"
        />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return client;
}

describe('설문 응답 화면 — 화면이 떠 있는 채 계정이 바뀔 때', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue(alice);
    mocks.getQuestions.mockImplementation(() => new Promise(() => {}));
    mocks.getSurvey.mockImplementation(() => new Promise(() => {}));
  });

  it('같은 계정의 일상 확인은 서버가 그린 설문 정보와 문항을 그대로 쓴다', async () => {
    const client = renderScreen();
    expect(screen.getByText(RESPONDED_NOTICE)).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    expect(screen.getByText(RESPONDED_NOTICE)).toBeInTheDocument();
    expect(mocks.getSurvey).not.toHaveBeenCalled();
    expect(client.getQueryData<Survey>(surveyKeys.detail(1))?.responded).toBe(true);
  });

  it('다른 탭에서 다른 계정으로 로그인하면 이전 계정의 응답 여부를 캐시에 다시 넣지 않고 새 계정으로 다시 읽는다', async () => {
    const client = renderScreen();
    expect(screen.getByText(RESPONDED_NOTICE)).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());

    mocks.getCurrentUser.mockResolvedValue(userOf('bob'));
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, responded: false });
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    await waitFor(() => expect(client.getQueryData<Survey>(surveyKeys.detail(1))?.responded).toBe(false));
    expect(mocks.getSurvey).toHaveBeenCalledWith(1);
    expect(screen.queryByText(RESPONDED_NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '만족' })).toBeEnabled();
    // 문항은 볼 수 있는 사람에게 같은 자료다 — 첫 자료를 그대로 쓴다.
    expect(mocks.getQuestions).not.toHaveBeenCalled();
  });
});
