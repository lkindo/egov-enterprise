'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { commentService } from '@/services/business/comment/commentService';
import { extractErrorMessage, extractFieldErrors } from './actionUtils';

export interface ActionResponse {
  success: boolean;
  message: string;
  fieldErrors?: Record<string, string>;
  ansSn?: number;
}

interface CreateCommentData {
  pstSn: number;
  bbsId: string;
  ansCn: string;
}

function readStringField(formData: FormData, key: string): string | null {
  const value = formData.get(key);
  return typeof value === 'string' ? value : null;
}

export async function createComment(prevState: unknown, formData: FormData): Promise<ActionResponse> {
  const pstSn = Number(formData.get('pstSn'));
  const bbsId = readStringField(formData, 'bbsId');
  const ansCn = readStringField(formData, 'ansCn');

  if (!Number.isSafeInteger(pstSn) || pstSn <= 0) {
    return { success: false, message: '유효한 게시글 번호가 필요합니다.' };
  }
  if (!bbsId || bbsId.trim() === '') {
    return { success: false, message: '유효한 게시판 정보가 필요합니다.' };
  }
  if (!ansCn || ansCn.trim() === '') {
    return {
      success: false,
      message: '댓글 내용을 입력해 주세요.',
      fieldErrors: { ansCn: '댓글 내용을 입력해 주세요.' },
    };
  }

  try {
    const cookieStore = await cookies();
    const accessToken = cookieStore.get('accessToken')?.value;
    const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

    const commentData: CreateCommentData = {
      pstSn,
      bbsId,
      ansCn
    };

    // client는 실패 시 예외를 던지므로 도달 자체가 성공이다. 본문 없는 성공도 실패로 오독해 중복 등록을 부르지 않게 성공으로 본다.
    const createdId = await commentService.createComment(commentData, axiosConfig);
    const ansSn = typeof createdId === 'number' && Number.isSafeInteger(createdId) && createdId > 0 ? createdId : undefined;

    revalidatePath(`/admin/community/boards/detail`);
    return ansSn !== undefined
      ? { success: true, message: '댓글이 등록되었습니다.', ansSn }
      : { success: true, message: '댓글이 등록되었습니다.' };
  } catch (error) {
    const errorMessage = extractErrorMessage(error, '오류가 발생했습니다.');
    const fieldErrors = extractFieldErrors(error);
    return {
      success: false,
      message: errorMessage,
      ...(fieldErrors ? { fieldErrors } : {}),
    };
  }
}

export async function deleteComment(prevState: unknown, formData: FormData): Promise<ActionResponse> {
  const id = Number(formData.get('id'));
  const pstSn = Number(formData.get('pstSn'));

  if (!Number.isSafeInteger(pstSn) || pstSn <= 0 || !Number.isSafeInteger(id) || id <= 0) {
    return { success: false, message: '유효한 게시글 번호가 필요합니다.' };
  }

  try {
    const cookieStore = await cookies();
    const accessToken = cookieStore.get('accessToken')?.value;
    const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

    await commentService.deleteComment(id, axiosConfig);

    revalidatePath('/admin/community/boards/detail');
    return { success: true, message: '댓글이 삭제되었습니다.' };
  } catch (error) {
    const errorMessage = extractErrorMessage(error, '삭제 중 오류가 발생했습니다.');
    return { success: false, message: errorMessage };
  }
}

export async function updateComment(prevState: unknown, formData: FormData): Promise<ActionResponse> {
  const id = Number(formData.get('id'));
  const bbsId = readStringField(formData, 'bbsId');
  const pstSn = Number(formData.get('pstSn'));
  const ansCn = readStringField(formData, 'ansCn');

  if (!Number.isSafeInteger(pstSn) || pstSn <= 0 || !Number.isSafeInteger(id) || id <= 0) {
    return { success: false, message: '유효한 게시글 번호가 필요합니다.' };
  }
  if (!bbsId || bbsId.trim() === '') {
    return { success: false, message: '유효한 게시판 정보가 필요합니다.' };
  }
  if (!ansCn || ansCn.trim() === '') {
    return {
      success: false,
      message: '댓글 내용을 입력해 주세요.',
      fieldErrors: { ansCn: '댓글 내용을 입력해 주세요.' },
    };
  }

  try {
    const cookieStore = await cookies();
    const accessToken = cookieStore.get('accessToken')?.value;
    const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

    const commentData = {
      pstSn,
      bbsId,
      ansCn
    };

    await commentService.updateComment(id, commentData, axiosConfig);

    revalidatePath('/admin/community/boards/detail');
    return { success: true, message: '댓글이 수정되었습니다.' };
  } catch (error) {
    const errorMessage = extractErrorMessage(error, '수정 중 오류가 발생했습니다.');
    const fieldErrors = extractFieldErrors(error);
    return {
      success: false,
      message: errorMessage,
      ...(fieldErrors ? { fieldErrors } : {}),
    };
  }
}
