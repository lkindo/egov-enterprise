import { ApiService } from '@/services/core/ApiService';
import { CommentVO, CommentSearchParams, CommentSaveRequest } from '@/types/business/comment';
import { AxiosRequestConfig } from 'axios';
import { PageResponse } from '@/types/foundation/system';
import { CommentDtoSchema, PageResponseCommentDtoSchema } from '@/types/generated-zod';
import {
  createCommentOperation,
  deleteCommentOperation,
  getCommentsOperation,
  updateCommentOperation,
} from '@/types/generated-operations';

/**
 * 게시글 상세가 처음 받는 댓글 수이자 이어 읽기 한 번에 받는 수 — 서버의 한 쪽 상한(100)과 같다.
 * 상세 서버 로더와 댓글 영역이 같은 값을 써야 댓글 영역이 첫 쪽이 다 찼는지 판단할 수 있다.
 */
export const COMMENT_PAGE_SIZE = 100;

const CommentViewSchema = CommentDtoSchema.extend({
  ansSn: CommentDtoSchema.shape.ansSn.unwrap(),
  pstSn: CommentDtoSchema.shape.pstSn.unwrap(),
  bbsId: CommentDtoSchema.shape.bbsId.unwrap(),
  ansCn: CommentDtoSchema.shape.ansCn.unwrap(),
}).transform((comment) => ({
  ...comment,
  wrterNm: comment.wrterNm ?? '작성자 정보 없음',
  editable: comment.editable ?? false,
  deletable: comment.deletable ?? false,
  crtDt: comment.crtDt ?? '',
}));

/**
 * 댓글 서비스 (Enterprise v5 Standard)
 */
class CommentService extends ApiService {
  /** 댓글 목록 조회 */
  async getComments(params: CommentSearchParams, config?: AxiosRequestConfig): Promise<PageResponse<CommentVO>> {
    const response = await this.executeGenerated(getCommentsOperation, { query: params, config });
    const parsed = PageResponseCommentDtoSchema.parse(response);
    return {
      list: (parsed.list ?? []).map((comment) => CommentViewSchema.parse(comment)),
      total: parsed.total ?? 0,
      page: parsed.page ?? 1,
      size: parsed.size ?? params.size ?? 10,
      totalPage: parsed.totalPage ?? 1,
    };
  }

  /** 댓글 등록 */
  async createComment(data: CommentSaveRequest, config?: AxiosRequestConfig): Promise<number> {
    return this.executeGenerated(createCommentOperation, { body: data, config });
  }

  /** 댓글 수정 */
  async updateComment(id: number, data: CommentSaveRequest, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(updateCommentOperation, {
      path: { commentNo: id },
      body: data,
      config,
    });
  }

  /** 댓글 삭제 */
  async deleteComment(id: number, config?: AxiosRequestConfig): Promise<void> {
    return this.executeGenerated(deleteCommentOperation, {
      path: { commentNo: id },
      config,
    });
  }
}

export const commentService = new CommentService();
