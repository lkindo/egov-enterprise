import { z } from 'zod';
import { MFA_CODE_PATTERN } from '@/lib/auth/mfa-bff-contract';

/** 로그인과 같은 상한. 새 비밀번호의 상한(64자)보다 길게 정해 둔 계정도 본인을 확인할 수 있어야 한다. */
export const MAX_PASSWORD_LENGTH = 128;

/** 인증 서버가 돌려보낸 주소에 실린 값. */
export const ssoAnswerSchema = z.strictObject({ code: z.string().min(1).max(2048), state: z.string().min(1).max(200) });
/** 잇거나 끊기 전의 본인 확인. 인증앱 코드는 2단계 인증을 쓰는 계정만 보낸다. */
export const ssoConfirmSchema = z.strictObject({ password: z.string().min(1).max(MAX_PASSWORD_LENGTH), code: z.string().regex(MFA_CODE_PATTERN).optional() });

export const ssoBrowserRequests = {
  start: z.strictObject({}),
  complete: ssoAnswerSchema,
  'link/start': ssoConfirmSchema,
  'link/complete': ssoAnswerSchema,
  'link/remove': ssoConfirmSchema,
} as const;

/** 표는 BFF 가 쿠키에 담고 브라우저에는 주소만 준다. */
export const ssoStartSchema = z.strictObject({ authorizationUrl: z.url({ protocol: /^https?$/ }) });
export const ssoDoneSchema = z.strictObject({ completed: z.literal(true) });

export type SsoAction = keyof typeof ssoBrowserRequests;
export type SsoAnswer = z.infer<typeof ssoAnswerSchema>;
export type SsoConfirm = z.infer<typeof ssoConfirmSchema>;
