'use client';

import React from 'react';
import { useAppForm } from '@/hooks/useAppForm';
import { z } from 'zod';
import {
    Form,
    FormControl,
    FormDescription,
    FormErrorSummary,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { DeptJobSaveRequestRequestSchema, DeptJobDtoResponseSchema } from '@/types/generated-zod';
import type { DeptJobBxVO } from '@/types/business/deptJob';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { userSearchService, type UserSearchResult } from '@/services/business/user/UserSearchService';
import { AbsenceBadge } from '@/app/components/ui/absence-badge';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { fileService } from '@/services/foundation/file/FileService';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { cn } from '@/lib/utils';

function attachmentFilesKey(files: File[]): string {
    return files.map((file) => `${file.name}:${file.size}:${file.lastModified}`).join('|');
}

function isBoxAssignabilityRejection(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { status?: unknown; response?: { status?: unknown } };
    const status = typeof candidate.response?.status === 'number'
        ? candidate.response.status
        : (typeof candidate.status === 'number' ? candidate.status : null);
    return status === 403 || status === 404;
}

function isQueryCancelledError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { name?: unknown; message?: unknown; code?: unknown };
    return candidate.name === 'CancelledError'
        || candidate.name === 'AbortError'
        || candidate.code === 'ERR_CANCELED'
        || (error instanceof Error && candidate.message === 'CancelledError' && 'revert' in error && 'silent' in error);
}

/**
 * 부서 업무 등록·수정 공용 폼.
 *
 * FE 헌법 제7조(useAppForm)·제13조 2항(인라인 z.object 금지, generated-zod 확장)을 따른다.
 * 종전의 등록 화면들은 useState + 수동 검증 + raw axios 였고, 같은 폼이 세 곳에 복제돼 있었다
 * (create/, insertDeptJob/, selectDeptJobDetail/[id]/ — 마지막 것은 경로가 '상세'인데 내용은 등록 폼이었다).
 * 등록과 수정이 같은 필드를 다루므로 한 컴포넌트로 합치고 mode 로만 구분한다.
 */
const PRIORITY_ERROR = '우선순위는 높음·보통·낮음 중 하나를 선택하세요.';
const isValidPriority = (value: unknown): value is string => typeof value === 'string'
    && DeptJobSaveRequestRequestSchema.shape.prrtyRnk.safeParse(value).success;

export const deptJobFormSchema = DeptJobSaveRequestRequestSchema.extend({
    deptTaskNm: DeptJobSaveRequestRequestSchema.shape.deptTaskNm
        .unwrap()
        .min(1, '업무명을 입력하세요.')
        .max(100, '업무명은 100자를 넘을 수 없습니다.'),
    // dept_task_cn 은 varchar(4000). 필수는 아니지만 상한은 스키마로 막는다.
    deptTaskCn: DeptJobSaveRequestRequestSchema.shape.deptTaskCn
        .unwrap()
        .max(4000, '업무 내용은 4000자를 넘을 수 없습니다.')
        .optional(),
    // 조회 응답의 기존 비정규 값은 그대로 보여 주되 새 저장 계약을 통과하기 전에는 제출하지 않는다.
    prrtyRnk: z.string({ error: PRIORITY_ERROR }).refine(isValidPriority, PRIORITY_ERROR),
    deptTaskBoxSn: DeptJobSaveRequestRequestSchema.shape.deptTaskBoxSn
        .nullable()
        .transform(v => v === null ? undefined : v),
    atchFileSn: DeptJobSaveRequestRequestSchema.shape.atchFileSn
        .nullable()
        .transform(v => v === null ? undefined : v),
    picId: DeptJobSaveRequestRequestSchema.shape.picId
        .nullable()
        .transform(v => v === null ? undefined : v),
});

export type DeptJobFormValues = z.output<typeof deptJobFormSchema>;
export type DeptJobFormInitialData = Partial<z.output<typeof DeptJobDtoResponseSchema>>;
type DeptJobFormFieldValues = Omit<DeptJobFormValues, 'deptTaskBoxSn'> & {
    deptTaskBoxSn?: number | null;
};

/** 우선순위 코드 ↔ 표시. 등록/수정/목록이 같은 표를 쓰도록 여기서 단일 정의한다. */
export const PRIORITY_OPTIONS = [
    { value: '1', label: '🔴 높음' },
    { value: '2', label: '🟡 보통' },
    { value: '3', label: '🟢 낮음' },
] as const;

export const PRIORITY_LABEL: Record<string, string> = {
    '1': '높음',
    '2': '보통',
    '3': '낮음',
};

