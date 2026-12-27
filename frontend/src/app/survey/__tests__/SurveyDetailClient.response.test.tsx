/**
 * 설문 응답 제출 경로 계약.
 *
 * 목록의 상세 보기는 조회 권한으로 열 수 있다. 문항 입력과 제출은 응답 권한 및 설문 상태에 따라 달라진다.
 * 제출 경로가 실제 API와 어긋나면 입력을 마친 뒤에야 오류가 드러나므로 화면 동작과 호출 경로를 함께 검증한다.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitOperation } from '@/types/generated-operations';
import type { Survey, SurveyQuestion } from '@/types/business/survey';
import SurveyDetailClient from '../[id]/SurveyDetailClient';
import SurveyDetailPage from '../[id]/page';

const mocks = vi.hoisted(() => ({
  getQuestions: vi.fn(),
  getSurvey: vi.fn(),
  getServerUser: vi.fn(),
  submitAnswers: vi.fn(),
  toast: vi.fn(),
  push: vi.fn(),
  notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND'); }),
  permissions: ['SURVEY_READ', 'SURVEY_SUBMIT'] as string[],
  authLoading: false,
  signedOut: false,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  usePathname: () => '/survey/1',
  useSearchParams: () => new URLSearchParams(),
  notFound: mocks.notFound,
}));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mocks.authLoading || mocks.signedOut ? null : { id: 'tester', permissions: mocks.permissions, authorizationVersion: 'test' },
    loading: mocks.authLoading,
  }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/auth/server-user', () => ({ getServerUser: mocks.getServerUser }));
vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({
  surveyParticipationService: {
    getQuestions: mocks.getQuestions,
    getSurvey: mocks.getSurvey,
    submitAnswers: mocks.submitAnswers,
  },
}));

/** 기간이 넓게 열린 설문 — 오늘이 언제든 안에 든다. */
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
vi.mock('../components/SurveyStatsPanel', () => ({
  SurveyStatsPanel: () => <div data-testid="survey-stats-panel" />,
}));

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
      { srvyArtclSn: 102, srvyQstnSn: 11, srvySn: 1, artclSn: 2, artclCn: '기타', etcAnsYn: 'Y', srvyTmpltSn: 1, frstRgtrId: 'admin', crtDt: '2026-08-28', srvyVersion: 0 },
    ],
    srvyVersion: 0,
  },
];

function renderClient(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <SurveyDetailClient srvySn={1} />
    </QueryClientProvider>,
  );
}

