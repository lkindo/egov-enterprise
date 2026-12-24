import { describe, expect, it } from 'vitest';
import { itKeepsCalendarDates } from '@/test-utils/calendar-date-contract';
import {
  EventInfoDtoRequestSchema,
  EventInfoDtoResponseSchema,
  EventInfoRequestSchema,
  ExternalHrDtoRequestSchema,
} from '@/types/generated-zod';

describe('행사·외부인사의 날짜 입력 계약', () => {
  itKeepsCalendarDates({
    evntBgngYmd: EventInfoDtoRequestSchema.shape.evntBgngYmd,
    evntEndYmd: EventInfoDtoRequestSchema.shape.evntEndYmd,
    brdtYmd: ExternalHrDtoRequestSchema.shape.brdtYmd,
  });

  it('이름 없는 옛 행사는 읽을 수 있고, 쓸 때는 이름을 요구한다', () => {
    expect(EventInfoDtoResponseSchema.safeParse({ evntNm: null }).success).toBe(true);
    expect(EventInfoRequestSchema.safeParse({}).success).toBe(false);
  });
});
