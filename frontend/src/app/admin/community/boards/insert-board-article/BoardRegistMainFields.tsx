'use client';

import type { Control } from 'react-hook-form';
import { FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import type { BoardMediaReference } from '@/lib/attachments/board-media';
import {
  CONTENT_MAX_TEXT,
  RichTextFieldControl,
  type AttachmentItem,
  type BoardFormValues,
} from './board-regist-form';

export function BoardRegistMainFields({
  control,
  readOnly,
  existingAtchFileSn,
  attachments,
  pendingMediaFiles,
  onAddFiles,
  mediaDisabled,
  contentTooLong,
  contentLength,
}: {
  control: Control<BoardFormValues>;
  readOnly: boolean;
  existingAtchFileSn: number | undefined;
  attachments: AttachmentItem[];
  pendingMediaFiles: File[];
  onAddFiles: (files: File[]) => BoardMediaReference[];
  mediaDisabled: boolean;
  contentTooLong: boolean;
  contentLength: number;
}) {
  return (
    <>
      <div className="rounded-md border border-border bg-card p-4">
        <div className="space-y-2">
          <FormField
            control={control}
            name="pstTtl"
            required
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">제목</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    data-testid="article-title-input"
                    className="h-[var(--control-h)] text-[length:var(--font-size-body)] text-foreground placeholder:text-muted-foreground"
                    placeholder="제목을 입력하세요."
                    autoFocus
                    aria-label="게시글 제목"
                    maxLength={256}
                  />
                </FormControl>
                <FormMessage className="pt-1 text-xs text-destructive-emphasis" />
              </FormItem>
            )}
          />
        </div>
      </div>

      <div className="space-y-2">
        <FormField
          control={control}
          name="pstCn"
          required
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">본문 내용</FormLabel>
              <RichTextFieldControl
                value={field.value}
                onChange={field.onChange}
                readOnly={readOnly}
                media={{
                  atchFileSn: existingAtchFileSn,
                  attachments,
                  pendingFiles: pendingMediaFiles,
                  onAddFiles,
                  disabled: mediaDisabled,
                }}
              />
              <FormDescription
                className={contentTooLong ? 'text-xs font-medium text-destructive-emphasis' : 'text-xs'}
                data-testid="article-content-length"
              >
                본문은 서식 포함 {CONTENT_MAX_TEXT}자까지 저장할 수 있습니다(현재 {contentLength.toLocaleString('ko-KR')}자).
              </FormDescription>
              <FormMessage className="pt-1 text-xs text-destructive-emphasis" />
            </FormItem>
          )}
        />
      </div>
    </>
  );
}

export function BoardRegistEventField({
  control,
  isEdit,
}: {
  control: Control<BoardFormValues>;
  isEdit: boolean;
}) {
  return (
    <FormField
      control={control}
      name="evntDt"
      render={({ field }) => (
        <FormItem className="space-y-2">
          <FormLabel className="text-[length:var(--font-size-body)] font-medium text-foreground">행사 일자</FormLabel>
          <FormControl>
            <Input type="date" {...field} value={field.value ?? ''} className="h-[var(--control-h)] max-w-xs rounded-md border-input" />
          </FormControl>
          <FormDescription className="text-xs">
            달력에 이 날짜로 표시합니다.{isEdit ? ' 비워 두면 기존 값은 그대로 둡니다.' : ' 비워 두면 등록일로 표시합니다.'}
          </FormDescription>
          <FormMessage className="text-xs text-destructive-emphasis" />
        </FormItem>
      )}
    />
  );
}