describe('설문 응답 제출', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['SURVEY_READ', 'SURVEY_SUBMIT'];
    mocks.authLoading = false;
    mocks.signedOut = false;
    mocks.getQuestions.mockResolvedValue(QUESTIONS);
    mocks.getSurvey.mockResolvedValue(OPEN_SURVEY);
    mocks.submitAnswers.mockResolvedValue(1);
  });

  it('공개된 설문에 답할 문항이 하나도 없으면 완료로 안내하지 않는다', async () => {
    mocks.getQuestions.mockResolvedValue([{ ...QUESTIONS[0], items: [] }]);
    renderClient();
    await screen.findByText(/선택 항목이 없어 응답할 수 없는 문항/);
    expect(await screen.findByText(/응답할 수 있는 문항이 없습니다/)).toBeVisible();
    expect(screen.queryByText(/모두 답했습니다/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '응답 제출' })).not.toBeInTheDocument();
  });

  it('문항과 선택 항목을 실제 입력 컨트롤로 렌더한다 — 종전에는 통계만 있었다', async () => {
    renderClient();

    expect(await screen.findByRole('radio', { name: '만족' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '기타' })).toBeInTheDocument();
    expect(screen.getByText('서비스에 만족하십니까?', { exact: false })).toBeInTheDocument();
    // 종전에는 제목 자리에 일련번호만 있었다.
    expect(await screen.findByText('서비스 만족도 조사')).toBeInTheDocument();
    expect(screen.getByText('진행중')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-stats-panel')).toBeNull();
  });

  it('진행 중인 설문이라도 SURVEY_READ_ALL 또는 SURVEY_UPDATE_ALL 권한자는 결과 통계를 볼 수 있다', async () => {
    for (const perm of ['SURVEY_READ_ALL', 'SURVEY_UPDATE_ALL']) {
      mocks.permissions = ['SURVEY_READ', perm];
      const view = renderClient();
      expect(await screen.findByTestId('survey-stats-panel')).toBeInTheDocument();
      view.unmount();
    }
  });

  // 항목 내용은 비어 있을 수 있다 — 이름 없는 칸으로 그리면 무엇을 골랐는지 모르는 응답이 집계된다.
  it('내용이 빈 선택 항목은 서로 구별되는 이름으로 그린다', async () => {
    mocks.getQuestions.mockResolvedValue([{
      ...QUESTIONS[0],
      items: [
        { ...QUESTIONS[0]!.items[0] },
        { ...QUESTIONS[0]!.items[0], srvyArtclSn: 102, artclSn: 2, artclCn: '' },
        { ...QUESTIONS[0]!.items[0], srvyArtclSn: 103, artclSn: 3, artclCn: '   ' },
      ],
    }]);
    renderClient();

    expect(await screen.findByRole('radio', { name: '만족' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '내용이 없는 항목 2' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '내용이 없는 항목 3' })).toBeInTheDocument();
    expect(screen.getByText('내용이 없는 항목 2')).toBeInTheDocument();
  });

  it('이름이 같은 기존 선택 항목과 기타 직접 입력 칸을 순번으로 구별한다', async () => {
    mocks.getQuestions.mockResolvedValue([{
      ...QUESTIONS[0],
      maxChcCnt: 3,
      items: [
        { ...QUESTIONS[0]!.items[0] },
        { ...QUESTIONS[0]!.items[0], srvyArtclSn: 102, artclSn: 2, artclCn: '기타', etcAnsYn: 'Y' },
        { ...QUESTIONS[0]!.items[0], srvyArtclSn: 103, artclSn: 3, artclCn: ' 기타 ', etcAnsYn: 'Y' },
      ],
    }]);
    renderClient();

    expect(await screen.findByRole('checkbox', { name: '만족' })).toBeInTheDocument();
    const otherFirst = screen.getByRole('checkbox', { name: '기타 (항목 2)' });
    const otherSecond = screen.getByRole('checkbox', { name: '기타 (항목 3)' });
    fireEvent.click(otherFirst);
    fireEvent.click(otherSecond);
    expect(screen.getByLabelText('기타 (항목 2) 답변')).toBeInTheDocument();
    expect(screen.getByLabelText('기타 (항목 3) 답변')).toBeInTheDocument();
  });

  it('서버에서 읽은 제목과 문항은 클라이언트 조회가 끝나기 전 첫 렌더부터 나타난다', () => {
    mocks.getQuestions.mockReturnValue(new Promise(() => {}));
    mocks.getSurvey.mockReturnValue(new Promise(() => {}));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SurveyDetailClient srvySn={1} initialSurvey={OPEN_SURVEY} initialQuestions={QUESTIONS} initialTodayYmd="20261001" />
      </QueryClientProvider>,
    );

    expect(screen.getByText('서비스 만족도 조사')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '만족' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: '기타' })).toBeEnabled();
    expect(screen.queryByText('문항을 불러오는 중입니다…')).not.toBeInTheDocument();
    expect(screen.queryByText('설문 정보를 불러오는 중입니다.')).not.toBeInTheDocument();
    expect(mocks.getQuestions).toHaveBeenCalledWith(1);
    expect(mocks.getSurvey).toHaveBeenCalledWith(1);
  });

  it('서버의 KST 기준일로 첫 렌더와 수화 후 기간을 판정하고 이미 응답한 seed도 잠근다', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-30T00:00:00Z'));
    try {
      mocks.getQuestions.mockReturnValue(new Promise(() => {}));
      mocks.getSurvey.mockReturnValue(new Promise(() => {}));
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const survey = { ...OPEN_SURVEY, srvyBgngYmd: '20261001', srvyEndYmd: '20261001', responded: true };
      const container = document.createElement('div');
      container.innerHTML = renderToString(
        <QueryClientProvider client={client}>
          <SurveyDetailClient srvySn={1} initialSurvey={survey} initialQuestions={QUESTIONS} initialTodayYmd="20261001" />
        </QueryClientProvider>,
      );
      document.body.append(container);
      // 서버와 브라우저 시각이 달라도 서버가 고정한 기준일은 수화 중에 바뀌지 않는다.
      vi.setSystemTime(new Date('2026-10-02T00:00:00Z'));
      const recoverableError = vi.fn();
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <SurveyDetailClient srvySn={1} initialSurvey={survey} initialQuestions={QUESTIONS} initialTodayYmd="20261001" />
        </QueryClientProvider>,
        { container, hydrate: true, onRecoverableError: recoverableError },
      );

      expect(screen.getByText('진행중')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: '만족' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '응답 완료' })).toBeDisabled();
      expect(screen.getByText(/이미 응답한 설문입니다/)).toBeInTheDocument();
      expect(screen.queryByText(/아직 시작되지 않은 설문입니다/)).not.toBeInTheDocument();
      expect(mocks.submitAnswers).not.toHaveBeenCalled();
      expect(recoverableError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  function renderOneDaySurvey() {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const survey = { ...OPEN_SURVEY, srvyBgngYmd: '20261001', srvyEndYmd: '20261001' };
    render(
      <QueryClientProvider client={client}>
        <SurveyDetailClient srvySn={1} initialSurvey={survey} initialQuestions={QUESTIONS} initialTodayYmd="20261001" />
      </QueryClientProvider>,
    );
  }

  it('기기 시계가 느려도 서버 기준일에 열린 설문을 시작 전으로 되돌리지 않는다', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-30T14:59:59Z'));
      renderOneDaySurvey();
      fireEvent(document, new Event('visibilitychange'));
      expect(screen.getByText('진행중')).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it('한국 자정 직전 시계가 조정돼도 종료일을 넘기면 제출을 닫는다', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-01T14:59:59Z'));
      renderOneDaySurvey();
      fireEvent.click(screen.getByRole('radio', { name: '만족' }));
      expect(screen.getByRole('button', { name: '응답 제출' })).toBeEnabled();
      act(() => { vi.advanceTimersByTime(0); });
      // 대기 중 시계가 1ms 늦춰지면 예약한 타이머는 자정 직전에 깨어난다.
      vi.setSystemTime(new Date('2026-10-01T14:59:58.999Z'));
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.getByText('진행중')).toBeVisible();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByText('종료')).toBeVisible();
      expect(screen.queryByRole('button', { name: '응답 제출' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('seed 이후 문항 재조회 실패도 재시도를 제공하고 선택·기타 입력을 복원한다', async () => {
    let rejectQuestions!: (error: Error) => void;
    mocks.getQuestions.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectQuestions = reject; }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SurveyDetailClient srvySn={1} initialSurvey={OPEN_SURVEY} initialQuestions={QUESTIONS} initialTodayYmd="20261001" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('radio', { name: '기타' }));
    fireEvent.change(screen.getByLabelText('기타 답변'), { target: { value: '보존할 답변' } });

    await act(async () => { rejectQuestions(new Error('question refresh failed')); });
    expect(await screen.findByText('문항을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('이 설문에는 아직 등록된 문항이 없습니다.', { exact: false })).not.toBeInTheDocument();
    mocks.getQuestions.mockResolvedValue(QUESTIONS);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('radio', { name: '기타' })).toBeChecked();
    expect(screen.getByLabelText('기타 답변')).toHaveValue('보존할 답변');
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeEnabled();
    expect(mocks.submitAnswers).not.toHaveBeenCalled();
  });

  /**
   * [2026-09-05] 기간 가드. 종전에는 "하나 이상 골랐는가" 만 보고 제출을 열어 종료된 설문에도
   * 응답이 저장됐다(서버도 기간을 보지 않았다). 서버와 같은 규칙으로 화면이 먼저 막는다.
   */
  it('편집자가 기간 안의 작성 중 설문을 열어도 문항은 읽기만 할 수 있다', async () => {
    mocks.permissions = ['SURVEY_READ', 'SURVEY_UPDATE_ALL', 'SURVEY_SUBMIT'];
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, rlsYn: 'N', responded: false });
    renderClient();

    expect(await screen.findByRole('radio', { name: '만족' })).toBeDisabled();
    expect(screen.getByText('작성 중')).toBeInTheDocument();
    expect(screen.getByText(/작성 중인 설문에는 응답할 수 없습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '응답 제출' })).not.toBeInTheDocument();
    expect(mocks.submitAnswers).not.toHaveBeenCalled();
  });

  it('종료된 설문은 사유를 보여 주고 입력과 제출을 잠근다 — 통계는 그대로 볼 수 있다', async () => {
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, srvyBgngYmd: '20000101', srvyEndYmd: '20000131' });
    renderClient();

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('이미 종료된 설문입니다. (2000-01-31 종료)');
    expect(screen.getByText('종료')).toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: '만족' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '응답 제출' })).not.toBeInTheDocument();
    expect(screen.getByTestId('survey-stats-panel')).toBeInTheDocument();
    expect(mocks.submitAnswers).not.toHaveBeenCalled();
  });

  it('시작 전 설문은 시작일을 알려 주고 제출을 열지 않는다', async () => {
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, srvyBgngYmd: '29990101', srvyEndYmd: '29991231' });
    renderClient();

    expect(await screen.findByRole('status')).toHaveTextContent('2999-01-01부터 응답할 수 있습니다.');
    expect(screen.getByText('예정')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '응답 제출' })).not.toBeInTheDocument();
  });

  it('기간 경계가 비어 있으면 열린 설문으로 보고 제출을 허용한다', async () => {
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, srvyBgngYmd: null, srvyEndYmd: null });
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeEnabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('아무것도 고르지 않으면 제출할 수 없다', async () => {
    renderClient();

    await screen.findByRole('radio', { name: '만족' });
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeDisabled();
  });

  it('조회 권한만 있으면 문항과 제출을 비활성화하고 요청을 보내지 않는다', async () => {
    mocks.permissions = ['SURVEY_READ'];
    renderClient();

    const choice = await screen.findByRole('radio', { name: '만족' });
    expect(choice).toBeDisabled();
    fireEvent.click(choice);
    const submit = screen.getByRole('button', { name: '응답 제출' });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription('설문 응답 권한이 없어 제출할 수 없습니다.');
    fireEvent.click(submit);
    expect(mocks.submitAnswers).not.toHaveBeenCalled();
  });

  it('사용자 정보를 받는 중이면 거부로 단정하지 않고 확인 중이라고 알린다', async () => {
    mocks.authLoading = true;
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    const submit = screen.getByRole('button', { name: '응답 제출' });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription('응답 권한을 확인하는 중입니다.');
  });

  it('사용자 조회가 끝났는데 사용자 정보가 없으면 확인 중이 아니라 제출할 수 없다고 알린다', async () => {
    mocks.signedOut = true;
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    const submit = screen.getByRole('button', { name: '응답 제출' });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription('설문 응답 권한이 없어 제출할 수 없습니다.');
  });

  it('[DIP B4 P6, D4] 선택지가 있는 모든 문항에 답해야 제출할 수 있다 — 남은 문항 수를 말한다', async () => {
    mocks.getQuestions.mockResolvedValue([
      ...QUESTIONS,
      {
        ...QUESTIONS[0],
        srvyQstnSn: 12,
        qstnSn: 2,
        qstnCn: '다시 이용하시겠습니까?',
        items: [
          { ...QUESTIONS[0]!.items[0], srvyArtclSn: 201, srvyQstnSn: 12, artclCn: '예' },
          { ...QUESTIONS[0]!.items[0], srvyArtclSn: 202, srvyQstnSn: 12, artclSn: 2, artclCn: '아니오' },
        ],
      },
    ]);
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeDisabled();
    expect(screen.getByText('2개 문항 중 1개 답함 — 모든 문항에 답해야 제출할 수 있습니다.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: '예' }));
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeEnabled();
  });

  it('409 뒤 변경된 문항만 비우고 다시 확인한 답을 새 버전으로 보낸다', async () => {
    const original = QUESTIONS[0]!;
    const second = { ...original, srvyQstnSn: 12, qstnCn: '다시 이용하시겠습니까?', qstnSn: 2,
      items: [{ ...original.items![0]!, srvyQstnSn: 12, srvyArtclSn: 201, artclCn: '예' }] };
    mocks.getQuestions.mockResolvedValueOnce([original, second]).mockResolvedValue([
      { ...original, srvyVersion: 1, qstnCn: '변경된 문항' }, { ...second, srvyVersion: 1 },
    ]);
    mocks.submitAnswers.mockRejectedValueOnce({ response: { status: 409 } });
    renderClient();
    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    fireEvent.click(screen.getByRole('radio', { name: '예' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));
    await screen.findByText('1. 변경된 문항');
    expect(screen.getByRole('radio', { name: '만족' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: '예' })).toBeChecked();
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: '만족' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));
    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(2));
    expect(mocks.submitAnswers.mock.calls.map(([, body]) => body.srvyVersion)).toEqual([0, 1]);
  });

  it('고른 항목을 문항·항목 일련번호로 보낸다 — 서버가 소속을 검증하는 축이다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(1));
    expect(mocks.submitAnswers.mock.calls[0]![0]).toBe(1);
    expect(mocks.submitAnswers.mock.calls[0]![1]).toEqual({
      srvyVersion: 0,
      answers: [{ srvyQstnSn: 11, srvyArtclSn: 101 }],
    });
  });

  it('🚨 주관식 문항은 글 입력 칸으로 답하고, 글을 적어야 제출되며 답변 칸 번호와 함께 나간다 (2026-10-27)', async () => {
    mocks.getQuestions.mockResolvedValue([
      ...QUESTIONS,
      {
        ...QUESTIONS[0],
        srvyQstnSn: 13,
        qstnSn: 2,
        qstnTypeCd: '2',
        qstnCn: '개선할 점을 적어 주세요',
        items: [{ ...QUESTIONS[0]!.items[0], srvyArtclSn: 301, srvyQstnSn: 13, artclCn: '자유 응답' }],
      },
    ]);
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    // 주관식은 답변 칸을 고르는 선택지로 보이지 않는다.
    expect(screen.queryByRole('radio', { name: '자유 응답' })).not.toBeInTheDocument();
    const written = screen.getByLabelText('개선할 점을 적어 주세요 답변');
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeDisabled();
    fireEvent.change(written, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeDisabled();

    fireEvent.change(written, { target: { value: ' 회의를 줄였으면 합니다 ' } });
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(1));
    expect(mocks.submitAnswers.mock.calls[0]![1].answers).toEqual([
      { srvyQstnSn: 13, srvyArtclSn: 301, rspdntAnsCn: '회의를 줄였으면 합니다' },
      { srvyQstnSn: 11, srvyArtclSn: 101 },
    ]);
  });

  it('최대 선택 수가 남은 주관식에는 복수 선택 안내를 표시하지 않고 객관식에는 표시한다', async () => {
    mocks.getQuestions.mockResolvedValue([
      { ...QUESTIONS[0], maxChcCnt: 2 },
      { ...QUESTIONS[0], srvyQstnSn: 13, qstnSn: 2, qstnTypeCd: '2', maxChcCnt: 3, qstnCn: '의견',
        items: [{ ...QUESTIONS[0]!.items[0], srvyQstnSn: 13, srvyArtclSn: 301, artclCn: '자유 응답' }] },
    ]);
    renderClient();

    expect(await screen.findByLabelText('의견 답변')).toBeVisible();
    expect(screen.getByText('복수 선택 가능 (최대 2개)')).toBeVisible();
    expect(screen.queryByText('복수 선택 가능 (최대 3개)')).toBeNull();
  });

  it('답변 칸이 없는 주관식 문항은 답할 수 없다고 알리고 필수에서 뺀다 — 서버 판정과 같다', async () => {
    mocks.getQuestions.mockResolvedValue([
      ...QUESTIONS,
      { ...QUESTIONS[0], srvyQstnSn: 14, qstnSn: 2, qstnTypeCd: '2', qstnCn: '자유롭게 적어 주세요', items: [] },
    ]);
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    expect(screen.getByText('답변 칸이 아직 없어 응답할 수 없는 문항입니다. 설문 관리자에게 알려 주세요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '응답 제출' })).toBeEnabled();
  });

  it("'기타' 항목을 고르면 자유 입력이 나타나고 그 값이 함께 나간다", async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '기타' }));
    fireEvent.change(screen.getByLabelText('기타 답변'), { target: { value: '보통입니다' } });
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(1));
    expect(mocks.submitAnswers.mock.calls[0]![1].answers[0]).toMatchObject({
      srvyArtclSn: 102,
      etcAnsCn: '보통입니다',
    });
  });

  // 서버는 답 행(항목)마다 기타 답을 받는다. 화면이 문항에 칸 하나만 두면 고른 '기타' 항목마다 같은 글이 저장된다.
  it("한 문항에서 '기타' 항목을 둘 고르면 항목마다 입력 칸이 따로 나오고 각자의 글이 그 항목으로 나간다", async () => {
    const base = QUESTIONS[0]!;
    mocks.getQuestions.mockResolvedValue([{
      ...base,
      maxChcCnt: 3,
      items: [
        base.items![0]!,
        base.items![1]!,
        { ...base.items![1]!, srvyArtclSn: 103, artclSn: 3, artclCn: '그 밖의 의견' },
      ],
    }]);
    renderClient();

    fireEvent.click(await screen.findByRole('checkbox', { name: '기타' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '그 밖의 의견' }));
    fireEvent.change(screen.getByLabelText('기타 답변'), { target: { value: '가격이 비쌉니다' } });
    fireEvent.change(screen.getByLabelText('그 밖의 의견 답변'), { target: { value: ' 안내가 부족합니다 ' } });
    // 선택을 풀면 그 항목의 칸만 사라지고, 다시 고르면 적어 둔 글이 돌아온다.
    fireEvent.click(screen.getByRole('checkbox', { name: '기타' }));
    expect(screen.queryByLabelText('기타 답변')).toBeNull();
    expect(screen.getByLabelText('그 밖의 의견 답변')).toHaveValue(' 안내가 부족합니다 ');
    fireEvent.click(screen.getByRole('checkbox', { name: '기타' }));
    expect(screen.getByLabelText('기타 답변')).toHaveValue('가격이 비쌉니다');
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(1));
    expect(mocks.submitAnswers.mock.calls[0]![1].answers).toEqual([
      { srvyQstnSn: 11, srvyArtclSn: 103, etcAnsCn: '안내가 부족합니다' },
      { srvyQstnSn: 11, srvyArtclSn: 102, etcAnsCn: '가격이 비쌉니다' },
    ]);
  });

  it("단일 선택에서 다른 '기타' 항목으로 바꾸면 앞 항목에 쓴 글을 새 항목의 답으로 보내지 않는다", async () => {
    const base = QUESTIONS[0]!;
    mocks.getQuestions.mockResolvedValue([{
      ...base,
      items: [...base.items!, { ...base.items![1]!, srvyArtclSn: 103, artclSn: 3, artclCn: '그 밖의 의견' }],
    }]);
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '기타' }));
    fireEvent.change(screen.getByLabelText('기타 답변'), { target: { value: '앞 항목의 글' } });
    fireEvent.click(screen.getByRole('radio', { name: '그 밖의 의견' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(1));
    expect(mocks.submitAnswers.mock.calls[0]![1].answers).toEqual([{ srvyQstnSn: 11, srvyArtclSn: 103 }]);
  });

  it('409 뒤 그대로인 문항의 기타 글은 남기고 바뀐 문항의 기타 글은 비운다', async () => {
    const changed = QUESTIONS[0]!;
    const kept: SurveyQuestion = { ...changed, srvyQstnSn: 12, qstnSn: 2, qstnCn: '다시 이용하시겠습니까?',
      items: [
        { ...changed.items![0]!, srvyQstnSn: 12, srvyArtclSn: 201, artclCn: '예' },
        { ...changed.items![1]!, srvyQstnSn: 12, srvyArtclSn: 202, artclCn: '기타 의견' },
      ] };
    mocks.getQuestions.mockResolvedValueOnce([changed, kept]).mockResolvedValue([
      { ...changed, srvyVersion: 1, qstnCn: '변경된 문항' }, { ...kept, srvyVersion: 1 },
    ]);
    renderClient();
    fireEvent.click(await screen.findByRole('radio', { name: '기타' }));
    fireEvent.change(screen.getByLabelText('기타 답변'), { target: { value: '버릴 글' } });
    fireEvent.click(screen.getByRole('radio', { name: '기타 의견' }));
    fireEvent.change(screen.getByLabelText('기타 의견 답변'), { target: { value: '남길 글' } });
    // 거절은 제출 직전에 건다 — 앞 단계에서 실패하면 쓰이지 않은 거절이 다음 시험의 제출로 넘어간다(clearAllMocks 는 지우지 않는다).
    mocks.submitAnswers.mockRejectedValueOnce({ response: { status: 409 } });
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await screen.findByText('1. 변경된 문항');
    expect(screen.getByLabelText('기타 의견 답변')).toHaveValue('남길 글');
    fireEvent.click(screen.getByRole('radio', { name: '기타' }));
    expect(screen.getByLabelText('기타 답변')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(mocks.submitAnswers).toHaveBeenCalledTimes(2));
    expect(mocks.submitAnswers.mock.calls[1]![1]).toEqual({
      srvyVersion: 1,
      answers: [
        { srvyQstnSn: 11, srvyArtclSn: 102 },
        { srvyQstnSn: 12, srvyArtclSn: 202, etcAnsCn: '남길 글' },
      ],
    });
  });

  it('제출에 성공하면 다시 제출할 수 없다 — 서버도 재제출을 거부한다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '제출 완료' })).toBeDisabled());
    expect(screen.getByText('이 설문에는 한 번만 응답할 수 있습니다.')).toBeInTheDocument();
  });

  /**
   * 제출 액션의 네 가지 성질을 **한 테스트에서** 함께 증명한다.
   *
   * 나눠 놓으면 각각은 통과하는데 조합이 깨질 수 있다 — 예를 들어 pending 중 재클릭이
   * 두 번째 요청을 보내면서도 실패 안내는 정상으로 보이는 상태가 가능하다. 폼 validation
   * census 도 같은 이유로 이 넷을 한 블록에서 요구한다.
   *   ① 진행 중 재클릭이 두 번째 제출을 만들지 않는다(동기 잠금)
   *   ② 진행 중 컨트롤이 disabled + aria-busy 로 상태를 드러낸다
   *   ③ 서버 거절을 실제로 주입한다
   *   ④ 거절 사유가 화면에 보이고 다시 시도할 수 있다
   */
  it('🚨 제출하면 통계 캐시를 무효화해 방금 낸 응답이 아래 통계에 반영된다 (DIP V8)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    renderClient(client);

    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['survey-stats', 1] }));
  });

  it('🚨 이미 응답한 설문은 열 때 알리고 입력과 제출을 잠근다 (DIP V8)', async () => {
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, responded: true });
    renderClient();

    expect(await screen.findByText(/이미 응답한 설문입니다/)).toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: '만족' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '응답 완료' })).toBeDisabled();
    expect(mocks.submitAnswers).not.toHaveBeenCalled();
  });

  it('대조군: 응답 여부를 모르면(null) 잠그지 않는다', async () => {
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, responded: null });
    renderClient();

    expect(await screen.findByRole('radio', { name: '만족' })).toBeEnabled();
    expect(screen.queryByText(/이미 응답한 설문입니다/)).toBeNull();
  });

  it('제출 중에는 한 번만 보내고 상태를 드러내며, 거절 사유를 그대로 보여 준다', async () => {
    let rejectSubmit!: (reason?: unknown) => void;
    mocks.submitAnswers.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectSubmit = reject; }));

    renderClient();
    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));

    const submit = screen.getByRole('button', { name: '응답 제출' });
    fireEvent.click(submit);

    // ② 진행 중 상태가 컨트롤에 드러난다.
    const pending = await screen.findByRole('button', { name: '제출 중…' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');

    // ① 진행 중 재클릭은 두 번째 요청을 만들지 않는다.
    fireEvent.click(pending);
    expect(mocks.submitAnswers).toHaveBeenCalledTimes(1);

    // ③ 서버 거절 주입 → ④ 사유가 그대로 보이고 다시 시도할 수 있다.
    await act(async () => {
      rejectSubmit({ response: { data: { message: '이미 응답한 설문입니다.' } } });
    });

    expect(await screen.findByText('이미 응답한 설문입니다.')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('이미 응답한 설문입니다.');
    await waitFor(() => expect(screen.getByRole('button', { name: '응답 제출' })).toBeEnabled());
  });

  it('503이면 자동으로 재전송하지 않고 답변을 유지해 사용자가 같은 내용으로 다시 제출할 수 있다', async () => {
    mocks.submitAnswers.mockRejectedValueOnce({
      response: { status: 503, data: { code: 'S002', message: '서버가 과부하 상태입니다.' } },
    });
    renderClient();
    fireEvent.click(await screen.findByRole('radio', { name: '만족' }));
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('서버가 과부하 상태입니다.');
    expect(alert).toHaveTextContent('입력한 답변은 이 화면에 남아 있습니다. 잠시 후 다시 제출해 주세요.');
    expect(screen.getByRole('radio', { name: '만족' })).toBeChecked();
    expect(mocks.submitAnswers).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '응답 제출' }));
    expect(await screen.findByRole('button', { name: '제출 완료' })).toBeDisabled();
    expect(mocks.submitAnswers).toHaveBeenCalledTimes(2);
    expect(mocks.submitAnswers.mock.calls[1]).toEqual(mocks.submitAnswers.mock.calls[0]);
  });

  it('문항이 없으면 제출 버튼을 내놓지 않는다 — 눌러도 아무 일이 없는 버튼을 만들지 않는다', async () => {
    mocks.getQuestions.mockResolvedValue([]);
    renderClient();

    expect(await screen.findByText('이 설문에는 아직 등록된 문항이 없습니다.', { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '응답 제출' })).not.toBeInTheDocument();
  });

  it('문항 조회가 실패하면 빈 설문으로 위장하지 않고 재시도를 제공한다', async () => {
    mocks.getQuestions.mockRejectedValue(new Error('boom'));
    renderClient();

    expect(await screen.findByText('문항을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('결과 통계는 응답한 뒤와 설문이 끝난 뒤에 응답 아래에 남는다 — 같은 경로로 결과를 보러 오는 사용자가 있다', async () => {
    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, responded: true });
    const answered = renderClient();
    expect(await screen.findByTestId('survey-stats-panel')).toBeInTheDocument();
    answered.unmount();

    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, srvyBgngYmd: '20000101', srvyEndYmd: '20000131' });
    renderClient();
    expect(await screen.findByTestId('survey-stats-panel')).toBeInTheDocument();
  });

  it('설문 정보를 읽지 못하면 결과 통계 자리에 그렇다고 알리고, 다시 읽어 끝난 설문이면 통계를 보인다', async () => {
    mocks.getSurvey.mockRejectedValueOnce(new Error('network'));
    renderClient();
    expect(await screen.findByText('설문 정보를 불러오지 못해 결과 통계를 보일 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-stats-panel')).toBeNull();

    mocks.getSurvey.mockResolvedValue({ ...OPEN_SURVEY, srvyBgngYmd: '20000101', srvyEndYmd: '20000131' });
    fireEvent.click(screen.getByRole('button', { name: '설문 정보 다시 불러오기' }));
    expect(await screen.findByTestId('survey-stats-panel')).toBeInTheDocument();
  });

  it('진행 중인 설문에 아직 응답하지 않았으면 결과를 요청하지 않고 언제 볼 수 있는지 알린다 — 서버도 숨긴다', async () => {
    renderClient();
    expect(await screen.findByText('진행 중인 설문의 결과는 응답한 뒤나 설문이 끝난 뒤에 볼 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-stats-panel')).toBeNull();
  });
});

