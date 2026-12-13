/**
 * 커뮤니티 상세 진입 — 조회 실패를 서버에서 가른다.
 *
 * 없는 커뮤니티(404)만 없는 페이지다. 볼 수 없는 커뮤니티(403)는 이유와 목록으로 가는 길을 보이고, 그 밖의 실패(5xx 등)는 '없는
 * 페이지'로 위장하지 않고 오류 경계(다시 시도)에 올린다. 원본 오류(요청 머리글이 실린 axios 오류)는 경계로 넘기지 않는다.
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCommunity: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('@/services/business/user/community/CommunityUserService', () => ({ communityUserService: { getCommunity: mocks.getCommunity } }));
vi.mock('./CommunityDetailHubClient', () => ({ default: () => <p>커뮤니티 화면</p> }));
vi.mock('@/lib/safe-error-log', () => ({ logErrorSafely: vi.fn() }));

import CommunityDetailPage from './page';

const params = () => ({ params: Promise.resolve({ id: '7' }) });

describe('커뮤니티 상세 진입의 조회 실패', () => {
  beforeEach(() => vi.clearAllMocks());

  it('없는 커뮤니티(404)는 없는 페이지로 보낸다', async () => {
    mocks.getCommunity.mockRejectedValue({ response: { status: 404 } });

    await expect(CommunityDetailPage(params())).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it('볼 수 없는 커뮤니티(403)는 이유와 목록으로 가는 길을 보인다', async () => {
    mocks.getCommunity.mockRejectedValue({ response: { status: 403 } });

    render(await CommunityDetailPage(params()));

    expect(screen.getByRole('alert')).toHaveTextContent('볼 수 없는 커뮤니티입니다');
    expect(screen.getByRole('link', { name: '커뮤니티 목록으로' })).toHaveAttribute('href', '/cop/cmy/selectCommunityList');
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it('그 밖의 실패(5xx)는 없는 페이지로 위장하지 않고 원본 오류 없이 오류 경계에 올린다', async () => {
    const failure = { response: { status: 503 }, config: { headers: { Authorization: 'Bearer token' } } };
    mocks.getCommunity.mockRejectedValue(failure);

    const thrown = await CommunityDetailPage(params()).then(() => null, (error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBe(failure);
    expect(String((thrown as Error).message)).not.toContain('Bearer');
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});
