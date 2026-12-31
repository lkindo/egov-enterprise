import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { forwardedClientIpHeaders } from '@/lib/api/forwarded-client-ip';
import { forwardedTraceHeaders } from '@/lib/api/forwarded-trace-headers';
import { canForwardSession, isSameRequestAuthority } from './request-origin';

/** 일반 프록시·서버 액션의 본문 상한(MiB). 멀티파트 업로드는 전용 스트리밍 Route Handler 를 거친다(GAP-FE-002). */
export const GENERAL_PROXY_MAX_BODY_MIB = 2;

/** 백엔드 요청 상한(50MiB) + multipart 경계·메타데이터 여유 2MiB. */
export const STREAMING_UPLOAD_MAX_BODY_MIB = 52;
export const STREAMING_UPLOAD_MAX_BODY_BYTES = STREAMING_UPLOAD_MAX_BODY_MIB * 1024 * 1024;

const CSRF_TOKEN_COOKIE = 'XSRF-TOKEN';
const NON_CREDENTIAL_COOKIES = new Set([CSRF_TOKEN_COOKIE, 'session_exp']);

export class PayloadTooLargeError extends Error {
  constructor(message = '첨부 파일이 허용 크기를 넘습니다.') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export interface StreamingMultipartProxyOptions {
  maxBytes?: number;
  backendBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

function jsonError(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { success: false, code, message },
    { status, headers: { 'Cache-Control': 'no-store' } },
  );
}

function timingSafeEquals(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, 'utf8');
  const rightBytes = Buffer.from(right, 'utf8');
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function hasCredentialCookiesOtherThan(request: NextRequest, allowedName: string): boolean {
  return request.cookies
    .getAll()
    .some((cookie) => cookie.name !== allowedName && !NON_CREDENTIAL_COOKIES.has(cookie.name));
}

function resolveUpstreamUrl(upstreamPath: string, search: string, baseUrlOverride?: string): URL {
  const rawBase = (
    baseUrlOverride
    || process.env.BACKEND_API_URL
    || process.env.NEXT_PUBLIC_API_URL
    || 'http://127.0.0.1:8080/api/v1'
  ).replace(/\/$/, '');
  const base = new URL(`${rawBase}/`);
  if ((base.protocol !== 'http:' && base.protocol !== 'https:') || base.username || base.password) {
    throw new Error('유효한 백엔드 API 주소가 필요합니다.');
  }
  const normalizedPath = upstreamPath.replace(/^\/+/, '');
  const target = new URL(normalizedPath, base);
  if (search) target.search = search;
  return target;
}

/**
 * 누적 바이트가 `maxBytes` 를 넘으면 즉시 스트림을 끊고 `onLimitExceeded` 를 호출한다.
 * 전체 본문을 메모리에 모으지 않고 청크 단위로 통과시키므로 O(1) 버퍼만 사용한다.
 */
export function createByteLimitStream(
  maxBytes: number,
  onLimitExceeded: () => void,
): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        onLimitExceeded();
        controller.error(new PayloadTooLargeError());
        return;
      }
      controller.enqueue(chunk);
    },
  });
}

function combinedSignal(requestSignal: AbortSignal | undefined, controllerSignal: AbortSignal): AbortSignal {
  if (!requestSignal) return controllerSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([requestSignal, controllerSignal]);
  }
  if (requestSignal.aborted) {
    const aborted = new AbortController();
    aborted.abort(requestSignal.reason);
    return aborted.signal;
  }
  return controllerSignal;
}

/**
 * 대용량 multipart 업로드를 Next 메모리에 버퍼링하지 않고 백엔드로 스트리밍 프록시한다(GAP-FE-002).
 *
 * <p>본문 스트림을 단 1바이트도 읽기 전에 동일 출처(Origin/Referer), `Sec-Fetch-Dest`, 인증(`accessToken` 쿠키 또는
 * Bearer 헤더), 이중 제출 CSRF(`XSRF-TOKEN`), `multipart/form-data` 형식, `Content-Length` 상한을 모두 검사한다.
 */
