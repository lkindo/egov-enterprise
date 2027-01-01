import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import SurveyQuestionsPanel from '../SurveyQuestionsPanel';
import { SurveyCreateForm } from '../SurveyCreateForm';
import { SurveyQuestionCard } from '../SurveyQuestionCard';
import { SurveyQuestionCreateForm } from '../SurveyQuestionCreateForm';
import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import { UnsavedChangesProvider } from '@/contexts/UnsavedChangesContext';
import { ToastProvider } from '@/app/components/ui/toast';
import { surveyKeys } from '@/queries/survey-keys';
import {
  surveyItemCreateSchema,
  surveyQuestionCreateSchema,
} from '../survey-panel-form-validation';
import { parseGeneratedOperationRequest } from '@/lib/api/generated-operation';
import {
  updateItemOperation,
  updateQuestionOperation,
  updateSurveyOperation,
} from '@/types/generated-operations';

const confirmMock = vi.hoisted(() => vi.fn());
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => confirmMock }));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 모든 쓰기 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
const FULL_PERMISSIONS = ['SURVEY_CREATE_ALL', 'SURVEY_UPDATE_ALL', 'SURVEY_DELETE_ALL'];
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
beforeEach(() => { auth.permissions = FULL_PERMISSIONS; });

vi.mock('@/services/foundation/system/SurveyAdminService', () => ({
  surveyAdminService: {
    getSurveyList: vi.fn(),
    getTemplateList: vi.fn(),
    getQuestions: vi.fn(),
    getSurvey: vi.fn(),
    createSurvey: vi.fn(),
    deleteSurvey: vi.fn(),
    createQuestion: vi.fn(),
    deleteQuestion: vi.fn(),
    createItem: vi.fn(),
    deleteItem: vi.fn(),
    updateSurvey: vi.fn(),
    updateQuestion: vi.fn(),
    updateItem: vi.fn(),
    copySurvey: vi.fn(),
  },
}));

const mocked = vi.mocked(surveyAdminService);
// 문항이 빈 설문은 설문을 먼저 읽고 문항을 다시 읽는다(loadSurveyQuestions) — 기본은 설문지 목록 행과 같은 버전이다.
beforeEach(() => { mocked.getSurvey.mockImplementation(async (srvySn: number) => ({ ...SURVEYS.list[0]!, srvySn }) as never); });

function renderPanel(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider><UnsavedChangesProvider><SurveyQuestionsPanel /></UnsavedChangesProvider></ToastProvider>
    </QueryClientProvider>
  );
}

const TEMPLATES = {
  list: [{ srvyTmpltSn: 11, srvyTmpltExpln: '기본 템플릿', srvyTmpltTypeCd: 'T1' }],
  total: 1,
  page: 1,
  size: 100,
  totalPage: 1,
};

const SURVEYS = {
  /*
    전체 치환(PUT) round-trip 을 검증하려면 목록 행이 나머지 필드를 갖고 있어야 한다.
    실제 서버도 목록에서 SurveyInfoDto 전체를 준다.
  */
  list: [{
    srvySn: 201,
    srvyTtl: '만족도 조사',
    srvyPrps: '서비스 개선',
    srvyWrtGdCn: '솔직하게 답해 주세요',
    srvyBgngYmd: '20260901',
    srvyEndYmd: '20260930',
    srvyTrgt: '전 직원',
    srvyTmpltSn: 11,
    version: 3,
  }],
  total: 1,
  page: 1,
  size: 100,
  totalPage: 1,
};

/** 문항·선택 항목 쓰기의 결과 — 대상 번호와 오른 설문 버전(SurveyChildWriteResult). */
const CHILD_RESULT = { id: 1, srvyVersion: 4 };

/** 수정 배선 계약이 쓰는 항목 포함 문항 — 치환 round-trip 검증에 필요한 필드를 모두 갖는다. */
const QUESTION_WITH_ITEM = {
  srvyQstnSn: 301,
  srvySn: 201,
  qstnSn: 1,
  qstnTypeCd: '1',
  qstnCn: '만족하십니까',
  maxChcCnt: 1,
  srvyTmpltSn: 101,
  frstRgtrId: 'admin',
  crtDt: '2026-08-06T00:00:00',
  items: [
    { srvyArtclSn: 401, srvyQstnSn: 301, srvySn: 201, artclSn: 1, artclCn: '예', etcAnsYn: 'N', srvyVersion: 3 },
  ],
  srvyVersion: 3,
};

const QUESTION_WITHOUT_ITEMS = {
  srvyQstnSn: 301,
  srvySn: 201,
  qstnSn: 1,
  qstnTypeCd: '1',
  qstnCn: '만족하십니까',
  maxChcCnt: 1,
  srvyTmpltSn: 101,
  frstRgtrId: 'admin',
  crtDt: '2026-08-06T00:00:00',
  items: [],
  srvyVersion: 3,
};

/** 목록 조회가 끝나 옵션이 렌더된 뒤에 선택한다 — select 자체는 즉시 있지만 옵션은 비동기다. */
async function selectSurvey(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('option', { name: '만족도 조사' });
  await user.selectOptions(screen.getByLabelText('설문 선택'), '201');
}

