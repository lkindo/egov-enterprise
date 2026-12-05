import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { AUTH_JSON_BODY_MAX_BYTES, authUpstreamRequestConfig, forwardedLanguageHeaders } from '@/lib/auth/auth-request-policy';
import { z } from 'zod';
import { readBoundedJson, RequestBodyTooLargeError } from '@/lib/api/bounded-json-body';
import { parseGeneratedOperationRequest, parseGeneratedOperationResponse } from '@/lib/api/generated-operation';
import { forwardedClientIpHeaders } from '@/lib/api/forwarded-client-ip';
import { authenticationResponse, clearMfaCookies, clearSessionCookies, setRestrictedCookie } from '@/lib/auth/auth-session-response';
import { mfaBrowserRequests, mfaEnrollmentSchema, mfaSitePolicySchema, mfaStatusSchema } from '@/lib/auth/mfa-bff-contract';
import {
  mfaStatusOperation, mfaStartEnrollmentOperation, mfaPrepareEnrollmentOperation, mfaConfirmEnrollmentOperation,
  mfaVerifyLoginOperation, mfaReauthenticateOperation, mfaRegenerateRecoveryCodesOperation,
  mfaDisableOperation, mfaRecoverAccountOperation, mfaSitePolicyOperation, mfaChangeSitePolicyOperation,
} from '@/types/generated-operations';

const BACKEND_URL = (process.env.BACKEND_API_URL || 'http://127.0.0.1:8080/api/v1').replace(/\/$/, '');
const operations = {
  'enrollment/start': mfaStartEnrollmentOperation, 'enrollment/prepare': mfaPrepareEnrollmentOperation,
  'enrollment/confirm': mfaConfirmEnrollmentOperation, verify: mfaVerifyLoginOperation,
  reauthenticate: mfaReauthenticateOperation, 'recovery-codes': mfaRegenerateRecoveryCodesOperation,
  disable: mfaDisableOperation, 'recovery/admin': mfaRecoverAccountOperation,
  'site-policy': mfaChangeSitePolicyOperation,
} as const;
type RouteContext = { params: Promise<{ path: string[] }> };
const json = (data: unknown) => NextResponse.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
const details = z.record(z.string(), z.unknown());

