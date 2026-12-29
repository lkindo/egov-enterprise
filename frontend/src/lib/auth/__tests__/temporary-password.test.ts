import { describe, expect, it } from 'vitest';
import { toCsvCell } from '@/app/components/ui/data-export-excel';
import { passwordRuleSchema } from '@/lib/validations/password-policy';
import { createTemporaryPassword } from '../temporary-password';

describe('createTemporaryPassword', () => {
  const samples = Array.from({ length: 300 }, () => createTemporaryPassword());

  it('공용 비밀번호 규칙을 지키고 서로 다르다', () => {
    for (const password of samples) expect(passwordRuleSchema().safeParse(password).success).toBe(true);
    expect(new Set(samples).size).toBe(samples.length);
  });

  it('첫 글자가 영문이라 CSV 의 수식 막음이 비밀번호를 바꾸지 않고, 헷갈리는 글자와 CSV 구분 글자를 쓰지 않는다', () => {
    for (const password of samples) {
      expect(password).toMatch(/^[A-Za-z]/);
      expect(password).not.toMatch(/[0Oo1lI,"']/);
      expect(toCsvCell(password)).toBe(`"${password}"`);
    }
  });
});