describe('SurveyQuestionsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockResolvedValue(true);
    mocked.getSurveyList.mockResolvedValue(SURVEYS as any);
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as any);
    mocked.createSurvey.mockResolvedValue({} as any);
    mocked.deleteSurvey.mockResolvedValue(undefined);
    mocked.getQuestions.mockResolvedValue([]);
    for (const write of [mocked.createQuestion, mocked.updateQuestion, mocked.deleteQuestion,
      mocked.createItem, mocked.updateItem, mocked.deleteItem]) {
      write.mockResolvedValue(CHILD_RESULT);
    }
  });

  it('설문 목록 실패를 알리고 재조회한 설문을 선택할 수 있다', async () => {
    const user = userEvent.setup();
    mocked.getSurveyList.mockRejectedValueOnce(new Error('network'));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent('설문 목록을 불러오지 못했습니다.');
    expect(screen.queryByText('등록된 설문이 없습니다.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '설문 목록 다시 불러오기' }));
    await selectSurvey(user);
    expect(screen.queryByText(/설문 목록을 불러오지 못했습니다/)).not.toBeInTheDocument();
    expect(mocked.getSurveyList).toHaveBeenCalledTimes(2);
  });

  it('설문 목록을 읽는 동안과 정상적으로 비어 있을 때를 구별한다', async () => {
    mocked.getSurveyList.mockResolvedValueOnce({ ...SURVEYS, list: [], total: 0 });
    renderPanel();
    expect(screen.getByText('설문 목록을 불러오는 중입니다.')).toBeInTheDocument();
    expect(await screen.findByText('등록된 설문이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([[], [QUESTION_WITHOUT_ITEMS]].map(questions => ({ questions })))('답할 문항이 없으면 공개 요청을 보내지 않는다 ($questions.length)', async ({ questions }) => {
    mocked.getSurveyList.mockResolvedValue({ ...SURVEYS, list: [{ ...SURVEYS.list[0], rlsYn: 'N' }] } as never);
    mocked.getQuestions.mockResolvedValue(questions as never);
    renderPanel();
    await screen.findByRole('option', { name: '만족도 조사 (작성 중)' });
    fireEvent.change(screen.getByLabelText('설문 선택'), { target: { value: '201' } });
    await screen.findByText(questions.length ? /선택 항목이 없습니다/ : '등록된 문항이 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '응답자에게 공개' }));
    expect(await screen.findByText(/응답할 수 있는 문항/)).toBeVisible();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
  });

  it('[결정 21] 작성 중 설문은 선택지에 표시하고, 공개는 확인 뒤 나머지 필드를 되돌려 실어 공개 여부만 바꾼다', async () => {
    const user = userEvent.setup();
    mocked.getSurveyList.mockResolvedValue({ ...SURVEYS, list: [{ ...SURVEYS.list[0], rlsYn: 'N' }] } as any);
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as never);
    mocked.updateSurvey.mockResolvedValue(undefined);
    renderPanel();
    await screen.findByRole('option', { name: '만족도 조사 (작성 중)' });
    await user.selectOptions(screen.getByLabelText('설문 선택'), '201');
    await screen.findByRole('button', { name: '예 항목 삭제' });

    await user.click(screen.getByRole('button', { name: '응답자에게 공개' }));

    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: '설문지 공개' }));
    const body = mocked.updateSurvey.mock.calls[0]![1];
    expect(body).toEqual({
      srvyTtl: '만족도 조사', srvyTmpltSn: 11, srvyPrps: '서비스 개선', srvyWrtGdCn: '솔직하게 답해 주세요',
      srvyBgngYmd: '20260901', srvyEndYmd: '20260930', srvyTrgt: '전 직원', rlsYn: 'Y', version: 3,
    });
    expect(() => parseGeneratedOperationRequest(updateSurveyOperation, body)).not.toThrow();
  });

  it('[결정 21] 공개 전환(handleToggleRelease)은 처리 중 한 번만 보내고 상태를 드러내며, 실패 사유를 보여 준다', async () => {
    let rejectRelease!: (reason?: unknown) => void;
    mocked.getSurveyList.mockResolvedValue({ ...SURVEYS, list: [{ ...SURVEYS.list[0], rlsYn: 'N' }] } as any);
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as never);
    mocked.updateSurvey.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectRelease = reject; }));
    renderPanel();
    await screen.findByRole('option', { name: '만족도 조사 (작성 중)' });
    fireEvent.change(screen.getByLabelText('설문 선택'), { target: { value: '201' } });
    await screen.findByRole('button', { name: '예 항목 삭제' });
    fireEvent.click(screen.getByRole('button', { name: '응답자에게 공개' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '응답자에게 공개' })).toBeDisabled());
    const pending = screen.getByRole('button', { name: '응답자에게 공개' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(pending);
    expect(mocked.updateSurvey).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectRelease(new Error('공개할 수 없는 설문입니다.'));
    });
    expect(await screen.findByText('공개할 수 없는 설문입니다.')).toBeVisible();
  });

  it('[결정 21] 공개 중단을 취소하면 아무것도 보내지 않는다', async () => {
    const user = userEvent.setup();
    mocked.getSurveyList.mockResolvedValue({ ...SURVEYS, list: [{ ...SURVEYS.list[0], rlsYn: 'Y' }] } as any);
    confirmMock.mockResolvedValue(false);
    renderPanel();
    await selectSurvey(user);
    await user.click(screen.getByRole('button', { name: '공개 중단' }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalled());
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
  });

  it('설문을 고르기 전에는 문항을 조회하지 않는다', async () => {
    renderPanel();

    await screen.findByText('— 설문을 선택하세요 —');
    expect(mocked.getQuestions).not.toHaveBeenCalled();
  });

  it('generated 문항·항목 길이와 서버 파생 숫자 ID 타입을 보존한다', () => {
    const question = {
      srvySn: 201,
      qstnSn: 1,
      qstnTypeCd: '1',
      qstnCn: '가'.repeat(4000),
      maxChcCnt: 1,
    };
    const item = {
      srvyQstnSn: 301,
      srvySn: 201,
      artclCn: '가'.repeat(4000),
    };

    expect(surveyQuestionCreateSchema.safeParse(question).success).toBe(true);
    expect(surveyQuestionCreateSchema.safeParse({ ...question, qstnCn: '' }).success).toBe(false);
    expect(surveyQuestionCreateSchema.safeParse({ ...question, qstnCn: '가'.repeat(4001) }).success).toBe(false);
    expect(surveyQuestionCreateSchema.safeParse({ ...question, srvySn: 1.5 }).success).toBe(false);
    expect(surveyQuestionCreateSchema.safeParse({ ...question, qstnSn: 0 }).success).toBe(false);
    // [DIP B4 P6] 최대 선택 수는 폼이 늘 싣는다 — 빠지거나 0 이면 거부한다.
    expect(surveyQuestionCreateSchema.safeParse({ ...question, maxChcCnt: undefined }).success).toBe(false);
    expect(surveyQuestionCreateSchema.safeParse({ ...question, maxChcCnt: 0 }).success).toBe(false);
    expect(surveyItemCreateSchema.safeParse(item).success).toBe(true);
    expect(surveyItemCreateSchema.safeParse({ ...item, artclCn: '' }).success).toBe(false);
    expect(surveyItemCreateSchema.safeParse({ ...item, artclCn: '가'.repeat(4001) }).success).toBe(false);
  });

  it('[DIP B5 F6] 설문을 고르면 복제할 수 있고, 사본 제목을 채운 대화상자가 원본 번호로 복제한다', async () => {
    const user = userEvent.setup();
    mocked.copySurvey.mockResolvedValueOnce(305);
    renderPanel();

    expect(screen.getByRole('button', { name: '설문지 복제' })).toBeDisabled();
    await selectSurvey(user);
    await user.click(screen.getByRole('button', { name: '만족도 조사 복제' }));

    const dialog = await screen.findByRole('dialog', { name: '설문 복제' });
    expect(dialog).toHaveTextContent('응답은 복제하지 않습니다');
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(/시작일/), { target: { value: '2026-10-01' } });
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(/종료일/), { target: { value: '2026-10-31' } });
    await user.click(screen.getByRole('button', { name: '복제' }));

    await waitFor(() => expect(mocked.copySurvey).toHaveBeenCalledWith(201, {
      srvyTtl: '[사본] 만족도 조사', srvyBgngYmd: '20261001', srvyEndYmd: '20261031',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '설문 복제' })).not.toBeInTheDocument());
  });

  it('설문을 고르면 그 설문의 문항을 조회한다', async () => {
    const user = userEvent.setup();
    renderPanel();

    await selectSurvey(user);

    await waitFor(() => expect(mocked.getQuestions).toHaveBeenCalledWith(201));
  });

  /**
   * 🔒 문항 목록이 항목을 중첩해서 가져오므로 문항별 항목 조회를 따로 하면 안 된다.
   * 그렇게 하면 백엔드가 단일 IN 조회로 없앤 N+1 을 프론트에서 되살리는 셈이다.
   * (서비스에 항목 단건 조회 메서드를 두지 않은 것도 같은 이유다.)
   */
  it('🔒 문항에 중첩된 항목을 그대로 렌더한다 — 항목을 따로 조회하지 않는다', async () => {
    const user = userEvent.setup();
    mocked.getQuestions.mockResolvedValue([
      {
        srvyQstnSn: 301,
        srvySn: 201,
        qstnSn: 1,
        qstnTypeCd: '1',
        qstnCn: '만족하십니까',
        maxChcCnt: 1,
        srvyTmpltSn: 101,
        frstRgtrId: 'admin',
        crtDt: '2026-08-06T00:00:00',
        items: [
          {
            srvyArtclSn: 401,
            srvyQstnSn: 301,
            srvySn: 201,
            artclSn: 1,
            artclCn: '예',
            etcAnsYn: 'N',
            srvyTmpltSn: 101,
            frstRgtrId: 'admin',
            crtDt: '2026-08-06T00:00:00',
            srvyVersion: 3,
          },
        ],
        srvyVersion: 3,
      },
    ]);

    renderPanel();
    await selectSurvey(user);

    expect(await screen.findByText('만족하십니까')).toBeInTheDocument();
    expect(screen.getByText('예')).toBeInTheDocument();
    expect(screen.getByText('객관식')).toBeInTheDocument();
    // 항목 전용 조회 메서드는 서비스에 존재하지 않는다 — 중첩 응답만 쓴다.
    expect(mocked.getQuestions).toHaveBeenCalledTimes(1);
  });

  it('빈 문항 내용으로 추가하면 서비스를 호출하지 않는다', async () => {
    const user = userEvent.setup();
    renderPanel();

    await selectSurvey(user);
    await user.click(await screen.findByRole('button', { name: /문항 추가/ }));

    expect(await screen.findByText('문항 내용을 입력해 주세요.')).toBeInTheDocument();
    expect(mocked.createQuestion).not.toHaveBeenCalled();
  });

  it('문항 길이 오류는 write 없이 인라인으로 연결하고 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    const input = await screen.findByLabelText('새 문항 내용');
    fireEvent.change(input, { target: { value: '가'.repeat(4001) } });

    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    expect(mocked.createQuestion).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 4000자');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('문항 서버 필드 오류를 인라인으로 연결하고 입력값을 보존한다', async () => {
    const user = userEvent.setup();
    mocked.createQuestion.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'qstnCn', message: '중복된 문항입니다.' }] } },
    });
    renderPanel();
    await selectSurvey(user);
    const input = await screen.findByLabelText('새 문항 내용');
    await user.type(input, '보존할 문항');

    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    expect(await screen.findByText('중복된 문항입니다.')).toBeVisible();
    expect(input).toHaveValue('보존할 문항');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('[DIP B4 P6] 여러 개 고르기 문항은 최대 선택 수를 싣고, 순번은 가장 큰 순번 다음이다', async () => {
    mocked.createQuestion.mockResolvedValueOnce(CHILD_RESULT);
    // 중간 문항(2번)을 지운 뒤라 문항은 두 개지만 가장 큰 순번은 3이다 — '문항 수 + 1'(3)이면 겹친다.
    mocked.getQuestions.mockResolvedValue([
      { ...QUESTION_WITHOUT_ITEMS, srvyQstnSn: 1, qstnSn: 1 },
      { ...QUESTION_WITHOUT_ITEMS, srvyQstnSn: 3, qstnSn: 3 },
    ]);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.type(await screen.findByLabelText('새 문항 내용'), '관심 분야를 모두 고르세요');
    await user.selectOptions(screen.getByLabelText('선택 방식'), 'multiple');
    const maxChoice = screen.getByLabelText('최대 선택 수');
    await user.clear(maxChoice);
    await user.type(maxChoice, '3');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledTimes(1));
    const [, payload] = mocked.createQuestion.mock.calls[0]!;
    expect(payload).toEqual(expect.objectContaining({ qstnCn: '관심 분야를 모두 고르세요', maxChcCnt: 3 }));
    expect(payload.qstnSn).toBe(4);
  });

  it('[DIP B4 P6] 하나만 고르기가 기본이며 최대 선택 수 1 로 싣는다', async () => {
    mocked.createQuestion.mockResolvedValueOnce(CHILD_RESULT);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.type(await screen.findByLabelText('새 문항 내용'), '만족하십니까');
    expect(screen.queryByLabelText('최대 선택 수')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledTimes(1));
    expect(mocked.createQuestion.mock.calls[0]![1]).toEqual(expect.objectContaining({ maxChcCnt: 1 }));
  });

  it('🚨 글로 답하기를 고르면 주관식 유형으로 만든다 — 종전에는 화면이 늘 객관식만 만들었다 (2026-10-27)', async () => {
    mocked.createQuestion.mockResolvedValueOnce(CHILD_RESULT);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.type(await screen.findByLabelText('새 문항 내용'), '개선할 점을 적어 주세요');
    await user.selectOptions(screen.getByLabelText('선택 방식'), 'free-text');
    expect(screen.queryByLabelText('최대 선택 수')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledTimes(1));
    expect(mocked.createQuestion.mock.calls[0]![1]).toEqual(expect.objectContaining({ qstnTypeCd: '2', maxChcCnt: 1 }));
  });

  it('🚨 주관식 문항은 글로 답한다고 보이고 항목 추가를 내놓지 않는다 — 칸 없는 기존 문항은 답변 칸을 만들 수 있다', async () => {
    mocked.createItem.mockResolvedValueOnce(CHILD_RESULT);
    mocked.getQuestions.mockResolvedValue([
      { ...QUESTION_WITH_ITEM, qstnTypeCd: '2', qstnCn: '개선할 점', items: [{ ...QUESTION_WITH_ITEM.items[0], artclCn: '자유 응답' }] },
      { ...QUESTION_WITHOUT_ITEMS, srvyQstnSn: 302, qstnSn: 2, qstnTypeCd: '2', qstnCn: '칸 없는 주관식' },
    ] as any);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    expect(await screen.findByText('응답자는 이 문항에 글로 답합니다.')).toBeInTheDocument();
    expect(screen.getByText('답변 칸이 없어 응답자가 이 문항에 답할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /항목 추가/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '답변 칸 만들기' }));
    await waitFor(() => expect(mocked.createItem).toHaveBeenCalledTimes(1));
    expect(mocked.createItem.mock.calls[0]).toEqual([302, expect.objectContaining({ srvyQstnSn: 302, srvySn: 201, artclCn: '자유 응답' }), 3]);
  });

  it('답변 칸 만들기 연타는 한 번만 보내고, 실패를 표시한 뒤 다시 활성화한다', async () => {
    mocked.getQuestions.mockResolvedValue([{ ...QUESTION_WITHOUT_ITEMS, qstnTypeCd: '2' }] as never);
    let rejectCreate!: (reason: Error) => void;
    const addItem = mocked.createItem;
    addItem.mockReturnValueOnce(new Promise((_, reject) => { rejectCreate = reject; }));
    renderPanel();
    await selectSurvey(userEvent.setup());
    const button = await screen.findByRole('button', { name: '답변 칸 만들기' });
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(addItem).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await act(async () => { rejectCreate(new Error('답변 칸 생성 실패')); });
    expect(await screen.findByText('답변 칸 생성 실패')).toBeVisible();
    expect(button).toBeEnabled();
  });

  it('문항 pending 시작 전 동기 잠금으로 같은 submit을 한 번만 보낸다', async () => {
    let resolveCreate!: () => void;
    mocked.createQuestion.mockReturnValueOnce(new Promise((resolve) => {
      resolveCreate = () => resolve(CHILD_RESULT);
    }));
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    const input = await screen.findByLabelText('새 문항 내용');
    await user.type(input, '중복 방지 문항');
    const submit = screen.getByRole('button', { name: /문항 추가/ });
    const form = submit.closest('form');

    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    await act(async () => {
      resolveCreate();
    });
  });

  it('새 선택 항목에 직접 입력을 허용하고 다른 문항으로 옮기면 초기화한다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM, { ...QUESTION_WITH_ITEM, srvyQstnSn: 302, items: [] }] as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click((await screen.findAllByRole('button', { name: /항목 추가/ }))[0]!);
    const option = () => screen.getByRole('checkbox', { name: '기타 직접 입력 허용' });
    await user.click(option());
    confirmMock.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: /항목 추가/ }));
    expect(option()).toBeChecked();
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: '저장하지 않은 변경' }));
    await user.click(screen.getByRole('button', { name: /항목 추가/ }));
    expect(option()).not.toBeChecked();
    await user.click(option());
    await user.type(screen.getByLabelText('새 항목 내용'), '기타');
    await user.click(screen.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(mocked.createItem).toHaveBeenCalledWith(
      302, expect.objectContaining({ artclCn: '기타', etcAnsYn: 'Y' }), 3));
  });

  it('기존 선택 항목의 직접 입력 허용을 끄면 버전과 함께 저장한다', async () => {
    mocked.getQuestions.mockResolvedValue([{ ...QUESTION_WITH_ITEM,
      items: [{ ...QUESTION_WITH_ITEM.items[0], etcAnsYn: 'Y' }] }] as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click(await screen.findByRole('button', { name: '예 항목 수정' }));
    const checkbox = screen.getByRole('checkbox', { name: '기타 직접 입력 허용' });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(mocked.updateItem).toHaveBeenCalledWith(
      401, { artclCn: '예', artclSn: 1, etcAnsYn: 'N' }, 3));
  });

  it('내부 항목 form의 길이 오류도 write 없이 인라인 연결·첫 focus한다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITHOUT_ITEMS]);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click(await screen.findByRole('button', { name: /항목 추가/ }));
    const input = screen.getByLabelText('새 항목 내용');
    fireEvent.change(input, { target: { value: '가'.repeat(4001) } });

    await user.click(screen.getByRole('button', { name: '추가' }));

    expect(mocked.createItem).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 4000자');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('내부 항목 form의 서버 필드 오류를 귀속하고 값을 보존한다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITHOUT_ITEMS]);
    mocked.createItem.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'artclCn', message: '이미 존재하는 항목입니다.' }] } },
    });
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click(await screen.findByRole('button', { name: /항목 추가/ }));
    const input = screen.getByLabelText('새 항목 내용');
    await user.type(input, '보존할 항목');

    await user.click(screen.getByRole('button', { name: '추가' }));

    expect(await screen.findByText('이미 존재하는 항목입니다.')).toBeVisible();
    expect(input).toHaveValue('보존할 항목');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('내부 항목 form도 pending 시작 전 같은 submit을 한 번만 보낸다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITHOUT_ITEMS]);
    let rejectCreate!: (reason: unknown) => void;
    mocked.createItem.mockReturnValueOnce(new Promise<never>((_resolve, reject) => {
      rejectCreate = reject;
    }));
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click(await screen.findByRole('button', { name: /항목 추가/ }));
    await user.type(screen.getByLabelText('새 항목 내용'), '중복 방지 항목');
    const submit = screen.getByRole('button', { name: '추가' });
    const removeQuestion = screen.getByRole('button', { name: '만족하십니까 문항 삭제' });
    const form = submit.closest('form');

    act(() => {
      fireEvent.submit(form!);
      fireEvent.click(removeQuestion);
      fireEvent.submit(form!);
    });

    await waitFor(() => expect(mocked.createItem).toHaveBeenCalledTimes(1));
    expect(mocked.deleteQuestion).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled();
    expect(removeQuestion).toBeDisabled();
    await act(async () => {
      rejectCreate({
        response: { data: { errors: [{ field: 'artclCn', message: '항목 내용을 다시 확인해 주세요.' }] } },
      });
    });
    expect(await screen.findByText('항목 내용을 다시 확인해 주세요.')).toBeVisible();
    expect(screen.getByLabelText('새 항목 내용')).toHaveValue('중복 방지 항목');
    expect(screen.getByRole('button', { name: '취소' })).toBeEnabled();
  });

  it('문항 삭제도 같은 tick 중복 요청을 막고 pending 상태를 안내한다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITHOUT_ITEMS]);
    let rejectDelete!: (reason: unknown) => void;
    mocked.deleteQuestion.mockReturnValueOnce(new Promise<never>((_resolve, reject) => {
      rejectDelete = reject;
    }));
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    const remove = await screen.findByRole('button', { name: '만족하십니까 문항 삭제' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mocked.deleteQuestion).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '만족하십니까 문항 삭제 중' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '만족하십니까 문항 삭제 중' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectDelete(new Error('문항 삭제 권한이 없습니다.')));
    expect(await screen.findByText('문항 삭제 권한이 없습니다.')).toBeVisible();
  });

  it('항목 삭제도 같은 tick 중복 요청을 막고 실패 후 다시 조작할 수 있다', async () => {
    mocked.getQuestions.mockResolvedValue([{
      ...QUESTION_WITHOUT_ITEMS,
      items: [{
        srvyArtclSn: 401,
        srvyQstnSn: 301,
        srvySn: 201,
        artclSn: 1,
        artclCn: '예',
        etcAnsYn: 'N',
        srvyTmpltSn: 101,
        frstRgtrId: 'admin',
        crtDt: '2026-08-06T00:00:00',
        srvyVersion: 3,
      }],
    }]);
    let rejectDelete!: (reason: unknown) => void;
    mocked.deleteItem.mockReturnValueOnce(new Promise<never>((_resolve, reject) => {
      rejectDelete = reject;
    }));
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    const remove = await screen.findByRole('button', { name: '예 항목 삭제' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mocked.deleteItem).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '예 항목 삭제 중' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '예 항목 삭제 중' })).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectDelete(new Error('항목 삭제에 실패했습니다.')));
    expect(await screen.findByText('항목 삭제에 실패했습니다.')).toBeVisible();
    expect(screen.getByRole('button', { name: '예 항목 삭제' })).toBeEnabled();
  });

  // 문항·항목 삭제는 되돌릴 수 없다 — 설문지 삭제와 같은 확인창이 대상과 범위를 말하고, 거절하면 잠금만 풀고 보내지 않는다.
  it('문항 삭제는 대상 이름과 되돌릴 수 없다는 범위를 확인창으로 묻고, 거절하면 보내지 않는다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as never);
    mocked.deleteQuestion.mockResolvedValue(CHILD_RESULT);
    confirmMock.mockResolvedValue(false);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족하십니까 문항 삭제' }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    const options = confirmMock.mock.calls[0]![0];
    expect(options).toMatchObject({ title: '문항 삭제', confirmText: '삭제', variant: 'destructive' });
    expect(String(options.message)).toContain("'만족하십니까' 문항");
    expect(String(options.message)).toContain('선택 항목도 함께 사라지며 되돌릴 수 없습니다');
    expect(mocked.deleteQuestion).not.toHaveBeenCalled();

    // 거절은 잠금을 풀어 다시 누를 수 있다.
    confirmMock.mockResolvedValue(true);
    await user.click(screen.getByRole('button', { name: '만족하십니까 문항 삭제' }));
    await waitFor(() => expect(mocked.deleteQuestion).toHaveBeenCalledWith(201, 301, 3));
    expect(confirmMock).toHaveBeenCalledTimes(2);
  });

  it('선택 항목 삭제도 대상 이름과 함께 확인창으로 묻고, 거절하면 보내지 않는다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as never);
    mocked.deleteItem.mockResolvedValue(CHILD_RESULT);
    confirmMock.mockResolvedValue(false);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '예 항목 삭제' }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    const options = confirmMock.mock.calls[0]![0];
    expect(options).toMatchObject({ title: '선택 항목 삭제', confirmText: '삭제', variant: 'destructive' });
    expect(String(options.message)).toContain("'만족하십니까' 문항의 '예' 항목");
    expect(String(options.message)).toContain('되돌릴 수 없습니다');
    expect(mocked.deleteItem).not.toHaveBeenCalled();

    confirmMock.mockResolvedValue(true);
    await user.click(screen.getByRole('button', { name: '예 항목 삭제' }));
    await waitFor(() => expect(mocked.deleteItem).toHaveBeenCalledWith(401, 3));
  });

  // 조회 실패를 빈 목록으로 보이면 문항이 사라진 것처럼 읽힌다 — 실패를 알리고 다시 조회할 길을 준다.
  it('문항 조회가 실패하면 빈 목록 문구 대신 오류와 다시 시도를 보이고, 다시 시도하면 다시 조회한다', async () => {
    mocked.getQuestions
      .mockRejectedValueOnce(new Error('문항 목록 조회 실패'))
      .mockResolvedValue([QUESTION_WITH_ITEM] as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    const failure = await screen.findByTestId('error-state-display');
    expect(failure).toHaveAttribute('role', 'alert');
    expect(screen.queryByText('등록된 문항이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('새 문항 내용')).not.toBeInTheDocument();

    await user.click(within(failure).getByRole('button', { name: /다시 시도/ }));
    expect(await screen.findByText('만족하십니까')).toBeInTheDocument();
    expect(mocked.getQuestions).toHaveBeenCalledTimes(2);
  });

  it('앱 QueryClient(5xx 첫 로드를 오류 경계로 올리는 설정)에서도 문항 조회 실패는 패널 안에서 다룬다 — 고른 설문이 초기화되지 않는다', async () => {
    mocked.getQuestions.mockRejectedValue({ response: { status: 500, data: { code: 'C001', message: '서버 오류' } } });
    const user = userEvent.setup();
    renderPanel(createAppQueryClient());
    await selectSurvey(user);

    expect(await screen.findByTestId('error-state-display', {}, { timeout: 5000 })).toHaveAttribute('role', 'alert');
  });

  it('앱 QueryClient 에서 템플릿 선택지의 첫 503 은 오류 경계로 올리지 않고 등록 폼 아래에서 알리며, 다시 불러오면 지운다', async () => {
    mocked.getTemplateList.mockRejectedValueOnce({ response: { status: 503, data: { code: 'C001', message: '잠시 후 다시 시도' } } });
    const client = createAppQueryClient();
    client.setQueryDefaults(surveyKeys.adminTemplatesOptions(), { retry: false });
    const user = userEvent.setup();
    renderPanel(client);

    const failure = await screen.findByText('템플릿 목록을 불러오지 못했습니다.');
    expect(failure.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByText(/등록된 템플릿이 없습니다/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /설문지 등록/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByText('템플릿 목록을 불러오지 못했습니다.')).not.toBeInTheDocument());
    expect(mocked.getTemplateList).toHaveBeenCalledTimes(2);
  });

  it('템플릿 선택지를 읽는 동안에는 템플릿이 없다고 안내하지 않는다', async () => {
    mocked.getTemplateList.mockReturnValue(new Promise(() => undefined));
    renderPanel();

    expect(await screen.findByRole('button', { name: /설문지 등록/ })).toBeInTheDocument();
    expect(screen.queryByText(/등록된 템플릿이 없습니다/)).not.toBeInTheDocument();
  });

  it('문항을 불러오는 동안 상태 알림으로 알린다', async () => {
    mocked.getQuestions.mockReturnValue(new Promise(() => undefined));
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    const loading = await screen.findByText('문항을 불러오는 중입니다.');
    expect(loading.closest('[role="status"]')).not.toBeNull();
  });

  it('문항 추가 시 선택한 설문 ID 가 전달된다', async () => {
    const user = userEvent.setup();
    mocked.createQuestion.mockResolvedValue(CHILD_RESULT);
    renderPanel();

    await selectSurvey(user);
    await user.type(await screen.findByLabelText('새 문항 내용'), '재이용 의향');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    await waitFor(() =>
      expect(mocked.createQuestion).toHaveBeenCalledWith(201, expect.objectContaining({
        srvySn: 201,
        qstnCn: '재이용 의향',
      }), 3)
    );
  });

  it('실패 시 서버 메시지를 그대로 노출한다', async () => {
    const user = userEvent.setup();
    mocked.createQuestion.mockRejectedValue(new Error('권한이 없습니다.'));
    renderPanel();

    await selectSurvey(user);
    await user.type(await screen.findByLabelText('새 문항 내용'), '문항');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));

    expect(await screen.findByText('권한이 없습니다.')).toBeInTheDocument();
  });
});

