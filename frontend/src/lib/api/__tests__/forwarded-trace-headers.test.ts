import { describe, expect, it } from 'vitest';
import {
  forwardedTraceHeaders,
  generateTraceparent,
  parseValidRequestId,
  parseValidTraceparent,
  resolveCorrelationHeaders,
} from '../forwarded-trace-headers';

const VALID_TRACE = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
const VALID_TRACE_ID = '0af7651916cd43dd8448eb211c80319c';

describe('forwardedTraceHeaders', () => {
  it('유효한 W3C traceparent 와 x-request-id 만 그대로 전달한다', () => {
    const incoming = new Headers({
      traceparent: VALID_TRACE,
      'x-request-id': 'req_1234abcd-5678',
    });
    expect(forwardedTraceHeaders(incoming)).toEqual({
      traceparent: VALID_TRACE,
      'X-Request-Id': 'req_1234abcd-5678',
    });
    expect(forwardedTraceHeaders(new Headers())).toEqual({});
  });

  it('all-zero trace/span ID, 대문자, 비정상 형식의 traceparent 와 위험한 request-id 를 거부한다', () => {
    for (const bad of [
      '',
      '00-00000000000000000000000000000000-b7ad6b7169203331-01',
      '00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01',
      '00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01',
      '01-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      'invalid-traceparent',
    ]) {
      expect(parseValidTraceparent(bad)).toBeNull();
    }
    for (const bad of ['', 'short', 'has space 123', 'id;injected', 'a'.repeat(65)]) {
      expect(parseValidRequestId(bad)).toBeNull();
    }
    expect(
      forwardedTraceHeaders(new Headers({
        traceparent: '00-00000000000000000000000000000000-b7ad6b7169203331-01',
        'x-request-id': 'bad id!',
      })),
    ).toEqual({});
  });

  it('resolveCorrelationHeaders 는 유효 값을 보존하고 부재·불량 시 새 W3C traceparent 와 일치하는 requestId 를 만든다', () => {
    expect(
      resolveCorrelationHeaders(new Headers({ traceparent: VALID_TRACE, 'x-request-id': 'edge-req-0001' })),
    ).toEqual({
      traceparent: VALID_TRACE,
      requestId: 'edge-req-0001',
    });

    expect(resolveCorrelationHeaders(new Headers({ traceparent: VALID_TRACE }))).toEqual({
      traceparent: VALID_TRACE,
      requestId: VALID_TRACE_ID,
    });

    const fresh = resolveCorrelationHeaders(new Headers({ traceparent: 'malformed', 'x-request-id': 'x' }));
    expect(parseValidTraceparent(fresh.traceparent)).toBe(fresh.traceparent);
    expect(fresh.requestId).toBe(fresh.traceparent.slice(3, 35));

    const generated = generateTraceparent();
    expect(parseValidTraceparent(generated.traceparent)).toBe(generated.traceparent);
    expect(generated.traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});
