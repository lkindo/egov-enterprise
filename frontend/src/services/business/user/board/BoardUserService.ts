import type { AxiosRequestConfig } from 'axios';
import { ApiService } from '@/services/core/ApiService';
import { PageResponse } from '@/types/foundation/system';
import { BoardPost, type BoardPostingStatus } from '@/types/business/board';
import type { components } from '@/types/generated-api';

import {
  cancelLikePostOperation,
  deletePostRevisionOperation,
  getBoardMetaOperation,
  getBoardOptionsOperation,
  getPostRevisionOperation,
  getPostRevisionsOperation,
  getPostsOperation,
  likePostOperation,
  markQuestionSolvedOperation,
  searchPostsOperation,
} from '@/types/generated-operations';

/**
 * 통합 검색 결과 1건. 백엔드 `BoardSearchItemResponse` 와 1:1 대응한다.
 *
 * 본문({@code pstCn})과 게시글 비밀번호는 담기지 않는다 — 서버가 목록 표면을 의도적으로
 * 좁힌 것이니, 화면에서 필요해 보이더라도 필드를 늘리기 전에 노출면부터 따져야 한다.
 */
/*
  [2026-10-23 ADR-0040 결정 3] 손으로 적은 게시 상태 어휘(types/business/board 의 BoardPostingStatus — 게시판 밖 화면도 읽어 생성 스키마
  이름을 쓰지 않는다)가 서버 계약과 같은지 타입으로 묶는다. 서버가 상태를 더하거나 바꾸면 여기서 타입 검사가 깨진다.
*/
type GeneratedPostingStatus = NonNullable<components['schemas']['BoardDto']['postingStatus']>;
const POSTING_STATUS_MATCHES_CONTRACT: [BoardPostingStatus] extends [GeneratedPostingStatus]
  ? ([GeneratedPostingStatus] extends [BoardPostingStatus] ? true : never)
  : never = true;
void POSTING_STATUS_MATCHES_CONTRACT;

/** 게시판 제목·설명·템플릿·설정(읽기 전용). 백엔드 `BoardMetaDto` 와 1:1 대응한다. */
export type BoardMeta = components['schemas']['BoardMetaDto'];
/** 이용 화면의 게시판 선택지 한 건(ID·이름). 사용 여부·커뮤니티 귀속은 서버가 이미 걸렀다(ADR-0040 결정 11). */
export type BoardOptionItem = components['schemas']['BoardOptionDto'];

/** 글을 고치기 전 내용 한 건(목록). 본문은 {@link BoardUserService.getPostRevision} 으로 따로 읽는다. */
export type BoardRevision = components['schemas']['BoardRevisionDto'];
export type BoardRevisionDetail = components['schemas']['BoardRevisionDetailDto'];

export type BoardSearchResultItem = components['schemas']['BoardSearchItemResponse'];
/** 게시글 목록 정렬 기준(허용 값 외 400). */
export type BoardOrderBy = 'date' | 'views' | 'comments';

class BoardUserService extends ApiService {
  /**
   * 활성 게시판 전체에서 게시글을 제목과 본문으로 찾는다(통합 검색 전용).
   *
   * 서버가 검색어 2자 미만이면 빈 목록을, 그 이상이면 최대 20건을 돌려준다.
   * 페이징이 없는 것은 의도다 — 담당자 검색과 같은 이유로 호출부에서 page 를 넘기지 말 것.
   */
  async searchPosts(keyword: string): Promise<BoardSearchResultItem[]> {
    return this.executeGenerated(searchPostsOperation, {
      query: { keyword },
    });
  }

  /**
   * 게시글 목록 조회.
   * `page` 는 1부터 센다 — 화면의 페이지 번호를 그대로 넘긴다(ADR-0036).
   * orderBy/startDate/endDate/qnaStatus/qnaCategory/postingStatus/pinned 는 BoardApiController#getPosts 가 지원하는 필터다.
   */
  async getPosts(bbsId: string, params: {
    page?: number;
    size?: number;
    searchWrd?: string;
    searchCnd?: string;
    orderBy?: BoardOrderBy;
    startDate?: string;
    endDate?: string;
    qnaStatus?: string;
    qnaCategory?: string;
    /** 기간 기준. 비우면 작성일, 'EVENT' 면 행사일(없으면 작성일) — 캘린더 템플릿용(DIP V6). */
    dateBasis?: 'CREATED' | 'EVENT';
    /**
     * 게시 상태 조건(ADR-0040 결정 3, 운영 화면 게시물 탭). 서버가 오늘(Asia/Seoul) 기준으로 판정해 거른다 — 가시성을 넓히지
     * 않으므로 일반 사용자에게는 이미 보이는 글 안에서만 좁혀진다.
     */
    postingStatus?: BoardPostingStatus;
    /**
     * 상단 고정 조건(ADR-0040 결정 5, 운영 화면 게시물 탭). true 면 지금 고정 중인 글, false 면 그 밖의 글이다. 서버가 오늘 기준으로
     * 판정하고 가시성은 넓히지 않는다.
     */
    pinned?: boolean;
  }): Promise<PageResponse<BoardPost>> {
    return this.executeGenerated(getPostsOperation, {
      path: { bbsId },
      query: params,
    }) as Promise<PageResponse<BoardPost>>;
  }

