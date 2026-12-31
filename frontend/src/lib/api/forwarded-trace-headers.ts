/**
 * edge → Next.js → Spring API 간 상관 ID(`X-Request-Id`, W3C `traceparent`) 검증·전파 헬퍼.
 *
 * <p>브라우저가 임의로 보낸 개행·과장·all-zero traceparent 는 그대로 넘기지 않고 버리거나
 * 새 W3C traceparent 로 교체해 로그 주입과 OpenTelemetry 무시(00-000...000)를 막는다.
 */

const W3C_TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const ALL_ZERO_TRACE_ID = '0'.repeat(32);
const ALL_ZERO_SPAN_ID = '0'.repeat(16);
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

type HeaderSource = { get(name: string): string | null };

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function parseValidTraceparent(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = W3C_TRACEPARENT.exec(trimmed);
  if (!match) return null;
  const [, traceId, spanId] = match;
  if (traceId === ALL_ZERO_TRACE_ID || spanId === ALL_ZERO_SPAN_ID) return null;
  return trimmed;
}

export function parseValidRequestId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return SAFE_REQUEST_ID.test(trimmed) ? trimmed : null;
}

export function generateTraceparent(): { traceparent: string; traceId: string } {
  const traceBytes = new Uint8Array(16);
  const spanBytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(traceBytes);
  globalThis.crypto.getRandomValues(spanBytes);
  if (traceBytes.every((b) => b === 0)) traceBytes[15] = 1;
  if (spanBytes.every((b) => b === 0)) spanBytes[7] = 1;
  const traceId = bytesToHex(traceBytes);
  const spanId = bytesToHex(spanBytes);
  const flags = traceId.endsWith('0') ? '01' : '00';
  return { traceparent: `00-${traceId}-${spanId}-${flags}`, traceId };
}

/** 들어온 헤더 중 유효한 상관 ID 만 전달한다(헤더가 없는 단위 시험·내부 호출은 빈 객체 유지). */
export function forwardedTraceHeaders(incoming: HeaderSource): Record<string, string> {
  const out: Record<string, string> = {};
  const traceparent = parseValidTraceparent(incoming.get('traceparent'));
  const requestId = parseValidRequestId(incoming.get('x-request-id'));
  if (traceparent) out['traceparent'] = traceparent;
  if (requestId) out['X-Request-Id'] = requestId;
  return out;
}

/** 미들웨어 진입점용: 유효한 상관 ID 를 재사용하고 없으면 W3C traceparent 와 일치하는 requestId 를 새로 발급한다. */
export function resolveCorrelationHeaders(incoming: HeaderSource): { traceparent: string; requestId: string } {
  const validTrace = parseValidTraceparent(incoming.get('traceparent'));
  const trace = validTrace
    ? { traceparent: validTrace, traceId: validTrace.slice(3, 35) }
    : generateTraceparent();
  const requestId = parseValidRequestId(incoming.get('x-request-id')) ?? trace.traceId;
  return { traceparent: trace.traceparent, requestId };
}
