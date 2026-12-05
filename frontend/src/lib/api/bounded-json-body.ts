/**
 * 작은 JSON 만 받는 route 가 본문을 상한까지만 읽는다.
 *
 * `request.json()` 은 본문을 끝까지 읽어 문자열과 객체로 만든다. 로그인 전에도 부를 수 있는 route 에서는 큰 본문 하나가 그만큼의
 * 메모리를 쓰므로, 선언한 길이가 상한을 넘으면 읽지 않고, 선언이 없거나 거짓으로 작으면 실제로 읽은 바이트가 상한을 넘는 순간
 * 읽기를 끊는다.
 */
export class RequestBodyTooLargeError extends Error {
  constructor() {
    super('request body exceeds the limit');
    this.name = 'RequestBodyTooLargeError';
  }
}

/** 상한을 넘으면 RequestBodyTooLargeError, JSON 이 아니거나 비었으면 SyntaxError 를 던진다. */
export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = request.headers.get('content-length');
  if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) throw new RequestBodyTooLargeError();

  const chunks: Uint8Array[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          // 판정은 이미 났다 — 취소가 늦거나 실패해도 그것을 기다리지 않는다.
          void reader.cancel('request body limit exceeded').catch(() => {});
          throw new RequestBodyTooLargeError();
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
