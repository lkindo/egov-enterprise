import { extractFieldErrors } from '@/app/actions/actionUtils';
import { QNA_BOARD_ID } from '@/config/board-ids';

export const BOARD_SAVE_ERROR = '게시글 저장 중 오류가 발생했습니다.';

export interface BoardActionResponse {
  success: boolean;
  message: string;
  field?: string;
  redirect?: string;
  /** 실패한 요청의 HTTP 상태(있을 때만). 화면이 403·404 를 나눠 말한다(ADR-0043 1차). */
  status?: number;
}

/**
 * [V5 Standardized] Board Article Interface matching BoardSaveRequest.java record
 */
export interface BoardArticlePayload {
  bbsId: string;
  pstTtl: string;
  pstCn: string;
  pstBgngYmd?: string;
  pstEndYmd?: string;
  atchFileSn?: number;
  evntDt?: string;
  /** Q&A 상태 — 서버는 미해결(OPEN)·해결됨(SOLVED)만 받고, Q&A 화면 유형이 아닌 게시판에서는 값을 거부한다(ADR-0043 0차). */
  qnaSttsCd?: 'OPEN' | 'SOLVED';
  qnaCatCd?: string;
  scrtYn?: string;
  useYn?: string;
  pswd?: string;
  /** 게시글 버전(ADR-0040 결정 10). 수정에만 싣는다 — 없으면 서버가 400, 다르면 409 로 거부한다. */
  version?: number;
}

export type ParsedBoardSubmission =
  | { ok: false; error: BoardActionResponse }
  | {
      ok: true;
      bbsId: string;
      pstSn: string;
      isEdit: boolean;
      articleData: BoardArticlePayload;
      uploadFiles: File[];
    };

/**
 * 저장 실패의 사유를 상태 코드별 안내 문구로 옮긴다(403·413·415·400 등).
 * 상태 코드가 없는 transport 실패는 원문(`Network Error` 등)을 노출하지 않고 기본 문구를 쓴다.
 */
export function describeBoardSaveFailure(error: unknown): BoardActionResponse {
  const response = (error as { response?: { status?: number; data?: { message?: unknown } } } | null)?.response;
  const status = response?.status;
  const serverMessage = typeof response?.data?.message === 'string' ? response.data.message.trim() : '';
  // 서버가 필드를 가리킨 거부는 그 칸에 붙인다. 공개된 글의 시작일 변경은 권한 거부(403)지만 글 전체가 아니라 그 칸의 문제라
  //   서버가 필드를 싣는다(ADR-0040 결정 3).
  if (status === 400 || status === 403) {
    const first = Object.entries(extractFieldErrors(error) ?? {})[0];
    if (first) {
      return { success: false, field: first[0], message: first[1] };
    }
  }
  if (status === 403) {
    return { success: false, message: '이 게시판에 글을 쓰거나 이 글을 고칠 권한이 없습니다.' };
  }
  if (status === 409) {
    // [ADR-0040 결정 10] 게시글 수정은 읽은 버전을 싣는다 — 그 사이 다른 사람이 고쳤으면 덮어쓰지 않는다.
    //   서버 안내('다시 시도')는 같은 버전으로 다시 보내면 또 거부되므로 다음 행동을 이 화면의 말로 바꾼다.
    return { success: false, message: '다른 사용자가 먼저 이 글을 고쳐 저장해서, 이 변경은 저장하지 않았습니다. 글을 다시 열어 최신 내용을 확인한 뒤 고쳐 주세요.' };
  }
  if (status === 413) {
    return { success: false, message: '첨부 파일이 허용 크기를 넘습니다. 파일 크기를 줄여 다시 시도해 주세요.' };
  }
  if (status === 415) {
    return { success: false, message: '보낼 수 없는 형식의 요청입니다. 첨부 파일 형식을 확인해 주세요.' };
  }
  if (status !== undefined && status >= 400 && status < 500 && serverMessage) {
    return { success: false, message: serverMessage };
  }
  return { success: false, message: BOARD_SAVE_ERROR };
}

