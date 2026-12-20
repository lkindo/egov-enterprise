import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { knowledgeService } from '@/services/business/knowledge/knowledgeService';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { COMMENT_PAGE_SIZE, commentService } from '@/services/business/comment/commentService';

const BOARD_DETAIL_ERROR = '게시글을 불러오지 못했습니다.';
/**
 * [2026-09-26 DIP V9] 403 은 장애가 아니라 권한이다. 종전에는 일반 조회 실패와 같이 '다시 시도' 를
 * 권했는데, 몇 번을 눌러도 결과가 같다. 회원 전용 게시판·비밀글처럼 서버가 막은 경우를 따로 말한다.
 */
export const BOARD_DETAIL_FORBIDDEN = '이 게시글을 볼 권한이 없습니다. 회원 전용 게시판이거나 작성자와 관리자만 볼 수 있는 글입니다.';

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('response' in error)) return undefined;
  const response = (error as { response?: { status?: unknown } }).response;
  return typeof response?.status === 'number' ? response.status : undefined;
}

export const getInitialBoardDetailData = cache(async (bbsId: string, pstSn: number) => {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get('accessToken')?.value;

  // 토큰이 없는 경우 빈 데이터 반환
  if (!accessToken) {
    return { article: null, masterInfo: null, initialComments: [], fetchError: null as string | null };
  }

  const axiosConfig = { headers: { Authorization: `Bearer ${accessToken}` } };

  // 세 요청을 동시에 시작하되, 게시판 메타 실패가 게시글 상세 전체를 실패시키지 않도록 결과를
  // 독립 판정한다. [2026-09-26 DIP V5] 메타는 사용자용 API 로 읽는다 — 종전 관리자 API 는
  // 일반 사용자에게 403 이라 제목·템플릿이 늘 비었다.
  const [articleResult, masterResult, commentResult] = await Promise.allSettled([
    knowledgeService.getArticle(bbsId, pstSn),
    boardUserService.getBoardMeta(bbsId, axiosConfig),
    commentService.getComments({ pstSn, bbsId, size: COMMENT_PAGE_SIZE }, axiosConfig),
  ]);

  if (articleResult.status === 'rejected') {
    const status = getHttpStatus(articleResult.reason);
    if (status === 401) redirect('/login');
    if (status === 404) {
      return { article: null, masterInfo: null, initialComments: [], fetchError: null as string | null };
    }
    if (status === 403) {
      return { article: null, masterInfo: null, initialComments: [], fetchError: BOARD_DETAIL_FORBIDDEN, forbidden: true };
    }
    return { article: null, masterInfo: null, initialComments: [], fetchError: BOARD_DETAIL_ERROR };
  }

  const masterInfo = masterResult.status === 'fulfilled' ? masterResult.value : null;

  // 댓글만 읽지 못한 글은 본문을 그대로 보인다 — 댓글 조회 권한은 게시글 열람과 따로 판정되므로, 댓글 실패로 글 전체를
  // 장애로 돌리면 읽을 수 있는 글까지 가린다. 빈 목록과 구별되도록 사유를 함께 넘긴다.
  if (commentResult.status === 'rejected') {
    const status = getHttpStatus(commentResult.reason);
    if (status === 401) redirect('/login');
    return {
      article: articleResult.value,
      masterInfo,
      initialComments: [],
      commentsUnavailable: status === 403 ? 'forbidden' as const : 'error' as const,
      fetchError: null as string | null,
    };
  }

  return {
    article: articleResult.value,
    masterInfo,
    initialComments: commentResult.value.list || [],
    // 상세는 첫 쪽만 받는다. 전체 수를 함께 넘기면 댓글 영역이 나머지를 마지막 번호 뒤부터 이어 읽는다.
    commentTotal: commentResult.value.total ?? (commentResult.value.list || []).length,
    fetchError: null as string | null,
  };
});
