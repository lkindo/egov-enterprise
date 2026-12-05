// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readBoundedJson, RequestBodyTooLargeError } from '../bounded-json-body';

const LIMIT = 1024;
const encoder = new TextEncoder();

/** 달라는 만큼만 조각을 내주고, 몇 조각을 내줬는지 센다. */
function countingStream(chunks: Uint8Array[], cancel?: () => Promise<void>) {
  let served = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[served];
      if (!chunk) {
        controller.close();
        return;
      }
      served += 1;
      controller.enqueue(chunk);
    },
    cancel,
  });
  return { stream, served: () => served };
}

function post(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request('https://example.test/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit);
}

describe('readBoundedJson', () => {
  it('상한 안의 JSON 본문을 그대로 읽는다', async () => {
    await expect(readBoundedJson(post(JSON.stringify({ userId: 'webmaster', password: '비밀' })), LIMIT))
      .resolves.toEqual({ userId: 'webmaster', password: '비밀' });
  });

  it('선언한 길이가 상한을 넘으면 본문을 읽지 않고 거부한다', async () => {
    const { stream } = countingStream([encoder.encode('{"userId":"a"}')]);
    const request = post(stream, { 'content-length': String(LIMIT + 1) });

    await expect(readBoundedJson(request, LIMIT)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    expect(request.bodyUsed).toBe(false);
  });

  it.each([
    ['길이 선언이 없을 때', {}],
    ['길이를 거짓으로 작게 선언했을 때', { 'content-length': '16' }],
    ['길이 선언이 숫자가 아닐 때', { 'content-length': 'many' }],
  ])('%s도 실제로 읽은 바이트가 상한을 넘는 순간 읽기를 끊는다', async (_name, headers) => {
    const chunks = Array.from({ length: 64 }, () => encoder.encode('A'.repeat(256)));
    const { stream, served } = countingStream(chunks);

    await expect(readBoundedJson(post(stream, headers), LIMIT)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    // 상한(1024바이트)은 다섯째 조각에서 넘는다 — 나머지 조각은 달라고 하지 않는다.
    expect(served()).toBeLessThan(10);
  });

  it('상한과 같은 크기는 받고 한 바이트라도 넘으면 거부한다', async () => {
    const exact = JSON.stringify({ value: 'A'.repeat(LIMIT - '{"value":""}'.length) });
    expect(encoder.encode(exact).byteLength).toBe(LIMIT);
    await expect(readBoundedJson(post(exact), LIMIT)).resolves.toEqual(JSON.parse(exact));

    const over = JSON.stringify({ value: 'A'.repeat(LIMIT - '{"value":""}'.length + 1) });
    await expect(readBoundedJson(post(over), LIMIT)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it.each([
    ['실패해도', () => Promise.reject(new Error('cancel failed'))],
    ['끝나지 않아도', () => new Promise<void>(() => {})],
  ])('읽기 취소가 %s 크기 오류로 바로 끝낸다', async (_name, cancel) => {
    const { stream } = countingStream([encoder.encode('A'.repeat(LIMIT + 1))], cancel);

    await expect(readBoundedJson(post(stream), LIMIT)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it('JSON 이 아니거나 빈 본문은 크기 오류가 아니라 구문 오류다', async () => {
    await expect(readBoundedJson(post('{"userId":'), LIMIT)).rejects.toBeInstanceOf(SyntaxError);
    await expect(readBoundedJson(post(''), LIMIT)).rejects.toBeInstanceOf(SyntaxError);
    await expect(readBoundedJson(new Request('https://example.test/api/auth/login', { method: 'POST' }), LIMIT))
      .rejects.toBeInstanceOf(SyntaxError);
  });

  it('조각 경계에서 잘린 여러 바이트 글자도 온전히 읽는다', async () => {
    const bytes = encoder.encode(JSON.stringify({ password: '한글 비밀번호' }));
    // '한'의 첫 바이트 뒤에서 자른다.
    const cut = bytes.indexOf(encoder.encode('한')[0]!) + 1;
    const { stream } = countingStream([bytes.slice(0, cut), bytes.slice(cut)]);

    await expect(readBoundedJson(post(stream), LIMIT)).resolves.toEqual({ password: '한글 비밀번호' });
  });
});
