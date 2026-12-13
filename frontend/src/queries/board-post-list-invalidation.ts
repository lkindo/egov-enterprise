import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { boardMasterKeys } from '@/queries/board-master-query-options';
import { boardPostKeys } from '@/queries/board-post-keys';
import { commentKeys } from '@/queries/comment-query-options';
import { communityKeys } from '@/queries/community-keys';
import { knowledgeKeys } from '@/queries/knowledge-keys';

/**
 * 게시글을 쓰거나 지운 뒤 그 글을 그리는 목록 캐시 — 이용 목록·운영 게시물 탭·지식 허브(목록·인기 문서·통계)·커뮤니티 게시글
 * 모아보기·댓글 관리. 목록으로 돌아가면 남은 캐시로 그리므로 함께 무효화하지 않으면 지운 글이 다시 보이거나 고친 제목이 옛것으로
 * 남는다. 통합 검색과 도움말 센터는 캐시가 아니라 화면이 다시 조회한다. 상세는 부르는 쪽이 따로 다룬다(지운 글은 다시 읽지 않는다).
 */
export function invalidateBoardPostLists(queryClient: QueryClient, bbsId: string | null): void {
  const keys: QueryKey[] = [
    boardPostKeys.lists(bbsId),
    knowledgeKeys.articlesRoot,
    knowledgeKeys.hotRoot,
    knowledgeKeys.statsRoot,
    commentKeys.adminLists(),
  ];
  if (bbsId) keys.push(boardMasterKeys.operationPostsAll(bbsId), [...communityKeys.boardPostsRoot, bbsId]);
  for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
}