/**
 * 설문지(tb_srvy) 등록·삭제 배선 계약.
 *
 * createSurvey·deleteSurvey 는 서버·프런트 서비스에 모두 있는데 **소비자가 0건**이었다.
 * 설문지를 만들 방법이 없으니 '설문 선택' 이 영영 비고, 그 아래 문항·응답자·통계가 전부
 * 죽는다 — 이 화면에서 사용자가 가장 먼저 막히는 지점이 바로 여기다.
 *
 * 삭제는 되돌릴 수 없다: 설문지를 지우면 문항·선택 항목과 이미 모인 응답이 함께 사라진다.
 * 확인 문구가 그 범위를 말하지 않으면 사용자는 무엇을 잃는지 모르고 누른다.
 */
describe('SurveyQuestionsPanel 설문지 등록·삭제', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockResolvedValue(true);
    mocked.getSurveyList.mockResolvedValue(SURVEYS as any);
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as any);
    mocked.createSurvey.mockResolvedValue({} as any);
    mocked.deleteSurvey.mockResolvedValue(undefined);
    mocked.getQuestions.mockResolvedValue([]);
  });

  it('제목과 템플릿을 채우면 설문지를 등록한다 — 종전에는 만들 경로가 없었다', async () => {
    renderPanel();

    // 템플릿 옵션은 비동기로 그려진다 — 보이지 않는 옵션은 고를 수 없다(아래 기간 시험과 같은 순서).
    await screen.findByRole('option', { name: '기본 템플릿' });
    fireEvent.change(await screen.findByLabelText('설문지 제목'), { target: { value: '2026 만족도' } });
    fireEvent.change(screen.getByLabelText('템플릿'), { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));

    await waitFor(() => expect(mocked.createSurvey).toHaveBeenCalledTimes(1));
    expect(mocked.createSurvey.mock.calls[0]![0]).toEqual({ srvyTtl: '2026 만족도', srvyTmpltSn: 11 });
  });

  it.each([
    ['시작 전', '2026-10-01', '2026-10-31', '20261001', '20261031'],
    ['진행 중', '2026-09-01', '2026-09-30', '20260901', '20260930'],
    ['종료', '2026-08-01', '2026-08-31', '20260801', '20260831'],
    ['종료일 없는', '2026-09-01', '', '20260901', undefined],
    ['시작일 없는', '', '2026-09-30', undefined, '20260930'],
  ])('설문 기간: %s 기간을 등록하면 API 날짜 형식으로 보낸다', async (_state, begin, end, storedBegin, storedEnd) => {
    renderPanel();
    await screen.findByRole('option', { name: '기본 템플릿' });
    fireEvent.change(screen.getByLabelText('설문지 제목'), { target: { value: '기간을 정한 설문' } });
    fireEvent.change(screen.getByLabelText('템플릿'), { target: { value: '11' } });
    fireEvent.change(screen.getByLabelText('설문 시작일'), { target: { value: begin } });
    fireEvent.change(screen.getByLabelText('설문 종료일'), { target: { value: end } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));

    await waitFor(() => expect(mocked.createSurvey).toHaveBeenCalledTimes(1));
    const payload = mocked.createSurvey.mock.calls[0]![0];
    expect(payload.srvyBgngYmd).toBe(storedBegin);
    expect(payload.srvyEndYmd).toBe(storedEnd);
    expect(screen.getByLabelText('설문 시작일')).toHaveValue('');
    expect(screen.getByLabelText('설문 종료일')).toHaveValue('');
  });

  it('설문 기간: 종료일이 시작일보다 이르면 등록을 막고 해당 입력으로 안내한다', async () => {
    renderPanel();
    await screen.findByRole('option', { name: '기본 템플릿' });
    fireEvent.change(screen.getByLabelText('설문지 제목'), { target: { value: '잘못된 기간' } });
    fireEvent.change(screen.getByLabelText('템플릿'), { target: { value: '11' } });
    fireEvent.change(screen.getByLabelText('설문 시작일'), { target: { value: '2026-10-31' } });
    fireEvent.change(screen.getByLabelText('설문 종료일'), { target: { value: '2026-10-01' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));

    expect(mocked.createSurvey).not.toHaveBeenCalled();
    expect(screen.getByLabelText('설문 종료일')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('종료일은 시작일과 같거나 뒤여야 합니다.').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('설문 시작일')).toHaveValue('2026-10-31');
  });

  it('설문 기간: 등록 실패 시 기간을 보존하고 날짜만 입력해도 이탈을 확인한다', async () => {
    const user = userEvent.setup();
    mocked.createSurvey.mockRejectedValue(new Error('등록 실패'));
    renderPanel();
    await screen.findByRole('option', { name: '기본 템플릿' });
    fireEvent.change(screen.getByLabelText('설문지 제목'), { target: { value: '새 설문' } });
    fireEvent.change(screen.getByLabelText('템플릿'), { target: { value: '11' } });
    fireEvent.change(screen.getByLabelText('설문 시작일'), { target: { value: '2026-10-01' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('등록 실패');
    expect(screen.getByLabelText('설문 시작일')).toHaveValue('2026-10-01');

    fireEvent.change(screen.getByLabelText('설문지 제목'), { target: { value: '' } });
    confirmMock.mockResolvedValue(false);
    await selectSurvey(user);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('설문 선택')).toHaveValue('');
  });

  it('제목이 비면 등록하지 않고 이유를 보여 준다', async () => {
    renderPanel();

    fireEvent.change(await screen.findByLabelText('템플릿'), { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));

    expect(await screen.findByText('설문지 제목을 입력해 주세요.')).toBeVisible();
    expect(mocked.createSurvey).not.toHaveBeenCalled();
  });

  it('템플릿을 고르지 않으면 등록하지 않는다 — 서버가 필수로 요구한다', async () => {
    renderPanel();

    fireEvent.change(await screen.findByLabelText('설문지 제목'), { target: { value: '제목만 있음' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));

    expect(await screen.findByText('템플릿을 선택해 주세요.')).toBeVisible();
    expect(mocked.createSurvey).not.toHaveBeenCalled();
  });

  it('템플릿이 하나도 없으면 먼저 만들어야 한다고 말한다 — 빈 셀렉트만 두지 않는다', async () => {
    mocked.getTemplateList.mockResolvedValue({ list: [], total: 0, page: 1, size: 100, totalPage: 0 } as any);
    renderPanel();

    expect(await screen.findByText('등록된 템플릿이 없습니다.', { exact: false })).toBeVisible();
  });

  it('설문지를 고르지 않으면 삭제할 수 없다', async () => {
    renderPanel();
    expect(await screen.findByRole('button', { name: '설문지 삭제' })).toBeDisabled();
  });

  it('삭제 확인은 문항과 응답까지 사라진다는 범위를 말한다', async () => {
    renderPanel();

    // 선택지는 조회 후에 채워진다 — 옵션이 렌더되기 전에 값을 바꾸면 select 가 무시한다.
    await screen.findByRole('option', { name: '만족도 조사' });
    fireEvent.change(screen.getByLabelText('설문 선택'), { target: { value: '201' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 삭제' }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    const message = String(confirmMock.mock.calls[0]![0].message);
    expect(message).toContain('만족도 조사');
    expect(message).toContain('응답이 함께 사라지며');
  });

  /**
   * 삭제 액션의 네 성질을 한 테스트에서 함께 증명한다 — 나눠 놓으면 조합이 깨져도 각각은 통과한다.
   */
  it('삭제 중에는 한 번만 보내고 상태를 드러내며, 실패 사유를 그대로 보여 준다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocked.deleteSurvey.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));

    renderPanel();
    // 선택지는 조회 후에 채워진다 — 옵션이 렌더되기 전에 값을 바꾸면 select 가 무시한다.
    await screen.findByRole('option', { name: '만족도 조사' });
    fireEvent.change(screen.getByLabelText('설문 선택'), { target: { value: '201' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 삭제' }));

    const pending = await screen.findByRole('button', { name: '삭제 중…' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');

    fireEvent.click(pending);
    expect(mocked.deleteSurvey).toHaveBeenCalledTimes(1);
    expect(mocked.deleteSurvey).toHaveBeenCalledWith(201, 3);

    const reads = mocked.getSurveyList.mock.calls.length;
    await act(async () => {
      rejectDelete({ response: { status: 409, data: { message: '연결된 응답이 있어 삭제할 수 없습니다.' } } });
    });
    await waitFor(() => expect(mocked.getSurveyList.mock.calls.length).toBeGreaterThan(reads));

    expect(await screen.findByText('연결된 응답이 있어 삭제할 수 없습니다.')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('연결된 응답이 있어 삭제할 수 없습니다.');
  });

  it('확인을 취소하면 삭제하지 않는다', async () => {
    confirmMock.mockResolvedValue(false);
    renderPanel();

    // 선택지는 조회 후에 채워진다 — 옵션이 렌더되기 전에 값을 바꾸면 select 가 무시한다.
    await screen.findByRole('option', { name: '만족도 조사' });
    fireEvent.change(screen.getByLabelText('설문 선택'), { target: { value: '201' } });
    fireEvent.click(screen.getByRole('button', { name: '설문지 삭제' }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(mocked.deleteSurvey).not.toHaveBeenCalled();
  });
});

describe('SurveyQuestionsPanel 수정 배선', () => {
  /*
    [2026-09-07] 2026-08-28 에 등록·삭제만 배선하고 update 3본은 남겨 뒀다 — 오타 하나를
    고치려면 지우고 다시 만들어야 했다(축 2 실측: 소비자 0).

    ⚠ 서버의 update 는 전부 전체 치환이므로 바꾸는 필드만 보내면 나머지가 null 이 된다.
    아래 단언들은 **바꾸지 않는 필드가 기존 값 그대로 함께 실려 가는지**를 고정한다 —
    그것이 이 배선의 안전 조건이다(외부인사 수정의 성별·구분 코드 왕복과 같은 함정).
  */
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as never);
    mocked.getSurveyList.mockResolvedValue(SURVEYS as never);
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as never);
    mocked.updateSurvey.mockResolvedValue(undefined as never);
    mocked.updateQuestion.mockResolvedValue(CHILD_RESULT);
    mocked.updateItem.mockResolvedValue(CHILD_RESULT);
  });

  it('설문 기간: 수정 시 저장 기간을 불러오고 변경한 기간과 나머지 필드를 함께 보낸다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click(screen.getByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    expect(screen.getByLabelText('설문 시작일 수정')).toHaveValue('2026-09-01');
    expect(screen.getByLabelText('설문 종료일 수정')).toHaveValue('2026-09-30');
    fireEvent.change(screen.getByLabelText('설문 시작일 수정'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('설문 종료일 수정'), { target: { value: '2026-10-31' } });
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    const [, payload] = mocked.updateSurvey.mock.calls[0]!;
    expect(payload).toEqual({
      srvyTtl: SURVEYS.list[0]!.srvyTtl,
      srvyTmpltSn: 11,
      srvyPrps: '서비스 개선',
      srvyWrtGdCn: '솔직하게 답해 주세요',
      srvyTrgt: '전 직원',
      srvyBgngYmd: '20261001',
      srvyEndYmd: '20261031',
      version: 3,
    });
    expect(() => parseGeneratedOperationRequest(updateSurveyOperation, payload)).not.toThrow();
  });

  it('설문 기간: 기존 기간을 명시적으로 비우면 열린 기간을 저장한다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click(screen.getByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    fireEvent.change(screen.getByLabelText('설문 시작일 수정'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('설문 종료일 수정'), { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    expect(mocked.updateSurvey.mock.calls[0]![1]).toMatchObject({ srvyBgngYmd: '', srvyEndYmd: '' });
  });

  it('설문 기간: 수정 순서 오류와 서버 실패에서도 입력을 보존한다', async () => {
    const user = userEvent.setup();
    mocked.updateSurvey.mockRejectedValue(new Error('기간 저장 실패'));
    renderPanel();
    await selectSurvey(user);
    await user.click(screen.getByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    fireEvent.change(screen.getByLabelText('설문 시작일 수정'), { target: { value: '2026-10-01' } });
    await user.click(screen.getByRole('button', { name: /저장/ }));
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
    expect(screen.getByLabelText('설문 종료일 수정')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(screen.getByLabelText('설문 종료일 수정'), { target: { value: '2026-10-31' } });
    await user.click(screen.getByRole('button', { name: /저장/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('기간 저장 실패');
    expect(screen.getByLabelText('설문 시작일 수정')).toHaveValue('2026-10-01');
    expect(screen.getByLabelText('설문 종료일 수정')).toHaveValue('2026-10-31');
  });

  it('설문지 제목 수정은 나머지 6필드를 기존 값 그대로 함께 보낸다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    const input = await screen.findByLabelText('설문지 제목 수정');
    expect(input).toHaveValue('만족도 조사');
    await user.clear(input);
    await user.type(input, '만족도 조사 2026');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    expect(mocked.updateSurvey).toHaveBeenCalledWith(201, {
      srvyTtl: '만족도 조사 2026',
      srvyPrps: '서비스 개선',
      srvyWrtGdCn: '솔직하게 답해 주세요',
      srvyBgngYmd: '20260901',
      srvyEndYmd: '20260930',
      srvyTrgt: '전 직원',
      srvyTmpltSn: 11,
      version: 3,
    });
  });

  it('문항 수정은 순번·유형·최대선택수를 그대로 되돌려 보낸다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: /문항 수정$/ }));
    const input = await screen.findByLabelText('문항 내용');
    await user.clear(input);
    await user.type(input, '수정된 문항');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateQuestion).toHaveBeenCalledTimes(1));
    const [srvySn, srvyQstnSn, body, srvyVersion] = mocked.updateQuestion.mock.calls[0]!;
    expect(srvySn).toBe(201);
    expect(srvyQstnSn).toBe(QUESTION_WITH_ITEM.srvyQstnSn);
    expect(srvyVersion).toBe(3);
    expect(body).toMatchObject({
      qstnCn: '수정된 문항',
      qstnSn: QUESTION_WITH_ITEM.qstnSn,
      qstnTypeCd: QUESTION_WITH_ITEM.qstnTypeCd,
    });
  });

  it('빈 내용은 저장하지 않는다 — 전체 치환이라 빈 값이 그대로 저장된다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    await user.clear(await screen.findByLabelText('설문지 제목 수정'));
    await user.click(screen.getByRole('button', { name: /저장/ }));

    // 표준 검증(useManualFormValidation + zod)이 스키마 메시지를 낸다.
    expect(await screen.findByText('설문지 제목을 입력해 주세요.')).toBeInTheDocument();
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
  });

  it('취소하면 sink 를 부르지 않고 편집을 닫는다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    await user.click(screen.getByRole('button', { name: /취소/ }));

    await waitFor(() => expect(screen.queryByLabelText('설문지 제목 수정')).toBeNull());
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
  });

  it('다른 문항의 항목 추가로 이동할 때 취소하면 입력 중인 항목을 유지한다', async () => {
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM, { ...QUESTION_WITH_ITEM, srvyQstnSn: 302, qstnCn: '두 번째 문항', items: [] }] as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await user.click((await screen.findAllByRole('button', { name: /항목 추가/ }))[0]!);
    fireEvent.change(screen.getByLabelText('새 항목 내용'), { target: { value: '보존할 항목' } });
    confirmMock.mockResolvedValueOnce(false);
    await user.click(screen.getByRole('button', { name: /항목 추가/ }));
    expect(screen.getByLabelText('새 항목 내용')).toHaveValue('보존할 항목');
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: '저장하지 않은 변경' }));
    confirmMock.mockResolvedValueOnce(true);
    await user.click(screen.getByRole('button', { name: /항목 추가/ }));
    await waitFor(() => expect(screen.getByLabelText('새 항목 내용')).toHaveValue(''));
    expect(screen.getByLabelText('새 항목 내용').closest('li')).toHaveTextContent('두 번째 문항');
    expect(mocked.createItem).not.toHaveBeenCalled();
  });

  it('저장 실패는 화면에 드러내고 편집 상태를 유지한다', async () => {
    mocked.updateSurvey.mockRejectedValue(new Error('설문 서버 오류'));
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    const input = await screen.findByLabelText('설문지 제목 수정');
    await user.clear(input);
    await user.type(input, '새 제목');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('설문 서버 오류');
    // 입력을 잃지 않는다 — 다시 타이핑하게 만들지 않는다.
    expect(screen.getByLabelText('설문지 제목 수정')).toHaveValue('새 제목');
  });
});
describe('SurveyQuestionsPanel 전체 치환 왕복의 null 안전', () => {
  /*
    [2026-09-12] 요청·응답 스키마 **방향 비대칭** 회귀 계약.

    생성 계약은 스키마가 명시한 nullable 은 요청·응답 모두 따르고, 선언이 없으면 응답의 선택 필드에만 `null` 을 더 허용한다. 그래서 그런 필드가
    요청에서는 `z.string().optional()`(null 거부), 응답에서는 `.optional().nullable()` 이다.
    화면이 상세·목록에서 읽은 값을 전체 치환 PUT 에 되돌려 싣는 이 저장소의 왕복 패턴은,
    **그 값이 null 인 행**에서 `parseGeneratedOperationRequest` 에 걸려 HTTP 요청 전에 죽는다.

    아래 픽스처의 null 은 꾸며 낸 값이 아니라 **이 화면의 등록 경로가 실제로 만드는 행**이다 —
    등록 폼이 보내지 않는 필드를 서버 insert 가 dto 값(=null) 그대로 저장한다. 즉 이 화면으로
    만든 설문지·문항·항목은 이후 어떤 수정도 받지 못했다.

    ⚠ 서비스가 모킹돼 있어 진짜 방어선(요청 스키마 파싱)이 테스트에서 건너뛰어진다 —
    그래서 전달된 본문을 직접 `parseGeneratedOperationRequest` 에 태운다.
  */

  /** 등록 폼이 제목·템플릿만 보내 나머지 5필드가 null 로 저장된 설문지. */
  const NULL_SURVEYS = {
    list: [{
      srvySn: 201,
      srvyTtl: '만족도 조사',
      srvyPrps: null,
      srvyWrtGdCn: null,
      srvyBgngYmd: null,
      srvyEndYmd: null,
      srvyTrgt: null,
      srvyTmpltSn: 11,
    }],
    total: 1,
    page: 1,
    size: 100,
    totalPage: 1,
  };

  /**
   * maxChcCnt 만 null 인 문항(등록 폼이 순번·유형은 보내고 최대선택수는 보내지 않는다).
   * 항목 2개는 대조군이다 — 하나는 등록이 만든 null 쌍, 하나는 값이 있는 행.
   */
  const NULL_QUESTION = {
    srvyQstnSn: 301,
    srvySn: 201,
    qstnSn: 1,
    qstnTypeCd: '1',
    qstnCn: '만족하십니까',
    maxChcCnt: null,
    srvyTmpltSn: 11,
    items: [
      { srvyArtclSn: 401, srvyQstnSn: 301, srvySn: 201, artclSn: null, artclCn: '등록으로 만든 항목', etcAnsYn: null, srvyVersion: 3 },
      { srvyArtclSn: 402, srvyQstnSn: 301, srvySn: 201, artclSn: 2, artclCn: '값이 있는 항목', etcAnsYn: 'N', srvyVersion: 3 },
    ],
    srvyVersion: 3,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockResolvedValue(true);
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as never);
    mocked.getSurveyList.mockResolvedValue(NULL_SURVEYS as never);
    mocked.getQuestions.mockResolvedValue([NULL_QUESTION] as never);
    mocked.updateSurvey.mockResolvedValue(undefined as never);
    mocked.updateQuestion.mockResolvedValue(CHILD_RESULT);
    mocked.updateItem.mockResolvedValue(CHILD_RESULT);
  });

  it('설문지 제목 수정은 기존 null 을 요청에 싣지 않는다 — 등록으로 만든 설문지도 고칠 수 있다', async () => {
    // 픽스처가 실제로 null 을 품고 있어야 "안 실렸다"가 증거가 된다.
    const source = NULL_SURVEYS.list[0]!;
    expect(Object.entries(source).filter(([, v]) => v === null).map(([k]) => k))
      .toEqual(['srvyPrps', 'srvyWrtGdCn', 'srvyBgngYmd', 'srvyEndYmd', 'srvyTrgt']);

    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    const input = await screen.findByLabelText('설문지 제목 수정');
    await user.clear(input);
    await user.type(input, '만족도 조사 2026');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    const [srvySn, body] = mocked.updateSurvey.mock.calls[0]!;
    expect(srvySn).toBe(201);
    expect(Object.values(body)).not.toContain(null);
    // 편집한 값과, 비대칭이 아니라 그대로 실리는 srvyTmpltSn 은 살아 있어야 한다.
    expect(body).toMatchObject({ srvyTtl: '만족도 조사 2026', srvyTmpltSn: 11 });
    // 모킹이 건너뛴 진짜 방어선을 직접 태운다 — 실제 클라이언트가 요청 전에 걸던 검사다.
    expect(() => parseGeneratedOperationRequest(updateSurveyOperation, body)).not.toThrow();
  });

  it('설문지 수정은 값이 있는 필드를 그대로 왕복시킨다 — 전체 치환이라 빠뜨리면 지워진다', async () => {
    mocked.getSurveyList.mockResolvedValue(SURVEYS as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '만족도 조사 제목·기간 수정' }));
    const input = await screen.findByLabelText('설문지 제목 수정');
    await user.clear(input);
    await user.type(input, '만족도 조사 2026');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    const [, body] = mocked.updateSurvey.mock.calls[0]!;
    expect(body).toEqual({
      srvyTtl: '만족도 조사 2026',
      srvyPrps: '서비스 개선',
      srvyWrtGdCn: '솔직하게 답해 주세요',
      srvyBgngYmd: '20260901',
      srvyEndYmd: '20260930',
      srvyTrgt: '전 직원',
      srvyTmpltSn: 11,
      version: 3,
    });
    expect(() => parseGeneratedOperationRequest(updateSurveyOperation, body)).not.toThrow();
  });

  it('문항 수정은 null maxChcCnt 를 싣지 않고 값이 있는 순번·유형은 왕복시킨다', async () => {
    expect(NULL_QUESTION.maxChcCnt).toBeNull();

    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: /문항 수정$/ }));
    const input = await screen.findByLabelText('문항 내용');
    await user.clear(input);
    await user.type(input, '수정된 문항');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateQuestion).toHaveBeenCalledTimes(1));
    const [, srvyQstnSn, body, srvyVersion] = mocked.updateQuestion.mock.calls[0]!;
    expect(srvyQstnSn).toBe(301);
    expect(Object.values(body)).not.toContain(null);
    expect(body).not.toHaveProperty('maxChcCnt');
    expect(body).toEqual({ qstnCn: '수정된 문항', qstnSn: 1, qstnTypeCd: '1' });
    // 서비스가 본문에 설문 버전을 더해 보낸다(SurveyAdminService.updateQuestion) — 보내는 그대로 계약에 태운다.
    expect(() => parseGeneratedOperationRequest(updateQuestionOperation, { ...body, srvyVersion })).not.toThrow();
  });

  it('선택 항목 수정은 등록이 남긴 null 순번·기타답변여부를 싣지 않는다', async () => {
    const created = NULL_QUESTION.items[0];
    expect([created!.artclSn, created!.etcAnsYn]).toEqual([null, null]);

    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '등록으로 만든 항목 항목 수정' }));
    const input = await screen.findByLabelText('선택 항목 내용');
    await user.clear(input);
    await user.type(input, '수정된 항목');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateItem).toHaveBeenCalledTimes(1));
    const [srvyArtclSn, body, srvyVersion] = mocked.updateItem.mock.calls[0]!;
    expect(srvyArtclSn).toBe(401);
    expect(Object.values(body)).not.toContain(null);
    expect(body).toEqual({ artclCn: '수정된 항목' });
    expect(() => parseGeneratedOperationRequest(updateItemOperation, { ...body, srvyVersion })).not.toThrow();
  });

  it('선택 항목 수정은 값이 있는 순번·기타답변여부를 그대로 왕복시킨다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '값이 있는 항목 항목 수정' }));
    const input = await screen.findByLabelText('선택 항목 내용');
    await user.clear(input);
    await user.type(input, '수정된 항목');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateItem).toHaveBeenCalledTimes(1));
    const [srvyArtclSn, body, srvyVersion] = mocked.updateItem.mock.calls[0]!;
    expect(srvyArtclSn).toBe(402);
    expect(body).toEqual({ artclCn: '수정된 항목', artclSn: 2, etcAnsYn: 'N' });
    expect(() => parseGeneratedOperationRequest(updateItemOperation, { ...body, srvyVersion })).not.toThrow();
  });

  it('같은 문항에 동명 선택 항목을 추가하거나 수정하면 요청 없이 인라인 오류를 보인다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: /항목 추가/ }));
    const createInput = await screen.findByLabelText('새 항목 내용');
    await user.type(createInput, ' 값이 있는 항목 ');
    await user.click(screen.getByRole('button', { name: '추가' }));
    expect((await screen.findAllByText(/동일한 이름의 선택 항목/)).length).toBeGreaterThanOrEqual(1);
    expect(createInput).toHaveAttribute('aria-invalid', 'true');
    expect(mocked.createItem).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(screen.getByRole('button', { name: '등록으로 만든 항목 항목 수정' }));
    const editInput = await screen.findByLabelText('선택 항목 내용');
    await user.clear(editInput);
    await user.type(editInput, '값이 있는 항목');
    await user.click(screen.getByRole('button', { name: /저장/ }));
    expect((await screen.findAllByText(/동일한 이름의 선택 항목/)).length).toBeGreaterThanOrEqual(1);
    expect(editInput).toHaveAttribute('aria-invalid', 'true');
    expect(mocked.updateItem).not.toHaveBeenCalled();
  });
});

