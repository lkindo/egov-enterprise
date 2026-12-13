'use client';

import { useEffect, useRef, useState } from 'react';
import { useAppForm } from '@/hooks/useAppForm';
import * as z from 'zod';
import {
  Form,
  FormControl,
  FormErrorSummary,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { ScheduleDtoSchema } from '@/types/generated-zod';
import { cn } from '@/lib/utils';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { fileService } from '@/services/foundation/file/FileService';

function scheduleFilesKey(files: File[]): string {
  return files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|');
}

const scheduleValidationLabels: Record<string, string> = {
  schdlNm: '일정명',
  schdlBgngYmd: '시작일',
  schdlEndYmd: '종료일',
  schdlPlcNm: '장소',
  schdlCn: '내용',
  schdlSeCd: '공유 범위',
};

function isValidYmd(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const parsed = new Date(year, month - 1, day);
  return parsed.getFullYear() === year
    && parsed.getMonth() === month - 1
    && parsed.getDate() === day;
}

/**
 * 일정 등록 폼 스키마.
 * FE 헌법 제13조 2항에 따라 인라인 z.object 를 쓰지 않고 백엔드 SSOT(generated-zod)를 확장한다.
 * 날짜는 물리 컬럼이 varchar(8) 이므로 'yyyyMMdd' 8자로 고정한다(시각 정보는 스키마에 없다).
 */
export const scheduleFormSchema = ScheduleDtoSchema.extend({
  schdlNm: z.string()
    .trim()
    .min(1, '일정명을 입력하세요.')
    .max(300, '일정명은 최대 300자까지 입력할 수 있습니다.')
    .pipe(ScheduleDtoSchema.shape.schdlNm),
  schdlCn: z.string()
    .trim()
    .max(4000, '내용은 최대 4000자까지 입력할 수 있습니다.')
    .pipe(ScheduleDtoSchema.shape.schdlCn.unwrap())
    .optional(),
  schdlBgngYmd: z.string()
    .trim()
    .min(1, '시작일을 선택하세요.')
    .length(8, '시작일 형식을 확인해 주세요.')
    .regex(/^\d{8}$/, '시작일 형식을 확인해 주세요.')
    .refine(isValidYmd, '시작일을 확인해 주세요.')
    .pipe(ScheduleDtoSchema.shape.schdlBgngYmd.unwrap()),
  schdlEndYmd: z.string()
    .trim()
    .min(1, '종료일을 선택하세요.')
    .length(8, '종료일 형식을 확인해 주세요.')
    .regex(/^\d{8}$/, '종료일 형식을 확인해 주세요.')
    .refine(isValidYmd, '종료일을 확인해 주세요.')
    .pipe(ScheduleDtoSchema.shape.schdlEndYmd.unwrap()),
  schdlPlcNm: z.string()
    .trim()
    .max(100, '장소는 최대 100자까지 입력할 수 있습니다.')
    .pipe(ScheduleDtoSchema.shape.schdlPlcNm.unwrap())
    .optional(),
  schdlSeCd: z.string()
    .trim()
    .refine((value: string): boolean => value === '1' || value === '2' || value === '3', '공유 범위를 확인해 주세요.')
    .pipe(ScheduleDtoSchema.shape.schdlSeCd.unwrap()),
}).refine((v) => !v.schdlEndYmd || !v.schdlBgngYmd || v.schdlEndYmd >= v.schdlBgngYmd, {
  message: '종료일은 시작일보다 빠를 수 없습니다.',
  path: ['schdlEndYmd'],
});

export type ScheduleFormValues = z.infer<typeof scheduleFormSchema>;

/** 저장 포맷 'yyyyMMdd' → <input type="date"> 의 'yyyy-MM-dd' */
const ymdToInput = (ymd?: string) =>
  ymd && ymd.length >= 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
/** <input type="date"> 의 'yyyy-MM-dd' → 저장 포맷 'yyyyMMdd' */
const inputToYmd = (value: string) => value.replace(/-/g, '');

interface ScheduleCreateFormProps {
  /** 캘린더에서 선택한 날짜(yyyyMMdd). 없으면 오늘. 등록 모드에서만 쓰인다. */
  defaultYmd: string;
  /** 수정 모드일 때 기존 값. */
  initialData?: Partial<ScheduleFormValues>;
  mode?: 'create' | 'edit';
  onSubmit: (data: ScheduleFormValues) => Promise<void>;
  onCancel: () => void;
  /** 합성 화면이 소유하는 저장/삭제 상호 배제 상태. */
  isPending?: boolean;
  /** 합성 화면이 닫기 가드를 걸 수 있도록 편집 상태를 올려 준다(DeptJobForm 과 같은 계약). */
  onEditStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
}

export function ScheduleCreateForm({ defaultYmd, initialData, mode = 'create', onSubmit, onCancel, isPending = false, onEditStateChange }: ScheduleCreateFormProps) {
  const isEdit = mode === 'edit';
  const { toast } = useToast();
  const submitPendingRef = useRef(false);
  const [isSubmitPending, setSubmitPending] = useState(false);
  const initialEndYmd = isEdit
    ? initialData?.schdlEndYmd || initialData?.schdlBgngYmd
    : initialData?.schdlEndYmd;
  const form = useAppForm(scheduleFormSchema, {
    defaultValues: {
      schdlNm: initialData?.schdlNm ?? '',
      schdlCn: initialData?.schdlCn ?? '',
      schdlBgngYmd: initialData?.schdlBgngYmd ?? defaultYmd,
      schdlEndYmd: initialEndYmd ?? defaultYmd,
      schdlPlcNm: initialData?.schdlPlcNm ?? '',
      // 기본은 개인 일정('2'). 체크 시 부서 공유('1')로 등록되어 같은 부서원에게도 보인다.
      schdlSeCd: initialData?.schdlSeCd ?? '2',
      // ⚠ [전체 치환] PUT /schedules/{schdlSn} 는 부분 수정이 아니다 — Schedule.updateAll 이
      //   10개 필드를 통째로 덮어쓰므로, 이 폼이 묻지 않는 필드를 빠뜨리면 null 로 지워진다.
      //   담당자(schdlPicId)는 서버가 기존 값으로 고정한다. 아래 3개와 첨부(atchFileSn)는
      //   전달하지 않으면 사라진다. 특히 schdlImprtCd(일정 중요도)는
      //   2026-10-20 전까지 /smart-toolkit/schedule/dept 가 'A' 로 저장했고 기존 행에 그 값이 남아 있어, 같은 일정을 이
      //   모달에서 수정하면 교차 화면 데이터 유실이 된다(ReportCreateForm 의 rptSeCd 왕복과 같은 계약).
      schdlKndCd: initialData?.schdlKndCd ?? undefined,
      schdlImprtCd: initialData?.schdlImprtCd ?? undefined,
      reptSeCd: initialData?.reptSeCd ?? undefined,
      atchFileSn: initialData?.atchFileSn ?? undefined,
    },
  });

  const { isSubmitting } = form.formState;
  const isSavePending = isSubmitting || isSubmitPending || isPending;
  const isDeptShared = form.watch('schdlSeCd') === '1';
  // [V2_152] 전사 일정('3')은 일정 수정 대행 권한 보유자만 만들고 고친다(서버가 같은 판정으로 403). 표시 판정일 뿐이다.
  const user = useOptionalAuth()?.user;
  const isCompanyWide = form.watch('schdlSeCd') === '3';
  const canShareCompanyWide = canPermission(user, 'SCHEDULE_UPDATE_ALL');
  const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
  const existingAtchFileSn = initialData?.atchFileSn ?? undefined;
  const [attachmentSelection, setAttachmentSelection] = useState<{
    forSn: number | undefined;
    files: File[];
  }>({ forSn: existingAtchFileSn, files: [] });
  const pendingFiles = attachmentSelection.forSn === existingAtchFileSn ? attachmentSelection.files : [];
  const [clearedForSn, setClearedForSn] = useState<number | null>(null);
  const clearedExisting = typeof existingAtchFileSn === 'number' && clearedForSn === existingAtchFileSn;
  const uploadedSnRef = useRef<{ forSn: number | undefined; key: string; atchFileSn: number } | null>(null);
  // 새로 고른 파일은 기존 묶음에 더해지지 않고 그 묶음을 대신한다(일반 첨부 API 는 늘 새 묶음을 만든다).
  const replacesExistingAttachment = isEdit && typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && !clearedExisting;

  const isDirty = form.formState.isDirty || pendingFiles.length > 0 || clearedExisting;

  useEffect(() => {
    onEditStateChange?.({ dirty: isDirty, pending: isSavePending });
  }, [isDirty, isSavePending, onEditStateChange]);

  const handleSubmit = async (values: ScheduleFormValues) => {
    if (submitPendingRef.current) return;
    submitPendingRef.current = true;
    setSubmitPending(true);
    try {
      let nextAtchFileSn = clearedExisting ? undefined : values.atchFileSn;
      if (canUploadAttachments && pendingFiles.length > 0) {
        const key = scheduleFilesKey(pendingFiles);
        if (uploadedSnRef.current?.forSn === existingAtchFileSn && uploadedSnRef.current?.key === key) {
          nextAtchFileSn = uploadedSnRef.current.atchFileSn;
        } else {
          const uploaded = await fileService.uploadFiles(pendingFiles);
          uploadedSnRef.current = { forSn: existingAtchFileSn, key, atchFileSn: uploaded };
          nextAtchFileSn = uploaded;
        }
      }
      const payload = nextAtchFileSn === values.atchFileSn
        ? values
        : { ...values, atchFileSn: nextAtchFileSn };
      await onSubmit(payload);
    } catch (error: unknown) {
      if (!form.applyServerErrors(error)) {
        toast(extractErrorMessage(error, '일정 저장 중 오류가 발생했습니다.'), 'error');
      }
    } finally {
      submitPendingRef.current = false;
      setSubmitPending(false);
    }
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    void form.handleSubmit(handleSubmit)(event);
  };

  return (
    <Form {...form}>
      <form onSubmit={handleFormSubmit} noValidate className="space-y-6 pt-2 text-left">
        <FormErrorSummary labels={scheduleValidationLabels} onNavigate={form.focusError} />

        <FormField
          control={form.control}
          name="schdlNm"
          required
          render={({ field, fieldState }) => (
            <FormItem>
              <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">
                일정명
              </FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={field.value ?? ''}
                  className={cn('rounded-lg text-sm font-bold tracking-tight', fieldState.error && 'border-destructive-emphasis')}
                  placeholder="예: 주간 팀 회의"
                  maxLength={300}
                />
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-2 gap-4">
          <FormField
            control={form.control}
            name="schdlBgngYmd"
            required
            render={({ field, fieldState }) => (
              <FormItem>
                <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">시작일</FormLabel>
                <FormControl>
                  <Input
                    type="date"
                    className={cn('rounded-lg', fieldState.error && 'border-destructive-emphasis')}
                    value={ymdToInput(field.value)}
                    onChange={(e) => field.onChange(inputToYmd(e.target.value))}
                  />
                </FormControl>
                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="schdlEndYmd"
            required
            render={({ field, fieldState }) => (
              <FormItem>
                <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">종료일</FormLabel>
                <FormControl>
                  <Input
                    type="date"
                    className={cn('rounded-lg', fieldState.error && 'border-destructive-emphasis')}
                    value={ymdToInput(field.value)}
                    onChange={(e) => field.onChange(inputToYmd(e.target.value))}
                  />
                </FormControl>
                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="schdlPlcNm"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">장소</FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={field.value ?? ''}
                  className="rounded-lg"
                  placeholder="예: 대회의실"
                  maxLength={100}
                />
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="schdlCn"
          render={({ field }) => (
            <FormItem>
              <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">내용</FormLabel>
              <FormControl>
                <Textarea
                  {...field}
                  value={field.value ?? ''}
                  className="rounded-lg min-h-[90px]"
                  placeholder="일정 상세 내용"
                  maxLength={4000}
                />
              </FormControl>
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        {/* 개인/부서 구분. 부서로 등록하면 같은 부서원의 캘린더에도 표시된다. */}
        <FormField
          control={form.control}
          name="schdlSeCd"
          render={({ field }) => (
            <FormItem>
              <label className="flex items-center gap-3 cursor-pointer select-none rounded-lg border border-border bg-muted/40 px-4 py-3">
                <FormControl>
                  <input
                    type="checkbox"
                    aria-label="부서 일정으로 공유"
                    className="h-4 w-4 accent-primary"
                    checked={field.value === '1'}
                    onChange={(e) => field.onChange(e.target.checked ? '1' : '2')}
                  />
                </FormControl>
                <span className="text-xs font-bold tracking-tight text-foreground">
                  부서 일정으로 공유
                  <span className="ml-2 font-medium text-muted-foreground">
                    {isDeptShared ? '같은 부서원에게도 표시됩니다' : isCompanyWide ? '전사 일정으로 공유 중입니다' : '나만 볼 수 있습니다'}
                  </span>
                </span>
              </label>
              {(canShareCompanyWide || isCompanyWide) && (
                <label className="mt-2 flex items-center gap-3 cursor-pointer select-none rounded-lg border border-border bg-muted/40 px-4 py-3">
                  <input
                    type="checkbox"
                    aria-label="전사 일정으로 공유"
                    className="h-4 w-4 accent-primary"
                    checked={isCompanyWide}
                    disabled={!canShareCompanyWide}
                    onChange={(e) => field.onChange(e.target.checked ? '3' : '2')}
                  />
                  <span className="text-xs font-bold tracking-tight text-foreground">
                    전사 일정으로 공유
                    <span className="ml-2 font-medium text-muted-foreground">모든 사용자의 달력에 표시됩니다</span>
                  </span>
                </label>
              )}
              <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
            </FormItem>
          )}
        />

        {isEdit && typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && (
          <AttachmentFileList
            atchFileSn={existingAtchFileSn}
            clearable
            cleared={clearedExisting}
            onToggleClear={() =>
              setClearedForSn((prev) =>
                prev === existingAtchFileSn ? null : existingAtchFileSn,
              )
            }
            replacing={pendingFiles.length > 0}
            title="현재 첨부파일"
          />
        )}

        {canUploadAttachments && (
          <div className="space-y-1.5">
            <span className="text-xs font-bold text-muted-foreground">
              {replacesExistingAttachment ? '새 첨부파일로 교체' : '첨부파일'}
            </span>
            <StandardFileUploader
              key={existingAtchFileSn ?? 'none'}
              onFilesChange={(files) => {
                setAttachmentSelection({ forSn: existingAtchFileSn, files });
                uploadedSnRef.current = null;
              }}
              disabled={isSavePending}
            />
          </div>
        )}

        <div className="flex gap-3 pt-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={isSavePending} className="flex-1 rounded-lg font-bold">
            취소
          </Button>
          <Button type="submit" disabled={isSavePending} aria-busy={isSavePending || undefined} className="flex-[2] rounded-lg font-bold shadow-lg">
            {isSavePending ? '저장 중…' : isEdit ? '일정 수정' : '일정 등록'}
          </Button>
        </div>
      </form>
    </Form>
  );
}
