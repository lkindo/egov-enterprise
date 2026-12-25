'use client';

import { useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import { z } from 'zod';
import { FormControl, useFormField } from '@/components/ui/form';
import { Skeleton } from '@/components/ui/skeleton';
import { registerRichTextTableExtension } from '@/components/ui/tiptap-table-cache';
import type { RichTextMediaOptions } from '@/components/ui/RichTextMedia';
import { createBoardMediaFile, getBoardMediaKind, getBoardMediaReferences } from '@/lib/attachments/board-media';
import { formatMegabytes } from '@/lib/attachments/server-upload-limits';
import { fromDateInputValue } from '@/lib/format-date';
import { htmlToSemanticPlainText } from '@/lib/html-to-text';
import type { BoardMeta } from '@/services/business/user/board/BoardUserService';
import { fileService } from '@/services/foundation/file/FileService';
import type { BoardPostingStatus } from '@/types/business/board';
import { BoardSaveRequestSchema } from '@/types/generated-zod';

const RichTextEditor = dynamic(() => {
  void import('@/components/ui/tiptap-table-extensions').then((tableMod) => {
    registerRichTextTableExtension(tableMod.createRichTextTableExtension());
  }).catch(() => undefined);
  return import('@/components/ui/RichTextEditor');
}, {
  ssr: false,
  loading: () => <Skeleton className="h-[400px] w-full" />,
});

/** 본문 상한(서식 HTML 포함, UTF-16 단위). 생성 스키마에서 읽어 문구에 쓴다. */
export const CONTENT_MAX = BoardSaveRequestSchema.shape.pstCn.maxLength ?? 4000;
export const CONTENT_MAX_TEXT = CONTENT_MAX.toLocaleString('ko-KR');
/** 한 번 저장할 때 새로 올리는 파일 전체 크기 상한(MB) — 서버 multipart max-request-size 와 같다. */
export const SAVE_TOTAL_MAX_MB = 50;

export const boardSchema = BoardSaveRequestSchema.extend({
  pstSn: z.coerce.number().int().positive().optional(),
  pstCn: z.string()
    .min(1, '내용을 입력해 주세요.')
    .max(CONTENT_MAX, `본문은 서식을 포함해 ${CONTENT_MAX_TEXT}자까지 저장할 수 있습니다. 내용이나 서식(표·굵게 등)을 줄여 주세요.`)
    .refine((value) => htmlToSemanticPlainText(value).length > 0 || getBoardMediaReferences(value).length > 0, '내용을 입력해 주세요.'),
}).superRefine((value, context) => {
  const start = value.pstBgngYmd ?? '';
  const end = value.pstEndYmd ?? '';
  if (/^\d{8}$/.test(start) && /^\d{8}$/.test(end) && start > end) {
    context.addIssue({ code: 'custom', path: ['pstEndYmd'], message: '종료일은 시작일과 같거나 뒤여야 합니다.' });
  }
});

export type BoardFormValues = z.infer<typeof boardSchema>;

export type BoardInitialData = Omit<Partial<BoardFormValues>, 'version' | 'qnaSttsCd'> & {
  qnaSttsCd?: string | null;
  userId?: string;
  userNm?: string;
  pswd?: string;
  version?: number | null;
  postingStatus?: BoardPostingStatus | null;
};

/** 수정 화면을 무엇으로 열지. 정해 두면 초안 복구를 다시 묻지 않는다. */
export type BoardOpening =
  | { readonly kind: 'draft' }
  /** 수정 이력의 제목과 본문. notice 는 무엇을 불러왔는지 알리는 문장이다. */
  | { readonly kind: 'revision'; readonly title: string; readonly content: string; readonly notice: string };

export interface BoardRegistClientProps {
  initialData?: BoardInitialData | null;
  bbsId: string;
  pstSn?: number;
  opening?: BoardOpening;
}

/** 초안이 저장된 글과 다른가. 공개였던 글을 비밀글로 쓰던 초안도 다르다. */
export function draftDiffersFromSaved(
  draft: { title: string; content: string; secret?: boolean } | null,
  saved: BoardInitialData | null | undefined,
  secretRequired: boolean,
): boolean {
  if (!draft) return false;
  return draft.title !== (saved?.pstTtl ?? '') || draft.content !== (saved?.pstCn ?? '')
    || (draft.secret === true && !secretRequired && saved?.scrtYn !== 'Y');
}

export type AttachmentItem = Awaited<ReturnType<typeof fileService.getFileList>>[number];

/** 서버 날짜 문자열을 `<input type="date">` 포맷(yyyy-MM-dd)으로 정규화한다. */
export function toDateInputValue(value?: string | null): string {
  if (!value) return '';
  if (/^\d{8}$/.test(value)) return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return '';
}

/** 게시 기간 저장 포맷(yyyyMMdd). */
export function toPostingYmd(value?: string | null): string {
  return fromDateInputValue(toDateInputValue(value));
}

export const PERIOD_FIELDS = [
  { name: 'pstBgngYmd', label: '게시 시작일' },
  { name: 'pstEndYmd', label: '게시 종료일' },
] as const;
export const PERIOD_FIELD_NAMES: readonly string[] = PERIOD_FIELDS.map((field) => field.name);
export const CALENDAR_TEMPLATE_ID = 'TMPLT_CALENDAR';

export type AudienceMeta = Pick<BoardMeta, 'prvtPstPlcyCd'> & { community?: { cmntyNm?: string | null } | null };

export function articleAudience(meta: AudienceMeta | null | undefined, secret: boolean): string | null {
  if (!meta) return null;
  if (secret) return '작성자와 게시판 관리자만';
  if (!('community' in meta)) return '이 게시판을 열 수 있는 모든 사용자가';
  if (meta.community) {
    const name = meta.community.cmntyNm?.trim();
    return `${name ? `${name} ` : ''}커뮤니티 회원과 게시판 관리자가`;
  }
  return '로그인한 모든 사용자가';
}

export function postingPeriodSummary(start?: string, end?: string): string {
  const from = toDateInputValue(start);
  const to = toDateInputValue(end);
  if (from && to) return `${from}부터 ${to}까지`;
  if (from) return `${from}부터`;
  if (to) return `${to}까지`;
  return '정하지 않음';
}

export function validateBoardMediaSelection({
  files,
  maxSizeMB,
  remaining,
  newFiles,
  selectedMediaFiles,
}: {
  files: File[];
  maxSizeMB: number;
  remaining: number;
  newFiles: File[];
  selectedMediaFiles: File[];
}): { error?: string; additions: ReturnType<typeof createBoardMediaFile>[] } {
  if (files.some((file) => !getBoardMediaKind(file.name) || file.size === 0 || file.size > maxSizeMB * 1024 * 1024)) {
    return {
      error: `이미지(JPG, PNG, GIF, BMP) 또는 영상(MP4, WebM)을 선택해 주세요. 파일 하나당 ${formatMegabytes(maxSizeMB)}까지 첨부할 수 있습니다.`,
      additions: [],
    };
  }
  const allFiles = [...newFiles, ...selectedMediaFiles, ...files];
  if (allFiles.length > remaining || allFiles.reduce((sum, file) => sum + file.size, 0) > SAVE_TOTAL_MAX_MB * 1024 * 1024) {
    return {
      error: `일반 첨부와 본문 미디어를 합친 파일 수 또는 전체 크기(${SAVE_TOTAL_MAX_MB}MB)가 허용 범위를 넘습니다.`,
      additions: [],
    };
  }
  return { additions: files.map(createBoardMediaFile) };
}

export function RichTextFieldControl({
  value,
  onChange,
  media,
  readOnly,
}: {
  value: string;
  onChange: (value: string) => void;
  media: RichTextMediaOptions;
  readOnly: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { error, formMessageId, name } = useFormField();

  useEffect(() => {
    const syncAccessibility = () => {
      const editor = containerRef.current?.querySelector<HTMLElement>('.ProseMirror');
      if (!editor) return;
      editor.dataset.errorFocus = name;
      editor.dataset.formFieldName = name;
      editor.setAttribute('aria-required', 'true');
      if (error) {
        editor.setAttribute('aria-invalid', 'true');
        editor.setAttribute('aria-errormessage', formMessageId);
      } else {
        editor.setAttribute('aria-invalid', 'false');
        editor.removeAttribute('aria-errormessage');
      }
    };

    syncAccessibility();
    const observer = new MutationObserver(syncAccessibility);
    if (containerRef.current) {
      observer.observe(containerRef.current, { childList: true, subtree: true });
    }
    return () => observer.disconnect();
  }, [error, formMessageId, name]);

  return (
    <div ref={containerRef} data-testid="rich-text-editor">
      <FormControl>
        <RichTextEditor
          enableTables
          media={media}
          readOnly={readOnly}
          value={value}
          onChange={onChange}
          placeholder="내용을 입력하세요..."
          aria-label="게시글 본문 내용 (필수)"
        />
      </FormControl>
    </div>
  );
}