  /**
   * 게시글 목록·상세 화면용 게시판 메타(2026-09-26 DIP V5). 인증 사용자용이며 커뮤니티 귀속 게시판은
   * 회원만 받는다. 종전 화면은 관리자 API(BBS_MST_READ)로 읽어 일반 사용자에게 제목·템플릿이 비었다.
   */
  async getBoardMeta(bbsId: string, config?: AxiosRequestConfig): Promise<BoardMeta> {
    return this.executeGenerated(getBoardMetaOperation, {
      path: { bbsId },
      config,
    });
  }

  /**
   * 호출자가 이용할 수 있는 게시판 선택지(ADR-0040 결정 11). 사용 중인 게시판만, 커뮤니티 귀속 게시판은 승인 회원(또는 조회
   * 대행 권한 보유자)에게만 온다. 모든 이용 화면이 이 하나를 쓴다 — 관리자 목록 API 분기와 시드 폴백을 걷었다.
   */
  async getBoardOptions(config?: AxiosRequestConfig): Promise<BoardOptionItem[]> {
    return this.executeGenerated(getBoardOptionsOperation, { config });
  }

  /*
    [2026-09-07] getPost·createPost·updatePost·deletePost 를 제거했다.

    넷 다 호출부가 0 이었고(축 2 실측), 같은 일을 하는 경로가 이미 정본이다 —
      · 상세 조회: BoardDetailServer 가 knowledgeService·boardAdminService 로 가져온다.
      · 등록·수정: boardActions.saveBoardArticle (첨부 multipart 를 포함한 정본 경로).
      · 삭제: boardActions.deleteBoardArticle.
    남긴 셋(searchPosts·getPosts·likePost)은 화면이 실제로 부른다.
  */
  /**
   * Q&A 질문을 해결됨으로 표시한다(2026-09-25 DIP I3). 작성자·전체 수정 권한자만 할 수 있고 서버가 판정한다.
   */
  async markQuestionSolved(bbsId: string, pstSn: number): Promise<void> {
    await this.executeGenerated(markQuestionSolvedOperation, {
      path: { bbsId, pstSn },
    });
  }

  /**
   * 글을 고치기 전 내용의 목록, 최신순. 지금 그 글을 고칠 수 있는 사람만 부른다. 작성자는 모두, 그 밖의 사람은 자기가 고친 것만 받는다.
   */
  async getPostRevisions(bbsId: string, pstSn: number): Promise<BoardRevision[]> {
    return this.executeGenerated(getPostRevisionsOperation, { path: { bbsId, pstSn } });
  }

  async getPostRevision(bbsId: string, pstSn: number, pstRvsnSn: number): Promise<BoardRevisionDetail> {
    return this.executeGenerated(getPostRevisionOperation, { path: { bbsId, pstSn, pstRvsnSn } });
  }

  /** 글의 작성자가 이력 하나를 지운다. 되살릴 수 없다. */
  async deletePostRevision(bbsId: string, pstSn: number, pstRvsnSn: number): Promise<void> {
    await this.executeGenerated(deletePostRevisionOperation, { path: { bbsId, pstSn, pstRvsnSn } });
  }

  async likePost(bbsId: string, pstSn: number): Promise<number> {
    // ApiService.patch가 이미 ApiResponse.data(=새 추천수)를 추출해 반환하므로 추가 .data 접근 금지(과거 undefined 반환 버그).
    return this.executeGenerated(likePostOperation, {
      path: { bbsId, pstSn },
    });
  }

  /**
   * 내 추천 취소(ADR-0040 결정 6). 내 추천 이력이 있을 때만 그 이력을 지우고 추천 수를 하나 줄인다. 이력이 없으면 아무것도 바꾸지
   * 않고 지금 추천 수를 돌려준다(멱등 — 이중 클릭·재시도가 오류가 되지 않는다). 게시판이 추천을 받지 않아도 내 추천은 거둘 수 있다.
   * 판정은 서버가 한다(읽을 수 없는 글·사용 안 함 게시판은 거부).
   */
  async cancelLikePost(bbsId: string, pstSn: number): Promise<number> {
    return this.executeGenerated(cancelLikePostOperation, {
      path: { bbsId, pstSn },
    });
  }
}

export const boardUserService = new BoardUserService();
