import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement } from 'react';
import type { InitialSystemLogs } from '../LogDashboardClient';

/**
 * 로그 통합 조회 라우트의 서버 선조회. 화면은 시스템로그 조회 권한(SYS_LOG_READ)이 없으면 그 목록을 조회하지 않는다 —
 * 서버 선조회도 같은 권한으로 거른다. 권한이 없으면 선조회 실패와 같은 모양(`ok: false`)을 넘겨 화면이 초기값 없이 시작한다.
 */
const mocks = vi.hoisted(() => ({
  getSystemLogs: vi.fn(),
  getServerUser: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/server-user', () => ({ getServerUser: mocks.getServerUser }));
vi.mock('@/services/foundation/system/SystemLogAdminService', () => ({
  systemLogAdminService: { getSystemLogs: mocks.getSystemLogs },
}));
vi.mock('../LogDashboardClient', () => ({ default: () => null }));

const { default: LogDashboardPage } = await import('../page');

type Tree = ReactElement<{ children: ReactElement<{ systemLogsPromise: Promise<InitialSystemLogs> }> }>;

/** Suspense → 클라이언트 요소가 받은 선조회 약속. */
async function systemLogsPromiseProp() {
  const element = await LogDashboardPage();
  expect(isValidElement(element)).toBe(true);
  return (element as Tree).props.children.props.systemLogsPromise;
}

function userWith(permissions: string[]) {
  return { id: 'operator', name: '운영자', groups: [], permissions, authorizationVersion: 'v1' };
}

describe('로그 통합 조회 라우트 — 서버 선조회는 화면과 같은 조회 권한으로 거른다', () => {
  const firstPage = { list: [], total: 0, page: 1, size: 10, totalPage: 0 };

  beforeEach(() => {
    vi.clearAllMocks();
    // 부르면 성공한다 — 거르지 않으면 `ok: true` 로 풀려 차이가 단언에 드러난다.
    mocks.getSystemLogs.mockResolvedValue(firstPage);
  });

  it('시스템로그 조회 권한이 없으면 시스템로그를 부르지 않고 실패 모양을 넘긴다', async () => {
    mocks.getServerUser.mockResolvedValue(userWith(['LOGIN_LOG_READ']));

    await expect(systemLogsPromiseProp()).resolves.toMatchObject({ ok: false });
    expect(mocks.getSystemLogs).not.toHaveBeenCalled();
  });

  it('시스템로그 조회 권한이 있으면 첫 쪽 10건을 미리 부른다', async () => {
    mocks.getServerUser.mockResolvedValue(userWith(['SYS_LOG_READ']));

    await expect(systemLogsPromiseProp()).resolves.toEqual({ ok: true, data: firstPage });
    expect(mocks.getSystemLogs).toHaveBeenCalledTimes(1);
    expect(mocks.getSystemLogs).toHaveBeenCalledWith({ page: 1, size: 10, searchWrd: '' }, {});
  });

  it('사용자를 확인하지 못하면(null) 부르지 않는다', async () => {
    mocks.getServerUser.mockResolvedValue(null);

    await expect(systemLogsPromiseProp()).resolves.toMatchObject({ ok: false });
    expect(mocks.getSystemLogs).not.toHaveBeenCalled();
  });
});
