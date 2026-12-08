import { z } from 'zod';
import { authorizationStateSchema } from '@/lib/auth/authorization-state';

const authReissueSuccessResponseSchema = z.strictObject({
  success: z.literal(true),
  data: authorizationStateSchema,
});

const authReissueFailureResponseSchema = z.strictObject({
  success: z.literal(false),
  code: z.enum([
    'SESSION_EXPIRED',
    'SESSION_REPLACED',
    'REISSUE_RATE_LIMITED',
    'REISSUE_PROXY_ERROR',
  ]),
  message: z.string().min(1),
});

export function isTerminalReissueFailureCode(
  code: unknown,
): code is 'SESSION_EXPIRED' | 'SESSION_REPLACED' {
  return code === 'SESSION_EXPIRED' || code === 'SESSION_REPLACED';
}

export const authReissueResponseSchema = z.discriminatedUnion('success', [
  authReissueSuccessResponseSchema,
  authReissueFailureResponseSchema,
]);
