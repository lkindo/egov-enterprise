/**
 * 서버(FileService)가 받는 첨부 제한과 게시판 첨부 설정.
 *
 * 업로더가 서버와 다른 제한을 보이면 사용자는 고른 파일이 저장할 때 거부되는 것을 뒤늦게 안다. 확장자·파일당 크기 기본값은
 * 서버 상수와 cross-stack 계약(`server-upload-limits-contract`)이 대조하고, 파일당 크기는 서버와 같은 배포 설정을 따른다.
 */
export const SERVER_UPLOAD_EXTENSIONS = [
  'jpg', 'jpeg', 'png', 'gif', 'bmp',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'hwp', 'txt',
  'zip', '7z', 'rar',
] as const;

/** `<input accept>` 형식. */
export const SERVER_UPLOAD_ACCEPT = SERVER_UPLOAD_EXTENSIONS.map((extension) => `.${extension}`).join(',');

/** 게시판 전용 업로드 프로필. 일반 첨부 형식에 MP4·WebM만 추가한다. */
export const BOARD_UPLOAD_EXTENSIONS = [...SERVER_UPLOAD_EXTENSIONS, 'mp4', 'webm'] as const;
export const BOARD_UPLOAD_ACCEPT = BOARD_UPLOAD_EXTENSIONS.map((extension) => `.${extension}`).join(',');

/** 서버 파일당 상한의 기본값(MB) — FileService.MAX_FILE_SIZE_BYTES. 배포가 `FILE_UPLOAD_MAX_SIZE` 를 주지 않았을 때의 값이다. */
export const DEFAULT_SERVER_MAX_FILE_SIZE_MB = 10;

const BYTES_PER_MB = 1024 * 1024;
const DATA_SIZE_UNIT_BYTES = new Map([['', 1], ['B', 1], ['KB', 1024], ['MB', 1024 ** 2], ['GB', 1024 ** 3], ['TB', 1024 ** 4]]);

/**
 * 배포 설정 `FILE_UPLOAD_MAX_SIZE` 를 서버(FileService)와 같은 뜻으로 읽은 파일당 상한(바이트).
 *
 * 표기는 서버가 읽는 Spring DataSize 다 — 정수 뒤에 B·KB·MB·GB·TB(대문자), 단위가 없으면 바이트. 비어 있거나 0 이하이면 서버가
 * 기본값으로 막으므로 여기서도 기본값이다. 서버가 읽지 못하는 표기는 API 가 뜨지 못해 화면이 따를 값이 없다 — 기본값으로 둔다.
 */
export function resolveServerMaxFileBytes(configured: string | null | undefined): number {
  const match = /^([+-]?\d+)([a-zA-Z]{0,2})$/.exec((configured ?? '').replace(/\s+/g, ''));
  const unitBytes = match ? DATA_SIZE_UNIT_BYTES.get(match[2] ?? '') : undefined;
  const bytes = match && unitBytes ? Number(match[1]) * unitBytes : 0;
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : DEFAULT_SERVER_MAX_FILE_SIZE_MB * BYTES_PER_MB;
}

const SERVER_MAX_FILE_BYTES_ATTRIBUTE = 'data-upload-max-file-bytes';

/**
 * 루트 레이아웃이 `<html>` 에 펼치는 속성. 배포 설정은 브라우저 번들에 들어가지 않으므로, 서버가 읽은 상한을 문서에 실어 브라우저의
 * 이 모듈이 같은 값을 읽게 한다.
 */
export function serverUploadLimitAttributes(configured: string | null | undefined): Record<string, string> {
  return { [SERVER_MAX_FILE_BYTES_ATTRIBUTE]: String(resolveServerMaxFileBytes(configured)) };
}

function deployedServerMaxFileBytes(): number {
  if (typeof window === 'undefined') return resolveServerMaxFileBytes(process.env.FILE_UPLOAD_MAX_SIZE);
  // 속성이 없는 문서(시험)에서는 기본값이다.
  return resolveServerMaxFileBytes(document.documentElement.getAttribute(SERVER_MAX_FILE_BYTES_ATTRIBUTE));
}

/** 이 배포에서 서버가 받는 파일당 상한(MB). 서버 렌더와 브라우저가 같은 값을 쓴다. */
export const SERVER_MAX_FILE_SIZE_MB = deployedServerMaxFileBytes() / BYTES_PER_MB;

/** 서버의 요청당 파일 수 상한 — FileService.MAX_FILES_PER_REQUEST. */
export const SERVER_MAX_FILES_PER_REQUEST = 20;

export interface BoardAttachmentSettings {
  fileAtchPsbltyYn?: string | null;
  atchPsbltyFileQty?: number | null;
  atchPsbltyFileSz?: number | null;
}

export interface BoardUploadLimits {
  /** 이 게시판이 새 첨부를 받는가. */
  allowed: boolean;
  /** 게시판 파일 수 상한(이미 붙은 파일 포함). 없으면 null. */
  boardMaxFiles: number | null;
  /** 지금 더 붙일 수 있는 파일 수. */
  remaining: number;
  /** 파일당 상한(MB). 게시판 상한과 서버 상한 중 작은 값. */
  maxSizeMB: number;
}

/**
 * 게시판 설정과 이미 붙은 파일 수로 업로더 제한을 정한다. 서버(BoardPolicySupport.assertNewFilesAllowed)와 같은 규칙이다 —
 * 파일 수·크기가 0 이하이거나 비어 있으면 게시판 상한이 없고 서버 상한만 적용된다. 설정을 아직 모르면(조회 전·실패·
 * 값 누락) 서버 상한으로 보이고 판정은 서버가 한다.
 */
export function boardUploadLimits(settings: BoardAttachmentSettings | null | undefined, existingCount: number): BoardUploadLimits {
  // 명시적 N 만 첨부 불가로 본다 — 값을 모르면 받게 두고 판정은 서버가 한다(게시글 화면의 댓글·만족도와 같은 규칙).
  const allowed = settings?.fileAtchPsbltyYn !== 'N';
  const qty = settings?.atchPsbltyFileQty;
  const boardMaxFiles = typeof qty === 'number' && qty > 0 ? qty : null;
  const remaining = Math.max(0, Math.min(
    SERVER_MAX_FILES_PER_REQUEST,
    boardMaxFiles === null ? SERVER_MAX_FILES_PER_REQUEST : boardMaxFiles - existingCount,
  ));
  const bytes = settings?.atchPsbltyFileSz;
  const boardMaxMB = typeof bytes === 'number' && bytes > 0 ? bytes / (1024 * 1024) : null;
  const maxSizeMB = boardMaxMB === null ? SERVER_MAX_FILE_SIZE_MB : Math.min(boardMaxMB, SERVER_MAX_FILE_SIZE_MB);
  return { allowed, boardMaxFiles, remaining, maxSizeMB };
}

/**
 * 사람이 읽는 크기 표기. 소수 한 자리 MB 로 정확히 적을 수 있으면 MB, 아니면 KB 로 버림한다 — 올려 적으면 안내한 크기의 파일이
 * 거부된다(256KB 를 0.3MB 로 적는 경우).
 */
export function formatMegabytes(mb: number): string {
  return Number.isInteger(mb * 10) ? `${mb}MB` : `${Math.floor(mb * 1024)}KB`;
}
