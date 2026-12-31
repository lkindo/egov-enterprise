import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { TokenResponseResponseSchema } from '@/types/generated-zod';
import { authLoginResponseSchema } from './auth-bff-contract';
import { getJwtExpiryMs, cookieMaxAgeSecondsFrom } from './jwt';
import { shouldUseSecureSessionCookie } from './session-cookie-policy';

function isSecureCookieRequest(request: NextRequest): boolean {
  return shouldUseSecureSessionCookie(
    request,
    process.env.NODE_ENV,
    process.env.ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE === 'true',
  );
}

export function refreshTokenCookiePath(request: NextRequest): '/api/auth' | '/api/v1/auth' {
  return request.nextUrl.pathname.startsWith('/api/v1/auth') ? '/api/v1/auth' : '/api/auth';
}

export function forwardAuthSetCookies(
  request: NextRequest,
  response: NextResponse,
  setCookieHeaders: readonly string[],
): void {
  const targetPath = refreshTokenCookiePath(request);
  for (const cookieStr of setCookieHeaders) {
    if (cookieStr.trimStart().startsWith('refreshToken=')) {
      const rewritten = /;\s*path=[^;]*/i.test(cookieStr)
        ? cookieStr.replace(/;\s*path=[^;]*/i, `; Path=${targetPath}`)
        : `${cookieStr}; Path=${targetPath}`;
      response.headers.append('Set-Cookie', rewritten);
    } else {
      response.headers.append('Set-Cookie', cookieStr);
    }
  }
}

export function clearSessionCookies(request: NextRequest, response: NextResponse) {
  const secure = isSecureCookieRequest(request);
  const refreshPath = refreshTokenCookiePath(request);
  for (const [name, cookiePath, httpOnly] of [
    ['accessToken', '/', true],
    ['refreshToken', refreshPath, true],
    ['session_exp', '/', false],
  ] as const) {
    response.cookies.set(name, '', {
      httpOnly,
      secure,
      sameSite: 'strict',
      path: cookiePath,
      expires: new Date(0),
    });
  }
}

export function clearMfaCookies(request: NextRequest, response: NextResponse) {
  const secure = isSecureCookieRequest(request);
  const restrictedPath = refreshTokenCookiePath(request);
  for (const name of ['mfa_challenge', 'mfa_reauth']) {
    response.cookies.set(name, '', {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: restrictedPath,
      expires: new Date(0),
    });
  }
}

type RestrictedCookie = 'mfa_challenge' | 'mfa_reauth' | 'sso_ticket';

/** 제한된 인증 쿠키(MFA 도전·재인증, 통합로그인 표)는 시작한 경로(본 경로나 별칭)의 후속 요청에 실려야 한다. */
const restrictedCookiePath = (request: NextRequest) => refreshTokenCookiePath(request);

export function setRestrictedCookie(request: NextRequest, response: NextResponse, name: RestrictedCookie, value: unknown, expiresAt: unknown) {
  const token = z.string().min(1).max(1024).parse(value);
  const expiry = z.iso.datetime({ offset: true }).parse(expiresAt);
  const maxAge = Math.floor((Date.parse(expiry) - Date.now()) / 1000);
  if (maxAge <= 0) throw new Error('Expired authentication challenge');
  response.cookies.set(name, token, {
    httpOnly: true,
    secure: isSecureCookieRequest(request),
    sameSite: 'strict', path: restrictedCookiePath(request), maxAge,
  });
}

/** Set-Cookie 머리글을 덧붙인다. cookies.set 은 자기가 아는 쿠키로 머리글을 다시 써서 백엔드가 준 재발급 쿠키를 지운다. */
export function expireRestrictedCookie(request: NextRequest, response: NextResponse, name: RestrictedCookie) {
  response.headers.append('Set-Cookie', `${name}=; Path=${restrictedCookiePath(request)}; Expires=${new Date(0).toUTCString()}; HttpOnly; SameSite=Strict${isSecureCookieRequest(request) ? '; Secure' : ''}`);
}

/** Backend tokens never become browser JSON. A restricted challenge cannot retain a previous session. */
export function authenticationResponse(request: NextRequest, value: unknown, setCookieHeaders: readonly string[] = []) {
  const token = TokenResponseResponseSchema.parse(value);
  const stage = token.authenticationStage ?? 'AUTHENTICATED';
  if (stage === 'MFA_REQUIRED' || stage === 'ENROLLMENT_REQUIRED') {
    if (token.accessToken || token.groups?.length || token.permissions?.length) throw new Error('Invalid restricted authentication state');
    const response = NextResponse.json(authLoginResponseSchema.parse({ success: true, data: {
      authenticationStage: stage, mfaChallengeExpiresAt: token.mfaChallengeExpiresAt,
    } }), { headers: { 'Cache-Control': 'no-store' } });
    clearSessionCookies(request, response);
    clearMfaCookies(request, response);
    setRestrictedCookie(request, response, 'mfa_challenge', token.mfaChallenge, token.mfaChallengeExpiresAt);
    return response;
  }
  if (stage !== 'AUTHENTICATED' || !token.accessToken) throw new Error('Invalid authenticated response');
  // role 은 표시 호환용이다. 그룹이 하나도 없는 사용자는 role 없이 로그인한다 — 권한은 빈 permissions 가 정한다.
  const response = NextResponse.json(authLoginResponseSchema.parse({ success: true, data: {
    ...(token.role ? { role: token.role } : {}),
    groups: token.groups, permissions: token.permissions, authorizationVersion: token.authorizationVersion,
    ...(token.authenticationStage ? { authenticationStage: 'AUTHENTICATED' } : {}),
    ...(token.recoveryCodes?.length ? { recoveryCodes: token.recoveryCodes } : {}),
  } }), { headers: { 'Cache-Control': 'no-store' } });
  const expMs = getJwtExpiryMs(token.accessToken);
  const maxAge = cookieMaxAgeSecondsFrom(expMs);
  const secure = shouldUseSecureSessionCookie(request, process.env.NODE_ENV, process.env.ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE === 'true');
  response.cookies.set('accessToken', token.accessToken, { httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge });
  if (expMs) response.cookies.set('session_exp', String(expMs), { httpOnly: false, secure, sameSite: 'strict', path: '/', maxAge });
  clearMfaCookies(request, response);
  // ResponseCookies reserializes Set-Cookie on set(); append upstream cookies last.
  forwardAuthSetCookies(request, response, setCookieHeaders);
  return response;
}
