import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getHpcmList: vi.fn(),
}));

vi.mock('@/services/foundation/system/HpcmAdminService', () => ({
  hpcmAdminService: { getHpcmList: mocks.getHpcmList },
}));
vi.mock('../HpcmClient', () => ({ default: () => null }));

import type { ReactElement } from 'react';
import HpcmPage from '../page';

const FALLBACK = '도움말 콘텐츠를 불러오지 못했습니다.';

async function fetchErrorOf(): Promise<string | null> {
  const page = (await HpcmPage()) as ReactElement<{ fetchError: string | null }>;
  return page.props.fetchError;
}

describe('HpcmPage 선조회 실패 문구', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('서버 사유가 없는 전송 오류는 원문 대신 고정 문장을 넘긴다', async () => {
    mocks.getHpcmList.mockRejectedValue(Object.assign(new Error('Network Error'), { isAxiosError: true }));

    expect(await fetchErrorOf()).toBe(FALLBACK);
  });

  it('서버 쪽 연결 오류 원문(내부 주소 포함)을 화면에 넘기지 않는다', async () => {
    mocks.getHpcmList.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:8080'));

    const fetchError = await fetchErrorOf();
    expect(fetchError).toBe(FALLBACK);
    expect(fetchError).not.toContain('ECONNREFUSED');
  });

  it('서버가 준 사유는 그대로 넘긴다', async () => {
    mocks.getHpcmList.mockRejectedValue(Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true,
      response: { status: 403, data: { message: '도움말 콘텐츠를 조회할 권한이 없습니다.' } },
    }));

    expect(await fetchErrorOf()).toBe('도움말 콘텐츠를 조회할 권한이 없습니다.');
  });

  it('조회에 성공하면 실패 문구를 넘기지 않는다', async () => {
    mocks.getHpcmList.mockResolvedValue({ list: [], total: 0, totalPage: 0 });

    expect(await fetchErrorOf()).toBeNull();
  });
});
