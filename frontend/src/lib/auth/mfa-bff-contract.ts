import { z } from 'zod';

export const mfaStatusSchema = z.strictObject({
  enabled: z.boolean(), required: z.boolean(), available: z.boolean(),
  recoveryCodesRemaining: z.number().int().min(0),
  // 관리자가 사이트 전체 2단계 인증을 꺼 두면 false 다 — 등록 정보는 남고, 로그인은 코드를 묻지 않는다.
  siteEnabled: z.boolean(),
});
/** 사이트 전체 2단계 인증의 상태와 등록 현황. 한 번도 바꾸지 않았으면 changedAt·changedBy 가 null 이다. */
export const mfaSitePolicySchema = z.strictObject({
  enabled: z.boolean(), protectedRequired: z.boolean(), available: z.boolean(),
  enrolledAccounts: z.number().int().min(0), requiredAccounts: z.number().int().min(0),
  requiredNotEnrolled: z.number().int().min(0),
  changedAt: z.iso.datetime({ offset: true }).nullable(), changedBy: z.string().nullable(),
});
export const mfaEnrollmentSchema = z.strictObject({
  secret: z.string().min(1), otpauthUri: z.string().startsWith('otpauth://totp/'),
  expiresAt: z.iso.datetime({ offset: true }),
});
export const mfaReauthenticationSchema = z.strictObject({ expiresAt: z.iso.datetime({ offset: true }) });
export const mfaCompleteSchema = z.strictObject({ completed: z.literal(true) });
/** 인증앱 코드·복구 코드의 형식 — BFF 요청 계약과 추가 인증 화면(카탈로그 문구, ADR-0063)이 같은 패턴을 쓴다. */
export const MFA_CODE_PATTERN = /^\d{6}$/;
export const MFA_RECOVERY_CODE_PATTERN = /^[A-Za-z0-9_-]{22}$/;
export const mfaCodeSchema = z.string().regex(MFA_CODE_PATTERN, '인증앱의 6자리 숫자를 입력해 주세요.');
export const mfaRecoveryCodeSchema = z.string().trim().regex(MFA_RECOVERY_CODE_PATTERN, '발급받은 22자리 복구 코드를 입력해 주세요.');
export const mfaVerifyRequestSchema = z.union([
  z.strictObject({ code: mfaCodeSchema }),
  z.strictObject({ recoveryCode: mfaRecoveryCodeSchema }),
]);
export const mfaBrowserRequests = {
  'enrollment/start': z.strictObject({ password: z.string().min(1).max(256) }),
  'enrollment/prepare': z.strictObject({}),
  'enrollment/confirm': z.strictObject({ code: mfaCodeSchema }),
  verify: mfaVerifyRequestSchema,
  reauthenticate: z.strictObject({ password: z.string().min(1).max(256), code: mfaCodeSchema }),
  'recovery-codes': z.strictObject({}),
  disable: z.strictObject({}),
  'recovery/admin': z.strictObject({ esntlId: z.string().min(1).max(20), verificationReference: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/) }),
  // 끄는 요청만 인증앱 코드를 함께 받는다 — 꺼져 있는 동안에는 코드를 묻지 않으므로 켜는 요청은 비밀번호만 본다.
  'site-policy': z.discriminatedUnion('enabled', [
    z.strictObject({ enabled: z.literal(false), password: z.string().min(1).max(256), code: mfaCodeSchema }),
    z.strictObject({ enabled: z.literal(true), password: z.string().min(1).max(256) }),
  ]),
} as const;
export type MfaStatus = z.infer<typeof mfaStatusSchema>;
export type MfaSitePolicy = z.infer<typeof mfaSitePolicySchema>;
export type MfaEnrollment = z.infer<typeof mfaEnrollmentSchema>;
