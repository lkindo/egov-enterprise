/* eslint-disable react/display-name */
import { act, renderHook, waitFor } from '@testing-library/react';
import { useBoardList } from '../use-board-list';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import type { BoardPost } from '@/types/business/board';
import type { PageResponse } from '@/types/foundation/system';

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
};

describe('useBoardList Hook', () => {
  const defaultParams = {
    bbsId: 'BBSMSTR_000000000001',
    page: 1,
    size: 10,
    searchWrd: '',
    searchCnd: '0',
    orderBy: 'date' as const,
  };

  it('should fetch board post list successfully via MSW', async () => {
    const { result } = renderHook(() => useBoardList(defaultParams), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data?.total).toBe(1);
    expect(result.current.data?.list).toHaveLength(1);
    expect(result.current.data?.list[0]!.bbsId).toBe('BBSMSTR_000000000001');
  });

  it('should use initialData if provided', () => {
    const initialData = {
      list: [
        {
          pstSn: 1,
          bbsId: 'BBSMSTR_000000000001',
          pstTtl: '임시 공지',
          pstCn: '본문',
          useYn: 'Y',
          userId: 'admin',
          userNm: '관리자',
          crtDt: '2026-06-01T00:00:00'
        }
      ],
      total: 1,
      totalPage: 1,
    };

    const { result } = renderHook(() => useBoardList(defaultParams, initialData), {
      wrapper: createWrapper(),
    });

    expect(result.current.data?.list[0]!.pstTtl).toBe('임시 공지');
  });

  // 앱 전역 조회 기본값은 키가 바뀌는 동안 직전 페이지 응답을 자리표시로 준다. 게시판은 같은 화면에서 ?bbsId= 로 바뀌므로,
  //   쪽을 옮길 때는 그 자리표시를 두되 다른 게시판으로 옮길 때는 이전 게시판의 글을 새 게시판의 것으로 내지 않는다.
  it('같은 게시판의 쪽 이동은 이전 쪽을 두고, 다른 게시판으로 옮기면 이전 게시판의 글을 내지 않는다', async () => {
    const pending = new Map<string, (value: PageResponse<BoardPost>) => void>();
    const pageOf = (bbsId: string, pstTtl: string): PageResponse<BoardPost> => (
      { list: [{ pstSn: 1, bbsId, pstTtl } as BoardPost], total: 30, totalPage: 3, page: 1, size: 10 }
    );
    const getPosts = vi.spyOn(boardUserService, 'getPosts').mockImplementation((bbsId, params) => (
      bbsId === 'BBSMSTR_000000000001' && params.page === 1
        ? Promise.resolve(pageOf(bbsId, '공지 1쪽'))
        : new Promise((resolve) => { pending.set(`${bbsId}:${params.page}`, resolve); })
    ));
    try {
      const client = createAppQueryClient();
      client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
      const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
      const { result, rerender } = renderHook((params: typeof defaultParams) => useBoardList(params), { wrapper, initialProps: defaultParams });
      await waitFor(() => expect(result.current.data?.list[0]!.pstTtl).toBe('공지 1쪽'));

      rerender({ ...defaultParams, page: 2 });
      await waitFor(() => expect(pending.has('BBSMSTR_000000000001:2')).toBe(true));
      expect(result.current.isPlaceholderData).toBe(true);
      expect(result.current.data?.list[0]!.pstTtl).toBe('공지 1쪽');

      rerender({ ...defaultParams, bbsId: 'BBSMSTR_000000000002' });
      await waitFor(() => expect(pending.has('BBSMSTR_000000000002:1')).toBe(true));
      expect(result.current.data).toBeUndefined();
      expect(result.current.isPending).toBe(true);

      act(() => pending.get('BBSMSTR_000000000002:1')!(pageOf('BBSMSTR_000000000002', '업무 1쪽')));
      await waitFor(() => expect(result.current.data?.list[0]!.pstTtl).toBe('업무 1쪽'));
    } finally {
      getPosts.mockRestore();
    }
  });
});