interface DeptJobFormProps {
    mode?: 'create' | 'edit';
    initialData?: DeptJobFormInitialData;
    onSubmit: (data: DeptJobFormValues) => Promise<void>;
    onCancel: () => void;
    /** 합성 화면이 소유하는 mutation 잠금. 부모의 저장/삭제 상호 배제를 실제 폼 제어에 전달한다. */
    isPending?: boolean;
    onEditStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
}

/** 업무함 미지정을 나타내는 Select 값. Radix Select 는 빈 문자열 value 를 허용하지 않는다. */
const NO_BOX = '__none__';
const BOX_PAGE_SIZE = 100;

/**
 * 담당자 검색을 시작하는 최소 글자 수. 서버(`UserService.PIC_SEARCH_MIN_KEYWORD_LENGTH`)와 같은 값이다.
 * 서버도 미달 시 빈 목록을 돌려주지만, 애초에 요청을 보내지 않는 편이 인명부 조회 횟수를 줄인다.
 */
const PIC_SEARCH_MIN_KEYWORD = 2;

export function DeptJobForm({ mode = 'create', initialData, onSubmit, onCancel, isPending = false, onEditStateChange }: DeptJobFormProps) {
    const isEdit = mode === 'edit';
    const auth = useOptionalAuth();
    const user = auth?.user;
    const isDeptJobAdmin = canPermission(user, 'DEPT_JOB_UPDATE_ALL');
    const canReadBoxes = auth === undefined ? true : canPermission(user, 'DEPT_BOX_READ');
    const queryClient = useQueryClient();

    const form = useAppForm<typeof deptJobFormSchema, DeptJobFormFieldValues>(deptJobFormSchema, {
        defaultValues: {
            deptTaskNm: initialData?.deptTaskNm ?? '',
            deptTaskCn: initialData?.deptTaskCn ?? '',
            // 미지정 시 '보통'. 등록 화면의 종전 기본값과 동일하다.
            prrtyRnk: initialData?.prrtyRnk ?? '2',
            // 업무함은 서버에서 nullable 이다. 수정 시 기존 값을 잃지 않도록 폼에 실어 왕복시킨다
            // (보내지 않으면 update 가 null 로 덮어써 소속이 소리 없이 사라진다).
            deptTaskBoxSn: initialData?.deptTaskBoxSn ?? undefined,
            // 담당자. 업무함과 마찬가지로 nullable 이므로 수정 시 기존 값을 잃지 않도록 폼에 실어 왕복시킨다
            // (보내지 않으면 update 가 null 로 덮어써 담당자가 소리 없이 사라진다).
            // 등록 시 미지정으로 두면 서버가 등록자를 담당자로 채운다 — 그 동작을 유지하기 위해
            // 빈 문자열이 아니라 undefined 로 둔다(서버는 blank 도 미지정으로 보지만 수정 경로에서는
            // 빈 문자열이 그대로 저장되므로 축을 맞춘다).
            picId: initialData?.picId ?? undefined,
            atchFileSn: initialData?.atchFileSn ?? undefined,
        },
    });

    // 업무함 선택지 — 서버(DeptJobBoxService)가 일반 사용자는 본인 소속 부서만, 전체 수정 권한자(DEPT_JOB_UPDATE_ALL)는 전체를 반환한다.
    const [boxSearch, setBoxSearch] = React.useState('');
    const [boxQuery, setBoxQuery] = React.useState({ search: '', page: 1 });
    // 다른 페이지·검색으로 이동해도 현재 선택된 업무함의 표시명을 유지하기 위한 로컬 표시 캐시.
    const [selectedBoxLabelCache, setSelectedBoxLabelCache] = React.useState<{ boxSn: number; box: DeptJobBxVO } | null>(null);

    React.useEffect(() => {
        const trimmed = boxSearch.trim();
        const timer = setTimeout(() => {
            setBoxQuery((prev) => (prev.search === trimmed ? prev : { search: trimmed, page: 1 }));
        }, 300);
        return () => clearTimeout(timer);
    }, [boxSearch]);

    const {
        data: boxData,
        dataUpdatedAt: boxListDataUpdatedAt,
        isError: isBoxListError,
        isFetching: isBoxListFetching,
        isFetchedAfterMount: isBoxListFetchedAfterMount,
        refetch: refetchBoxList,
    } = useQuery({
        queryKey: deptJobKeys.boxesAssignable(boxQuery.search, boxQuery.page),
        queryFn: async ({ signal }) => {
            const res = await deptJobUserService.getDeptJobBoxes(
                {
                    page: boxQuery.page,
                    size: BOX_PAGE_SIZE,
                    ...(boxQuery.search ? { searchWrd: boxQuery.search } : {}),
                    assignableOnly: true,
                },
                { signal, suppressErrorToast: true },
            );
            return res ?? null;
        },
        enabled: canReadBoxes,
        staleTime: 0,
        refetchOnMount: 'always',
        placeholderData: undefined,
        throwOnError: false,
    });

    const isMountRevalidating = canReadBoxes && isBoxListFetchedAfterMount === false && isBoxListFetching;
    const boxesConfirmed = canReadBoxes && isBoxListFetchedAfterMount !== false && !isBoxListError;
    const boxes = React.useMemo(() => {
        if (!boxesConfirmed) return [];
        return (boxData?.list ?? []).filter(
            (box): box is DeptJobBxVO & { deptTaskBoxSn: number } => typeof box.deptTaskBoxSn === 'number',
        );
    }, [boxData, boxesConfirmed]);
    const totalBoxCount = boxesConfirmed ? (boxData?.total ?? boxes.length) : 0;
    const totalBoxPages = boxesConfirmed
        ? Math.max(
            1,
            boxData?.totalPage
                ?? (boxData?.total != null && boxData?.size
                    ? Math.ceil(boxData.total / boxData.size)
                    : 1),
        )
        : 1;
    const showBoxSearch = canReadBoxes && (
        (boxesConfirmed && (totalBoxPages > 1 || totalBoxCount > BOX_PAGE_SIZE))
        || boxQuery.page > 1
        || boxSearch.length > 0
        || boxQuery.search.length > 0
    );
    const showBoxPagination = boxesConfirmed && (totalBoxPages > 1 || boxQuery.page > 1);

    const canDirectVerifyBox = typeof deptJobUserService.getDeptJobBox === 'function';
    const lastCheckSignalRef = React.useRef<{ boxSn: number; signal?: AbortSignal } | null>(null);
    const fetchAssignableBox = React.useCallback(async (boxSn: number, signal?: AbortSignal) => {
        lastCheckSignalRef.current = { boxSn, signal };
        const box = await deptJobUserService.getDeptJobBox(boxSn, {
            signal,
            suppressErrorToast: true,
            assignableOnly: true,
        });
        return box ?? null;
    }, []);
    const watchedBoxSn = form.watch('deptTaskBoxSn');
    const selectedBoxSn = typeof watchedBoxSn === 'number' ? watchedBoxSn : null;
    const shouldVerifySelectedBox = canReadBoxes
        && canDirectVerifyBox
        && selectedBoxSn != null
        && selectedBoxSn !== initialData?.deptTaskBoxSn;

    const {
        data: verifiedSelectedBox,
        dataUpdatedAt: selectedBoxCheckUpdatedAt,
        error: selectedBoxCheckError,
        isError: isSelectedBoxCheckError,
        isFetching: isSelectedBoxChecking,
        isFetchedAfterMount: isSelectedBoxCheckFetchedAfterMount,
        refetch: refetchSelectedBoxCheck,
    } = useQuery({
        queryKey: deptJobKeys.boxAssignableCheck(selectedBoxSn),
        queryFn: ({ signal }) => fetchAssignableBox(selectedBoxSn!, signal),
        enabled: shouldVerifySelectedBox,
        staleTime: 0,
        refetchOnMount: 'always',
        placeholderData: undefined,
        retry: false,
        throwOnError: false,
    });

    const isSelectedBoxRejected = shouldVerifySelectedBox
        && Boolean(isSelectedBoxCheckError)
        && isBoxAssignabilityRejection(selectedBoxCheckError);
    const isSelectedBoxPending = shouldVerifySelectedBox
        && Boolean(isSelectedBoxCheckError)
        && !isSelectedBoxRejected;
    const verifiedBoxMeta = shouldVerifySelectedBox
        && !isSelectedBoxCheckError
        && !isSelectedBoxChecking
        && isSelectedBoxCheckFetchedAfterMount !== false
        && verifiedSelectedBox
        && typeof verifiedSelectedBox.deptTaskBoxSn === 'number'
        && verifiedSelectedBox.deptTaskBoxSn === selectedBoxSn
        && (boxListDataUpdatedAt == null
            || selectedBoxCheckUpdatedAt == null
            || selectedBoxCheckUpdatedAt >= boxListDataUpdatedAt)
        ? verifiedSelectedBox
        : null;
    const matchedSelectedBox = selectedBoxSn != null
        ? boxes.find((box) => box.deptTaskBoxSn === selectedBoxSn) ?? null
        : null;
    const cachedSelectedBox = selectedBoxSn != null && selectedBoxLabelCache?.boxSn === selectedBoxSn
        ? selectedBoxLabelCache.box
        : null;
    const selectedBoxDisplayMeta = verifiedBoxMeta ?? matchedSelectedBox ?? cachedSelectedBox;

    const formatBoxLabel = (box: DeptJobBxVO) => (
        isDeptJobAdmin && (box.deptNm || box.deptId)
            ? `${box.deptTaskBoxNm ?? box.deptTaskBoxSn} (${box.deptNm || box.deptId})`
            : String(box.deptTaskBoxNm ?? box.deptTaskBoxSn)
    );

    // ── 담당자 검색 ──────────────────────────────────────────────────────────
    // 검색어는 폼 값이 아니라 로컬 상태다. 제출되는 값은 어디까지나 picId 하나다.
    const [picQuery, setPicQuery] = React.useState('');
    const [picQueryDebounced, setPicQueryDebounced] = React.useState('');
    // 선택된 담당자의 표시용 이름. 화면 표시 전용이며 제출 대상이 아니다
    // (서버는 picId 만 읽고 picNm 은 조회 시 스스로 채워 준다).
    // 수정 모드에서는 이미 지정된 담당자 이름이 initialData 로 들어온다.
    const [picNm, setPicNm] = React.useState(initialData?.picNm ?? '');

    React.useEffect(() => {
        const timer = setTimeout(() => setPicQueryDebounced(picQuery), 300);
        return () => clearTimeout(timer);
    }, [picQuery]);

    const picKeyword = picQueryDebounced.trim();
    const { data: picCandidates, isFetching: isPicSearching } = useQuery({
        queryKey: ['user-search', picKeyword],
        queryFn: () => userSearchService.searchAssignableUsers(picKeyword),
        enabled: picKeyword.length >= PIC_SEARCH_MIN_KEYWORD,
        staleTime: 60 * 1000,
    });
    const candidates: UserSearchResult[] = picCandidates ?? [];
    const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
    const toastApi = useToast();
    const existingAtchFileSn = form.watch('atchFileSn');
    const [attachmentSelection, setAttachmentSelection] = React.useState<{
        forSn: number | undefined;
        files: File[];
    }>({ forSn: existingAtchFileSn, files: [] });
    const pendingFiles = attachmentSelection.forSn === existingAtchFileSn ? attachmentSelection.files : [];
    const [clearedForSn, setClearedForSn] = React.useState<number | null>(null);
    const clearedExisting = typeof existingAtchFileSn === 'number' && clearedForSn === existingAtchFileSn;
    const [uploadedSnCache, setUploadedSnCache] = React.useState<{
        forSn: number | undefined;
        key: string;
        atchFileSn: number;
    } | null>(null);

    const handleFilesChange = React.useCallback((files: File[]) => {
        setAttachmentSelection({ forSn: existingAtchFileSn, files });
        setUploadedSnCache(null);
    }, [existingAtchFileSn]);

    const isDirty = form.formState.isDirty || pendingFiles.length > 0 || clearedExisting;
    const { isSubmitting } = form.formState;
    const isSavePending = isSubmitting || isPending;
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    React.useEffect(() => {
        onEditStateChange?.({ dirty: isDirty, pending: isSavePending });
    }, [isDirty, isSavePending, onEditStateChange]);

    const handleSubmit = async (values: DeptJobFormFieldValues) => {
        const needsBoxVerification = canReadBoxes
            && canDirectVerifyBox
            && typeof values.deptTaskBoxSn === 'number'
            && values.deptTaskBoxSn !== initialData?.deptTaskBoxSn;
        if (needsBoxVerification) {
            const rejectBox = () => {
                form.setError('deptTaskBoxSn', {
                    type: 'manual',
                    message: '선택한 업무함을 지정할 수 없습니다. 소속 부서의 업무함을 다시 선택하거나 지정 안 함으로 변경하세요.',
                });
                void form.focusError('deptTaskBoxSn');
            };
            const reportBoxCheckUnavailable = () => {
                form.setError('deptTaskBoxSn', {
                    type: 'manual',
                    message: '선택한 업무함의 권한을 확인하지 못했습니다. 다시 확인 후 제출하세요.',
                });
                void form.focusError('deptTaskBoxSn');
            };
            if (selectedBoxSn === values.deptTaskBoxSn && isSelectedBoxRejected) {
                rejectBox();
                return;
            }
            const isSameBoxSelection = () => (
                (form.getValues('deptTaskBoxSn') ?? undefined) === (values.deptTaskBoxSn ?? undefined)
            );
            const shouldAbortBoxCheck = () => {
                const currentCheck = lastCheckSignalRef.current;
                return !mountedRef.current
                    || !isSameBoxSelection()
                    || (currentCheck?.boxSn === values.deptTaskBoxSn
                        && Boolean(currentCheck?.signal?.aborted));
            };
            if (selectedBoxSn === values.deptTaskBoxSn && typeof refetchSelectedBoxCheck === 'function') {
                try {
                    const checkResult = await refetchSelectedBoxCheck({ cancelRefetch: false, throwOnError: true });
                    if (shouldAbortBoxCheck()) {
                        return;
                    }
                    if (checkResult?.isError) {
                        if (isBoxAssignabilityRejection(checkResult.error)) {
                            rejectBox();
                        } else {
                            reportBoxCheckUnavailable();
                        }
                        return;
                    }
                    if (checkResult && checkResult.status !== undefined && checkResult.status !== 'success') {
                        reportBoxCheckUnavailable();
                        return;
                    }
                    if (checkResult && (!checkResult.data || checkResult.data.deptTaskBoxSn !== values.deptTaskBoxSn)) {
                        reportBoxCheckUnavailable();
                        return;
                    }
                } catch (checkError) {
                    if (shouldAbortBoxCheck() || isQueryCancelledError(checkError)) {
                        return;
                    }
                    if (isBoxAssignabilityRejection(checkError)) {
                        rejectBox();
                        return;
                    }
                    reportBoxCheckUnavailable();
                    return;
                }
            } else if (typeof queryClient?.fetchQuery === 'function') {
                try {
                    const fetchedBox = await queryClient.fetchQuery({
                        queryKey: deptJobKeys.boxAssignableCheck(values.deptTaskBoxSn!),
                        queryFn: ({ signal }) => fetchAssignableBox(values.deptTaskBoxSn!, signal),
                        staleTime: 0,
                        retry: false,
                    });
                    if (shouldAbortBoxCheck()) {
                        return;
                    }
                    if (!fetchedBox || fetchedBox.deptTaskBoxSn !== values.deptTaskBoxSn) {
                        reportBoxCheckUnavailable();
                        return;
                    }
                } catch (checkError) {
                    if (shouldAbortBoxCheck() || isQueryCancelledError(checkError)) {
                        return;
                    }
                    if (isBoxAssignabilityRejection(checkError)) {
                        rejectBox();
                        return;
                    }
                    reportBoxCheckUnavailable();
                    return;
                }
            }
        }
        try {
            let nextAtchFileSn = clearedExisting ? undefined : values.atchFileSn;
            if (canUploadAttachments && pendingFiles.length > 0) {
                const key = attachmentFilesKey(pendingFiles);
                if (uploadedSnCache?.forSn === existingAtchFileSn && uploadedSnCache?.key === key) {
                    nextAtchFileSn = uploadedSnCache.atchFileSn;
                } else {
                    try {
                        const uploaded = await fileService.uploadFiles(pendingFiles);
                        if (!mountedRef.current
                                || (form.getValues('deptTaskBoxSn') ?? undefined) !== (values.deptTaskBoxSn ?? undefined)) {
                            return;
                        }
                        setUploadedSnCache({ forSn: existingAtchFileSn, key, atchFileSn: uploaded });
                        nextAtchFileSn = uploaded;
                    } catch (uploadError) {
                        if (!mountedRef.current) {
                            return;
                        }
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
            if (!mountedRef.current
                    || (form.getValues('deptTaskBoxSn') ?? undefined) !== (values.deptTaskBoxSn ?? undefined)) {
                return;
            }
            const payload: DeptJobFormValues = {
                ...values,
                deptTaskBoxSn: values.deptTaskBoxSn ?? undefined,
                atchFileSn: nextAtchFileSn,
            };
            await onSubmit(payload);
        } catch (error) {
            if (!form.applyServerErrors(error)) throw error;
        }
    };

    return (
        <Form {...form}>
            <form
                noValidate
                onSubmit={(event) => {
                    void form.handleSubmit(handleSubmit)(event);
                }}
                className="space-y-6 pt-2 text-left"
            >
                <FormErrorSummary
                    labels={{
                        deptTaskNm: '업무명',
                        prrtyRnk: '우선 순위',
                        deptTaskBoxSn: '업무함',
                        picId: '담당자',
                        deptTaskCn: '업무 내용',
                    }}
                    onNavigate={form.focusError}
                />
                <FormField
                    control={form.control}
                    name="deptTaskNm"
                    required
                    render={({ field, fieldState }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">
                                업무명
                            </FormLabel>
                            <FormControl>
                                <Input
                                    {...field}
                                    value={field.value ?? ''}
                                    maxLength={100}
                                    className={cn('rounded-lg text-sm font-bold tracking-tight', fieldState.error && 'border-destructive-emphasis')}
                                    placeholder="예: 3분기 예산 집행 점검"
                                />
                            </FormControl>
                            <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="prrtyRnk"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">우선 순위</FormLabel>
                            <Select value={field.value} onValueChange={field.onChange}>
                                <FormControl>
                                    <SelectTrigger className="rounded-lg font-bold">
                                        <SelectValue placeholder="순위 선택" />
                                    </SelectTrigger>
                                </FormControl>
                                <SelectContent className="rounded-lg">
                                    {field.value && !isValidPriority(field.value) && (
                                        <SelectItem value={field.value} disabled>
                                            저장된 값: {field.value} (수정 필요)
                                        </SelectItem>
                                    )}
                                    {PRIORITY_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value} className="font-bold py-3">
                                            {opt.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {initialData?.prrtyRnk != null && !isValidPriority(field.value) && (
                                <FormDescription>
                                    저장된 우선순위가 올바르지 않습니다. 높음·보통·낮음 중 하나를 선택하세요.
                                    {' '}저장된 값: {JSON.stringify(initialData.prrtyRnk)}
                                </FormDescription>
                            )}
                            <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="deptTaskBoxSn"
                    render={({ field }) => {
                        const displayBoxValue = field.value;
                        const currentBoxInList = displayBoxValue != null && boxes.some((box) => box.deptTaskBoxSn === displayBoxValue);
                        const initialBoxSn = isEdit && typeof initialData?.deptTaskBoxSn === 'number'
                            ? initialData.deptTaskBoxSn
                            : null;
                        const initialBoxInList = initialBoxSn != null && boxes.some((box) => box.deptTaskBoxSn === initialBoxSn);
                        const initialBoxLabel = initialBoxSn != null
                            ? (initialData?.deptTaskBoxNm || `현재 지정 업무함 (#${initialBoxSn})`)
                            : null;
                        const preservedBoxLabel = displayBoxValue == null ? null : (
                            selectedBoxDisplayMeta
                                ? formatBoxLabel(selectedBoxDisplayMeta)
                                : initialData?.deptTaskBoxSn === displayBoxValue
                                    ? (initialData.deptTaskBoxNm || `현재 지정 업무함 (#${displayBoxValue})`)
                                    : `업무함 (#${displayBoxValue})`
                        );
                        return (
                            <FormItem>
                                <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">업무함</FormLabel>
                                {showBoxSearch && (
                                    <Input
                                        value={boxSearch}
                                        disabled={isSavePending}
                                        onChange={(event) => setBoxSearch(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (event.key === 'Enter') {
                                                event.preventDefault();
                                            }
                                        }}
                                        aria-label="업무함 검색"
                                        placeholder="업무함 이름으로 검색"
                                        autoComplete="off"
                                        className="rounded-lg text-sm font-bold tracking-tight mb-2"
                                    />
                                )}
                                <Select
                                    disabled={isSavePending}
                                    value={displayBoxValue != null ? String(displayBoxValue) : NO_BOX}
                                    onValueChange={(v) => {
                                        if (v === NO_BOX) {
                                            setSelectedBoxLabelCache(null);
                                            form.clearErrors('deptTaskBoxSn');
                                            field.onChange(null);
                                            return;
                                        }
                                        const nextSn = Number(v);
                                        const matched = boxes.find((box) => box.deptTaskBoxSn === nextSn);
                                        setSelectedBoxLabelCache(matched ? { boxSn: nextSn, box: matched } : null);
                                        form.clearErrors('deptTaskBoxSn');
                                        field.onChange(nextSn);
                                    }}
                                >
                                    <FormControl>
                                        <SelectTrigger className="rounded-lg font-bold">
                                            <SelectValue placeholder="업무함 선택" />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent className="rounded-lg">
                                        <SelectItem value={NO_BOX} className="font-bold py-3">지정 안 함</SelectItem>
                                        {initialBoxSn != null && !initialBoxInList && initialBoxLabel && (
                                            <SelectItem value={String(initialBoxSn)} className="font-bold py-3">
                                                {initialBoxLabel}
                                            </SelectItem>
                                        )}
                                        {displayBoxValue != null && displayBoxValue !== initialBoxSn && !currentBoxInList && preservedBoxLabel && (
                                            <SelectItem value={String(displayBoxValue)} className="font-bold py-3">
                                                {preservedBoxLabel}
                                            </SelectItem>
                                        )}
                                        {boxes.map((box) => {
                                            const resolvedBox = verifiedBoxMeta?.deptTaskBoxSn === box.deptTaskBoxSn
                                                ? verifiedBoxMeta
                                                : box;
                                            return (
                                                <SelectItem key={box.deptTaskBoxSn} value={String(box.deptTaskBoxSn)} className="font-bold py-3">
                                                    {formatBoxLabel(resolvedBox)}
                                                </SelectItem>
                                            );
                                        })}
                                    </SelectContent>
                                </Select>
                                {isMountRevalidating && (
                                    <p role="status" className="text-xs text-muted-foreground mt-1">
                                        업무함 목록을 확인하는 중입니다…
                                    </p>
                                )}
                                {canReadBoxes && isBoxListError && (
                                    <div role="alert" className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
                                        <span>업무함 목록을 불러오지 못했습니다.</span>
                                        <Button type="button" variant="outline" size="sm" disabled={isSavePending} onClick={() => void refetchBoxList()}>
                                            다시 시도
                                        </Button>
                                    </div>
                                )}
                                {boxesConfirmed && boxQuery.page > 1 && boxes.length === 0 && (
                                    <div role="status" className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                                        <span>현재 페이지에 표시할 업무함이 없습니다.</span>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={isSavePending}
                                            onClick={() => setBoxQuery((prev) => ({ ...prev, page: 1 }))}
                                        >
                                            1페이지로 이동
                                        </Button>
                                    </div>
                                )}
                                {showBoxPagination && (
                                    <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={isSavePending || isBoxListFetching || boxQuery.page <= 1}
                                            onClick={() => setBoxQuery((prev) => ({ ...prev, page: Math.max(1, prev.page - 1) }))}
                                        >
                                            이전
                                        </Button>
                                        <span>{boxQuery.page} / {totalBoxPages}</span>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={isSavePending || isBoxListFetching || boxQuery.page >= totalBoxPages}
                                            onClick={() => setBoxQuery((prev) => ({ ...prev, page: prev.page + 1 }))}
                                        >
                                            다음
                                        </Button>
                                    </div>
                                )}
                                {isSelectedBoxRejected && (
                                    <div role="alert" className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
                                        <span>선택한 업무함을 지정할 수 없습니다. 소속 부서의 업무함을 다시 선택하거나 지정 안 함으로 변경하세요.</span>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={isSavePending}
                                            onClick={() => {
                                                setSelectedBoxLabelCache(null);
                                                form.clearErrors('deptTaskBoxSn');
                                                form.setValue('deptTaskBoxSn', null, { shouldDirty: true, shouldValidate: true });
                                                if (typeof queryClient?.invalidateQueries === 'function') {
                                                    void queryClient.invalidateQueries({ queryKey: deptJobKeys.boxesAssignableRoot });
                                                }
                                            }}
                                        >
                                            지정 안 함으로 변경
                                        </Button>
                                    </div>
                                )}
                                {isSelectedBoxPending && (
                                    <div role="status" className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
                                        <span>선택한 업무함의 권한을 확인하지 못했습니다.</span>
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={isSavePending || isSelectedBoxChecking}
                                            onClick={() => {
                                                form.clearErrors('deptTaskBoxSn');
                                                void refetchSelectedBoxCheck();
                                            }}
                                        >
                                            {isSelectedBoxChecking ? '확인 중…' : '다시 확인'}
                                        </Button>
                                    </div>
                                )}
                                <FormDescription>
                                    {!canReadBoxes
                                        ? (isEdit
                                            ? '업무함 조회 권한이 없어 기존 업무함 유지 또는 미지정만 선택할 수 있습니다.'
                                            : '업무함 조회 권한이 없어 미지정으로만 등록할 수 있습니다.')
                                        : (isDeptJobAdmin
                                            ? '전체 부서의 업무함을 지정할 수 있습니다.'
                                            : '소속 부서의 업무함만 지정할 수 있습니다. 미지정으로도 등록할 수 있습니다.')}
                                </FormDescription>
                                <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                            </FormItem>
                        );
                    }}
                />

                {/*
                  담당자 선택. 목록을 통째로 내려받아 Select 로 고르는 방식이 아니라 검색형이다.
                  전 직원 명부를 화면에 미리 붓지 않기 위한 것으로, 서버도 같은 전제로 만들어졌다
                  (GET /api/v1/users/search — 2자 이상 검색어 요구, 최대 20건, 페이징 없음).
                  폼에 실리는 값은 picId(esntlId) 하나이며, 이름은 표시용 로컬 상태로만 다룬다.
                */}
                <FormField
                    control={form.control}
                    name="picId"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">담당자</FormLabel>

                            {field.value ? (
                                <div className="flex items-center justify-between gap-3 h-11 px-3 rounded-lg border border-border bg-muted/40">
                                    <span className="text-sm font-bold tracking-tight truncate">
                                        {/* 수정 화면 진입 직후에는 이름이 없을 수 있다(목록에서 picNm 을 못 받은 경우).
                                            그때는 식별자라도 보여 줘 담당자가 '비어 있는 것처럼' 보이지 않게 한다. */}
                                        {picNm || field.value}
                                    </span>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        className="px-3 rounded-md text-xs font-bold shrink-0 h-[var(--control-h-sm)]"
                                        onClick={() => {
                                            // 빈 문자열이 아니라 undefined 로 되돌린다. 등록 경로에서는 둘 다
                                            // '미지정'으로 처리되지만 수정 경로는 빈 문자열을 그대로 저장한다.
                                            field.onChange(undefined);
                                            setPicNm('');
                                            setPicQuery('');
                                        }}
                                    >
                                        변경
                                    </Button>
                                </div>
                            ) : (
                                <>
                                    <FormControl>
                                        {/* field 를 spread 하지 않는다. 이 입력창의 값은 검색어이지 picId 가 아니다. */}
                                        <Input
                                            value={picQuery}
                                            onChange={(e) => setPicQuery(e.target.value)}
                                            className="rounded-lg text-sm font-bold tracking-tight"
                                            placeholder={`담당자 이름을 ${PIC_SEARCH_MIN_KEYWORD}자 이상 입력하세요`}
                                            autoComplete="off"
                                        />
                                    </FormControl>

                                    {picKeyword.length >= PIC_SEARCH_MIN_KEYWORD && (
                                        <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-border">
                                            {isPicSearching ? (
                                                <p className="px-3 py-3 text-xs font-bold text-muted-foreground">검색 중…</p>
                                            ) : candidates.length === 0 ? (
                                                <p className="px-3 py-3 text-xs font-bold text-muted-foreground">일치하는 사용자가 없습니다.</p>
                                            ) : (
                                                <ul>
                                                    {candidates.map((user) => (
                                                        <li key={user.esntlId}>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    // picId 가 담는 축은 esntlId 다(로그인 ID 가 아니다).
                                                                    field.onChange(user.esntlId);
                                                                    setPicNm(user.userNm ?? '');
                                                                    setPicQuery('');
                                                                }}
                                                                className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                                                            >
                                                                <span className="flex min-w-0 items-center gap-1.5 text-sm font-bold tracking-tight"><span className="truncate">{user.userNm}</span><AbsenceBadge absent={user.absent} /></span>
                                                                {user.deptNm && (
                                                                    <span className="text-xs font-bold text-muted-foreground shrink-0">{user.deptNm}</span>
                                                                )}
                                                            </button>
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                        </div>
                                    )}

                                    {!isEdit && (
                                        <p className="text-xs font-bold text-muted-foreground mt-1 ml-1">
                                            지정하지 않으면 등록한 본인이 담당자가 됩니다.
                                        </p>
                                    )}
                                </>
                            )}

                            <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="deptTaskCn"
                    render={({ field, fieldState }) => (
                        <FormItem>
                            <FormLabel className="text-xs font-bold text-foreground uppercase tracking-tight ml-1">업무 내용</FormLabel>
                            <FormControl>
                                <Textarea
                                    {...field}
                                    value={field.value ?? ''}
                                    maxLength={4000}
                                    className={cn('rounded-lg min-h-[140px]', fieldState.error && 'border-destructive-emphasis')}
                                    placeholder="업무의 목적과 범위, 완료 기준을 적어 주세요."
                                />
                            </FormControl>
                            <FormMessage className="text-xs font-bold text-destructive-emphasis mt-1 ml-1" />
                        </FormItem>
                    )}
                />

                {typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && (
                    <AttachmentFileList
                        atchFileSn={existingAtchFileSn}
                        clearable
                        cleared={clearedExisting}
                        onToggleClear={() =>
                            setClearedForSn((prev) =>
                                prev === existingAtchFileSn ? null : existingAtchFileSn,
                            )
                        }
                        title="현재 첨부파일"
                    />
                )}

                {canUploadAttachments && (
                    <div className="space-y-1.5">
                        <span className="text-xs font-bold text-muted-foreground">첨부파일</span>
                        <StandardFileUploader
                            key={existingAtchFileSn ?? 'none'}
                            onFilesChange={handleFilesChange}
                            disabled={isSavePending}
                        />
                    </div>
                )}

                <div className="flex gap-3 pt-2">
                    <Button type="button" variant="outline" onClick={onCancel} disabled={isSavePending} className="flex-1 rounded-lg font-bold">
                        취소
                    </Button>
                    <Button type="submit" disabled={isSavePending} aria-busy={isSavePending || undefined} className="flex-[2] rounded-lg font-bold shadow-lg">
                        {isSavePending ? '저장 중…' : isEdit ? '수정 저장' : '업무 등록'}
                    </Button>
                </div>
            </form>
        </Form>
    );
}
