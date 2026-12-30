/**
 * 설문·투표(이용 화면·관리자 허브·통계)의 쿼리 키 팩토리.
 *
 * 조회와 무효화가 같은 뿌리 아래에서 맞물리도록 모든 설문·투표 이름공간(15개 루트)을 한곳에 둔다:
 * - 참여 목록(`surveys`), 설문 상세(`survey`), 설문 문항(`survey-questions`), 결과 통계(`survey-stats`·`survey-stats-selection`),
 *   응답 상세·목록(`survey-response-detail`·`survey-responses`)
 * - 여론조사 관리(`admin-polls`, `poll-detail`, `admin-survey-stats`), 온라인 투표(`admin-online-polls`, `polls/participate`)
 * - 설문 관리 허브·문항 패널·통계 탭(`admin-surveys`·`admin-survey-questions`: 요약·문항 선택지·통계 탭이 같은 뿌리를 공유),
 *   템플릿(`admin-survey-templates`: 템플릿 목록과 설문 등록 폼 선택지가 같은 뿌리를 공유)
 *
 * 기능을 뺀 생성물에서 연쇄 제거에 걸리지 않게 어떤 프로젝트 모듈도 import 하지 않는다.
 */
export const surveyKeys = {
  /** 설문 결과 통계 뿌리 — 응답 제출을 취소한 뒤 전체를 무효화한다. */
  statsRoot: ['survey-stats'] as const,
  /** 설문 하나의 결과 통계. 고른 설문이 없으면 null 이 온다(조회는 꺼져 있다). */
  stats: (srvySn: number | null) => [...surveyKeys.statsRoot, srvySn] as const,
  /** 설문 응답 상세 뿌리 — 응답 제출을 취소한 뒤 전체를 무효화한다. */
  responseDetailRoot: ['survey-response-detail'] as const,
  /** 응답 한 건의 상세. */
  responseDetail: (srvyRspnsSn: number) => [...surveyKeys.responseDetailRoot, srvyRspnsSn] as const,
  /**
   * 여론조사 관리 목록 뿌리 — 관리 상세에서 삭제·저장한 뒤 전체를 무효화한다. 목록 화면은 이 뿌리 뒤에 쪽·검색어·쪽당 건수를
   * 배열로 직접 펼친다 — 페이지 크기 결속 census 가 그 배열에서 쪽당 건수를 읽는다.
   */
  adminPollsRoot: ['admin-polls'] as const,
  /** 설문 하나의 상세(SurveyDetailClient) 뿌리 — 응답을 제출한 뒤 그 설문의 상세를 무효화한다. */
  detailRoot: ['survey'] as const,
  detail: (srvySn: number) => [...surveyKeys.detailRoot, srvySn] as const,
  /**
   * 내 응답 목록(SurveyResponseClient) 뿌리 — 응답을 제출·취소한 뒤 전체를 무효화한다. 목록 화면은 이 뿌리 뒤에 쪽·검색어를 배열로
   * 직접 펼친다(페이지 크기 결속 census 가 화면의 queryKey 배열을 읽는다).
   */
  myResponsesRoot: ['survey-responses'] as const,
  /** 설문 참여 목록 뿌리 — 응답 제출 뒤 목록('응답함' 표시)을 무효화한다. */
  listRoot: ['surveys'] as const,
  list: (page: number, size: number, keyword = '', status = 'ALL', responded?: boolean) =>
    [...surveyKeys.listRoot, 'list', { page, size, keyword, ...(status !== 'ALL' ? { status } : {}), ...(responded !== undefined ? { responded } : {}) }] as const,
  /** 설문 문항 목록 뿌리. */
  questionsRoot: ['survey-questions'] as const,
  questions: (srvySn: number) => [...surveyKeys.questionsRoot, srvySn] as const,
  /** 설문 결과 통계 화면의 설문지 선택 목록 뿌리. */
  statsSelectionRoot: ['survey-stats-selection'] as const,
  statsSelection: (search: string, page: number) => [...surveyKeys.statsSelectionRoot, search, page] as const,
  /** 여론조사 관리 상세 뿌리. */
  pollDetailRoot: ['poll-detail'] as const,
  pollDetail: (pollSn: number) => [...surveyKeys.pollDetailRoot, pollSn] as const,
  /** 온라인 투표 관리 목록 뿌리 — 목록 화면이 쪽·검색어·쪽당 건수를 배열로 직접 펼친다(page-size census). */
  adminOnlinePollsRoot: ['admin-online-polls'] as const,
  /** 온라인 투표 참여 목록 뿌리. */
  pollParticipateRoot: ['polls', 'participate'] as const,
  // 진행중·예정·종료는 서버가 한국 날짜로 가른다. 전체와 중지는 날짜가 바뀌어도 같은 목록이다.
  pollParticipateList: (page: number, keyword: string, status: string, today: string) =>
    [...surveyKeys.pollParticipateRoot, 'list', page, ...(keyword || status !== 'ALL' ? [keyword, status] : []),
      ...pollStatusDay(status, today)] as const,
  adminOnlinePolls: (page: number, keyword: string, size: number, status: string, today: string) =>
    [...surveyKeys.adminOnlinePollsRoot, page, keyword, size, status, ...pollStatusDay(status, today)] as const,
  /** 관리자 여론조사(만족도) 결과 통계 목록 뿌리. */
  adminSurveyStatsRoot: ['admin-survey-stats'] as const,
  adminSurveyStats: (page: number, keyword: string, status = 'ALL') =>
    [...surveyKeys.adminSurveyStatsRoot, page, keyword, ...(status !== 'ALL' ? [status] : [])] as const,
  /** 관리자 설문지 목록 뿌리 — 설문 등록·수정·삭제·공개전환·복제 뒤 허브 요약·문항 선택지·통계 탭을 함께 무효화한다. */
  adminSurveysRoot: ['admin-surveys'] as const,
  adminSurveysSummary: () => [...surveyKeys.adminSurveysRoot, 'summary'] as const,
  adminSurveysForQuestions: () => [...surveyKeys.adminSurveysRoot, 'for-questions'] as const,
  adminSurveysStatsTab: () => [...surveyKeys.adminSurveysRoot, 'stats-tab'] as const,
  /** 관리자 설문 문항 목록 뿌리. */
  adminQuestionsRoot: ['admin-survey-questions'] as const,
  adminQuestions: (srvySn: number | null) => [...surveyKeys.adminQuestionsRoot, srvySn] as const,
  /** 관리자 설문 템플릿 뿌리 — 템플릿 등록·수정·삭제 뒤 템플릿 목록과 설문 등록 폼 선택지를 함께 무효화한다. */
  adminTemplatesRoot: ['admin-survey-templates'] as const,
  adminTemplatesList: () => [...surveyKeys.adminTemplatesRoot, 'list'] as const,
  adminTemplatesOptions: () => [...surveyKeys.adminTemplatesRoot, 'options'] as const,
};

/** 참여 목록은 두 종류를 함께 읽는다. 투표한 뒤에는 종류를 모르는 경우도 있어 양쪽 집계를 갱신한다. */
export function pollListKeys(kind: 'SATISFACTION' | 'POLL' | 'ALL') {
  return [
    ...(kind === 'SATISFACTION' ? [] : [surveyKeys.adminOnlinePollsRoot]),
    ...(kind === 'POLL' ? [] : [surveyKeys.adminPollsRoot, surveyKeys.adminSurveyStatsRoot]),
    surveyKeys.pollParticipateRoot,
  ];
}

function pollStatusDay(status: string, today: string) {
  return status === 'ALL' || status === 'SUSPENDED' ? [] : [today];
}
