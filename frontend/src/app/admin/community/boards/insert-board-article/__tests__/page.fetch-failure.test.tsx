/**
 * 게시글 수정 진입 — 수정 대상 조회 실패를 서버에서 가른다.
 *
 * 운영 빌드에서 서버 컴포넌트가 던진 오류는 상태 코드를 잃고 오류 경계에 '시스템 오류'로 닿는다. 그래서 지워진 글(404)과
 * 볼 수 없는 글(403)은 페이지가 직접 그리고, 그 밖의 실패만 오류 경계에 맡긴다.
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getArticle: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('@/services/business/knowledge/knowledgeService', () => ({ knowledgeService: { getArticle: mocks.getArticle } }));
vi.mock('../BoardRegistClient', () => ({ BoardRegistClient: () => <p>작성 폼</p> }));
vi.mock('../BoardWritePicker', () => ({ BoardWritePicker: () => <p>게시판 선택</p> }));

import InsertBoardArticlePage from '../page';

const editParams = () => ({ searchParams: Promise.resolve({ bbsId: 'BBS_1', pstSn: '7' }) });

describe('게시글 수정 진입의 조회 실패', () => {
  beforeEach(() => vi.clearAllMocks());

  it('지워진 글(404)은 시스템 오류가 아니라 없는 페이지로 보낸다', async () => {
    mocks.getArticle.mockRejectedValue({ response: { status: 404 } });

    await expect(InsertBoardArticlePage(editParams())).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it('볼 수 없는 글(403)은 이유와 목록으로 가는 길을 보인다', async () => {
    mocks.getArticle.mockRejectedValue({ response: { status: 403 } });

    render(await InsertBoardArticlePage(editParams()));

    expect(screen.getByRole('alert')).toHaveTextContent('고칠 수 없는 게시글입니다');
    expect(screen.getByRole('link', { name: '목록으로' }))
      .toHaveAttribute('href', '/admin/community/boards/select-board-list?bbsId=BBS_1');
    expect(screen.queryByText('작성 폼')).not.toBeInTheDocument();
  });

  it('그 밖의 실패(5xx)는 빈 작성 폼으로 위장하지 않고 오류 경계에 올린다', async () => {
    const failure = { response: { status: 503 } };
    mocks.getArticle.mockRejectedValue(failure);

    await expect(InsertBoardArticlePage(editParams())).rejects.toBe(failure);
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});
