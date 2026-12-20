import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { boardPostKeys } from '@/queries/board-post-keys';
import { syncBoardPostLike } from '@/queries/board-post-like-sync';

/**
 * 추천 뒤 상세 캐시를 낡은 것으로 표시한다 — 실제 조회 캐시로 본다. 상세는 화면이 없어도(다른 글로 옮겼거나 목록에서 추천) 캐시에
 * 남아 있고, 수정 저장 뒤의 재조회처럼 화면 밖에서 상세 읽기를 기다리는 곳이 있다.
 */
type Detail = { pstSn: number; pstTtl: string; likeCnt?: number; recommended?: boolean };

const detailKey = boardPostKeys.detail('BBS-1', 31);
const before: Detail = { pstSn: 31, pstTtl: '첫 글', likeCnt: 2, recommended: false };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** 상세 화면이 한 번 읽은 캐시 — 지켜보는 화면은 없다(다른 글로 옮겼거나 목록에 있다). */
function cachedDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(detailKey, before);
  return client;
}

describe('syncBoardPostLike', () => {
  it('추천 결과를 캐시에 쓰지 않고 낡은 것으로만 표시하며, 진행 중인 읽기가 없으면 지금 다시 읽지 않는다', () => {
    const queryFn = vi.fn(() => new Promise<Detail>(() => {}));
    const client = cachedDetail();
    client.getQueryCache().find({ queryKey: detailKey, exact: true })!.setOptions({ queryKey: detailKey, queryFn });

    syncBoardPostLike(client, 'BBS-1', 31);

    expect(client.getQueryData(detailKey)).toEqual(before);
    expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true);
    expect(queryFn).not.toHaveBeenCalled();
  });

  it('상세 캐시가 없으면 만들지 않는다 — 열 때 서버에서 읽는다', () => {
    const client = new QueryClient();

    syncBoardPostLike(client, 'BBS-1', 31);

    expect(client.getQueryCache().find({ queryKey: detailKey, exact: true })).toBeUndefined();
  });

  it('추천 전에 시작한 읽기가 늦게 끝나도 낡은 표시를 지우지 않고, 그 읽기를 기다리던 곳은 새 읽기의 결과를 받는다', async () => {
    const earlier = deferred<Detail>();
    const later = deferred<Detail>();
    const queryFn = vi.fn<() => Promise<Detail>>()
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(later.promise);
    const client = cachedDetail();
    // 수정 저장 뒤의 재조회처럼 상세 읽기를 기다리는 곳.
    const waiting = client.fetchQuery({ queryKey: detailKey, queryFn, staleTime: 0 });
    expect(queryFn).toHaveBeenCalledOnce();

    syncBoardPostLike(client, 'BBS-1', 31);
    expect(queryFn).toHaveBeenCalledTimes(2);

    // 앞선 읽기는 추천을 반영하기 전에 서버가 읽은 응답이다.
    earlier.resolve({ pstSn: 31, pstTtl: '고친 제목', likeCnt: 2, recommended: false });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(client.getQueryData(detailKey)).toEqual(before);
    expect(client.getQueryState(detailKey)?.isInvalidated).toBe(true);

    later.resolve({ pstSn: 31, pstTtl: '고친 제목', likeCnt: 3, recommended: true });
    await expect(waiting).resolves.toEqual({ pstSn: 31, pstTtl: '고친 제목', likeCnt: 3, recommended: true });
    expect(client.getQueryData(detailKey)).toEqual({ pstSn: 31, pstTtl: '고친 제목', likeCnt: 3, recommended: true });
  });
});