/*
 * [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다.
 * 이 패널은 조회 권한만으로 들어올 수 있어, 종전에는 등록·복제·수정·삭제가 모두 보였고 누른 뒤에야 403 을 만났다.
 */
describe('SurveyQuestionsPanel 쓰기 권한 표시', () => {
  // 아이콘에 aria-hidden 이 없는 두 버튼(문항 추가·항목 추가)은 접근 가능한 이름에 아이콘 이름이 섞여 정규식으로 찾는다.
  const WRITE_BUTTONS: Record<'create' | 'update' | 'remove', (string | RegExp)[]> = {
    create: ['설문지 등록', '만족도 조사 복제', /문항 추가/, /항목 추가/],
    update: ['만족도 조사 제목·기간 수정', '만족하십니까 문항 수정', '예 항목 수정'],
    remove: ['설문지 삭제', '만족하십니까 문항 삭제', '예 항목 삭제'],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSurveyList.mockResolvedValue(SURVEYS as any);
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as any);
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as any);
  });

  it('쓰기 권한이 없으면 등록·복제·수정·삭제를 보이지 않는다 — 문항과 항목은 그대로 읽힌다', async () => {
    auth.permissions = [];
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    expect(await screen.findByText('만족하십니까')).toBeInTheDocument();
    expect(screen.getByText('예')).toBeInTheDocument();
    for (const name of [...WRITE_BUTTONS.create, ...WRITE_BUTTONS.update, ...WRITE_BUTTONS.remove]) {
      expect(screen.queryByRole('button', { name }), String(name)).not.toBeInTheDocument();
    }
    expect(screen.queryByLabelText('설문지 제목')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('새 문항 내용')).not.toBeInTheDocument();
  });

  it('권한은 동작마다 따로 본다 — 수정 권한만 있으면 수정 버튼만 보인다', async () => {
    auth.permissions = ['SURVEY_UPDATE_ALL'];
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await screen.findByText('만족하십니까');
    for (const name of WRITE_BUTTONS.update) {
      expect(screen.getByRole('button', { name }), String(name)).toBeInTheDocument();
    }
    for (const name of [...WRITE_BUTTONS.create, ...WRITE_BUTTONS.remove]) {
      expect(screen.queryByRole('button', { name }), String(name)).not.toBeInTheDocument();
    }
  });

  it('모든 쓰기 권한이 있으면 버튼이 모두 보인다 — 위 두 판정이 버튼 이름 오타로 통과한 것이 아니다', async () => {
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await screen.findByText('만족하십니까');
    for (const name of [...WRITE_BUTTONS.create, ...WRITE_BUTTONS.update, ...WRITE_BUTTONS.remove]) {
      expect(screen.getByRole('button', { name }), String(name)).toBeInTheDocument();
    }
  });
});

