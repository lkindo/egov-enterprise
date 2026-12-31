import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { authUpstreamRequestConfig } from '@/lib/auth/auth-request-policy';
import { getJwtExpiryMs, cookieMaxAgeSecondsFrom } from '@/lib/auth/jwt';
import { authReissueResponseSchema } from '@/lib/auth/auth-bff-contract';
import { forwardAuthSetCookies } from '@/lib/auth/auth-session-response';
import { shouldUseSecureSessionCookie } from '@/lib/auth/session-cookie-policy';
import { forwardedClientIpHeaders } from '@/lib/api/forwarded-client-ip';
import { forwardedTraceHeaders } from '@/lib/api/forwarded-trace-headers';
import { forwardedCsrfTokenHeader } from '@/lib/api/forwarded-csrf-token';
import {
  parseGeneratedOperationRequest,
  parseGeneratedOperationResponse,
} from '@/lib/api/generated-operation';
import { reissueOperation } from '@/types/generated-operations';

const BACKEND_URL = (process.env.BACKEND_API_URL || 'http://127.0.0.1:8080/api/v1').replace(/\/$/, '');

// 시간 만료와 다른 종료 사유는 구별할 수 없다. 서버가 대체를 확인한 경우에만 다른 곳의 로그인을 알린다.
const SESSION_EXPIRED_MESSAGE = '세션이 종료되었습니다. 다시 로그인해 주세요.';
const SESSION_REPLACED_MESSAGE = '다른 곳에서 로그인하여 현재 세션을 연장할 수 없습니다. 다시 로그인해 주세요.';
const SESSION_REPLACED_BACKEND_CODE = 'A010';
const REISSUE_UNAVAILABLE_MESSAGE = '세션 연장 서비스에 일시적으로 연결할 수 없습니다.';

function upstreamStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const response = (error as { response?: unknown }).response;
  if (!response || typeof response !== 'object') return undefined;
  const status = (response as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

function upstreamErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const response = (error as { response?: unknown }).response;
  if (!response || typeof response !== 'object') return undefined;
  const data = (response as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return undefined;
  const code = (data as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function safeReissueFailure(status?: number, backendCode?: string) {
  if (status === 401 && backendCode === SESSION_REPLACED_BACKEND_CODE) {
    return {
      status,
      body: {
        success: false as const,
        code: 'SESSION_REPLACED' as const,
        message: SESSION_REPLACED_MESSAGE,
      },
    };
  }

  if (status === 401 || status === 403) {
    return {
      status,
      body: {
        success: false as const,
        code: 'SESSION_EXPIRED' as const,
        message: SESSION_EXPIRED_MESSAGE,
      },
    };
  }

  if (status === 429) {
    return {
      status,
      body: {
        success: false as const,
        code: 'REISSUE_RATE_LIMITED' as const,
        message: '세션 연장 요청이 많습니다. 잠시 후 다시 시도해주세요.',
      },
    };
  }

  return {
    status: status !== undefined && status >= 400 && status < 500 ? status : 502,
    body: {
      success: false as const,
      code: 'REISSUE_PROXY_ERROR' as const,
      message: REISSUE_UNAVAILABLE_MESSAGE,
    },
  };
}

function reissueResponse(body: unknown, status: number) {
  return NextResponse.json(authReissueResponseSchema.parse(body), {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(request: NextRequest) {
  try {
    // 백엔드로 reissue 요청 (쿠키 포워딩)
    const cookieHeader = request.headers.get('cookie') || '';
    const upstreamRequest = parseGeneratedOperationRequest(reissueOperation, undefined);

    const response = await axios.post(`${BACKEND_URL}/auth/reissue`, upstreamRequest, {
      ...authUpstreamRequestConfig(request),
      headers: {
        'Cookie': cookieHeader,
        // 쿠키 자격을 넘기므로 브라우저의 이중 제출 CSRF 헤더도 함께 넘긴다.
        ...forwardedCsrfTokenHeader(request.headers),
        // 요청 제한·감사 IP 입력(ADR-0019). 신뢰 앞단 프록시가 없으면 넘기지 않는다.
        ...forwardedClientIpHeaders(request.headers),
        ...forwardedTraceHeaders(request.headers),
      },
    });

    let tokenResponse;
    try {
      tokenResponse = parseGeneratedOperationResponse(reissueOperation, response.data);
    } catch {
      const failure = safeReissueFailure(502);
      return reissueResponse(failure.body, failure.status);
    }

    const { accessToken, groups, permissions, authorizationVersion } = tokenResponse;
    if (accessToken) {

      // Display grants may reach JavaScript; token material remains in HttpOnly cookies only.
      // client.ts 인터셉터는 200/success 를 재발급 성공 신호로만 사용하고, 실제 토큰은
      // 아래 HttpOnly 쿠키로만 재설정된다. 바디로 토큰을 돌려주면 JS 메모리로 노출되므로 제거.
      const nextResponse = reissueResponse({
        success: true,
        data: { groups, permissions, authorizationVersion },
      }, 200);

      // [2026-08-15] login 과 동일 규약 — 쿠키 수명을 재발급된 토큰의 exp 에서 유도한다.
      //   재발급 경로에서 이것이 특히 중요하다: 24시간 고정이면 갱신할수록 쿠키만 계속 연장돼
      //   실제 토큰 수명과의 간극이 누적된다.
      const expMs = getJwtExpiryMs(accessToken);
      const maxAge = cookieMaxAgeSecondsFrom(expMs);

      // Secure=false 예외는 명시적으로 opt-in한 로컬 HTTP loopback에만 허용한다.
      const secureCookie = shouldUseSecureSessionCookie(
        request,
        process.env.NODE_ENV,
        process.env.ALLOW_INSECURE_LOOPBACK_AUTH_COOKIE === 'true',
      );
      nextResponse.cookies.set('accessToken', accessToken, {
        httpOnly: true,
        secure: secureCookie,
        sameSite: 'strict',
        path: '/',
        maxAge,
      });

      // 비민감 만료힌트 갱신 (login 과 동일 규약)
      if (expMs) {
        nextResponse.cookies.set('session_exp', String(expMs), {
          httpOnly: false,
          secure: secureCookie,
          sameSite: 'strict',
          path: '/',
          maxAge,
        });
      }

      // 백엔드가 돌려준 Set-Cookie가 있으면 BFF 경로에 맞게 refreshToken Path 를 정규화해 포워딩한다.
      const setCookieHeader = response.headers['set-cookie'];
      if (setCookieHeader) {
        forwardAuthSetCookies(request, nextResponse, setCookieHeader);
      }

      return nextResponse;
    }

    const failure = safeReissueFailure(502);
    return reissueResponse(failure.body, failure.status);
  } catch (error: unknown) {
    const failure = safeReissueFailure(upstreamStatus(error), upstreamErrorCode(error));
    return reissueResponse(failure.body, failure.status);
  }
}
