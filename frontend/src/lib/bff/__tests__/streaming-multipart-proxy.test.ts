// @vitest-environment node
import { createServer } from 'node:http';
import { http, passthrough } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { server } from '@/mocks/server';
import { POST as postFiles } from '@/app/api/v1/files/route';
import { POST as postBoardWithFiles } from '@/app/api/v1/boards/[bbsId]/posts/with-files/route';
import { PUT as putBoardWithFiles } from '@/app/api/v1/boards/[bbsId]/posts/[pstSn]/with-files/route';
import { POST as postDocumentVersion } from '@/app/api/v1/documents/[kpngDocSn]/versions/with-file/route';
import { proxyStreamingMultipartUpload } from '../streaming-multipart-proxy';

function unreadStreamTracker(chunks: Uint8Array[] = [new TextEncoder().encode('payload')]) {
  let reads = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        reads += 1;
        const next = chunks.shift();
        if (next) controller.enqueue(next);
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, getReads: () => reads };
}

function makeRequest(
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: ReadableStream<Uint8Array>;
  } = {},
): NextRequest {
  const headers = new Headers(init.headers ?? {});
  const requestInit: {
    method: string;
    headers: Headers;
    body?: ReadableStream<Uint8Array>;
    duplex?: 'half';
  } = {
    method: init.method ?? 'POST',
    headers,
  };
  if (init.body) {
    requestInit.body = init.body;
    requestInit.duplex = 'half';
  }
  return new NextRequest(`http://localhost:3001${path}`, requestInit);
}

