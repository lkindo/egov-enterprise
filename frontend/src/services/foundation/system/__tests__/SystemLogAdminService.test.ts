import { beforeEach, describe, expect, it, vi } from 'vitest';

const clientGet = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api/client', () => ({
  default: {
    getRaw: async (url: string, config?: unknown) => ({
      success: true,
      code: 'S000',
      message: 'success',
      data: await clientGet(url, config),
    }),
  },
}));

import { systemLogAdminService } from '../SystemLogAdminService';

const EMPTY_PAGE = {
  list: [],
  total: 0,
  page: 3,
  size: 10,
  totalPage: 0,
};

describe('SystemLogAdminService pagination contract', () => {
  beforeEach(() => {
    clientGet.mockReset();
    clientGet.mockResolvedValue(EMPTY_PAGE);
  });

  it('passes the one-based USR page 2 through as page 2 (ADR-0036)', async () => {
    await systemLogAdminService.getUserLogs({
      page: 2,
      size: 25,
      searchWrd: 'alice',
    });

    expect(clientGet).toHaveBeenCalledWith(
      'admin/system/logs/user',
      expect.objectContaining({
        params: expect.objectContaining({
          page: 2,
          size: 25,
          searchKeyword: 'alice',
        }),
      }),
    );
  });

  it('passes the one-based WEB page 2 through as page 2 (ADR-0036)', async () => {
    await systemLogAdminService.getWebLogs({
      page: 2,
      size: 25,
      searchWrd: 'orders',
    });

    expect(clientGet).toHaveBeenCalledWith(
      'admin/system/logs/web',
      expect.objectContaining({
        params: expect.objectContaining({
          page: 2,
          size: 25,
          searchKeyword: 'orders',
        }),
      }),
    );
  });

  it('does not translate or forward legacy pageIndex/pageUnit aliases', async () => {
    await systemLogAdminService.getWebLogs({ page: 2, pageIndex: 9, pageUnit: 40, size: 25 });

    expect(clientGet).toHaveBeenCalledWith(
      'admin/system/logs/web',
      expect.objectContaining({
        params: expect.objectContaining({ page: 2, size: 25 }),
      }),
    );
    const [, config] = clientGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(config.params).not.toHaveProperty('pageIndex');
    expect(config.params).not.toHaveProperty('pageUnit');
  });

  it.each([
    ['system', () => systemLogAdminService.getSystemLogs({ page: 2, size: 25, searchWrd: 'audit' })],
    ['login', () => systemLogAdminService.getLoginLogs({ page: 2, size: 25, searchWrd: 'audit' })],
    ['privacy', () => systemLogAdminService.getPrivacyLogs({ page: 2, size: 25, searchWrd: 'audit' })],
  ])('normalizes %s list pagination and search parameters', async (path, invoke) => {
    await invoke();

    expect(clientGet).toHaveBeenCalledWith(
      `admin/system/logs/${path}`,
      expect.objectContaining({
        params: expect.objectContaining({
          page: 2,
          size: 25,
          searchKeyword: 'audit',
        }),
      }),
    );
  });

  it.each([
    [
      'system',
      () => systemLogAdminService.getSystemLogs({ page: 1, size: 10, sortBy: 'ocrnYmd', sortDir: 'asc' }),
      'ocrnYmd',
      'asc',
    ],
    [
      'web',
      () => systemLogAdminService.getWebLogs({ page: 1, size: 10, sortBy: 'webLogSn', sortDir: 'desc' }),
      'webLogSn',
      'desc',
    ],
    [
      'privacy',
      () => systemLogAdminService.getPrivacyLogs({ page: 1, size: 10, sortBy: 'inqDt', sortDir: 'asc' }),
      'inqDt',
      'asc',
    ],
    [
      'user',
      () => systemLogAdminService.getUserLogs({ page: 1, size: 10, sortBy: 'ocrnYmd', sortDir: 'asc' }),
      'ocrnYmd',
      'asc',
    ],
  ])('forwards server sort parameters for %s logs', async (path, invoke, sortBy, sortDir) => {
    await invoke();

    expect(clientGet).toHaveBeenCalledWith(
      `admin/system/logs/${path}`,
      expect.objectContaining({
        params: expect.objectContaining({
          sortBy,
          sortDir,
        }),
      }),
    );
  });

  it.each([
    ['system', () => systemLogAdminService.getSystemLogs({ page: 1, size: 10, sortDir: 'asc' })],
    ['web', () => systemLogAdminService.getWebLogs({ page: 1, size: 10, sortDir: 'desc' })],
    ['privacy', () => systemLogAdminService.getPrivacyLogs({ page: 1, size: 10, sortDir: 'asc' })],
    ['user', () => systemLogAdminService.getUserLogs({ page: 1, size: 10, sortDir: 'asc' })],
  ])('omits orphan sortDir without sortBy for %s logs', async (path, invoke) => {
    await invoke();

    const [url, config] = clientGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(url).toBe(`admin/system/logs/${path}`);
    expect(config.params).not.toHaveProperty('sortBy');
    expect(config.params).not.toHaveProperty('sortDir');
  });

  it('uses the detail endpoints without list normalization', async () => {
    await systemLogAdminService.getSystemLog(101);
    await systemLogAdminService.getLoginLog(101);

    expect(clientGet).toHaveBeenNthCalledWith(1, 'admin/system/logs/system/101', undefined);
    expect(clientGet).toHaveBeenNthCalledWith(2, 'admin/system/logs/login/101', undefined);
  });
});
