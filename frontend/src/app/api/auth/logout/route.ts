import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { authUpstreamRequestConfig } from '@/lib/auth/auth-request-policy';
import { authLogoutResponseSchema, type AuthServerLogout } from '@/lib/auth/auth-bff-contract';
import { clearMfaCookies, clearSessionCookies, forwardAuthSetCookies } from '@/lib/auth/auth-session-response';
import { forwardedClientIpHeaders } from '@/lib/api/forwarded-client-ip';
import { forwardedTraceHeaders } from '@/lib/api/forwarded-trace-headers';
import { forwardedCsrfTokenHeader } from '@/lib/api/forwarded-csrf-token';
import {
  parseGeneratedOperationRequest,
  parseGeneratedOperationResponse,
} from '@/lib/api/generated-operation';
import { logoutOperation } from '@/types/generated-operations';
import { logErrorSafely } from '@/lib/safe-error-log';

const BACKEND_URL = (process.env.BACKEND_API_URL || 'http://127.0.0.1:8080/api/v1').replace(/\/$/, '');

function expireLocalSessionCookies(request: NextRequest, response: NextResponse) {
  clearMfaCookies(request, response);
  clearSessionCookies(request, response);
}

function logoutResponse(serverLogout: AuthServerLogout) {
  return NextResponse.json(authLogoutResponseSchema.parse({
    success: true,
    data: { cleared: true, serverLogout },
  }), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  // 다른 곳의 새 로그인으로 대체된 세션에서는 백엔드 로그아웃을 호출하면 새 로그인의 리프레시 토큰과
  // 세션차수까지 폐기되므로, 현재 브라우저의 HttpOnly 세션·MFA 쿠키만 만료한다.
  if (request.headers.get('x-logout-scope') === 'local') {
    const nextResponse = logoutResponse('not-requested');
    expireLocalSessionCookies(request, nextResponse);
    return nextResponse;
  }

  try {
    // 백엔드로 로그아웃 전송 (쿠키 및 Authorization 헤더 포함 중개)
    const cookieHeader = request.headers.get('cookie') || '';
    const authHeader = request.headers.get('authorization') || '';
    
    // 만약 accessToken 쿠키가 있으면 Bearer 헤더를 백엔드로 중개 포워딩
    const accessToken = request.cookies.get('accessToken')?.value;
    const resolvedAuthHeader = accessToken ? `Bearer ${accessToken}` : authHeader;

    const upstreamRequest = parseGeneratedOperationRequest(logoutOperation, undefined);
    const response = await axios.post(`${BACKEND_URL}/auth/logout`, upstreamRequest, {
      // Finish revocation even if the browser disconnects; the deadline still applies.
      ...authUpstreamRequestConfig(),
      headers: {
        'Cookie': cookieHeader,
        ...(resolvedAuthHeader ? { 'Authorization': resolvedAuthHeader } : {}),
        // 쿠키 자격을 넘기므로 브라우저의 이중 제출 CSRF 헤더도 함께 넘긴다.
        ...forwardedCsrfTokenHeader(request.headers),
        // 요청 제한·감사 IP 입력(ADR-0019). 신뢰 앞단 프록시가 없으면 넘기지 않는다.
        ...forwardedClientIpHeaders(request.headers),
        ...forwardedTraceHeaders(request.headers),
      },
    });
    parseGeneratedOperationResponse(logoutOperation, response.data);

    const nextResponse = logoutResponse('confirmed');

    // 백엔드가 돌려준 Set-Cookie 헤더(예: refreshToken 삭제 쿠키 등)가 있으면 BFF 경로에 맞게 정규화해 포워딩
    const setCookieHeader = response.headers['set-cookie'];
    if (setCookieHeader) {
      forwardAuthSetCookies(request, nextResponse, setCookieHeader);
    }

    // 백엔드 응답과 무관하게 로컬 세션 쿠키를 마지막에 만료시킨다.
    // refreshToken 이 남으면 reissue 가 새 accessToken 을 만들어 로그아웃을 되돌릴 수 있다.
    expireLocalSessionCookies(request, nextResponse);

    return nextResponse;
  } catch (error) {
    // 백엔드 통신 실패 시에도 브라우저 로컬 쿠키는 지워주는 것이 Fail-Safe 함. 다만 서버의 리프레시 토큰 폐기는 끝났는지
    // 모르므로 응답으로 구분하고 운영자가 볼 수 있게 남긴다 — 요약(문구·상태·코드)만 남기고 요청·응답 본문과 자격은 싣지 않는다.
    logErrorSafely('[auth-logout] 백엔드 로그아웃이 실패해 브라우저 쿠키만 만료했습니다.', error);
    const nextResponse = logoutResponse('unconfirmed');
    
    expireLocalSessionCookies(request, nextResponse);
    
    return nextResponse;
  }
}