describe('SurveyQuestionsPanel cache invalidation contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.getSurveyList.mockResolvedValue(SURVEYS as any);
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as any);
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as any);
    mocked.createSurvey.mockResolvedValue(undefined as any);
  });

  it('설문지 등록 시 템플릿 선택지 캐시를 루트 아래에 두고 허브 요약·통계 탭 캐시(adminSurveysRoot)를 함께 무효화한다', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    });
    queryClient.setQueryData(surveyKeys.adminSurveysSummary(), { list: [], total: 1 });
    queryClient.setQueryData(surveyKeys.adminSurveysStatsTab(), { list: [], total: 1 });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const user = userEvent.setup();
    renderPanel(queryClient);

    await screen.findByRole('option', { name: '기본 템플릿' });
    expect(queryClient.getQueryCache().find({ queryKey: surveyKeys.adminTemplatesOptions(), exact: true })).toBeDefined();

    await user.type(screen.getByLabelText('설문지 제목'), '신규 설문');
    await user.selectOptions(screen.getByLabelText('템플릿'), '11');
    await user.click(screen.getByRole('button', { name: '설문지 등록' }));

    await waitFor(() => expect(mocked.createSurvey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: surveyKeys.adminSurveysRoot }));
    expect(queryClient.getQueryState(surveyKeys.adminSurveysSummary())?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(surveyKeys.adminSurveysStatsTab())?.isInvalidated).toBe(true);
  });
});

