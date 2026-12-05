'use server';

import { cookies } from 'next/headers';
import {
  executeGeneratedMultipartOperation,
  executeGeneratedOperation,
} from '@/lib/api/generated-api-client';
import { revalidatePath } from 'next/cache';
import {
  describeBoardSaveFailure,
  extractBoardTargetId,
  parseBoardSubmissionFormData,
  type BoardActionResponse,
} from '@/lib/board/board-article-submission';
import {
  createPostWithFilesOperation,
  createPostOperation,
  deletePostOperation,
  updatePostWithFilesOperation,
  updatePostOperation,
} from '@/types/generated-operations';

const BOARD_DELETE_ERROR = '게시글 삭제 중 오류가 발생했습니다.';

export async function saveBoardArticle(prevState: unknown, formData: FormData): Promise<BoardActionResponse> {
  const parsed = parseBoardSubmissionFormData(formData);
  if (!parsed.ok) return parsed.error;

  const { bbsId, pstSn, isEdit, articleData, uploadFiles } = parsed;

  try {
    const cookieStore = await cookies();
    const accessToken = cookieStore.get('accessToken')?.value;
    const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

    let response: unknown;

    if (uploadFiles.length > 0) {
      if (isEdit) {
        response = await executeGeneratedMultipartOperation(updatePostWithFilesOperation, {
          path: { bbsId, pstSn: Number(pstSn) },
          body: { board: articleData, file: uploadFiles },
          config: axiosConfig,
        });
      } else {
        response = await executeGeneratedMultipartOperation(createPostWithFilesOperation, {
          path: { bbsId },
          body: { board: articleData, file: uploadFiles },
          config: axiosConfig,
        });
      }
    } else {
      // No files? Send plain JSON. This matches @RequestBody in BoardApiController.
      if (isEdit) {
        response = await executeGeneratedOperation(updatePostOperation, {
          path: { bbsId, pstSn: Number(pstSn) },
          body: articleData,
          config: axiosConfig,
        });
      } else {
        response = await executeGeneratedOperation(createPostOperation, {
          body: articleData,
          config: axiosConfig,
        });
      }
    }

    if (!response && !isEdit) {
      throw new Error('저장에 실패했습니다.');
    }

    revalidatePath(`/admin/community/boards/select-board-list`);
    const targetId = isEdit ? pstSn : extractBoardTargetId(response, pstSn);

    return {
      success: true,
      message: isEdit ? '게시글이 성공적으로 수정되었습니다.' : '게시글이 성공적으로 등록되었습니다.',
      redirect: `/admin/community/boards/detail?bbsId=${bbsId}&pstSn=${targetId}`
    };
  } catch (error) {
    if (error instanceof Error && error.message === '저장에 실패했습니다.') {
      return { success: false, message: error.message };
    }
    return describeBoardSaveFailure(error);
  }
}

export async function deleteBoardArticle(prevState: unknown, formData: FormData): Promise<BoardActionResponse> {
  const pstSn = formData.get('pstSn') as string;
  const bbsId = formData.get('bbsId') as string;

  try {
    const cookieStore = await cookies();
    const accessToken = cookieStore.get('accessToken')?.value;
    const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

    await executeGeneratedOperation(deletePostOperation, {
      path: { bbsId, pstSn: Number(pstSn) },
      config: axiosConfig,
    });
    
    revalidatePath(`/admin/community/boards/select-board-list`);
    return { success: true, message: '게시글이 성공적으로 삭제되었습니다.' };
  } catch (error) {
    // 상태만 싣는다 — 화면이 권한 없음(403)과 이미 지워짐(404)을 나눠 말한다. 서버 원문은 싣지 않는다.
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
    return { success: false, message: BOARD_DELETE_ERROR, ...(typeof status === 'number' ? { status } : {}) };
  }
}

