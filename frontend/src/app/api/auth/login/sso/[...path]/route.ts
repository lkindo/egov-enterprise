import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { readBoundedJson, RequestBodyTooLargeError } from '@/lib/api/bounded-json-body';
import { forwardedClientIpHeaders } from '@/lib/api/forwarded-client-ip';
import { forwardedTraceHeaders } from '@/lib/api/forwarded-trace-headers';
import { parseGeneratedOperationRequest, parseGeneratedOperationResponse } from '@/lib/api/generated-operation';
import { AUTH_JSON_BODY_MAX_BYTES, authUpstreamRequestConfig, forwardedLanguageHeaders } from '@/lib/auth/auth-request-policy';
import { authenticationResponse, clearSessionCookies, expireRestrictedCookie, setRestrictedCookie } from '@/lib/auth/auth-session-response';
import { isTrustedBrowserWrite } from '@/lib/auth/bff-write-guard';
import { safeLoginFailure } from '@/lib/auth/login-error';
import { ssoAnswerSchema, ssoBrowserRequests, ssoConfirmSchema, ssoStartSchema, type SsoAction } from '@/lib/auth/sso-bff-contract';
import {
  ssoCompleteLinkOperation, ssoCompleteLoginOperation, ssoStartLinkOperation, ssoStartLoginOperation, ssoUnlinkOperation,
  type GeneratedOperationResponse,
} from '@/types/generated-operations';

const BACKEND_URL = (process.env.BACKEND_API_URL || 'http://127.0.0.1:8080/api/v1').replace(/\/$/, '');
const TICKET = 'sso_ticket';
type RouteContext = { params: Promise<{ path: string[] }> };

const done = (data: unknown) => NextResponse.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
const refused = (status: number) => NextResponse.json({ success: false }, { status, headers: { 'Cache-Control': 'no-store' } });

function headers(request: NextRequest, authenticated: boolean) {
  const accessToken = request.cookies.get('accessToken')?.value;
  return {
    'Content-Type': 'application/json', ...forwardedClientIpHeaders(request.headers), ...forwardedTraceHeaders(request.headers), ...forwardedLanguageHeaders(request.headers),
    ...(authenticated && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}

/** 이 브라우저가 시작한 일이 없거나 시간이 지났다. */
class MissingTicketError extends Error {}

/** 표는 스크립트가 읽을 수 없는 쿠키에만 두고, 화면에는 옮겨 갈 주소만 준다. */
function started(request: NextRequest, start: GeneratedOperationResponse<typeof ssoStartLoginOperation>) {
  const response = done(ssoStartSchema.parse({ authorizationUrl: start.authorizationUrl }));
  setRestrictedCookie(request, response, TICKET, start.ticket, start.expiresAt);
  return response;
}

const actions: Record<SsoAction, (request: NextRequest, body: unknown) => Promise<NextResponse>> = {
  async start(request) {
    const upstream = await axios.post(`${BACKEND_URL}/auth/login/sso/start`, undefined, { ...authUpstreamRequestConfig(request), headers: headers(request, false) });
    return started(request, parseGeneratedOperationResponse(ssoStartLoginOperation, upstream.data));
  },
  async complete(request, body) {
    const ticket = request.cookies.get(TICKET)?.value;
    if (!ticket) throw new MissingTicketError();
    const answer = parseGeneratedOperationRequest(ssoCompleteLoginOperation, { ...ssoAnswerSchema.parse(body), ticket });
    const upstream = await axios.post(`${BACKEND_URL}/auth/login/sso/complete`, answer, { ...authUpstreamRequestConfig(request), headers: headers(request, false) });
    return authenticationResponse(request, parseGeneratedOperationResponse(ssoCompleteLoginOperation, upstream.data), upstream.headers['set-cookie'] ?? []);
  },
  async 'link/start'(request, body) {
    const confirm = parseGeneratedOperationRequest(ssoStartLinkOperation, ssoConfirmSchema.parse(body));
    const upstream = await axios.post(`${BACKEND_URL}/auth/login/sso/link/start`, confirm, { ...authUpstreamRequestConfig(request), headers: headers(request, true) });
    return started(request, parseGeneratedOperationResponse(ssoStartLinkOperation, upstream.data));
  },
  async 'link/complete'(request, body) {
    const ticket = request.cookies.get(TICKET)?.value;
    if (!ticket) throw new MissingTicketError();
    const answer = parseGeneratedOperationRequest(ssoCompleteLinkOperation, { ...ssoAnswerSchema.parse(body), ticket });
    const upstream = await axios.post(`${BACKEND_URL}/auth/login/sso/link/complete`, answer, { ...authUpstreamRequestConfig(request), headers: headers(request, true) });
    parseGeneratedOperationResponse(ssoCompleteLinkOperation, upstream.data);
    return done({ completed: true });
  },
  async 'link/remove'(request, body) {
    const confirm = parseGeneratedOperationRequest(ssoUnlinkOperation, ssoConfirmSchema.parse(body));
    const upstream = await axios.post(`${BACKEND_URL}/auth/login/sso/link/remove`, confirm, { ...authUpstreamRequestConfig(request), headers: headers(request, true) });
    parseGeneratedOperationResponse(ssoUnlinkOperation, upstream.data);
    // 끊으면 서버가 이 계정의 세션을 모두 끝낸다.
    const response = done({ completed: true });
    clearSessionCookies(request, response);
    return response;
  },
};

function statusOf(error: unknown) {
  if (error instanceof MissingTicketError) return 401;
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  return status && [400, 401, 403, 404, 409, 429, 503].includes(status) ? status : 502;
}

/** 로그인을 끝내지 못한 답은 비밀번호 로그인의 실패와 같은 모양이고 백엔드의 문구를 싣지 않는다. */
function failure(action: SsoAction, status: number) {
  if (action !== 'complete') return refused(status);
  const login = safeLoginFailure(status);
  return NextResponse.json(login.body, { status: login.status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * 통합로그인(ADR-0086)의 시작·완료와 잇기·끊기. 표는 끝낸 요청만 지운다 — 두 탭에서 시작했으면 앞 탭의 실패가 나중 탭의 표를 지우지 않아야 한다. 남은
 * 표는 짝이 맞는 답이 없으면 쓸 수 없고 10분 뒤 사라진다.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  if (!isTrustedBrowserWrite(request)) return refused(403);
  const path = (await context.params).path.join('/');
  if (!Object.hasOwn(actions, path)) return refused(404);
  const action = path as SsoAction;
  if (action.startsWith('link/') && !request.cookies.get('accessToken')?.value) return refused(401);
  let body: unknown;
  try {
    body = ssoBrowserRequests[action].parse(await readBoundedJson(request, AUTH_JSON_BODY_MAX_BYTES));
  } catch (error) {
    return failure(action, error instanceof RequestBodyTooLargeError ? 413 : 400);
  }
  try {
    const response = await actions[action](request, body);
    if (action === 'complete' || action === 'link/complete') expireRestrictedCookie(request, response, TICKET);
    return response;
  } catch (error) {
    return failure(action, statusOf(error));
  }
}
