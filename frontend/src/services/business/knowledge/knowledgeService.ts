import { ApiService } from '@/services/core/ApiService';
import { PageResponse } from '@/types/foundation/system';
import {
  COMMUNITY_BOARD_ID,
  HELP_FAQ_BOARD_ID,
  NOTICE_BOARD_ID,
  QNA_BOARD_ID,
  WIKI_BOARD_ID,
} from '@/config/board-ids';
import {
  getPostOperation,
  getPostsOperation,
  getStats_1Operation,
} from '@/types/generated-operations';
import type { BoardDto, BoardStatsResponse } from '@/types/generated-zod';
import type { BoardPostingStatus } from '@/types/business/board';

/*
 * BoardDto 는 레거시 필드명 별칭 없이 작성자 userNm·작성 일시 crtDt 를 내려준다.
 */

export interface KnowledgeActivityItem {
  id: number;
  type: string;
  title: string;
  user: string;
  time: string;
}

/**
 * 지식 기반 서비스 DTO (Enterprise v5 Standard)
 */
export interface KnowledgeDto {
  pstSn: number;
  pstTtl: string;
  pstCn: string;
  atchFileSn?: number;
  /** 게시글 owner-or-admin mutation 판정에 사용하는 API 작성자 식별자. */
  userId?: string;
  /** 작성자 이름(BoardDto.userNm). */
  userNm?: string;
  /** 작성 일시(BoardDto.crtDt, ISO). */
  crtDt?: string;
  inqCnt?: number;
  bbsId?: string;
  qnaSttsCd?: string;
  qnaCatCd?: string;
  evntDt?: string;
  likeCnt?: number;
  commentCnt?: number;
  /** 현재 사용자가 이미 추천했는지(서버 판정, 모르면 null). */
  recommended?: boolean | null;
  /** 게시 시작일(yyyyMMdd). 오늘보다 뒤인 글은 작성자·전체 열람 권한자에게만 온다(ADR-0040 결정 3). */
  pstBgngYmd?: string;
  /** 게시 종료일(yyyyMMdd). 지난 글은 작성자·전체 열람 권한자에게만 온다(결정 23). */
  pstEndYmd?: string;
  /** 게시 상태(서버 판정, ADR-0040 결정 3). 화면은 날짜로 다시 계산하지 않는다. */
  postingStatus?: BoardPostingStatus | null;
  /** 게시글 버전(ADR-0040 결정 10). 수정 화면이 저장 요청에 그대로 돌려보낸다. */
  version?: number | null;
  /** 지금 게시판 목록 맨 위에 고정 중인지(서버 판정, ADR-0040 결정 5). 화면은 날짜로 다시 계산하지 않는다. */
  pinned?: boolean | null;
  /** 상단 고정 종료일(yyyyMMdd). 지금 고정 중일 때만 온다. */
  upendFixEndYmd?: string | null;
  /** 게시글 사용 여부(BoardDto.useYn). 'N' 은 지운 글이며 조회 대행 권한자에게만 온다. */
  useYn?: string;
}


/**
 * 지식 허브 서비스
 * 공지사항, FAQ, QNA, WIKI, 커뮤니티 등 게시판 기반 지식 데이터 연동
 */
class KnowledgeService extends ApiService {
  // 카테고리→게시판 대응은 board-ids SSOT를 따른다. FAQ는 시드에 없는 BBBB 대신 도움말·지식 허브 FAQ 축(HELP_FAQ_BOARD_ID)으로 통일한다(MF-024).
  private readonly BBS_IDS = {
    NOTICE: NOTICE_BOARD_ID,
    FAQ: HELP_FAQ_BOARD_ID,
    COMMUNITY: COMMUNITY_BOARD_ID,
    QNA: QNA_BOARD_ID,
    WIKI: WIKI_BOARD_ID,
  };