describe('streaming-multipart-proxy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('미인증 요청은 스트림을 1바이트도 읽지 않고 401 을 반환한다', async () => {
    const tracker = unreadStreamTracker([new TextEncoder().encode('large-unauth-payload')]);
    const fetchMock = vi.fn();
    const request = makeRequest('/api/v1/files', {
      headers: {
        'content-type': 'multipart/form-data; boundary=----b',
        'content-length': '20',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ success: false, code: 'C401' });
    expect(tracker.getReads()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accessToken 쿠키 요청에서 XSRF-TOKEN 이중 제출이 어긋나면 본문 소비 없이 403 을 반환한다', async () => {
    const tracker = unreadStreamTracker();
    const fetchMock = vi.fn();
    const request = makeRequest('/api/v1/files', {
      headers: {
        cookie: 'accessToken=jwt-cookie; XSRF-TOKEN=token-a',
        'x-xsrf-token': 'token-b',
        'content-type': 'multipart/form-data; boundary=----b',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, code: 'INVALID_CSRF' });
    expect(tracker.getReads()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('신뢰할 수 없는 Origin 헤더는 본문 소비 없이 403 으로 차단한다', async () => {
    const tracker = unreadStreamTracker();
    const fetchMock = vi.fn();
    const request = makeRequest('/api/v1/files', {
      headers: {
        host: 'app.example.com',
        origin: 'https://evil.example.com',
        cookie: 'accessToken=jwt-cookie; XSRF-TOKEN=t',
        'x-xsrf-token': 't',
        'content-type': 'multipart/form-data; boundary=----b',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ success: false, code: 'INVALID_ORIGIN' });
    expect(tracker.getReads()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['image', 'iframe', 'worker', 'unknown'])('Sec-Fetch-Dest %s 요청은 쿠키가 있어도 401 로 차단한다', async dest => {
    const tracker = unreadStreamTracker();
    const request = makeRequest('/api/v1/files', {
      headers: {
        'sec-fetch-dest': dest,
        cookie: 'accessToken=jwt-cookie; XSRF-TOKEN=t',
        'x-xsrf-token': 't',
        'content-type': 'multipart/form-data; boundary=----b',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    expect(response.status).toBe(401);
    expect(tracker.getReads()).toBe(0);
  });

  it('multipart/form-data 가 아니면 본문을 읽지 않고 415 를 반환한다', async () => {
    const tracker = unreadStreamTracker();
    const request = makeRequest('/api/v1/files', {
      headers: {
        cookie: 'accessToken=jwt-cookie; XSRF-TOKEN=t',
        'x-xsrf-token': 't',
        'content-type': 'application/json',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    expect(response.status).toBe(415);
    expect(tracker.getReads()).toBe(0);
  });

  it('Content-Length 가 상한을 넘으면 스트림을 읽지 않고 413 을 반환한다', async () => {
    const tracker = unreadStreamTracker();
    const request = makeRequest('/api/v1/files', {
      headers: {
        cookie: 'accessToken=jwt-cookie; XSRF-TOKEN=t',
        'x-xsrf-token': 't',
        'content-type': 'multipart/form-data; boundary=----b',
        'content-length': '2048',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      maxBytes: 1024,
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    expect(response.status).toBe(413);
    expect(tracker.getReads()).toBe(0);
  });

  it('청크 스트림이 maxBytes 를 넘으면 즉시 업스트림을 중단하고 413 을 반환한다', async () => {
    let signalAborted = false;
    const chunks = [new Uint8Array(600), new Uint8Array(600), new Uint8Array(600)];
    const tracker = unreadStreamTracker(chunks);

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        signalAborted = true;
      });
      const reader = (init?.body as ReadableStream<Uint8Array>).getReader();
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
      return new Response('{}', { status: 200 });
    });

    const request = makeRequest('/api/v1/files', {
      headers: {
        authorization: 'Bearer api-token',
        'content-type': 'multipart/form-data; boundary=----b',
      },
      body: tracker.stream,
    });

    const response = await proxyStreamingMultipartUpload(request, '/files', {
      maxBytes: 1000,
      backendBaseUrl: 'http://127.0.0.1:8080/api/v1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(response.status).toBe(413);
    expect(signalAborted).toBe(true);
    // 세 번째 청크를 소비하기 전에 스트림이 끊겨야 한다.
    expect(tracker.getReads()).toBeLessThanOrEqual(2);
  });

  it('유효한 쿠키 세션 멀티파트 요청은 Bearer·CSRF·XFF 를 실어 실제 HTTP 업스트림으로 스트리밍한다', async () => {
    const received: {
      url?: string;
      method?: string;
      headers?: Record<string, string | string[] | undefined>;
      body?: string;
    } = {};

    const upstream = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.url = req.url;
        received.method = req.method;
        received.headers = req.headers;
        received.body = Buffer.concat(chunks).toString('utf8');
        res.statusCode = 201;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, data: 777 }));
      });
    });

    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    const address = upstream.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      server.use(http.post(`http://127.0.0.1:${port}/api/v1/files`, () => passthrough()));
      vi.stubEnv('BACKEND_API_URL', `http://127.0.0.1:${port}/api/v1`);
      vi.stubEnv('TRUSTED_EDGE_PROXY', 'true');

      const boundary = '----EgovBoundary123';
      const bodyText = `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nstreamed\r\n--${boundary}--\r\n`;
      const tracker = unreadStreamTracker([new TextEncoder().encode(bodyText)]);
      const validTrace = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
      const request = makeRequest('/api/v1/files?probe=1', {
        headers: {
          host: 'localhost:3001',
          origin: 'http://localhost:3001',
          cookie: 'accessToken=signed-jwt; XSRF-TOKEN=xsrf-123',
          'x-xsrf-token': 'xsrf-123',
          'x-forwarded-for': '203.0.113.10',
          'x-request-id': 'edge-upload-01',
          traceparent: validTrace,
          'accept-language': 'en',
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body: tracker.stream,
      });

      const response = await postFiles(request);
      expect(response.status).toBe(201);
      expect(response.headers.get('X-Request-Id')).toBe('edge-upload-01');
      expect(await response.json()).toEqual({ success: true, data: 777 });
      expect(received.method).toBe('POST');
      expect(received.url).toBe('/api/v1/files?probe=1');
      expect(received.headers?.authorization).toBe('Bearer signed-jwt');
      expect(received.headers?.['x-xsrf-token']).toBe('xsrf-123');
      expect(received.headers?.['x-forwarded-for']).toBe('203.0.113.10');
      expect(received.headers?.['x-request-id']).toBe('edge-upload-01');
      expect(received.headers?.traceparent).toBe(validTrace);
      expect(received.headers?.['accept-language']).toBe('en');
      expect(received.headers?.origin).toBeUndefined();
      expect(received.headers?.['content-type']).toBe(`multipart/form-data; boundary=${boundary}`);
      expect(received.body).toBe(bodyText);
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('게시판·문서 경로 파라미터 형식이 올바르지 않으면 업스트림 호출 없이 400 을 반환한다', async () => {
    const reqCreate = makeRequest('/api/v1/boards/bad$id/posts/with-files', {
      headers: { authorization: 'Bearer t', 'content-type': 'multipart/form-data; boundary=b' },
    });
    const resCreate = await postBoardWithFiles(reqCreate, { params: Promise.resolve({ bbsId: 'bad$id' }) });
    expect(resCreate.status).toBe(400);

    const reqUpdate = makeRequest('/api/v1/boards/BBSMSTR_1/posts/not-a-number/with-files', {
      method: 'PUT',
      headers: { authorization: 'Bearer t', 'content-type': 'multipart/form-data; boundary=b' },
    });
    const resUpdate = await putBoardWithFiles(reqUpdate, {
      params: Promise.resolve({ bbsId: 'BBSMSTR_1', pstSn: 'not-a-number' }),
    });
    expect(resUpdate.status).toBe(400);

    const reqVersion = makeRequest('/api/v1/documents/not-a-number/versions/with-file', {
      headers: { authorization: 'Bearer t', 'content-type': 'multipart/form-data; boundary=b' },
    });
    const resVersion = await postDocumentVersion(reqVersion, { params: Promise.resolve({ kpngDocSn: 'not-a-number' }) });
    expect(resVersion.status).toBe(400);
  });
});