function failure(status: number) {
  const message = status === 429 ? '인증 요청이 많습니다. 잠시 후 다시 시도해 주세요.'
    : status >= 500 ? '추가 인증 서비스에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'
    : status === 403 ? '이 작업을 수행할 권한이 없습니다.'
    : status === 409 ? '현재 2단계 인증 설정에서는 이 요청을 처리할 수 없습니다. 현재 상태를 확인한 뒤 다시 시도해 주세요.'
    : '추가 인증을 완료하지 못했습니다. 입력값과 만료 여부를 확인해 주세요.';
  return NextResponse.json({ success: false, message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

function headers(request: NextRequest, authenticated = true) {
  const accessToken = request.cookies.get('accessToken')?.value;
  return { 'Content-Type': 'application/json', ...forwardedClientIpHeaders(request.headers), ...forwardedLanguageHeaders(request.headers),
    ...(authenticated && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}

// The standalone server builds the request URL from its bind address, not from Host (next resolve-routes).
// A wildcard bind (the Docker image sets HOSTNAME=0.0.0.0) carries no public host to compare against.
const WILDCARD_BIND_HOSTNAMES = new Set(['0.0.0.0', '[::]']);

function sameOrigin(request: NextRequest) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  const host = request.headers.get('host');
  if (!host) return origin === request.nextUrl.origin;
  // Next normalizes loopback URL hosts to localhost. Compare the browser's actual
  // Host, but require it to normalize back to this request rather than trusting an override.
  const authority = /^(?:[A-Za-z0-9._-]+|\[[A-Fa-f0-9:.]+\])(?::([0-9]{1,5}))?$/.exec(host);
  if (!authority || (authority[1] !== undefined && (Number(authority[1]) < 1 || Number(authority[1]) > 65535))) return false;
  try {
    const actual = new URL(`${request.nextUrl.protocol}//${host}`);
    if (actual.protocol !== 'http:' && actual.protocol !== 'https:') return false;
    // Behind a wildcard bind only the browser-set Host and Origin can agree. proxy.ts already matches the Origin
    // host and port against Host for every API write; this also requires the scheme Next established, and the
    // CSRF double-submit check still follows.
    if (!WILDCARD_BIND_HOSTNAMES.has(request.nextUrl.hostname)
      && new NextRequest(actual).nextUrl.origin !== request.nextUrl.origin) return false;
    return origin === actual.origin;
  } catch { return false; }
}

/**
 * 409 는 사이트 전체 설정과 어긋난 요청일 때만 그대로 넘긴다 — 꺼진 동안의 거부(MFA409)와 설정 변경 자체의 충돌이다.
 * 그 밖의 409(행 잠금 충돌)는 설정이 바뀐 것이 아니므로 일시 장애로 돌려, 화면이 설정 변경을 단정하지 않게 한다.
 */
function statusOf(error: unknown, action?: string) {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 409) {
      const code = (error.response?.data as { code?: unknown } | null | undefined)?.code;
      return code === 'MFA409' || action === 'site-policy' ? 409 : 502;
    }
    if (status && [400, 401, 403, 429, 503].includes(status)) return status;
  }
  return 502;
}

/** 한 번도 바꾸지 않은 정책은 변경 시각·변경자가 없다 — 브라우저 계약은 그 둘을 null 로 고정한다. */
function sitePolicy(data: unknown) {
  const policy = details.parse(data);
  return mfaSitePolicySchema.parse({ ...policy, changedAt: policy.changedAt ?? null, changedBy: policy.changedBy ?? null });
}

export async function GET(request: NextRequest, context: RouteContext) {
  const path = (await context.params).path.join('/');
  if (path !== 'status' && path !== 'site-policy') return failure(404);
  if (!request.cookies.get('accessToken')?.value) return failure(401);
  try {
    if (path === 'site-policy') {
      const policy = await axios.get(`${BACKEND_URL}/auth/mfa/site-policy`, { ...authUpstreamRequestConfig(request), headers: headers(request) });
      return json(sitePolicy(parseGeneratedOperationResponse(mfaSitePolicyOperation, policy.data)));
    }
    const response = await axios.get(`${BACKEND_URL}/auth/mfa/status`, { ...authUpstreamRequestConfig(request), headers: headers(request) });
    return json(mfaStatusSchema.parse(parseGeneratedOperationResponse(mfaStatusOperation, response.data)));
  } catch (error) { return failure(statusOf(error)); }
}

function hasValidCsrf(request: NextRequest) {
  const cookieToken = request.cookies.get('XSRF-TOKEN')?.value;
  const headerToken = request.headers.get('x-xsrf-token');
  if (!cookieToken || !headerToken) return false;
  const cookieBytes = Buffer.from(cookieToken, 'utf8');
  const headerBytes = Buffer.from(headerToken, 'utf8');
  return cookieBytes.length === headerBytes.length && timingSafeEqual(cookieBytes, headerBytes);
}

export async function POST(request: NextRequest, context: RouteContext) {
  if (!sameOrigin(request) || !hasValidCsrf(request)) return failure(403);
  const path = (await context.params).path.join('/');
  if (!Object.hasOwn(operations, path)) return failure(404);
  const action = path as keyof typeof operations;
  const operation = operations[action];
  let body: Record<string, unknown>;
  try { body = mfaBrowserRequests[action].parse(await readBoundedJson(request, AUTH_JSON_BODY_MAX_BYTES)); }
  catch (error) { return failure(error instanceof RequestBodyTooLargeError ? 413 : 400); }
  const restricted = ['enrollment/prepare', 'enrollment/confirm', 'verify'].includes(action);
  if (restricted) {
    const challengeToken = request.cookies.get('mfa_challenge')?.value;
    if (!challengeToken) return failure(401);
    body = { ...body, challengeToken };
  } else if (!request.cookies.get('accessToken')?.value) return failure(401);
  if (['recovery-codes', 'disable', 'recovery/admin'].includes(action)) {
    const reauthToken = request.cookies.get('mfa_reauth')?.value;
    if (!reauthToken) return failure(401);
    body = { ...body, reauthToken };
  }
  try {
    const parsedBody = parseGeneratedOperationRequest(operation, body);
    const upstream = await axios.post(`${BACKEND_URL}/auth/mfa/${action}`, parsedBody, { ...authUpstreamRequestConfig(request), headers: headers(request, !restricted) });
    const data = parseGeneratedOperationResponse(operation, upstream.data);
    if (action === 'enrollment/confirm' || action === 'verify' || action === 'recovery-codes') {
      return authenticationResponse(request, data, upstream.headers['set-cookie'] ?? []);
    }
    if (action === 'enrollment/start' || action === 'enrollment/prepare') {
      const enrollment = details.parse(data);
      const response = json(mfaEnrollmentSchema.parse({ secret: enrollment.secret, otpauthUri: enrollment.otpauthUri, expiresAt: enrollment.expiresAt }));
      clearSessionCookies(request, response);
      clearMfaCookies(request, response);
      setRestrictedCookie(request, response, 'mfa_challenge', enrollment.challengeToken, enrollment.expiresAt);
      return response;
    }
    // 사이트 정책 변경은 요청자의 세션·제한 쿠키를 건드리지 않는다 — 다시 켠 뒤의 재로그인은 서버가 요청마다 판정한다.
    if (action === 'site-policy') return json(sitePolicy(data));
    if (action === 'reauthenticate') {
      const reauthentication = details.parse(data);
      const expiresAt = z.iso.datetime({ offset: true }).parse(reauthentication.expiresAt);
      const response = json({ expiresAt });
      setRestrictedCookie(request, response, 'mfa_reauth', reauthentication.reauthToken, expiresAt);
      return response;
    }
    const response = json({ completed: true });
    clearMfaCookies(request, response);
    if (action === 'disable') clearSessionCookies(request, response);
    return response;
  } catch (error) { return failure(statusOf(error, action)); }
}
