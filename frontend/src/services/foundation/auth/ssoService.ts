import axios from 'axios';
import { z } from 'zod';
import { effectiveBrowserLocale } from '@/i18n/surfaces';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { AUTH_BROWSER_REQUEST_TIMEOUT_MS } from '@/lib/auth/auth-request-policy';
import { ssoBrowserRequests, ssoDoneSchema, ssoStartSchema, type SsoAction, type SsoAnswer, type SsoConfirm } from '@/lib/auth/sso-bff-contract';
import { ssoLinkOfUserOperation, ssoLinkOperation, ssoUnlinkUserOperation } from '@/types/generated-operations';

/** 일반 API 클라이언트를 쓰지 않는다 — 본인 확인 실패(401)를 세션 만료로 읽어 로그인 화면으로 보내기 때문이다. */
async function post<T>(action: SsoAction, value: unknown, schema: z.ZodType<T>): Promise<T> {
  const response = await axios.post<unknown>(`/api/auth/login/sso/${action}`, ssoBrowserRequests[action].parse(value), {
    baseURL: '', withCredentials: true, xsrfCookieName: 'XSRF-TOKEN', xsrfHeaderName: 'X-XSRF-TOKEN',
    timeout: AUTH_BROWSER_REQUEST_TIMEOUT_MS, headers: { 'Accept-Language': effectiveBrowserLocale() },
  });
  return z.strictObject({ success: z.literal(true), data: schema }).parse(response.data).data;
}

export const ssoService = {
  startLogin: () => post('start', {}, ssoStartSchema),
  link() {
    return executeGeneratedOperation(ssoLinkOperation, {});
  },
  startLink: (confirm: SsoConfirm) => post('link/start', confirm, ssoStartSchema),
  completeLink: (answer: SsoAnswer) => post('link/complete', answer, ssoDoneSchema),
  unlink: (confirm: SsoConfirm) => post('link/remove', confirm, ssoDoneSchema),
  linkOfUser(userId: string) {
    return executeGeneratedOperation(ssoLinkOfUserOperation, { path: { userId } });
  },
  unlinkUser(userId: string) {
    return executeGeneratedOperation(ssoUnlinkUserOperation, { path: { userId } });
  },
};
