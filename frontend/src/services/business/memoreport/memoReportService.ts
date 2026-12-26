import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import {
  createMemoReportOperation,
  deleteMemoReportOperation,
  getMemoReportOperation,
  getMemoReportsOperation,
  getMyReportsOperation,
  getReceivedReportsOperation,
  updateDrctMatterOperation,
  updateMemoReportOperation,
} from '@/types/generated-operations';
import {
  MemoInstructionRequestRequestSchema,
  MemoReportDtoRequestSchema,
  MemoReportDtoResponseSchema,
} from '@/types/generated-zod';
import { z } from 'zod';

export type MemoReportInput = z.input<typeof MemoReportDtoRequestSchema>;

export type MemoInstructionInput = z.input<typeof MemoInstructionRequestRequestSchema>;

const MemoInstructionBoundarySchema = MemoInstructionRequestRequestSchema.strict().superRefine((request, context) => {
  if (!request.drctnMttr.trim()) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['drctnMttr'],
      message: '지시사항은 필수입니다.',
    });
  }
});

export type MemoReportInfo = z.output<typeof MemoReportDtoResponseSchema> & { memoRptSn: number };

export interface PageResponse<T> {
  list: T[];
  total: number;
}

export interface MemoReportListParams {
  searchKeyword?: string;
  unreadOnly?: boolean;
  instructed?: boolean;
  page?: number;
  size?: number;
}

export const memoReportService = {
  getMemoReports: async (params: MemoReportListParams = {}) => {
    return executeGeneratedOperation(getMemoReportsOperation, { query: params }) as
      Promise<PageResponse<MemoReportInfo>>;
  },
  getMyReports: async (params: MemoReportListParams = {}) => {
    return executeGeneratedOperation(getMyReportsOperation, { query: params }) as
      Promise<PageResponse<MemoReportInfo>>;
  },
  getReceivedReports: async (params: MemoReportListParams = {}) => {
    return executeGeneratedOperation(getReceivedReportsOperation, { query: params }) as
      Promise<PageResponse<MemoReportInfo>>;
  },
  getMemoReport: async (memoRptSn: number) => {
    return executeGeneratedOperation(getMemoReportOperation, { path: { memoRptSn } }) as
      Promise<MemoReportInfo>;
  },
  createMemoReport: async (data: MemoReportInput) => {
    return executeGeneratedOperation(createMemoReportOperation, {
      body: data,
    });
  },
  updateMemoReport: async (memoRptSn: number, data: MemoReportInput) => {
    return executeGeneratedOperation(updateMemoReportOperation, {
      path: { memoRptSn },
      body: data,
    });
  },
  updateDrctMatter: async (memoRptSn: number, data: MemoInstructionInput) => {
    const request = MemoInstructionBoundarySchema.parse(data);
    return executeGeneratedOperation(updateDrctMatterOperation, {
      path: { memoRptSn },
      body: request,
    });
  },
  deleteMemoReport: async (memoRptSn: number, version: number) => {
    return executeGeneratedOperation(deleteMemoReportOperation, { path: { memoRptSn }, query: { version } });
  }
};
