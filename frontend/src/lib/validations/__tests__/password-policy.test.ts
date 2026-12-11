import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  AdminPasswordChangeRequestSchema,
  PasswordChangeRequestSchema,
  UserDtoSchema,
  UserSignupRequestSchema,
} from '@/types/generated-zod';
import { passwordRuleSchema } from '../password-policy';
import { passwordRuleChecks } from '../password-rules';
import { adminPasswordResetSchema } from '@/components/admin/user/AdminPasswordResetForm';
import { changePasswordSchema } from '@/components/account/ChangePasswordForm';

/**
 * [2026-09-25 DIP S5] 화면의 비밀번호 규칙은 서버 공용 규칙(PasswordPolicy)과 같다.
 *
 * 서버 규칙은 OpenAPI → 생성 zod 로 흘러온다. 화면 규칙(password-policy)이 따로 정의돼 있으므로 두 규칙이
 * 같은 입력에 같은 판정을 내리는지 표본으로 대조한다 — 서버만 바뀌고 화면이 남으면 여기서 붉어진다.
 */
const SAMPLES = [
  'Abcdef1#',
  'password123!',
  'Pa1~`^_{}|[]\\:;<>,.?/"\'',
  `Aa1!${'a'.repeat(60)}`, // 64자
  `Aa1!${'a'.repeat(61)}`, // 65자
  'abcdefgh',
  'abcdef12',
  '!!!!1111',
  'Abc1!',
  'Abcd 12!',
  '비밀번호Ab1!',
  '',
  '1234567!',
  'abcdefg!',
  'Abcdefg1',
  'Abcd\t12!',
];

const generated: Record<string, ZodType> = {
  'AdminPasswordChangeRequest.newPassword': AdminPasswordChangeRequestSchema.shape.newPassword,
  'PasswordChangeRequest.newPassword': PasswordChangeRequestSchema.shape.newPassword,
  'UserSignupRequest.pswd': UserSignupRequestSchema.shape.pswd,
  'UserDto.pswd': UserDtoSchema.shape.pswd,
};

describe('비밀번호 공용 규칙 — 화면과 서버가 같은 판정을 내린다', () => {
  const screen = passwordRuleSchema();

  it.each(Object.entries(generated))('%s 은(는) 화면 규칙과 모든 표본에서 판정이 같다', (_name, schema) => {
    for (const sample of SAMPLES) {
      expect(schema.safeParse(sample).success, sample).toBe(screen.safeParse(sample).success);
    }
  });

  it('규칙이 실제로 가르는 표본이 있다 — 모두 통과·모두 거부이면 이 대조는 의미가 없다', () => {
    const verdicts = SAMPLES.map((sample) => screen.safeParse(sample).success);
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
    expect(screen.safeParse('Abcdef1#').success).toBe(true);
    expect(screen.safeParse('abcdefgh').success).toBe(false);
  });

  // 입력하는 동안 보여 주는 항목별 판정은 정규식을 따로 풀어 적은 것이다 — 한쪽만 바뀌면 점검표가 다 찼는데 저장이 거부된다.
  it('항목별 판정이 모두 충족이면 공용 규칙을 통과하고, 하나라도 남으면 거부한다', () => {
    for (const sample of SAMPLES) {
      expect(passwordRuleChecks(sample).every((rule) => rule.met), JSON.stringify(sample)).toBe(screen.safeParse(sample).success);
    }
  });

  it('항목은 저마다 한 조건만 본다', () => {
    const unmet = (value: string) => passwordRuleChecks(value).filter((rule) => !rule.met).map((rule) => rule.id);
    expect(unmet('')).toEqual(['length', 'letter', 'digit', 'special', 'charset']);
    expect(unmet('Abc1!')).toEqual(['length']);
    expect(unmet(`Aa1!${'a'.repeat(61)}`)).toEqual(['length']);
    expect(unmet('1234567!')).toEqual(['letter']);
    expect(unmet('abcdefg!')).toEqual(['digit']);
    expect(unmet('Abcdefg1')).toEqual(['special']);
    expect(unmet('Abcd 12!')).toEqual(['charset']);
    expect(unmet('비밀번호Ab1!')).toEqual(['charset']);
    expect(unmet('Abcdef1#')).toEqual([]);
  });

  it('본인 변경·관리자 초기화 폼도 같은 규칙을 쓴다 — 길이만 보던 종전 규칙으로 돌아가지 않는다', () => {
    const weak = 'abcdefgh';
    expect(adminPasswordResetSchema.safeParse({ newPassword: weak, confirmPassword: weak }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ oldPassword: 'Old1234!', newPassword: weak, confirmPassword: weak }).success).toBe(false);
    const strong = 'Abcdef1#';
    expect(adminPasswordResetSchema.safeParse({ newPassword: strong, confirmPassword: strong }).success).toBe(true);
    expect(changePasswordSchema.safeParse({ oldPassword: 'Old1234!', newPassword: strong, confirmPassword: strong }).success).toBe(true);
  });
});
