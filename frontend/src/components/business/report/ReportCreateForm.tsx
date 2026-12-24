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
import { UserPicker } from '@/app/components/ui/user-picker';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import { UserPlus, X } from 'lucide-react';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { fileService } from '@/services/foundation/file/FileService';
import { useAttachmentSelection } from '@/lib/attachments/use-attachment-selection';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';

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

const undatedReportSchema = reportFormSchema.extend({
    rptYmd: WorkReportDtoRequestSchema.shape.rptYmd.unwrap(),
});

export type ReportFormValues = z.infer<typeof reportFormSchema>;

/** 받는 사람의 상한. 서버(WorkReportNotices)와 같은 값이다. */
const RECEIVER_LIMIT = 20;

export interface ReportReceiver {
    esntlId?: string | null;
    userNm?: string | null;
}

type NullableReportFormValues = {
    [Field in keyof ReportFormValues]?: ReportFormValues[Field] | null;
};

const ymdToInput = (ymd?: string) =>
    ymd && ymd.length >= 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
const inputToYmd = (value: string) => value.replace(/-/g, '');

interface ReportCreateFormProps {
    defaultYmd: string;
    /** 수정 모드일 때 기존 값. */
    initialData?: NullableReportFormValues & { receivers?: ReportReceiver[] | null };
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
    const dateRequired = !isEdit || Boolean(initialData?.rptYmd);
    const form = useAppForm(dateRequired ? reportFormSchema : undatedReportSchema, {
        defaultValues: {
            rptTtl: initialData?.rptTtl ?? '',
            rptCn: initialData?.rptCn ?? '',
            rptYmd: initialData?.rptYmd ?? (isEdit ? '' : defaultYmd),
            // 수정 시 폼에 없는 필드를 빠뜨리면 서버 update 가 null 로 덮어쓴다.
            rptSeCd: initialData?.rptSeCd ?? undefined,
            atchFileSn: initialData?.atchFileSn ?? undefined,
            // 수정할 때는 화면이 본 받는 사람을 그대로 돌려보낸다. 서버는 이 값이 없으면 받는 사람이 있는 보고를 고치지 않는다.
            receiverIds: (initialData?.receivers ?? []).flatMap((receiver) => receiver.esntlId ?? []),
        },
    });
    const receiverIds = form.watch('receiverIds') ?? [];
    const [isPickerOpen, setPickerOpen] = useState(false);
    const [people, setPeople] = useState<ReadonlyMap<string, ReportReceiver>>(
        () => new Map((initialData?.receivers ?? []).flatMap((receiver) => (receiver.esntlId ? [[receiver.esntlId, receiver] as const] : []))),
    );
    const user = useOptionalAuth()?.user;
    const toastApi = useToast();
    const addReceiver = (person: UserSearchResult) => {
        const { esntlId } = person;
        if (!esntlId || receiverIds.includes(esntlId)) return;
        // 서버는 자기 자신을 뺀다. 받는 사람으로 보이면 보낸 줄 알고 업무 기록만 남긴다.
        if (esntlId === user?.esntlId) {
            toastApi.toast('자기 자신은 받는 사람으로 정할 수 없습니다.', 'info');
            return;
        }
        setPeople((current) => new Map(current).set(esntlId, person));
        form.setValue('receiverIds', [...receiverIds, esntlId], { shouldDirty: true });
    };

    const { isSubmitting } = form.formState;
    const isSavePending = isSubmitting || isSubmitPending || isPending;
    const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
    const existingAtchFileSn = initialData?.atchFileSn ?? undefined;
    const attachments = useAttachmentSelection(existingAtchFileSn, isEdit);

    const isDirty = form.formState.isDirty || attachments.hasAttachmentChanges;

    useEffect(() => {
        onEditStateChange?.({ dirty: isDirty, pending: isSavePending });
    }, [isDirty, isSavePending, onEditStateChange]);

