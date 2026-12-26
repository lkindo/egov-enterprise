import type { z } from 'zod';
import {
  DeptJobBoxDtoRequestSchema,
  DeptJobBoxDtoResponseSchema,
  DeptJobCommentDtoResponseSchema,
  DeptJobSaveRequestRequestSchema,
  DeptJobStatusRequestRequestSchema,
  DeptJobDtoResponseSchema,
} from '@/types/generated-zod';

/** 부서 업무 등록·수정 입력은 서버 소유 필드를 제외한 생성 요청 계약을 따른다. */
export type DeptJobInput = z.input<typeof DeptJobSaveRequestRequestSchema>;

/** 상세·목록에서 사용하는 부서 업무 응답. 라우팅 가능한 조회 결과에는 식별자가 존재한다. */
export type DeptJobVO = z.output<typeof DeptJobDtoResponseSchema> & { deptTaskSn: number };

/** 업무 상태 코드 — TODO(할 일)·DOING(진행 중)·DONE(완료). */
export type DeptJobStatusCode = z.infer<typeof DeptJobStatusRequestRequestSchema>['deptTaskSttsCd'];

/** 목록의 상태 구분 — 미완료(마감 빠른 순)·완료(최근 완료 순)·전체(최근 등록 순). */
export type DeptJobListStatus = 'open' | 'done' | 'all';

/** 목록 검색 기준 — 0(업무명)·1(업무 내용)·2(담당자 이름·로그인 ID·고유 ID). */
export type DeptJobSearchCondition = '0' | '1' | '2';

/** 목록 기한 필터(한국 날짜 기준, 완료 업무 제외). */
export type DeptJobDueFilter = 'urgent' | 'OVERDUE' | 'TODAY' | 'TOMORROW';

/** 목록 우선순위 필터 — 1(높음)·2(보통)·3(낮음). */
export type DeptJobPriorityCode = '1' | '2' | '3';

/** 목록 서버 정렬 허용 기준(DEC-OPS-433, 인덱스 열). */
export type DeptJobSortBy = 'ddlnYmd' | 'deptTaskSn';

/** 목록 서버 정렬 방향. */
export type DeptJobSortDir = 'asc' | 'desc';

/** 업무 댓글 한 건. 쓴 사람의 계정이 삭제됐으면 이름이 없다. */
export type DeptJobCommentVO = z.output<typeof DeptJobCommentDtoResponseSchema>;

/** 부서 업무함 등록·수정 입력은 서버 소유 필드를 제외한 생성 요청 계약을 따른다. */
export type DeptJobBoxInput = z.input<typeof DeptJobBoxDtoRequestSchema>;

/** 상세·목록에서 사용하는 부서 업무함 응답. 선택 가능한 조회 결과에는 식별자가 존재한다. */
export type DeptJobBxVO = z.output<typeof DeptJobBoxDtoResponseSchema> & { deptTaskBoxSn: number };

