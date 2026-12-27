import { useQuery, useQueryClient } from '@tanstack/react-query';
import { boardUserService, type BoardOrderBy } from '@/services/business/user/board/BoardUserService';
import { BoardPost, type BoardPostingStatus } from '@/types/business/board';
import { boardPostKeys } from '@/queries/board-post-keys';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';

export interface BoardListParams {
  bbsId: string;
  /** 1부터 세는 페이지 번호 (URL 쿼리 `?page=` 와 서버 query `page` 가 같은 규약 — ADR-0036). */
  page: number;
  /** 페이지당 건수(서버 query `size`). */
  size: number;
  searchWrd: string;
  searchCnd: string;
  orderBy: BoardOrderBy;
  startDate?: string;
  endDate?: string;
  /** 기간 기준(DIP V6). 캘린더 템플릿은 'EVENT' 로 행사일 기준 월 범위를 조회한다. */
  dateBasis?: 'CREATED' | 'EVENT';
  /** Q&A 해결 상태(TMPLT_QNA 전용 — 다른 게시판에서는 보내지 않는다). */
  qnaStatus?: string;
  /** 게시 상태(서버 기준일 판정). */
  postingStatus?: BoardPostingStatus;
  /** 상단 고정만 보기(서버 기준일 판정). */
  pinned?: boolean;
}

type BoardListPage = { list: BoardPost[]; total: number; totalPage: number };

export const useBoardList = (params: BoardListParams, initialData?: BoardListPage | (() => BoardListPage | undefined)) => {
  const { bbsId } = params;
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: boardPostKeys.list(bbsId, params),
    initialData,
    queryFn: async () => {
      const { page, size, searchWrd, searchCnd, orderBy, startDate, endDate, dateBasis, qnaStatus, postingStatus, pinned } = params;

      const data = await boardUserService.getPosts(bbsId, {
        // BoardListClient 는 URL 의 page(1부터)를 그대로 넘기고, 서버도 같은 번호를 받는다(ADR-0036) — 변환하지 않는다.
        page: page || 1,
        size: size || 10,
        searchWrd,
        searchCnd,
        // 정렬·기간 필터는 BoardApiController 가 지원하는 파라미터다. 과거 구조분해에서 누락되어 무동작이었다.
        orderBy,
        startDate,
        endDate,
        ...(dateBasis ? { dateBasis } : {}),
        ...(qnaStatus ? { qnaStatus } : {}),
        ...(postingStatus ? { postingStatus } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
      });

      return {
        list: data.list || [],
        total: data.total || 0,
        totalPage: data.totalPage || 0
      };
    },
    staleTime: 60 * 1000,
    // 쪽·검색 조건을 바꾸는 동안은 이전 목록을 두되, 다른 게시판의 글을 이 게시판의 것처럼 보이지 않게 한다
    //   (게시판은 같은 화면에서 ?bbsId= 로 바뀐다. 달력 게시판은 초기 데이터 없이 조회한다). 캐시에서 지워진 목록은 이전 계정·권한의
    //   것이라 두지 않는다(keepCachedPreviousPageData — 서버가 사용자별 추천 여부와 볼 수 있는 글을 계산한다).
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[boardPostKeys.listRoot.length] === bbsId
        ? keepCachedPreviousPageData(queryClient, previous, previousQuery)
        : undefined,
  });
};
