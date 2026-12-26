/**
 * 부서 업무의 쿼리 키 — 업무 목록과 업무함.
 *
 * 업무 목록은 목록 섹션(DeptJobListSection)이 조회하고, 등록(DeptJobCreateClient·목록 섹션의 등록 대화상자)·상세의 수정·삭제·
 * 담당자 변경(DeptJobDetailClient)·업무함 관리(DeptJobBoxManageDialog)가 뿌리로 무효화한다. 업무함은 업무 폼(DeptJobForm)의
 * 선택지와 업무함 관리 대화상자가 조회하고, 업무함 관리가 뿌리로 무효화한다.
 * 두 뿌리는 서로 다른 캐시라 하나의 `all` 아래로 모으지 않는다 — 뿌리 이름을 바꾸면 이미 쓰는 캐시 키가 달라진다.
 * 다른 모듈을 import 하지 않는다(기능을 뺀 생성물의 연쇄 제거에 걸리지 않게).
 */
export const deptJobKeys = {
  /** 업무 목록 뿌리 — 업무·업무함을 바꾼 뒤 전체를 무효화하는 접두. */
  jobsRoot: ['work-jobs'] as const,
  /** 업무 목록 한 쪽(검색·범위·상태·확장 필터·정렬). */
  jobs: (
    searchKeyword: string,
    page: number,
    scope: string,
    pageUnit: number,
    status: string,
    extra: {
      searchCondition?: string;
      deptTaskBoxSn?: number;
      deptId?: string;
      urgentOnly?: boolean;
      priority?: string;
      taskStatus?: string;
      sortKey?: string;
    } = {},
  ) =>
    [
      ...deptJobKeys.jobsRoot,
      searchKeyword,
      page,
      scope,
      pageUnit,
      status,
      extra.searchCondition ?? '0',
      extra.deptTaskBoxSn ?? 0,
      extra.deptId ?? '',
      extra.urgentOnly ? 'urgent' : '',
      extra.priority ?? '',
      extra.taskStatus ?? '',
      extra.sortKey ?? '',
    ] as const,
  /** 업무함 뿌리 — 업무함을 바꾼 뒤 관리 목록·선택지 전체를 무효화한다. */
  boxesRoot: ['dept-job-boxes'] as const,
  /** 배정 가능 업무함 선택지 목록 접두. */
  boxesAssignableRoot: ['dept-job-boxes', 'assignable'] as const,
  /** 업무 등록·수정 폼의 배정 가능 업무함 선택지(검색어·쪽; 서버가 일반 사용자는 본인 부서만 반환). */
  boxesAssignable: (searchWrd = '', page = 1, deptId = '') =>
    (deptId
      ? ([...deptJobKeys.boxesAssignableRoot, searchWrd, page, deptId] as const)
      : ([...deptJobKeys.boxesAssignableRoot, searchWrd, page] as const)),
  /** 저장된 업무함 번호 유효성·표시명 확인용 단건 키(업무함 변경 시 함께 무효화). */
  boxDetail: (deptTaskBoxSn: number) => [...deptJobKeys.boxesRoot, 'detail', deptTaskBoxSn] as const,
  /** 업무함 관리 대화상자의 한 쪽. */
  boxesManage: (page: number) => [...deptJobKeys.boxesRoot, 'manage', page] as const,
  /** 부서 업무 단건 상세 조회 키. */
  detail: (deptTaskSn: number) => ['dept-job', deptTaskSn] as const,
  /** 업무 한 건의 댓글 뿌리 — 댓글을 쓰거나 지운 뒤 모든 쪽을 무효화한다. */
  commentsRoot: (deptTaskSn: number) => ['dept-job-comments', deptTaskSn] as const,
  /** 업무 한 건의 댓글 한 쪽. */
  comments: (deptTaskSn: number, page: number) => [...deptJobKeys.commentsRoot(deptTaskSn), page] as const,
};