describe('설문 상세 서버 초기 조회', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSurvey.mockResolvedValue(OPEN_SURVEY);
    mocks.getQuestions.mockResolvedValue(QUESTIONS);
    mocks.getServerUser.mockResolvedValue({ id: 'tester', name: '시험', groups: [], permissions: ['SURVEY_READ'], authorizationVersion: 'test' });
  });

  it('같은 경로 ID의 설문·문항을 병렬로 읽고 KST 기준일과 성공 데이터만 넘긴다', async () => {
    let resolveSurvey!: (survey: Survey) => void;
    let resolveQuestions!: (questions: SurveyQuestion[]) => void;
    mocks.getSurvey.mockReturnValueOnce(new Promise<Survey>((resolve) => { resolveSurvey = resolve; }));
    mocks.getQuestions.mockReturnValueOnce(new Promise<SurveyQuestion[]>((resolve) => { resolveQuestions = resolve; }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-30T15:30:00Z'));
    try {
      const pending = SurveyDetailPage({ params: Promise.resolve({ id: '1' }) });
      await Promise.resolve();
      expect(mocks.getSurvey).toHaveBeenCalledWith(1);
      expect(mocks.getQuestions).toHaveBeenCalledWith(1);
      resolveQuestions(QUESTIONS);
      resolveSurvey(OPEN_SURVEY);
      const [breadcrumb, page] = (await pending).props.children;
      expect(breadcrumb.props.currentLabel).toBe('설문 응답');
      expect(page.type).toBe(SurveyDetailClient);
      // 첫 자료와 같은 요청의 사용자를 함께 넘긴다 — 화면은 지금 사용자와 다르면 첫 자료를 쓰지 않는다.
      expect(page.props).toEqual({
        srvySn: 1,
        initialSurvey: OPEN_SURVEY,
        initialQuestions: QUESTIONS,
        initialPrincipal: { id: 'tester', authorizationVersion: 'test' },
        initialTodayYmd: '20261001',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['survey', 'questions'] as const)('서버 %s 조회 실패는 성공한 다른 seed와 분리하고 클라이언트 재시도에 맡긴다', async (failed) => {
    if (failed === 'survey') mocks.getSurvey.mockRejectedValueOnce(new Error('server metadata unavailable'));
    else mocks.getQuestions.mockRejectedValueOnce(new Error('server questions unavailable'));

    const page = await SurveyDetailPage({ params: Promise.resolve({ id: '1' }) });
    const [, detail] = page.props.children;
    expect(detail.type).toBe(SurveyDetailClient);
    expect(detail.props.initialSurvey).toEqual(failed === 'survey' ? undefined : OPEN_SURVEY);
    expect(detail.props.initialQuestions).toEqual(failed === 'questions' ? undefined : QUESTIONS);
    expect(detail.props.srvySn).toBe(1);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    if (failed === 'questions') {
      mocks.getQuestions.mockRejectedValueOnce(new Error('client questions unavailable'));
      render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
      expect(await screen.findByText('문항을 불러오지 못했습니다.')).toBeInTheDocument();
      expect(screen.queryByText('이 설문에는 아직 등록된 문항이 없습니다.', { exact: false })).not.toBeInTheDocument();
      mocks.getQuestions.mockResolvedValue(QUESTIONS);
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(await screen.findByRole('radio', { name: '만족' })).toBeEnabled();
    } else {
      mocks.getSurvey.mockRejectedValueOnce(new Error('client metadata unavailable'));
      render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
      expect(await screen.findByText('설문 정보를 불러오지 못했습니다.')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: '만족' })).toBeDisabled();
      expect(mocks.submitAnswers).not.toHaveBeenCalled();
      mocks.getSurvey.mockResolvedValue(OPEN_SURVEY);
      await act(async () => { await client.refetchQueries({ queryKey: ['survey', 1] }); });
      expect(await screen.findByText('서비스 만족도 조사')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: '만족' })).toBeEnabled();
    }
  });

  it.each(['0', '-1', 'NaN', '9007199254740992'])('잘못된 경로 %s는 초기 조회 전 기존 notFound로 거부한다', async (id) => {
    await expect(SurveyDetailPage({ params: Promise.resolve({ id }) })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
    expect(mocks.getSurvey).not.toHaveBeenCalled();
    expect(mocks.getQuestions).not.toHaveBeenCalled();
  });
});

describe('설문 제출 경로', () => {
  it('서버에 실재하는 /responses descriptor로 나간다 — 종전 /respond 는 존재하지 않았다', () => {
    expect(submitOperation.id).toBe('submit');
    expect(submitOperation.method).toBe('post');
    expect(submitOperation.path).toBe('/api/v1/surveys/{srvySn}/responses');
  });
});