  /**
   * 게시물 목록 조회 (지식 카테고리 기반)
   */
  public async getArticles(params: {
    bbsId?: string;
    category?: string;
    searchWrd?: string;
    searchCnd?: string;
    page?: number;
    size?: number;
    orderBy?: 'date' | 'views';
    /** Q&A 해결 상태 조건(서버 qnaStatus). '미해결만' 은 OPEN 이다. */
    qnaStatus?: 'OPEN' | 'SOLVED';
  } = {}): Promise<PageResponse<KnowledgeDto>> {
    let targetBbsId = params.bbsId;
    if (!targetBbsId) {
      if (params.category === 'FAQ') targetBbsId = this.BBS_IDS.FAQ;
      else if (params.category === 'QNA') targetBbsId = this.BBS_IDS.QNA;
      else if (params.category === 'WIKI') targetBbsId = this.BBS_IDS.WIKI;
      else if (params.category === 'COMMUNITY') targetBbsId = this.BBS_IDS.COMMUNITY;
      else targetBbsId = this.BBS_IDS.NOTICE;
    }

    // category 는 게시판을 고르는 키일 뿐이므로 qnaCategory 로 중복 전달하지 않는다.
    //   서버가 qna_cat_cd = 'FAQ'·'QNA'·'WIKI'·'COMMUNITY' 로 등치 필터를 걸었는데, 그 값을 쓰는 경로가
    //   저장소 어디에도 없다(등록은 빈 값이나 Q&A 분류 CAT01 을 저장한다). 그래서 네 탭의 주 목록이 늘
    //   비고, 필터가 없는 인기·최근 목록에만 글이 보였다(OCI 실측: 해당 값 0행). qnaCategory 는 Q&A 분류
    //   필터로 서버에 남는다 — 탭 이름을 그 자리에 넣지 않는다.
    const boardParams = {
      searchWrd: params.searchWrd,
      searchCnd: params.searchCnd || '0',
      page: params.page || 1,
      size: params.size || 20,
      orderBy: params.orderBy,
      ...(params.qnaStatus ? { qnaStatus: params.qnaStatus } : {}),
    };

    return this.executeGenerated(getPostsOperation, {
      path: { bbsId: targetBbsId },
      query: boardParams,
    }) as Promise<PageResponse<KnowledgeDto>>;
  }

  /**
   * 인기 게시물 조회
   */
  public async getHotArticles(bbsId?: string): Promise<{ list: KnowledgeDto[] }> {
    const targetBbsId = bbsId || this.BBS_IDS.NOTICE;
    /*
     * 게시판 목록 API 가 읽는 정렬 파라미터는 orderBy(date·views·comments)다(BoardRepositoryImpl).
     */
    const res = await this.executeGenerated(getPostsOperation, {
      path: { bbsId: targetBbsId },
      query: { size: 5, orderBy: 'views' },
    });
    
    return {
      list: (res.list || []).map((item: BoardDto): KnowledgeDto => ({
        pstSn: item.pstSn ?? 0,
        pstTtl: item.pstTtl ?? '',
        pstCn: item.pstCn ?? '',
        atchFileSn: item.atchFileSn ?? undefined,
        userId: item.userId ?? undefined,
        userNm: item.userNm ?? undefined,
        crtDt: item.crtDt ?? undefined,
        inqCnt: item.inqCnt ?? undefined,
        bbsId: item.bbsId,
        qnaSttsCd: item.qnaSttsCd ?? undefined,
        qnaCatCd: item.qnaCatCd ?? undefined,
        evntDt: item.evntDt ?? undefined,
        likeCnt: item.likeCnt ?? undefined,
        commentCnt: item.commentCnt ?? undefined,
      })),
    };
  }

  /**
   * 게시물 상세 조회
   */
  /**
   * 게시글 상세. `countView: false` 는 수정 화면처럼 글을 열람하는 것이 아닌 진입에 써서 조회수를 올리지 않는다.
   */
  public async getArticle(bbsId: string, pstSn: number, options: { countView?: boolean } = {}): Promise<KnowledgeDto> {
    return this.executeGenerated(getPostOperation, {
      path: { bbsId, pstSn },
      ...(options.countView === false ? { query: { countView: false } } : {}),
    }) as Promise<KnowledgeDto>;
  }

  /**
   * 게시판 통계 조회
   */
  public async getStats(bbsId?: string): Promise<BoardStatsResponse | null | undefined> {
    const targetBbsId = bbsId || this.BBS_IDS.NOTICE;
    return this.executeGenerated(getStats_1Operation, {
      path: { bbsId: targetBbsId },
    });
  }

}

/**
 * 게시글 목록을 최근 활동 피드로 바꾼다(기본 목록 1쪽 조회를 공유). 모르는 값은 '-' 다(로그인 ID 비노출).
 */
export function toKnowledgeActivities(items: ReadonlyArray<Pick<KnowledgeDto, 'pstSn' | 'pstTtl' | 'userNm' | 'crtDt'>>): KnowledgeActivityItem[] {
  return items.map((item): KnowledgeActivityItem => ({
    id: item.pstSn ?? 0,
    type: 'SHARE',
    title: item.pstTtl ?? '',
    user: item.userNm || '-',
    time: item.crtDt?.slice(0, 10) || '-',
  }));
}

export const knowledgeService = new KnowledgeService();
