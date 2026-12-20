import type { QueryClient } from '@tanstack/react-query';
import { boardPostKeys } from '@/queries/board-post-keys';

/**
 * 추천·추천 취소를 마친 글의 상세 캐시를 낡은 것으로 표시한다 — 다른 글을 다녀오거나 상세를 다시 열 때(게시판 목록에서 추천한 글도)
 * 캐시가 신선한 동안 추천 전 응답을 그대로 보이지 않고 다시 읽는다. 지금 화면의 추천 표시는 상세 화면의 화면 상태가 맡는다.
 *
 * 추천 결과를 캐시에 쓰지 않는다 — 다른 화면에서 보낸 추천의 응답이 늦게 오면, 그사이 다른 화면에서 마친 추천 취소를 덮는다(서버는 추천
 * 안 함인데 캐시는 추천함). 지금 다시 읽지도 않는다(추천마다 요청이 늘고, 화면 밖 읽기가 실패하면 전역 오류 알림이 추천 실패처럼
 * 보인다). 다만 추천 전에 시작한 읽기가 아직 끝나지 않았으면 그 읽기를 새 읽기로 바꾼다(cancelRefetch) — 늦게 끝나 추천 전 응답으로
 * 낡은 표시를 지우지 않고, 그 읽기를 기다리던 곳(수정 저장 뒤 재조회 등, 화면 밖일 수 있어 refetchType 'all')도 새 읽기의 결과를
 * 받는다. 취소(cancelQueries)로 막지 않는다 — 기다리던 곳이 취소 전 값을 성공처럼 받는다.
 */
export function syncBoardPostLike(queryClient: QueryClient, bbsId: string, pstSn: number): void {
  const detailKey = boardPostKeys.detail(bbsId, pstSn);
  const reading = queryClient.getQueryState(detailKey)?.fetchStatus;
  void queryClient.invalidateQueries({
    queryKey: detailKey,
    exact: true,
    refetchType: reading === 'fetching' || reading === 'paused' ? 'all' : 'none',
  });
}