export function extractBoardTargetId(response: unknown, fallbackId: string): string {
  if (typeof response === 'string' && response.trim() !== '') {
    return response;
  }
  if (typeof response === 'number') {
    return String(response);
  }
  if (response && typeof response === 'object') {
    const obj = response as Record<string, unknown>;
    if (obj.pstSn != null) return String(obj.pstSn);
    if (obj.id != null) return String(obj.id);
  }
  return fallbackId;
}

export function parseBoardSubmissionFormData(formData: FormData): ParsedBoardSubmission {
  const pstSn = (formData.get('pstSn') as string | null) ?? '';
  const pstTtl = formData.get('pstTtl') as string;
  const pstCn = formData.get('pstCn') as string;
  const bbsId = formData.get('bbsId') as string;
  const isEdit = !!pstSn && pstSn !== '';

  if (!pstTtl || pstTtl.trim() === '') return { ok: false, error: { success: false, message: '제목을 입력해 주세요.', field: 'pstTtl' } };
  if (!pstCn || pstCn.trim() === '') return { ok: false, error: { success: false, message: '내용을 입력해 주세요.', field: 'pstCn' } };

  const evntDt = formData.get('evntDt') as string;
  const qnaSttsCdRaw = formData.get('qnaSttsCd');
  const qnaSttsCd = qnaSttsCdRaw === 'OPEN' || qnaSttsCdRaw === 'SOLVED' ? qnaSttsCdRaw : undefined;
  const qnaCatCd = formData.get('qnaCatCd') as string;
  const scrtYn = (formData.get('scrtYn') as string) || 'N';
  const useYn = (formData.get('useYn') as string) || 'Y';
  const pstBgngYmd = formData.get('pstBgngYmd') as string;
  const pstEndYmd = formData.get('pstEndYmd') as string;
  // 기존 첨부 번호(atchFileSn)를 유지한다 — 누락하면 수정 중 파일 추가 시 기존 첨부가 글에서 분리된다.
  const atchFileSnRaw = formData.get('atchFileSn');
  const atchFileSn = typeof atchFileSnRaw === 'string' && /^\d+$/.test(atchFileSnRaw)
    ? Number(atchFileSnRaw)
    : undefined;
  // [ADR-0040 결정 10] 수정 화면이 읽은 게시글 버전. 새 글에는 싣지 않는다.
  const versionRaw = formData.get('version');
  const version = isEdit && typeof versionRaw === 'string' && /^\d+$/.test(versionRaw) ? Number(versionRaw) : undefined;

  const articleData: BoardArticlePayload = {
    bbsId,
    pstTtl,
    pstCn,
    pstBgngYmd: pstBgngYmd || undefined,
    pstEndYmd: pstEndYmd || undefined,
    evntDt: evntDt || undefined,
    atchFileSn,
    // Q&A 분류는 등록할 때만 채운다 — 수정 시 상태를 생략해야 기존 해결 상태가 보존된다.
    // [ADR-0043] 등록 시 상태는 서버가 비어 있을 때 OPEN 으로 둔다(구 QA01 은 V2_116 이 OPEN 으로 통일, TMPLT_QNA 외 유형에 보내면 400).
    qnaSttsCd,
    qnaCatCd: qnaCatCd || (!isEdit && bbsId === QNA_BOARD_ID ? 'CAT01' : undefined),
    // 게시글 비밀번호(pswd)는 폐기 필드라 보내지 않는다(서버도 받아도 무시하며 저장하지 않는다).
    scrtYn: scrtYn === 'Y' ? 'Y' : 'N',
    useYn: useYn === 'N' ? 'N' : 'Y',
    ...(version !== undefined ? { version } : {}),
  };

  const files = formData.getAll('files') as File[];
  const uploadFiles = files.filter((file) => file && file.size > 0);

  return {
    ok: true,
    bbsId,
    pstSn,
    isEdit,
    articleData,
    uploadFiles,
  };
}
