import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import {
  CLEANUP_STAGES,
  assertCleanupSucceeded,
  cleanup,
  recordCleanupFailure,
  type CleanupFailure,
} from './cleanup-db';

vi.mock('../../../scripts/e2e-isolation.mjs', () => ({ assertIsolatedTarget: vi.fn() }));

const safeFailure = (overrides: Partial<CleanupFailure> = {}): CleanupFailure => ({
  stage: 'cleanup',
  method: 'GET',
  pathCategory: 'polls-collection',
  status: 500,
  reasonCode: 'http-5xx',
  ...overrides,
});

describe('cleanup-db exit contract', () => {
  beforeEach(() => {
    vi.mocked(assertIsolatedTarget).mockResolvedValue({ apiUrl: 'http://127.0.0.1:8080/api/v1' });
    vi.spyOn(axios, 'create').mockReturnValue(axios);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('실패가 없으면 정상 종료한다', () => {
    expect(() => assertCleanupSucceeded([])).not.toThrow();
  });

  it('unknown/remote/reused target rejection stops before creating an HTTP client or authenticating', async () => {
    vi.mocked(assertIsolatedTarget).mockRejectedValue(new Error('E2E isolation verification failed'));
    const login = vi.spyOn(axios, 'post');
    await expect(cleanup()).rejects.toThrow('E2E isolation verification failed');
    expect(axios.create).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it('failure stage는 bootstrap/auth/users/boards/cleanup의 닫힌 enum이다', () => {
    expect(CLEANUP_STAGES).toEqual(['bootstrap', 'auth', 'users', 'boards', 'cleanup']);
  });

  it('best-effort 실패를 모두 모은 뒤 AggregateError로 실패한다', () => {
    expect(() => assertCleanupSucceeded([
      safeFailure(),
      safeFailure({
        method: 'DELETE',
        pathCategory: 'banner-item',
        status: null,
        reasonCode: 'request-timeout',
      }),
    ])).toThrow(
      /2 cleanup operation\(s\) failed[\s\S]*stage=cleanup method=GET pathCategory=polls-collection status=500 reasonCode=http-5xx[\s\S]*stage=cleanup method=DELETE pathCategory=banner-item status=none reasonCode=request-timeout/,
    );
  });

  it('HTTP 실패의 stage/category/status만 기록하고 민감 원문은 로그와 예외에서 제거한다', () => {
    const rawMarkers = [
      'raw-server-message',
      'sensitive-query-value',
      'sensitive-request-body',
      'sensitive-bearer-value',
      'sensitive-user-id',
    ];
    const unsafeAxiosError = {
      isAxiosError: true,
      message: `raw-server-message sensitive-user-id`,
      config: {
        url: 'https://unsafe.invalid/api/v1/auth/login?key=sensitive-query-value',
        data: 'sensitive-request-body',
        headers: { Authorization: 'Bearer sensitive-bearer-value' },
      },
      response: {
        status: 401,
        data: { message: 'raw-server-message', userId: 'sensitive-user-id' },
      },
    };
    const failures: CleanupFailure[] = [];
    const warningLines: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...values: unknown[]) => {
      warningLines.push(values.map(String).join(' '));
    });

    recordCleanupFailure(
      failures,
      { stage: 'auth', method: 'POST', pathCategory: 'auth-login' },
      unsafeAxiosError,
    );

    expect(failures).toEqual([{
      stage: 'auth',
      method: 'POST',
      pathCategory: 'auth-login',
      status: 401,
      reasonCode: 'http-4xx',
    }]);

    let aggregate: unknown;
    try {
      assertCleanupSucceeded(failures);
    } catch (error: unknown) {
      aggregate = error;
    }
    expect(aggregate).toBeInstanceOf(AggregateError);
    const observableOutput = JSON.stringify({
      failures,
      warningLines,
      aggregate: aggregate instanceof AggregateError
        ? { message: aggregate.message, errors: aggregate.errors.map(String) }
        : aggregate,
    });
    for (const marker of rawMarkers) {
      expect(observableOutput).not.toContain(marker);
    }
  });

  it('mutation 실패 직전에도 entity id와 오류 원문을 어떤 출력에도 남기지 않는다', async () => {
    const privateEntityMarker = 'user_private-entity-marker';
    const privateServerMarker = 'private-server-marker';
    const observableLines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...values: unknown[]) => {
      observableLines.push(values.map(String).join(' '));
    });
    vi.spyOn(console, 'warn').mockImplementation((...values: unknown[]) => {
      observableLines.push(values.map(String).join(' '));
    });
    vi.spyOn(console, 'error').mockImplementation((...values: unknown[]) => {
      observableLines.push(values.map(String).join(' '));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((value: string | Uint8Array) => {
      observableLines.push(String(value));
      return true;
    });
    vi.spyOn(axios, 'post').mockResolvedValue({
      data: { data: { accessToken: 'synthetic-test-token' } },
      headers: {},
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/admin/authorization/groups')) return { data: { data: [] }, headers: {} };
      if (url.endsWith('/users/me')) return { data: { data: {} }, headers: {} };
      if (url.endsWith('/admin/system/users')) {
        return { data: { data: { list: [{ userId: privateEntityMarker }] } }, headers: {} };
      }
      return { data: { data: { list: [] } }, headers: {} };
    });
    const deleteSpy = vi.spyOn(axios, 'delete').mockRejectedValue({
      isAxiosError: true,
      message: privateServerMarker,
      config: { url: `https://unsafe.invalid/${privateEntityMarker}` },
      response: { status: 409, data: { message: privateServerMarker } },
    });

    await expect(cleanup()).rejects.toThrow(
      /stage=users method=DELETE pathCategory=admin-user-item status=409 reasonCode=http-4xx/,
    );

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    const observableOutput = observableLines.join('\n');
    expect(observableOutput).not.toContain(privateEntityMarker);
    expect(observableOutput).not.toContain(privateServerMarker);
  });

  it('residue가 없으면 정해진 bootstrap/users/boards 순서 뒤에도 mutation을 만들지 않는다', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({
      data: { data: { accessToken: 'synthetic-test-token' } },
      headers: {},
    });
    const getSpy = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/admin/authorization/groups')) return { data: { data: [] }, headers: {} };
      if (url.endsWith('/users/me')) {
        return { data: { data: {} }, headers: {} };
      }
      if (url.endsWith('/admin/system/menus/all')) {
        return { data: { data: [] }, headers: {} };
      }
      return { data: { data: { list: [] } }, headers: {} };
    });
    const deleteSpy = vi.spyOn(axios, 'delete').mockResolvedValue({ data: { data: null } });

    await cleanup();

    expect(axios.create).toHaveBeenCalledWith({ maxRedirects: 0, proxy: false, timeout: 10000 });

    expect(logSpy).toHaveBeenCalled();
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(getSpy.mock.invocationCallOrder[0]).toBeGreaterThan(postSpy.mock.invocationCallOrder[0]!);
    expect(getSpy.mock.invocationCallOrder[1]).toBeGreaterThan(getSpy.mock.invocationCallOrder[0]!);
    expect(getSpy.mock.invocationCallOrder[2]).toBeGreaterThan(getSpy.mock.invocationCallOrder[1]!);
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('분류 그룹 정리 삭제는 읽은 version 쿼리를 함께 보내고 version이 없으면 실패한다', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { accessToken: 'synthetic-test-token' } }, headers: {} });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/admin/system/groups')) {
        return { data: { data: { list: [{ groupId: 'GROUP_E2E_1', groupNm: 'E2E Group 1', version: 3 }] } }, headers: {} };
      }
      if (url.endsWith('/admin/authorization/groups')) return { data: { data: [] }, headers: {} };
      if (url.endsWith('/users/me')) return { data: { data: {} }, headers: {} };
      if (url.endsWith('/admin/system/menus/all')) return { data: { data: [] }, headers: {} };
      return { data: { data: { list: [] } }, headers: {} };
    });
    const deleteSpy = vi.spyOn(axios, 'delete').mockResolvedValue({ data: { data: null } });

    await cleanup();

    expect(deleteSpy).toHaveBeenCalledWith(
      expect.stringContaining('/admin/system/groups/GROUP_E2E_1'),
      expect.objectContaining({ params: { version: 3 } }),
    );
  });

  it('분류 그룹 정리 시 응답에 version이 없으면 삭제 요청 전에 실패한다', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { data: { accessToken: 'synthetic-test-token' } }, headers: {} });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/admin/system/groups')) {
        return { data: { data: { list: [{ groupId: 'GROUP_E2E_1', groupNm: 'E2E Group 1' }] } }, headers: {} };
      }
      if (url.endsWith('/admin/authorization/groups')) return { data: { data: [] }, headers: {} };
      if (url.endsWith('/users/me')) return { data: { data: {} }, headers: {} };
      if (url.endsWith('/admin/system/menus/all')) return { data: { data: [] }, headers: {} };
      return { data: { data: { list: [] } }, headers: {} };
    });
    const deleteSpy = vi.spyOn(axios, 'delete').mockResolvedValue({ data: { data: null } });

    await expect(cleanup()).rejects.toThrow(/groups-collection/);
    expect(deleteSpy).not.toHaveBeenCalled();
  });
});
