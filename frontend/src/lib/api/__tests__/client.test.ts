vi.mock('next/config', () => ({
  default: () => ({
    publicRuntimeConfig: {},
    serverRuntimeConfig: {},
  }),
}));

import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';

// Mock axios
const mockState = vi.hoisted(() => {
  let responseErrorHandler: ((error: unknown) => Promise<unknown>) | undefined;
  const mockPost = vi.fn();
  const callableInstance = vi.fn(async (config: unknown) => {
    try {
      return await mockPost(config);
    } catch (err) {
      return responseErrorHandler ? responseErrorHandler(err) : Promise.reject(err);
    }
  });
  const mockInstance = Object.assign(callableInstance, {
    interceptors: {
      request: { use: vi.fn(), eject: vi.fn() },
      response: {
        use: vi.fn((_ok: unknown, onError: (error: unknown) => Promise<unknown>) => {
          responseErrorHandler = onError;
        }),
        eject: vi.fn(),
      },
    },
    defaults: { headers: { common: {} } },
    get: vi.fn(),
    post: mockPost,
  });
  return {
    mockPost,
    mockInstance,
    getResponseErrorHandler: () => responseErrorHandler,
    reset: () => {
      responseErrorHandler = undefined;
      callableInstance.mockClear();
      mockPost.mockReset();
      mockInstance.interceptors.request.use.mockClear();
      mockInstance.interceptors.response.use.mockClear();
    },
  };
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn().mockReturnValue(mockState.mockInstance),
    isAxiosError: (e: unknown) => Boolean(e && typeof e === 'object' && 'response' in (e as object)),
    interceptors: {
      request: { use: vi.fn() },
      response: { use: vi.fn() },
    },
  },
}));

describe('API Client Configuration', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockState.reset();
  });

  it('should create axios instance with correct defaults', async () => {
    await import('../client');
    expect(axios.create).toHaveBeenCalled();
  });

  it('should have interceptors defined on the instance', async () => {
    await import('../client');
    const instance = vi.mocked(axios.create).mock.results[0]!.value;
    expect(instance.interceptors.request.use).toHaveBeenCalled();
    expect(instance.interceptors.response.use).toHaveBeenCalled();
  });

  it('동시 401 대기열 요청은 재시도 시 _retry=true 가 설정되어 재시도 후 401 에도 재발급을 중복 호출하지 않는다', async () => {
    let resolveReissue!: (v: unknown) => void;
    const reissuePromise = new Promise((res) => { resolveReissue = res; });
    mockState.mockPost.mockImplementation((urlOrConfig: unknown) => {
      if (urlOrConfig === '/api/auth/reissue') return reissuePromise;
      const cfg = urlOrConfig as { url?: string };
      if (cfg?.url === '/first') return Promise.resolve({ data: { success: true } });
      return Promise.reject({ config: cfg, response: { status: 401 } });
    });

    await import('../client');
    const onRejected = mockState.getResponseErrorHandler()!;
    const req1 = { url: '/first' } as Record<string, unknown>;
    const req2 = { url: '/second' } as Record<string, unknown>;

    const p1 = onRejected({ config: req1, response: { status: 401 } });
    const p2 = onRejected({ config: req2, response: { status: 401 } });

    expect(req1._retry).toBe(true);
    expect(req2._retry).toBe(true);

    resolveReissue({
      data: { success: true, data: { groups: ['USER'], permissions: [], authorizationVersion: 'v1' } },
    });

    await expect(p1).resolves.toEqual({ data: { success: true } });
    await expect(p2).rejects.toMatchObject({ response: { status: 401 } });

    const reissueCalls = mockState.mockPost.mock.calls.filter(([arg]) => arg === '/api/auth/reissue');
    expect(reissueCalls).toHaveLength(1);
  });
});
