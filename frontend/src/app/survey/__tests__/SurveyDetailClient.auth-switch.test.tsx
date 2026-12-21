import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import { surveyKeys } from '@/queries/survey-keys';
import type { UserInfo } from '@/services/foundation/auth/authService';
import type { Survey, SurveyQuestion } from '@/types/business/survey';

/**
 * 설문 응답 화면 — 화면이 떠 있는 채 계정이 바뀌면 서버가 처음 그린 설문 정보와 문항을 다시 쓰지 않는다.
 *
 * 설문 정보의 '이미 응답함'(responded)은 서버가 로그인 ID 로 계산하고, 배포 전 설문은 설문 수정 권한이 있어야 정보와 문항을 읽는다.
 * 다른 탭의 로그인으로 계정이 바뀌면 AuthContext 가 조회 캐시를 비우는데, 화면은 마운트된 채 다시 그려지므로 그 첫 자료로 캐시를
 * 다시 만들면 다음 계정에게 이전 계정의 응답 여부·볼 수 없는 문항이 신선한 값으로 남는다. 실제 AuthProvider·앱 조회 클라이언트로 본다.
 */
const mocks = vi.hoisted(() => ({
  getQuestions: vi.fn(),
  getSurvey: vi.fn(),
  getCurrentUser: vi.fn(),
  reload: vi.fn(),
  reopen: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), getCurrentUser: mocks.getCurrentUser },
}));
// 다른 계정이 확정되면 AuthContext 가 문서를 다시 받으라고 한다. 이 시험은 다시 받기 전까지(또는 '나가기 확인'을 취소해 남은
//   화면에서) 화면이 스스로 이전 계정의 자료를 쓰지 않는지 본다.
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: mocks.reload, reopenForAnotherAccount: mocks.reopen }));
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

function renderScreen(currentUser: UserInfo | null = alice, initialPrincipal = initialDataPrincipalOf(alice)) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider initialUser={currentUser}>
        <SurveyDetailClient
          srvySn={1}
          initialSurvey={{ ...OPEN_SURVEY, responded: true }}
          initialQuestions={QUESTIONS}
          initialPrincipal={initialPrincipal}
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
    expect(mocks.getQuestions).not.toHaveBeenCalled();
    expect(client.getQueryData<Survey>(surveyKeys.detail(1))?.responded).toBe(true);
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('다른 탭에서 다른 계정으로 로그인하면 이전 계정의 응답 여부를 캐시에 다시 넣지 않고 새 계정으로 다시 읽는다', async () => {
    const client = renderScreen();
    expect(screen.getByText(RESPONDED_NOTICE)).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());

    // alice 는 응답했으므로 통계가 보인다.
    expect(screen.getByTestId('survey-stats-panel')).toBeInTheDocument();

    mocks.getCurrentUser.mockResolvedValue(userOf('bob'));
    let release!: () => void;
    const responded = new Promise<void>((resolve) => { release = resolve; });
    mocks.getSurvey.mockImplementation(async () => {
      await responded;
      return { ...OPEN_SURVEY, responded: false };
    });
    mocks.getQuestions.mockResolvedValue(QUESTIONS);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));

    // bob 의 설문 정보를 받기 전에는 진행 중인지 모른다 — 응답하지 않은 사람에게 숨기는 통계를 요청하지 않는다.
    await waitFor(() => expect(mocks.getSurvey).toHaveBeenCalledWith(1));
    expect(screen.queryByText(RESPONDED_NOTICE)).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-stats-panel')).toBeNull();

    await act(async () => { release(); });
    await waitFor(() => expect(client.getQueryData<Survey>(surveyKeys.detail(1))?.responded).toBe(false));
    expect(screen.queryByText(RESPONDED_NOTICE)).not.toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: '만족' })).toBeEnabled();
    expect(screen.queryByTestId('survey-stats-panel')).toBeNull();
    // 문항도 지금 계정으로 다시 읽는다.
    expect(mocks.getQuestions).toHaveBeenCalledWith(1);
  });

  it('배포 전 설문을 보던 계정이 볼 수 없는 계정으로 바뀌면 이전 계정이 읽은 문항을 다시 보이지 않는다', async () => {
    const client = renderScreen();
    expect(screen.getByText('서비스에 만족하십니까?', { exact: false })).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());

    // 배포 전 설문은 수정 권한이 없는 사람에게 없는 설문과 같다(404).
    const notFound = Object.assign(new Error('not found'), { response: { status: 404 } });
    mocks.getCurrentUser.mockResolvedValue(userOf('bob'));
    mocks.getSurvey.mockRejectedValue(notFound);
    mocks.getQuestions.mockRejectedValue(notFound);
    await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));

    expect(await screen.findByText('문항을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('서비스에 만족하십니까?', { exact: false })).not.toBeInTheDocument();
    expect(client.getQueryData(surveyKeys.questions(1))).toBeUndefined();
    expect(client.getQueryData(surveyKeys.detail(1))).toBeUndefined();
  });

  it('서버가 사용자 조회에 실패해 첫 자료의 주체를 모르면, 계정 확인 중인 화면이라도 그 첫 자료를 쓰지 않는다', async () => {
    // 설문·문항 조회는 이전 계정의 인증으로 성공하고 /auth/me 만 실패한 응답이, 다른 탭 로그인으로 사용자가 비어 있는 화면에 도착했다.
    mocks.getCurrentUser.mockImplementation(() => new Promise(() => {}));
    const client = renderScreen(null, null);

    expect(screen.queryByText(RESPONDED_NOTICE)).not.toBeInTheDocument();
    expect(screen.queryByText('서비스에 만족하십니까?', { exact: false })).not.toBeInTheDocument();
    expect(client.getQueryData(surveyKeys.questions(1))).toBeUndefined();
    expect(client.getQueryData(surveyKeys.detail(1))).toBeUndefined();
    await waitFor(() => expect(mocks.getQuestions).toHaveBeenCalledWith(1));
  });

  it('첫 자료를 계산한 계정이 지금 사용자와 다르면(계정 전환 뒤 도착·다시 마운트) 처음부터 쓰지 않는다', async () => {
    const bob = userOf('bob');
    mocks.getCurrentUser.mockResolvedValue(bob);
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, responded: false });
    mocks.getQuestions.mockResolvedValue(QUESTIONS);
    const client = renderScreen(bob);

    expect(screen.queryByText(RESPONDED_NOTICE)).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-stats-panel')).toBeNull();
    await waitFor(() => expect(client.getQueryData<Survey>(surveyKeys.detail(1))?.responded).toBe(false));
    expect(mocks.getSurvey).toHaveBeenCalledTimes(1);
    expect(mocks.getQuestions).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(RESPONDED_NOTICE)).not.toBeInTheDocument();
  });
});
