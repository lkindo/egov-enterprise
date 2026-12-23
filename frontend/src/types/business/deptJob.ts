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

/** 업무 댓글 한 건. 쓴 사람의 계정이 삭제됐으면 이름이 없다. */
export type DeptJobCommentVO = z.output<typeof DeptJobCommentDtoResponseSchema>;

/** 부서 업무함 등록·수정 입력은 서버 소유 필드를 제외한 생성 요청 계약을 따른다. */
export type DeptJobBoxInput = z.input<typeof DeptJobBoxDtoRequestSchema>;

/** 상세·목록에서 사용하는 부서 업무함 응답. 선택 가능한 조회 결과에는 식별자가 존재한다. */
export type DeptJobBxVO = z.output<typeof DeptJobBoxDtoResponseSchema> & { deptTaskBoxSn: number };