export async function proxyStreamingMultipartUpload(
  request: NextRequest,
  upstreamPath: string,
  options: StreamingMultipartProxyOptions = {},
): Promise<NextResponse> {
  const maxBytes = options.maxBytes ?? STREAMING_UPLOAD_MAX_BODY_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  const source = request.headers.get('origin') ?? request.headers.get('referer');
  if (source && !isSameRequestAuthority(source, request.headers.get('host') ?? request.nextUrl.host)) {
    return jsonError(403, 'INVALID_ORIGIN', 'Access denied: untrusted Origin header');
  }

  if (!canForwardSession(request.headers.get('sec-fetch-dest'))) {
    return jsonError(401, 'C401', '인증이 필요합니다.');
  }

  const accessTokenCookie = request.cookies.get('accessToken')?.value;
  const incomingAuth = request.headers.get('authorization');
  let upstreamAuth: string;
  let upstreamCookieHeader: string | undefined;
  let upstreamXsrfToken: string | undefined;

  if (accessTokenCookie) {
    const cookieToken = request.cookies.get(CSRF_TOKEN_COOKIE)?.value;
    const headerToken = request.headers.get('x-xsrf-token');
    if (!cookieToken || !headerToken || !timingSafeEquals(cookieToken, headerToken)) {
      return jsonError(403, 'INVALID_CSRF', '보안 토큰 검증에 실패했습니다.');
    }
    upstreamAuth = `Bearer ${accessTokenCookie}`;
    upstreamCookieHeader = `accessToken=${accessTokenCookie}; ${CSRF_TOKEN_COOKIE}=${cookieToken}`;
    upstreamXsrfToken = headerToken;
  } else if (incomingAuth && /^Bearer\s+\S+$/i.test(incomingAuth) && !hasCredentialCookiesOtherThan(request, 'accessToken')) {
    upstreamAuth = incomingAuth;
  } else {
    return jsonError(401, 'C401', '인증이 필요합니다.');
  }

  const contentType = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\b/i.test(contentType)) {
    return jsonError(415, 'C415', 'multipart/form-data 요청만 허용됩니다.');
  }

  const rawContentLength = request.headers.get('content-length');
  let validContentLength: string | undefined;
  if (rawContentLength !== null && rawContentLength.trim() !== '') {
    const trimmed = rawContentLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return jsonError(400, 'C400', '올바르지 않은 Content-Length 헤더입니다.');
    }
    const parsedLength = Number(trimmed);
    if (!Number.isSafeInteger(parsedLength) || parsedLength > maxBytes) {
      return jsonError(413, 'C413', '첨부 파일이 허용 크기를 넘습니다.');
    }
    validContentLength = trimmed;
  }

  if (!request.body) {
    return jsonError(400, 'C400', '업로드 요청 본문이 비어 있습니다.');
  }

  let targetUrl: URL;
  try {
    targetUrl = resolveUpstreamUrl(upstreamPath, request.nextUrl.search, options.backendBaseUrl);
  } catch {
    return jsonError(500, 'UPSTREAM_CONFIG_ERROR', '백엔드 업로드 주소를 확인할 수 없습니다.');
  }

  const upstreamHeaders = new Headers();
  upstreamHeaders.set('Content-Type', contentType);
  upstreamHeaders.set('Authorization', upstreamAuth);
  if (validContentLength !== undefined) upstreamHeaders.set('Content-Length', validContentLength);
  if (upstreamCookieHeader) upstreamHeaders.set('Cookie', upstreamCookieHeader);
  if (upstreamXsrfToken) upstreamHeaders.set('X-XSRF-TOKEN', upstreamXsrfToken);
  const accept = request.headers.get('accept');
  if (accept) upstreamHeaders.set('Accept', accept);
  const acceptLanguage = request.headers.get('accept-language');
  if (acceptLanguage) upstreamHeaders.set('Accept-Language', acceptLanguage);
  const traceHeaders = forwardedTraceHeaders(request.headers);
  for (const [key, value] of Object.entries(traceHeaders)) {
    upstreamHeaders.set(key, value);
  }
  for (const [key, value] of Object.entries(forwardedClientIpHeaders(request.headers))) {
    upstreamHeaders.set(key, value);
  }

  const controller = new AbortController();
  let limitExceeded = false;
  const limitedBody = request.body.pipeThrough(
    createByteLimitStream(maxBytes, () => {
      limitExceeded = true;
      controller.abort(new PayloadTooLargeError());
    }),
  );

  try {
    const upstreamResponse = await fetchImpl(targetUrl.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body: limitedBody,
      duplex: 'half',
      cache: 'no-store',
      redirect: 'error',
      signal: combinedSignal(request.signal, controller.signal),
    } as RequestInit);

    const responseHeaders = new Headers();
    const responseContentType = upstreamResponse.headers.get('content-type');
    if (responseContentType) responseHeaders.set('Content-Type', responseContentType);
    const traceId = upstreamResponse.headers.get('x-trace-id');
    if (traceId) responseHeaders.set('X-Trace-Id', traceId);
    if (traceHeaders['X-Request-Id']) responseHeaders.set('X-Request-Id', traceHeaders['X-Request-Id']);
    responseHeaders.set('Cache-Control', 'no-store');

    return new NextResponse(upstreamResponse.body, {
      status: upstreamResponse.status,
      headers: responseHeaders,
    });
  } catch (error) {
    if (limitExceeded || error instanceof PayloadTooLargeError) {
      return jsonError(413, 'C413', '첨부 파일이 허용 크기를 넘습니다.');
    }
    return jsonError(502, 'UPSTREAM_UNAVAILABLE', '파일 업로드 요청을 전달하지 못했습니다.');
  }
}