/*
  문항·선택 항목에는 버전이 없어 설문 머리의 버전으로 대조한다(서버 SurveyService.touchSurvey). 화면은 목록 행의 버전을 싣고, 쓰기가
  끝나면 문항과 설문지 목록을 다시 읽은 뒤에 잠금을 푼다. 편집은 연 때의 버전을 붙잡는다 — 그 사이 다른 관리자의 변경이 다시 읽혀도
  그 버전으로 바꾸지 않는다(조용한 덮어쓰기 방지). 이 화면의 쓰기가 올린 버전만 서버가 돌려준 값으로 옮긴다.
*/
describe('SurveyQuestionsPanel 설문 버전', () => {
  const surveysAt = (version: number) => ({ ...SURVEYS, list: [{ ...SURVEYS.list[0]!, version }] });
  /** 문항 목록 응답 — 문항과 항목이 그 목록을 읽을 때의 설문 버전을 함께 싣는다. */
  const questionsAt = (version: number) => [{
    ...QUESTION_WITH_ITEM,
    srvyVersion: version,
    items: QUESTION_WITH_ITEM.items.map((item) => ({ ...item, srvyVersion: version })),
  }];

  beforeEach(() => {
    // 앞 시험이 중간에 실패해 남긴 1회용 응답(mockResolvedValueOnce)이 다음 시험으로 새지 않게 구현까지 비운다.
    vi.resetAllMocks();
    confirmMock.mockResolvedValue(true);
    mocked.getTemplateList.mockResolvedValue(TEMPLATES as never);
    mocked.getSurveyList.mockResolvedValue(surveysAt(3) as never);
    mocked.getQuestions.mockResolvedValue([QUESTION_WITH_ITEM] as never);
    mocked.getSurvey.mockImplementation(async (srvySn: number) => ({ ...SURVEYS.list[0]!, srvySn, version: 3 }) as never);
    for (const write of [mocked.createQuestion, mocked.updateQuestion, mocked.deleteQuestion,
      mocked.createItem, mocked.updateItem, mocked.deleteItem]) {
      write.mockResolvedValue(CHILD_RESULT);
    }
  });

  it('하위 쓰기는 문항 목록이 실은 버전을 싣고, 문항 목록을 다시 읽은 뒤에야 잠금을 풀어 다음 쓰기가 오른 버전을 싣는다', async () => {
    mocked.createQuestion.mockResolvedValueOnce({ id: 501, srvyVersion: 4 });
    let releaseRefetch!: () => void;
    mocked.getQuestions.mockResolvedValueOnce(questionsAt(3) as never)
      .mockReturnValueOnce(new Promise((resolve) => { releaseRefetch = () => resolve(questionsAt(4) as never); }))
      .mockResolvedValue(questionsAt(4) as never);
    mocked.getSurveyList.mockResolvedValueOnce(surveysAt(3) as never).mockResolvedValue(surveysAt(4) as never);
    mocked.deleteItem.mockResolvedValueOnce({ id: 401, srvyVersion: 5 });
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.type(await screen.findByLabelText('새 문항 내용'), '재이용 의향');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));
    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledWith(201, expect.objectContaining({ qstnCn: '재이용 의향' }), 3));
    // 다시 읽기가 끝나기 전에는 잠금을 쥔다 — 풀면 다음 쓰기가 낡은 버전(3)을 싣고 자기 저장에 409 를 받는다.
    await waitFor(() => expect(mocked.getQuestions).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: /문항 추가/ })).toBeDisabled();
    // 공개 전환도 같은 다시 읽기를 기다린다 — 설문지 목록의 버전(3)이 자기 저장보다 낡았을 수 있다.
    expect(screen.getByRole('button', { name: '공개 중단' })).toBeDisabled();

    await act(async () => { releaseRefetch(); });
    await waitFor(() => expect(screen.getByRole('button', { name: /문항 추가/ })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: '예 항목 삭제' }));
    await waitFor(() => expect(mocked.deleteItem).toHaveBeenCalledWith(401, 4));
  });

  it('편집 중 다른 관리자의 변경으로 버전이 다시 읽혀도 편집을 연 때의 버전으로 저장한다 — 서버가 409 로 막는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    renderPanel(queryClient);
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: /문항 수정$/ }));
    mocked.getSurveyList.mockResolvedValue(surveysAt(7) as never);
    mocked.getQuestions.mockResolvedValue(questionsAt(7) as never);
    await act(async () => { await queryClient.invalidateQueries(); });
    const input = await screen.findByLabelText('문항 내용');
    await user.clear(input);
    await user.type(input, '고친 문항');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateQuestion).toHaveBeenCalledTimes(1));
    expect(mocked.updateQuestion.mock.calls[0]![3]).toBe(3);
  });

  it('편집 중 이 화면의 다른 쓰기가 버전을 올리면 서버가 돌려준 버전으로 저장한다', async () => {
    mocked.deleteItem.mockResolvedValueOnce({ id: 401, srvyVersion: 4 });
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: /문항 수정$/ }));
    mocked.getSurveyList.mockResolvedValue(surveysAt(4) as never);
    mocked.getQuestions.mockResolvedValue(questionsAt(4) as never);
    await user.click(screen.getByRole('button', { name: '예 항목 삭제' }));
    await waitFor(() => expect(mocked.deleteItem).toHaveBeenCalledWith(401, 3));
    await waitFor(() => expect(screen.getByRole('button', { name: '예 항목 삭제' })).toBeEnabled());
    const input = await screen.findByLabelText('문항 내용');
    await user.clear(input);
    await user.type(input, '고친 문항');
    await user.click(screen.getByRole('button', { name: /저장/ }));

    await waitFor(() => expect(mocked.updateQuestion).toHaveBeenCalledTimes(1));
    expect(mocked.updateQuestion.mock.calls[0]![3]).toBe(4);
  });

  it('다른 관리자가 먼저 고쳐 409 로 거부되면 사유를 보이고 문항과 설문지 목록을 다시 읽는다', async () => {
    mocked.deleteItem.mockRejectedValueOnce({
      response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.' } },
    });
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await screen.findByRole('button', { name: '예 항목 삭제' });
    const questionsBefore = mocked.getQuestions.mock.calls.length;
    const surveysBefore = mocked.getSurveyList.mock.calls.length;

    await user.click(screen.getByRole('button', { name: '예 항목 삭제' }));

    expect(await screen.findByText('다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.')).toBeVisible();
    await waitFor(() => expect(mocked.getQuestions.mock.calls.length).toBeGreaterThan(questionsBefore));
    await waitFor(() => expect(mocked.getSurveyList.mock.calls.length).toBeGreaterThan(surveysBefore));
  });

  /*
    설문지 목록만 다시 읽히는 경로(새 설문지 등록·사본 선택)가 있다. 그 사이 다른 관리자가 문항을 고쳐 버전이 앞서면, 화면의 문항은
    그 전 내용인데 목록의 버전은 새 값이다 — 목록의 버전을 실으면 낡은 내용으로 다른 관리자의 변경을 409 없이 덮는다.
  */
  it('설문지 목록만 앞선 버전으로 다시 읽혀도 문항·항목 쓰기는 화면 문항과 같은 응답의 버전을 싣는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    renderPanel(queryClient);
    await selectSurvey(user);
    await screen.findByRole('button', { name: '예 항목 삭제' });

    mocked.getSurveyList.mockResolvedValue(surveysAt(4) as never);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot }); });
    const questionCalls = mocked.getQuestions.mock.calls.length;

    await user.click(screen.getByRole('button', { name: /문항 수정$/ }));
    const input = await screen.findByLabelText('문항 내용');
    await user.clear(input);
    await user.type(input, '낡은 내용 위에 고친 문항');
    await user.click(screen.getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(mocked.updateQuestion).toHaveBeenCalledTimes(1));
    expect(mocked.updateQuestion.mock.calls[0]![3]).toBe(3);
    expect(questionCalls).toBe(1);
  });

  it('설문지 목록만 앞선 버전으로 다시 읽혀도 문항 추가와 항목 삭제는 문항 목록의 버전을 싣는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    renderPanel(queryClient);
    await selectSurvey(user);
    await screen.findByRole('button', { name: '예 항목 삭제' });
    mocked.getSurveyList.mockResolvedValue(surveysAt(4) as never);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot }); });

    await user.type(screen.getByLabelText('새 문항 내용'), '더하는 문항');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));
    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledWith(201, expect.anything(), 3));
    await waitFor(() => expect(screen.getByRole('button', { name: '예 항목 삭제' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: '예 항목 삭제' }));
    await waitFor(() => expect(mocked.deleteItem).toHaveBeenCalledWith(401, 3));
  });

  /*
    원본 설문에 문항을 더하는 응답이 늦는 동안 복제하면 화면은 사본을 고른다. 사본의 제목 편집을 연 뒤 원본의 0→1 응답이 오면,
    보낸 버전 숫자만 비교해서는 사본의 편집 버전까지 1 로 옮겨 그 사이 다른 관리자가 고친 사본을 409 없이 덮는다.
  */
  it('다른 설문에 보낸 쓰기의 응답은 연 편집의 버전을 옮기지 않는다', async () => {
    const original = { ...SURVEYS.list[0]!, version: 0 };
    const copy = { ...SURVEYS.list[0]!, srvySn: 305, srvyTtl: '만족도 조사 사본', version: 0 };
    mocked.getSurveyList.mockResolvedValue({ ...SURVEYS, list: [original, copy], total: 2 } as never);
    mocked.getQuestions.mockImplementation(async (srvySn: number) => (srvySn === 201 ? questionsAt(0) : []) as never);
    mocked.copySurvey.mockResolvedValueOnce(305);
    mocked.updateSurvey.mockResolvedValue(undefined as never);
    let answerOriginal!: () => void;
    mocked.createQuestion.mockReturnValueOnce(new Promise((resolve) => {
      answerOriginal = () => resolve({ id: 501, srvyVersion: 1 });
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    renderPanel(queryClient);
    await selectSurvey(user);

    await user.type(await screen.findByLabelText('새 문항 내용'), '원본에 더하는 문항');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));
    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledWith(201, expect.anything(), 0));

    await user.click(screen.getByRole('button', { name: '만족도 조사 복제' }));
    await screen.findByRole('dialog', { name: '설문 복제' });
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(/시작일/), { target: { value: '2026-10-01' } });
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(/종료일/), { target: { value: '2026-10-31' } });
    await user.click(screen.getByRole('button', { name: '복제' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '설문 복제' })).not.toBeInTheDocument());
    await user.click(await screen.findByRole('button', { name: '만족도 조사 사본 제목·기간 수정' }));
    // 원본의 문항 캐시도 돌려받을 버전(1)을 실어 캐시 대조를 지나게 한다 — 사본의 편집은 설문 번호 대조만이 지킨다.
    queryClient.setQueryData(surveyKeys.adminQuestions(201), { questions: questionsAt(1), srvyVersion: 1 });
    await act(async () => { answerOriginal(); });
    await waitFor(() => expect(mocked.getQuestions).toHaveBeenCalledWith(305));

    const input = await screen.findByLabelText('설문지 제목 수정');
    await user.clear(input);
    await user.type(input, '사본 제목');
    await user.click(screen.getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    expect(mocked.updateSurvey.mock.calls[0]![0]).toBe(305);
    expect(mocked.updateSurvey.mock.calls[0]![1]).toMatchObject({ srvyTtl: '사본 제목', version: 0 });
  });

  it('공개 전환이 409 로 거부되면 문항과 설문지 목록을 다시 읽는다', async () => {
    mocked.updateSurvey.mockRejectedValueOnce({
      response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.' } },
    });
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    await screen.findByRole('button', { name: '예 항목 삭제' });
    const questionsBefore = mocked.getQuestions.mock.calls.length;
    const surveysBefore = mocked.getSurveyList.mock.calls.length;

    await user.click(screen.getByRole('button', { name: '공개 중단' }));

    expect(await screen.findByText('다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.')).toBeVisible();
    await waitFor(() => expect(mocked.getQuestions.mock.calls.length).toBeGreaterThan(questionsBefore));
    await waitFor(() => expect(mocked.getSurveyList.mock.calls.length).toBeGreaterThan(surveysBefore));
  });

  /*
    선택지를 더하면 서버가 순번이 빈 옛 선택지를 1부터 다시 매긴다. 더하기 응답을 받자마자 연 편집의 버전을 옮기면, 다시 읽기가 끝나기
    전에 저장한 편집이 화면에 남은 옛 순번을 새 버전에 실어 서버가 매긴 순번을 덮는다.
  */
  it('이 화면의 쓰기가 올린 버전은 다시 읽기가 끝난 뒤에야 연 편집으로 옮긴다', async () => {
    mocked.createItem.mockResolvedValueOnce({ id: 402, srvyVersion: 4 });
    let releaseRefetch!: () => void;
    mocked.getQuestions.mockResolvedValueOnce(questionsAt(3) as never)
      .mockReturnValueOnce(new Promise((resolve) => { releaseRefetch = () => resolve(questionsAt(4) as never); }))
      .mockResolvedValue(questionsAt(4) as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '예 항목 수정' }));
    await user.click(screen.getByRole('button', { name: /항목 추가/ }));
    await user.type(screen.getByLabelText('새 항목 내용'), '아니오');
    await user.click(screen.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(mocked.createItem).toHaveBeenCalledWith(301, expect.objectContaining({ artclCn: '아니오' }), 3));
    await waitFor(() => expect(mocked.getQuestions).toHaveBeenCalledTimes(2));

    const input = screen.getByLabelText('선택 항목 내용');
    await user.clear(input);
    await user.type(input, '고친 항목');
    await user.click(screen.getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(mocked.updateItem).toHaveBeenCalledTimes(1));
    // 다시 읽기 전의 행으로 저장하면 연 때의 버전(3)을 실어 서버가 409 로 막는다.
    expect(mocked.updateItem.mock.calls[0]![2]).toBe(3);
    await act(async () => { releaseRefetch(); });
  });

  /*
    설문지 목록만 다시 읽혀 그 버전이 앞서면, 공개 요청이 그 버전을 실어 성공한다 — 화면의 문항은 그 전 내용이라 관리자가 확인하지 않은
    문항이 응답자에게 공개된다.
  */
  it('공개는 화면 문항의 버전과 설문지 행의 버전이 다르면 보내지 않고 두 목록을 다시 읽은 뒤 다시 확인받는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const draft = (version: number) => ({ ...SURVEYS, list: [{ ...SURVEYS.list[0]!, rlsYn: 'N', version }] });
    mocked.getSurveyList.mockResolvedValue(draft(3) as never);
    mocked.updateSurvey.mockResolvedValue(undefined as never);
    const user = userEvent.setup();
    renderPanel(queryClient);
    await screen.findByRole('option', { name: '만족도 조사 (작성 중)' });
    await user.selectOptions(screen.getByLabelText('설문 선택'), '201');
    await screen.findByRole('button', { name: '예 항목 삭제' });

    // 다른 관리자가 문항을 고쳐 버전이 4 가 됐고, 이 화면은 설문지 목록만 다시 읽었다.
    mocked.getSurveyList.mockResolvedValue(draft(4) as never);
    mocked.getQuestions.mockResolvedValue(questionsAt(4) as never);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot }); });
    const questionsBefore = mocked.getQuestions.mock.calls.length;

    await user.click(screen.getByRole('button', { name: '응답자에게 공개' }));
    expect(await screen.findByText('설문 내용이 바뀌었을 수 있어 문항과 설문지를 다시 불러왔습니다. 문항을 확인한 뒤 다시 공개해 주세요.')).toBeVisible();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
    await waitFor(() => expect(mocked.getQuestions.mock.calls.length).toBeGreaterThan(questionsBefore));

    // 다시 읽은 문항이 같은 버전을 실으면 확인을 받고 그 버전으로 공개한다.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await user.click(screen.getByRole('button', { name: '응답자에게 공개' }));
    await waitFor(() => expect(mocked.updateSurvey).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ title: '설문지 공개' }));
    expect(mocked.updateSurvey.mock.calls[0]![1]).toMatchObject({ rlsYn: 'Y', version: 4 });
  });

  it('삭제도 화면 문항의 버전과 설문지 행의 버전이 다르면 보내지 않고, 다시 읽은 문항을 확인한 뒤 그 버전으로 보낸다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocked.deleteSurvey.mockResolvedValue(undefined as never);
    const user = userEvent.setup();
    renderPanel(queryClient);
    await selectSurvey(user);
    await screen.findByRole('button', { name: '예 항목 삭제' });

    // 다른 관리자가 문항을 고쳐 버전이 4 가 됐고, 이 화면은 설문지 목록만 다시 읽었다.
    mocked.getSurveyList.mockResolvedValue(surveysAt(4) as never);
    mocked.getQuestions.mockResolvedValue(questionsAt(4) as never);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot }); });

    await user.click(screen.getByRole('button', { name: '설문지 삭제' }));
    expect(await screen.findByText('설문 내용이 바뀌어 문항과 설문지를 다시 불러왔습니다. 문항을 확인한 뒤 다시 삭제해 주세요.')).toBeVisible();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(mocked.deleteSurvey).not.toHaveBeenCalled();

    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await user.click(screen.getByRole('button', { name: '설문지 삭제' }));
    await waitFor(() => expect(mocked.deleteSurvey).toHaveBeenCalledWith(201, 4));
  });

  /*
    문항이 없으면 버전을 실을 행이 없다. 설문지 목록의 버전을 쓰면 그 목록만 다시 읽힌 사이 다른 관리자가 더한 첫 문항을 모른 채 같은
    문항을 또 더한다 — 설문을 먼저 읽고 문항을 다시 읽어 그 버전을 쓴다.
  */
  it('문항이 없는 설문은 설문을 먼저 읽고 문항을 다시 읽어, 문항 추가에 그 조회의 버전을 싣는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocked.getQuestions.mockResolvedValue([] as never);
    const user = userEvent.setup();
    renderPanel(queryClient);
    await selectSurvey(user);
    await screen.findByText('등록된 문항이 없습니다.');
    expect(mocked.getQuestions.mock.invocationCallOrder[0]!).toBeLessThan(mocked.getSurvey.mock.invocationCallOrder[0]!);
    expect(mocked.getSurvey.mock.invocationCallOrder[0]!).toBeLessThan(mocked.getQuestions.mock.invocationCallOrder[1]!);

    // 다른 관리자가 첫 문항을 더해 버전이 4 가 됐고, 이 화면은 설문지 목록만 다시 읽었다.
    mocked.getSurveyList.mockResolvedValue(surveysAt(4) as never);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: surveyKeys.adminSurveysRoot }); });

    await user.type(screen.getByLabelText('새 문항 내용'), '첫 문항');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));
    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledWith(201, expect.objectContaining({ qstnCn: '첫 문항' }), 3));
  });

  /*
    다시 읽은 뒤의 저장은 오른 버전과 함께 다시 읽은 행의 값(서버가 다시 매긴 선택지 순번)을 싣는다 — 편집을 연 때의 행 값을 새 버전에
    실으면 서버가 매긴 순번을 덮는다.
  */
  it('다시 읽은 뒤에 저장하면 서버가 다시 매긴 순번과 오른 버전을 함께 싣는다', async () => {
    const ordered = (version: number, artclSn: number) => [{
      ...QUESTION_WITH_ITEM,
      srvyVersion: version,
      items: [{ ...QUESTION_WITH_ITEM.items[0]!, artclSn, srvyVersion: version }],
    }];
    mocked.createItem.mockResolvedValueOnce({ id: 402, srvyVersion: 4 });
    mocked.getQuestions.mockResolvedValueOnce(ordered(3, 7) as never).mockResolvedValue(ordered(4, 1) as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    await user.click(await screen.findByRole('button', { name: '예 항목 수정' }));
    await user.click(screen.getByRole('button', { name: /항목 추가/ }));
    await user.type(screen.getByLabelText('새 항목 내용'), '아니오');
    await user.click(screen.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(mocked.getQuestions).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: /항목 추가/ })).toBeEnabled());

    const input = screen.getByLabelText('선택 항목 내용');
    await user.clear(input);
    await user.type(input, '고친 항목');
    await user.click(screen.getByRole('button', { name: /저장/ }));
    await waitFor(() => expect(mocked.updateItem).toHaveBeenCalledTimes(1));
    const [, body, srvyVersion] = mocked.updateItem.mock.calls[0]!;
    expect(srvyVersion).toBe(4);
    expect(body).toMatchObject({ artclCn: '고친 항목', artclSn: 1 });
  });

  it('빈 목록을 다시 읽는 사이 첫 문항이 생기면 다시 읽은 문항과 그 행의 버전을 함께 쓴다', async () => {
    mocked.getQuestions.mockResolvedValueOnce([] as never).mockResolvedValue(questionsAt(4) as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);

    expect(await screen.findByText('만족하십니까')).toBeVisible();
    await user.type(screen.getByLabelText('새 문항 내용'), '둘째 문항');
    await user.click(screen.getByRole('button', { name: /문항 추가/ }));
    await waitFor(() => expect(mocked.createQuestion).toHaveBeenCalledWith(201, expect.objectContaining({ qstnCn: '둘째 문항' }), 4));
  });

  /*
    다시 읽기가 오프라인으로 멈추면 invalidate 는 끝나도 화면의 행은 쓰기 전 값이다. 그때 편집 버전을 옮기면 다시 연결된 뒤 옛 순번이 새
    버전에 실려 서버가 다시 매긴 순번을 덮는다.
  */
  it('다시 읽기가 오프라인으로 멈추면 이 화면 쓰기의 버전을 연 편집으로 옮기지 않는다', async () => {
    let answerCreate!: () => void;
    mocked.createItem.mockReturnValueOnce(new Promise((resolve) => { answerCreate = () => resolve({ id: 402, srvyVersion: 4 }); }));
    mocked.getQuestions.mockResolvedValueOnce(questionsAt(3) as never).mockResolvedValue(questionsAt(4) as never);
    const user = userEvent.setup();
    renderPanel();
    await selectSurvey(user);
    try {
      await user.click(await screen.findByRole('button', { name: '예 항목 수정' }));
      await user.click(screen.getByRole('button', { name: /항목 추가/ }));
      await user.type(screen.getByLabelText('새 항목 내용'), '아니오');
      await user.click(screen.getByRole('button', { name: '추가' }));
      await waitFor(() => expect(mocked.createItem).toHaveBeenCalledTimes(1));
      act(() => { onlineManager.setOnline(false); });
      await act(async () => { answerCreate(); });
      await waitFor(() => expect(screen.getByRole('button', { name: /항목 추가/ })).toBeEnabled());
      expect(mocked.getQuestions).toHaveBeenCalledTimes(1);

      const input = screen.getByLabelText('선택 항목 내용');
      await user.clear(input);
      await user.type(input, '고친 항목');
      await user.click(screen.getByRole('button', { name: /저장/ }));
      act(() => { onlineManager.setOnline(true); });
      await waitFor(() => expect(mocked.updateItem).toHaveBeenCalledTimes(1));
      expect(mocked.updateItem.mock.calls[0]![2]).toBe(3);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('문항 조회가 실패해 오류만 보이는 동안에는 캐시에 남은 버전으로 공개하지 않는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocked.getSurveyList.mockResolvedValue({ ...SURVEYS, list: [{ ...SURVEYS.list[0]!, rlsYn: 'N', version: 3 }] } as never);
    mocked.updateSurvey.mockResolvedValue(undefined as never);
    const user = userEvent.setup();
    renderPanel(queryClient);
    await screen.findByRole('option', { name: '만족도 조사 (작성 중)' });
    await user.selectOptions(screen.getByLabelText('설문 선택'), '201');
    await screen.findByRole('button', { name: '예 항목 삭제' });

    mocked.getQuestions.mockRejectedValue(new Error('문항 목록 조회 실패'));
    await act(async () => { await queryClient.invalidateQueries({ queryKey: surveyKeys.adminQuestionsRoot }); });
    await screen.findByTestId('error-state-display');

    await user.click(screen.getByRole('button', { name: '응답자에게 공개' }));
    expect(await screen.findByText('설문 내용이 바뀌었을 수 있어 문항과 설문지를 다시 불러왔습니다. 문항을 확인한 뒤 다시 공개해 주세요.')).toBeVisible();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(mocked.updateSurvey).not.toHaveBeenCalled();
  });

  it('SurveyCreateForm 은 제목 없이 제출하면 요약 오류를 보이고 등록 요청을 보내지 않는다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const setError = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <UnsavedChangesProvider>
            <SurveyCreateForm templateOptions={[]} setError={setError} />
          </UnsavedChangesProvider>
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '설문지 등록' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(mocked.createSurvey).not.toHaveBeenCalled();
  });

  it('SurveyQuestionCreateForm 은 빈 문항 제출 시 요약 오류를 보이고 SurveyQuestionCard 를 함께 사용한다', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <UnsavedChangesProvider>
            <SurveyQuestionCreateForm
              srvySn={1}
              surveyVersion={1}
              headWritePending={false}
              questions={[]}
              newQuestion=""
              setNewQuestion={vi.fn()}
              newQuestionMultiple={false}
              setNewQuestionMultiple={vi.fn()}
              newQuestionFreeText={false}
              setNewQuestionFreeText={vi.fn()}
              newQuestionMaxChoice="2"
              setNewQuestionMaxChoice={vi.fn()}
              questionPendingRef={{ current: false }}
              itemPendingRef={{ current: false }}
              deletePendingRef={{ current: false }}
              addQuestion={{ mutate: vi.fn(), isPending: false }}
              addItem={{ isPending: false }}
              deletingTarget={null}
              setError={vi.fn()}
            />
          </UnsavedChangesProvider>
        </ToastProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /문항 추가/ }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(SurveyQuestionCard).toBeTypeOf('function');
  });
});
