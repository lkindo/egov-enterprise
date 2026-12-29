import { effectiveBrowserLocale } from '@/i18n/surfaces';
import axios from 'axios';
import { AUTH_BROWSER_REQUEST_TIMEOUT_MS } from '@/lib/auth/auth-request-policy';
import { reissueSession } from '@/lib/api/client';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { normalizeAuthorizationState, type AuthorizationState } from '@/lib/auth/authorization-state';
import {
 authLoginDataSchema,
 authLoginResponseSchema,
 authLogoutDataSchema,
 authLogoutResponseSchema,
 type AuthLoginData,
 type AuthServerLogout,
} from '@/lib/auth/auth-bff-contract';
import type { SsoAnswer } from '@/lib/auth/sso-bff-contract';
import {
 getCurrentUserOperation,
 type GeneratedOperationRequest,
} from '@/types/generated-operations';

/**
 * 인증 서비스
 */

export interface LogoutOptions {
  localOnly?: boolean;
  /** 탭 사이에서만 전달하는 종료 안내 사유. 서버로 보내지 않는다. */
  reason?: 'replaced';
}

export type LoginResponse = AuthLoginData;

export interface AuthUser extends AuthorizationState {
 id: string;
 /** Board.userId처럼 esntlId 축을 쓰는 도메인의 본인 판정 전용 불투명 식별자. */
 esntlId?: string;
 name: string;
 role?: string;
 userSe?: string;
 email?: string;
 /**
  * 비밀번호를 바꿔야 로그인을 이어 갈 수 있다 — 관리자가 초기화한 임시 비밀번호이거나(2026-10-01 결정 18) 로그인 정책의
  * 비밀번호 사용 기간이 지났다. 참이면 서버는 비밀번호 변경 밖의 API 를 거부하고, 화면은 변경 화면만 보인다(PasswordChangeGate).
  */
 passwordChangeRequired?: true;
 /** 바꿔야 하는 이유가 사용 기간이 지난 것이다(임시 비밀번호가 아니다). 변경 화면이 이유를 바르게 말하는 데만 쓴다. */
 passwordExpired?: true;
}

/** 기존 소비자 호환 별칭. 신규 인증 경계 코드는 AuthUser 의미를 따른다. */
export type UserInfo = AuthUser;

function isRecord(value: unknown): value is Record<string, unknown> {
 return typeof value === 'object' && value !== null;
}

function identityText(value: unknown): string | undefined {
 return typeof value === 'string' && value.length > 0 && value === value.trim()
   ? value
   : undefined;
}

