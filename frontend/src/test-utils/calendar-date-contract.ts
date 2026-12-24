import { expect, it } from 'vitest';
import type { ZodType } from 'zod';

const IMPOSSIBLE = ['20260229', '19000229', '21000229', '20260931', '20260001', '20260100', '00000101', '2026-09-', ' ', '\n', '2026011'];
const VALID = ['00010101', '20000229', '20240229', '24000229', '20260930', '99991231'];

/**
 * 생성된 요청 스키마의 날짜 칸이 달력에 없는 날짜를 거절하고, 비워도 되는지를 지키는지 본다.
 *
 * 기능마다 자기 폴더의 시험에서 부른다. 한 시험이 여러 기능의 스키마를 함께 쓰면 그 가운데 하나만 뺀 프로젝트를 만들 수 없다.
 */
export function itKeepsCalendarDates(fields: Readonly<Record<string, ZodType>>, { required = false } = {}) {
  const entries = Object.entries(fields);
  it.each(entries)('%s 칸은 달력에 있는 날짜만 받는다', (_name, schema) => {
    for (const value of IMPOSSIBLE) expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    for (const value of VALID) expect(schema.safeParse(value).success, value).toBe(true);
  });
  it.each(entries)(`%s 칸은 ${required ? '비울 수 없다' : '비울 수 있다'}`, (_name, schema) => {
    for (const value of ['', undefined]) expect(schema.safeParse(value).success, String(value)).toBe(!required);
  });
}