    const handleSubmit = async (values: ReportFormValues) => {
        if (submitPendingRef.current) return;
        submitPendingRef.current = true;
        setSubmitPending(true);
        try {
            let nextAtchFileSn: number | undefined;
            try {
                nextAtchFileSn = await attachments.resolveAtchFileSn(
                    values.atchFileSn,
                    canUploadAttachments,
                    () => fileService.uploadFiles(attachments.pendingFiles),
                );
            } catch (uploadError) {
                const msg = extractErrorMessage(uploadError, '첨부파일을 올리지 못했습니다.');
                if (typeof toastApi.error === 'function') {
                    toastApi.error(msg);
                } else {
                    toastApi.toast(msg, 'error');
                }
                return;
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
                    labels={{ rptTtl: '보고 제목', rptYmd: '보고 일자', rptCn: '보고 내용', receiverIds: '받는 사람' }}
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
                    required={dateRequired}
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

                {(!isEdit || receiverIds.length > 0) && (
                    <FormField
                        control={form.control}
                        name="receiverIds"
                        render={() => (
                            <FormItem>
                                <fieldset className="space-y-2 rounded-lg border border-border px-4 pb-4 pt-2">
                                    <legend className="px-1 text-xs font-bold text-foreground">
                                        {receiverIds.length > 0 ? `받는 사람 (${receiverIds.length}명)` : '받는 사람'}
                                    </legend>
                                    {receiverIds.length > 0 && (
                                        <ul aria-label="받는 사람 목록" className="flex flex-wrap gap-2">
                                            {receiverIds.map((id) => {
                                                const name = people.get(id)?.userNm || '이름 없는 사용자';
                                                return (
                                                    <li key={id} className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-sm">
                                                        {name}
                                                        {!isEdit && (
                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="icon"
                                                                className="size-6"
                                                                aria-label={`${name} 빼기`}
                                                                disabled={isSavePending}
                                                                onClick={() => form.setValue('receiverIds', receiverIds.filter((other) => other !== id), { shouldDirty: true })}
                                                            >
                                                                <X size={14} aria-hidden="true" />
                                                            </Button>
                                                        )}
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )}
                                    {!isEdit && (
                                        <FormControl>
                                            <Button type="button" variant="outline" size="sm" disabled={isSavePending || receiverIds.length >= RECEIVER_LIMIT} onClick={() => setPickerOpen(true)}>
                                                <UserPlus size={14} aria-hidden="true" /> 받는 사람 추가
                                            </Button>
                                        </FormControl>
                                    )}
                                    <p className="text-xs text-muted-foreground">
                                        {isEdit ? '등록한 뒤에는 받는 사람을 바꿀 수 없습니다. 내용을 고치면 받은 사람에게 다시 안 읽은 보고로 보입니다.'
                                            : receiverIds.length > 0 ? '등록하면 받는 사람의 보고함에 보이고, 받는 사람은 나중에 바꿀 수 없습니다.'
                                                : '정하지 않으면 업무 기록으로 남고 보고함에는 보이지 않습니다.'}
                                    </p>
                                    <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                                </fieldset>
                            </FormItem>
                        )}
                    />
                )}

                {isEdit && typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && (
                    <AttachmentFileList
                        atchFileSn={existingAtchFileSn}
                        clearable
                        cleared={attachments.clearedExisting}
                        onToggleClear={attachments.toggleClearExisting}
                        replacing={attachments.pendingFiles.length > 0}
                        title="현재 첨부파일"
                    />
                )}

                {canUploadAttachments && (
                    <div className="space-y-1.5">
                        <span className="text-xs font-bold text-muted-foreground">
                            {attachments.replacesExistingAttachment ? '새 첨부파일로 교체' : '첨부파일'}
                        </span>
                        <StandardFileUploader
                            key={existingAtchFileSn ?? 'none'}
                            onFilesChange={attachments.handleFilesChange}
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
            <UserPicker isOpen={isPickerOpen} onClose={() => setPickerOpen(false)} onSelect={addReceiver} title="받는 사람 검색" />
        </Form>
    );
}
