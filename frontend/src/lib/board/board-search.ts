import type { SearchHits } from '@/extensions/slots';
import { boardUserService } from '@/services/business/user/board/BoardUserService';

/** 서버가 한 번에 돌려주는 글 수(BoardService.GLOBAL_SEARCH_MAX_RESULTS). 이만큼 왔으면 더 있을 수 있다. */
const MAX_RESULTS = 20;

/** 통합 검색의 게시글 칸. 제목이 맞는 글이 먼저이고, 본문만 맞는 글에는 서버가 맞은 자리의 발췌를 싣는다. */
export async function searchBoardPosts(keyword: string): Promise<SearchHits> {
  const posts = await boardUserService.searchPosts(keyword);
  return {
    hits: posts.map((post) => {
      const boardName = post.bbsTtl?.trim();
      return {
        key: `${post.bbsId}-${post.pstSn}`,
        title: post.pstTtl?.trim() || '(제목 없음)',
        href: `/admin/community/boards/detail?bbsId=${post.bbsId}&pstSn=${post.pstSn}`,
        ...(boardName ? { badge: { kind: '게시판', label: boardName } } : {}),
        ...(post.excerpt ? { excerpt: post.excerpt } : {}),
        facts: [post.userNm || '작성자 미상', post.crtDt?.slice(0, 10), `조회 ${(post.inqCnt ?? 0).toLocaleString()}`]
          .filter((fact) => fact !== undefined),
      };
    }),
    more: posts.length >= MAX_RESULTS,
  };
}
