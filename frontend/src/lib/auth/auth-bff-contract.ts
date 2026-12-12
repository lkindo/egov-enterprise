import { z } from 'zod';
import { TokenResponseResponseSchema } from '@/types/generated-zod';
import { authorizationStateSchema } from '@/lib/auth/authorization-state';

export { authReissueResponseSchema } from '@/lib/auth/auth-reissue-contract';

/**
 * Next auth Route Handler가 브라우저에 노출하는 로컬 계약.
 * Backend TokenResponse와 분리해 access/refresh token이 JS 응답 경계로 유입되지 않게 한다.
 */
export const authAuthenticatedDataSchema = TokenResponseResponseSchema.pick({ role: true }).extend({
  authenticationStage: z.literal('AUTHENTICATED').optional(),
  // 표시 호환용 값이다(인가는 permissions). 그룹이 하나도 없는 사용자는 백엔드가 role 을 주지 않으므로 응답에서 뺀다.
  role: z.string().min(1).optional(),
  ...authorizationStateSchema.shape,
  recoveryCodes: z.array(z.string().min(1)).optional(),
}).strict();

export const authChallengeDataSchema = z.strictObject({
  authenticationStage: z.enum(['MFA_REQUIRED', 'ENROLLMENT_REQUIRED']),
  mfaChallengeExpiresAt: z.iso.datetime({ offset: true }),
});

export const authLoginDataSchema = z.union([authAuthenticatedDataSchema, authChallengeDataSchema]);

const authLoginSuccessResponseSchema = z.strictObject({
  success: z.literal(true),
  data: authLoginDataSchema,
}).strict();

const authLoginFailureResponseSchema = z.strictObject({
  success: z.literal(false),
  code: z.enum([
    'LOGIN_INVALID_REQUEST',
    'LOGIN_INVALID_CREDENTIALS',
    'LOGIN_RATE_LIMITED',
    'LOGIN_PROXY_ERROR',
  ]),
  message: z.string().min(1),
}).strict();

export const authLoginResponseSchema = z.discriminatedUnion('success', [
  authLoginSuccessResponseSchema,
  authLoginFailureResponseSchema,
]);

/**
 * 로그아웃 응답. 이 브라우저의 쿠키는 어느 경우든 만료한다({@code cleared}). 서버 쪽 처리(리프레시 토큰 삭제·세션 차수 증가)는
 * 따로 알린다 — 백엔드가 실패했는데 성공과 같은 응답을 주면 화면이 "로그아웃됐다"고만 말하게 된다.
 * - confirmed: 백엔드가 로그아웃 요청을 끝냈다고 응답했다.
 * - unconfirmed: 백엔드 호출이 실패했거나 기한을 넘겼다. 처리됐는지 모른다(기한 초과는 처리된 뒤일 수도 있다).
 * - not-requested: 다른 로그인에 대체된 세션이라 백엔드에 요청하지 않았다(요청하면 새 로그인이 끊긴다).
 */
export const authLogoutDataSchema = z.strictObject({
  cleared: z.literal(true),
  serverLogout: z.enum(['confirmed', 'unconfirmed', 'not-requested']),
});

export const authLogoutResponseSchema = z.strictObject({
  success: z.literal(true),
  data: authLogoutDataSchema,
});

export type AuthLoginData = z.infer<typeof authLoginDataSchema>;
export type AuthServerLogout = z.infer<typeof authLogoutDataSchema>['serverLogout'];
