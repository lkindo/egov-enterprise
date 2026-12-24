import { describe } from 'vitest';
import { itKeepsCalendarDates } from '@/test-utils/calendar-date-contract';
import { MemoReportDtoRequestSchema } from '@/types/generated-zod';

describe('메모 보고의 날짜 입력 계약', () => {
  itKeepsCalendarDates({ memoRptYmd: MemoReportDtoRequestSchema.shape.memoRptYmd });
});