function optionalText(value: unknown): string | undefined {
 return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * `/auth/me` 응답을 전역 인증 상태의 명시적 allowlist로 축소한다.
 * 필수 loginId/표시명이 모호하면 세션을 신뢰하지 않으며, esntlId가 없다고 loginId로 대체하지 않는다.
 */
export function normalizeAuthUser(value: unknown): AuthUser {
 if (!isRecord(value)) throw new Error('현재 사용자 응답이 올바르지 않습니다.');

 const id = identityText(value.id);
 const name = optionalText(value.name);
 if (!id || !name) throw new Error('현재 사용자 응답이 올바르지 않습니다.');

 const user: AuthUser = { id, name, ...normalizeAuthorizationState(value) };
 const esntlId = identityText(value.esntlId);
 const role = identityText(value.role);
 const userSe = identityText(value.userSe);
 const email = optionalText(value.email);

 if (esntlId) user.esntlId = esntlId;
 if (role) user.role = role;
 if (userSe) user.userSe = userSe;
 if (email) user.email = email;
 if (value.passwordChangeRequired === true) {
   user.passwordChangeRequired = true;
   if (value.passwordExpired === true) user.passwordExpired = true;
 }
 return user;
}

// login/logout은 토큰을 HttpOnly 쿠키로 바인딩하는 Next Route Handler의 전체 envelope를
// strict Zod로 검증해야 한다. 그래서 data만 풀어주는 일반 API client와 분리한 Axios special
// transport를 쓴다. baseURL:''은 '/api/v1/api/auth/*' 이중 prefix 회귀를 차단한다.
const ROUTE_HANDLER = { baseURL: '', withCredentials: true, timeout: AUTH_BROWSER_REQUEST_TIMEOUT_MS } as const;

function axiosErrorResponseData(error: unknown): unknown {
 if (!isRecord(error) || !isRecord(error.response)) return undefined;
 return error.response.data;
}

/** 로그인 요청의 답을 읽는다. 비밀번호 로그인과 통합로그인의 BFF 는 성공·실패 모두 같은 모양으로 답한다. */
async function readLogin(send: () => Promise<{ data: unknown }>): Promise<LoginResponse> {
   let response;
   try {
     response = await send();
   } catch (error: unknown) {
     const responseData = axiosErrorResponseData(error);
     const failure = authLoginResponseSchema.safeParse(responseData);
     if (failure.success && !failure.data.success) throw new Error(failure.data.message);
     if (responseData !== undefined) throw new Error('로그인 응답이 올바르지 않습니다.');
     throw error;
   }
   const parsed = authLoginResponseSchema.parse(response.data);
   if (!parsed.success) throw new Error(parsed.message);
   return authLoginDataSchema.parse(parsed.data);
}

// 백엔드 문구의 언어는 지금 화면(로그인)의 로케일이다(ADR-0063). BFF 가 ko·en 만 넘긴다.
const loginTransport = () => ({ ...ROUTE_HANDLER, headers: { 'Accept-Language': effectiveBrowserLocale() } });

export const authService = {
 /** 로그인 (Next.js Route Handler를 통해 HttpOnly 쿠키 바인딩) */
 login: (loginData: GeneratedOperationRequest<'login'>): Promise<LoginResponse> =>
   readLogin(() => axios.post<unknown>('/api/auth/login', loginData, loginTransport())),

 /** 인증 서버에서 돌아온 값으로 통합로그인을 끝낸다. 응답은 비밀번호 로그인과 같다. */
 completeSsoLogin: (answer: SsoAnswer): Promise<LoginResponse> =>
   readLogin(() => axios.post<unknown>('/api/auth/login/sso/complete', answer, { ...loginTransport(), xsrfCookieName: 'XSRF-TOKEN', xsrfHeaderName: 'X-XSRF-TOKEN' })),

 /** 로그아웃 (Next.js Route Handler를 통해 로컬/원격 세션 쿠키 해제). 서버 쪽 로그아웃이 확인됐는지를 돌려준다. */
 logout: async (options?: LogoutOptions): Promise<AuthServerLogout> => {
   const config = options?.localOnly
     ? { ...ROUTE_HANDLER, headers: { 'X-Logout-Scope': 'local' } }
     : ROUTE_HANDLER;
   const response = await axios.post<unknown>('/api/auth/logout', undefined, config);
   const parsed = authLogoutResponseSchema.parse(response.data);
   return authLogoutDataSchema.parse(parsed.data).serverLogout;
 },

 /**
  * 토큰 갱신 (Next.js Route Handler를 통해 HttpOnly 쿠키 재발행).
  *
  * 자동 재발급(axios 인터셉터)과 **단일 실행을 공유**한다 — 백엔드가 리프레시 토큰을 회전시키므로
  * 두 경로가 따로 쏘면 늦게 도착한 쪽만 401 이 되고, 세션은 연장됐는데 호출자만 실패로 본다.
  * 새 토큰은 Route Handler 가 HttpOnly 쿠키로 심으므로 돌려줄 값이 없다.
  */
 reissue: async (): Promise<void> => {
   await reissueSession();
 },

 /** 현재 사용자정보 조회 (백엔드에 직접 쏘며, 미들웨어가 accessToken 쿠키를 낚아채 Bearer 헤더를 주입해 줌) */
 getCurrentUser: async (): Promise<UserInfo> => {
   const response = await executeGeneratedOperation(getCurrentUserOperation, {});
   return normalizeAuthUser(response);
 },
};
