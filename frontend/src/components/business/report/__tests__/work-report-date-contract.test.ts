import { describe } from 'vitest';
import { itKeepsCalendarDates } from '@/test-utils/calendar-date-contract';
import { WorkReportDtoRequestSchema } from '@/types/generated-zod';

describe('업무 보고의 날짜 입력 계약', () => {
  itKeepsCalendarDates({ rptYmd: WorkReportDtoRequestSchema.shape.rptYmd });
});
