import { timingSafeEqual } from 'node:crypto';
import { NextRequest } from 'next/server';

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

function hasValidCsrf(request: NextRequest) {
  const cookieToken = request.cookies.get('XSRF-TOKEN')?.value;
  const headerToken = request.headers.get('x-xsrf-token');
  if (!cookieToken || !headerToken) return false;
  const cookieBytes = Buffer.from(cookieToken, 'utf8');
  const headerBytes = Buffer.from(headerToken, 'utf8');
  return cookieBytes.length === headerBytes.length && timingSafeEqual(cookieBytes, headerBytes);
}

/** 우리 화면이 보낸 쓰기 요청인가 — 출처와 CSRF 이중 제출을 함께 본다. 쿠키로 세션을 여닫는 BFF 는 백엔드의 CSRF 검사를 거치지 않는다. */
export function isTrustedBrowserWrite(request: NextRequest): boolean {
  return sameOrigin(request) && hasValidCsrf(request);
}
