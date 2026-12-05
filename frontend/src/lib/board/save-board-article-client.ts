import { executeGeneratedMultipartOperation } from '@/lib/api/generated-api-client';
import {
  createPostWithFilesOperation,
  updatePostWithFilesOperation,
} from '@/types/generated-operations';
import {
  describeBoardSaveFailure,
  extractBoardTargetId,
  parseBoardSubmissionFormData,
  type BoardActionResponse,
} from './board-article-submission';

/**
 * 첨부가 있는 게시글 등록·수정을 Server Action 본문 버퍼링 없이 스트리밍 Route Handler 로 전송한다(GAP-FE-002).
 * JSON 전용 저장과 server-action 계약 호환은 `saveBoardArticle` 가 그대로 담당한다.
 */
export async function saveBoardArticleWithFiles(formData: FormData): Promise<BoardActionResponse> {
  const parsed = parseBoardSubmissionFormData(formData);
  if (!parsed.ok) return parsed.error;

  const { bbsId, pstSn, isEdit, articleData, uploadFiles } = parsed;

  try {
    const response: unknown = isEdit
      ? await executeGeneratedMultipartOperation(updatePostWithFilesOperation, {
          path: { bbsId, pstSn: Number(pstSn) },
          body: { board: articleData, file: uploadFiles },
        })
      : await executeGeneratedMultipartOperation(createPostWithFilesOperation, {
          path: { bbsId },
          body: { board: articleData, file: uploadFiles },
        });

    if (!response && !isEdit) {
      return { success: false, message: '저장에 실패했습니다.' };
    }

    const targetId = isEdit ? pstSn : extractBoardTargetId(response, pstSn);
    return {
      success: true,
      message: isEdit ? '게시글이 성공적으로 수정되었습니다.' : '게시글이 성공적으로 등록되었습니다.',
      redirect: `/admin/community/boards/detail?bbsId=${bbsId}&pstSn=${targetId}`,
    };
  } catch (error) {
    return describeBoardSaveFailure(error);
  }
}
