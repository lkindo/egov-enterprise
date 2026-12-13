'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useAppForm } from '@/hooks/useAppForm';
import * as z from 'zod';
import { Form, FormControl, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { WorkReportDtoRequestSchema } from '@/types/generated-zod';
import { cn } from '@/lib/utils';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { fileService } from '@/services/foundation/file/FileService';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';

function reportFilesKey(files: File[]): string {
    return files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|');
}

/**
 * 업무 보고 등록 폼.
 * FE 헌법 제13조 2항에 따라 인라인 z.object 를 쓰지 않고 백엔드 SSOT(generated-zod)를 확장한다.
 * rptYmd 는 물리 컬럼이 varchar(8) 이라 'yyyyMMdd' 로 고정한다.
 * userId 는 보내지 않는다 — 작성자는 서버가 인증 주체로 채운다.
 */
export const reportFormSchema = WorkReportDtoRequestSchema.extend({
    rptTtl: z.string().trim()
        .min(1, '보고 제목을 입력하세요.')
        .max(100, '보고 제목은 최대 100자까지 입력할 수 있습니다.')
        .pipe(WorkReportDtoRequestSchema.shape.rptTtl),
    rptYmd: z.string().length(8, '보고 일자를 선택하세요.')
        .pipe(WorkReportDtoRequestSchema.shape.rptYmd.unwrap()),
    atchFileSn: z.number().nullable().optional().transform(v => v === null ? undefined : v),
});

export type ReportFormValues = z.infer<typeof reportFormSchema>;

type NullableReportFormValues = {
    [Field in keyof ReportFormValues]?: ReportFormValues[Field] | null;
};

const ymdToInput = (ymd?: string) =>
    ymd && ymd.length >= 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
const inputToYmd = (value: string) => value.replace(/-/g, '');

interface ReportCreateFormProps {
    defaultYmd: string;
    /** 수정 모드일 때 기존 값. */
    initialData?: NullableReportFormValues;
    mode?: 'create' | 'edit';
    onSubmit: (data: ReportFormValues) => Promise<void>;
    onCancel: () => void;
    /** 합성 화면이 소유하는 저장/삭제 상호 배제 상태. */
    isPending?: boolean;
    /** 합성 화면이 닫기 가드를 걸 수 있도록 편집 상태를 올려 준다(DeptJobForm 과 같은 계약). */
    onEditStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
}

export function ReportCreateForm({ defaultYmd, initialData, mode = 'create', onSubmit, onCancel, isPending = false, onEditStateChange }: ReportCreateFormProps) {
    const isEdit = mode === 'edit';
    const submitPendingRef = useRef(false);
    const [isSubmitPending, setSubmitPending] = useState(false);
    const form = useAppForm(reportFormSchema, {
        defaultValues: {
            rptTtl: initialData?.rptTtl ?? '',
            rptCn: initialData?.rptCn ?? '',
            rptYmd: initialData?.rptYmd ?? defaultYmd,
            // 수정 시 폼에 없는 필드를 빠뜨리면 서버 update 가 null 로 덮어쓴다.
            rptSeCd: initialData?.rptSeCd ?? undefined,
            atchFileSn: initialData?.atchFileSn ?? undefined,
        },
    });

    const { isSubmitting } = form.formState;
    const isSavePending = isSubmitting || isSubmitPending || isPending;
    const user = useOptionalAuth()?.user;
    const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
    const toastApi = useToast();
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

    const handleSubmit = async (values: ReportFormValues) => {
        if (submitPendingRef.current) return;
        submitPendingRef.current = true;
        setSubmitPending(true);
        try {
            let nextAtchFileSn = clearedExisting ? undefined : values.atchFileSn;
            if (canUploadAttachments && pendingFiles.length > 0) {
                const key = reportFilesKey(pendingFiles);
                if (uploadedSnRef.current?.forSn === existingAtchFileSn && uploadedSnRef.current?.key === key) {
                    nextAtchFileSn = uploadedSnRef.current.atchFileSn;
                } else {
                    try {
                        const uploaded = await fileService.uploadFiles(pendingFiles);
                        uploadedSnRef.current = { forSn: existingAtchFileSn, key, atchFileSn: uploaded };
                        nextAtchFileSn = uploaded;
                    } catch (uploadError) {
                        const msg = extractErrorMessage(uploadError, '첨부파일을 올리지 못했습니다.');
                        if (typeof toastApi.error === 'function') {
                            toastApi.error(msg);
                        } else {
                            toastApi.toast(msg, 'error');
                        }
                        return;
                    }
                }
            }
            const payload = nextAtchFileSn === values.atchFileSn
                ? values
                : { ...values, atchFileSn: nextAtchFileSn };
            await onSubmit(payload);
        } catch (error) {
            if (!form.applyServerErrors(error)) throw error;
        } finally {
            submitPendingRef.current = false;
            setSubmitPending(false);
        }
    };

    const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
        void form.handleSubmit(handleSubmit)(event);
    };

    return (
        <Form {...form}>
            <form noValidate onSubmit={handleFormSubmit} className="space-y-6 pt-2 text-left">
                <FormErrorSummary
                    labels={{ rptTtl: '보고 제목', rptYmd: '보고 일자', rptCn: '보고 내용' }}
                    onNavigate={form.focusError}
                />
                <FormField
                    control={form.control}
                    name="rptTtl"
                    required
                    render={({ field, fieldState }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">
                                보고 제목
                            </FormLabel>
                            <FormControl>
                                <Input
                                    {...field}
                                    value={field.value ?? ''}
                                    maxLength={100}
                                    className={cn('rounded-lg text-sm font-bold tracking-tight', fieldState.error && 'border-destructive-emphasis')}
                                    placeholder="예: 7월 3주차 업무 보고"
                                />
                            </FormControl>
                            <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="rptYmd"
                    required
                    render={({ field, fieldState }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">보고 일자</FormLabel>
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
                    name="rptCn"
                    render={({ field, fieldState }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">보고 내용</FormLabel>
                            <FormControl>
                                <Textarea
                                    {...field}
                                    value={field.value ?? ''}
                                    maxLength={4000}
                                    className={cn('rounded-lg min-h-[120px]', fieldState.error && 'border-destructive-emphasis')}
                                    placeholder="주요 업무 내용과 진행 상황"
                                />
                            </FormControl>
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
                        {isSavePending ? '저장 중…' : isEdit ? '수정 저장' : '보고 등록'}
                    </Button>
                </div>
            </form>
        </Form>
    );
}
