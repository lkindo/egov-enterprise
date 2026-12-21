'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import Link from 'next/link';

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
;
;
;
import { Loader2, Pencil,  Trash2,  Plus } from "lucide-react";
import { useQueryClient } from '@tanstack/react-query';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { invalidateSchedules } from '../schedule-query-keys';
import { getDeptScheduleList, createDeptSchedule, updateDeptSchedule, deleteDeptSchedule } from '@/services/business/schedule/deptScheduleService';
import { DeptSchedule, ScheduleSearchParams } from '@/types/business/schedule';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { todayStorageYmd } from '@/lib/format-date';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { deptScheduleFormSchema } from './schedule-form-validation';
import { PagePagination } from '@/components/common/PagePagination';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';

const SCHEDULE_FORM_LABELS = {
    schdlNm: '일정명',
    schdlCn: '내용',
    schdlBgngYmd: '시작일',
    schdlEndYmd: '종료일',
    schdlPlcNm: '장소',
};

/**
 * 일정 날짜 컬럼(schdl_bgng_ymd / schdl_end_ymd)은 varchar(8) 'yyyyMMdd' 다.
 * DTO 도 @Size(max = 8) 이라 시각(HH:mm)을 붙여 보내면 컨트롤러 @Valid 에서 400 이 난다.
 * 스키마에 시각 정보 자체가 없으므로 일정은 일(day) 단위다.
 */
/** 저장 포맷 'yyyyMMdd' → <input type="date"> 가 요구하는 'yyyy-MM-dd' */
const ymdToInput = (ymd?: string) =>
    ymd && ymd.length >= 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
/** <input type="date"> 의 'yyyy-MM-dd' → 저장 포맷 'yyyyMMdd' */
const inputToYmd = (value: string) => value.replace(/-/g, '');
/** 목록 표시용 'yyyyMMdd' → 'yyyy.MM.dd' (원문 그대로 두면 '20260719' 로 보인다) */
const formatYmd = (ymd?: string) =>
    ymd && ymd.length >= 8 ? `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}` : '-';

/** 조회 실패 사유를 Error 로 정규화한다(목록 영역에 그대로 노출하기 위함). */
const toError = (value: unknown): Error => {
    if (value instanceof Error) return value;
    if (typeof value === 'string' && value) return new Error(value);
    return new Error('부서 일정 목록을 불러오지 못했습니다.');
};

export default function ScheduleDeptClient() {
    const queryClient = useQueryClient();
    const toast = useToast();
    const { user, loading: permissionPending } = useAuth();
    const canReadSchedules = canPermission(user, 'SCHEDULE_READ');
    // [2026-11-24] 등록 단추는 등록 기능 권한으로 보인다. 수정·삭제는 서버 힌트(editable·deletable)가 기능 권한까지 본다.
    const canCreateSchedule = canPermission(user, 'SCHEDULE_CREATE');
    const authKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canReadSchedules ? '1' : '0'}`;
    const [prevAuthKey, setPrevAuthKey] = useState(authKey);
    const [schedules, setSchedules] = useState<DeptSchedule[]>([]);
    const [loading, setLoading] = useState(true);
    // 조회 실패를 "등록된 일정 없음"으로 위장하지 않기 위해 실패 사유를 목록 영역에 그대로 노출한다.
    const [fetchError, setFetchError] = useState<Error | null>(null);
    const [pageInfo, setPageInfo] = useState({ total: 0, size: 10 });
    const fetchSequence = useRef(0);
    // 서버는 page(1부터)·size 를 받는다(ADR-0036). 종전에 서버가 읽지 않는 이름을 보냈을 때는
    // 그대로 무시돼 '조회' 버튼이 사실상 무동작이었다.
    const [params, setParams] = useState<ScheduleSearchParams>({
        page: 1,
        size: 10,
        schdlNm: '',
    });
    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [isDirty, setIsDirty] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const savingRef = useRef(false);
    const [deletingScheduleSn, setDeletingScheduleSn] = useState<number | null>(null);
    const deletePendingRef = useRef(false);
    const confirm = useConfirm();
    const [editingSchedule, setEditingSchedule] = useState<DeptSchedule | null>(null);
    const [formData, setFormData] = useState<Partial<DeptSchedule>>({
        schdlNm: '',
        schdlCn: '',
        schdlBgngYmd: todayStorageYmd(),
        schdlEndYmd: todayStorageYmd(),
        schdlPlcNm: '',
        // [2026-10-20] schdlImprtCd 는 지어내지 않는다. 종전에는 'A'(주석은 'A: 전체, B: 부서, C: 개인')를 늘 실었지만, 그 컬럼은
        //   일정 중요도 코드(DB 주석 '일정중요도코드', 공통코드 COM019 '일정중요도 낮음/보통/높음')이고 공개 범위가 아니다 — 공개
        //   범위는 schdlSeCd 다. 어느 값이 어느 중요도인지 저장소에 정의가 없고 이 화면은 중요도를 묻지 않으므로, 개인 일정 폼처럼
        //   새 일정에는 싣지 않는다(비어 있음). 수정할 때는 저장된 값을 그대로 왕복한다.
        // [필수] 이 화면은 '부서 일정'이고 GET /schedules/dept 는 schdlSeCd='1' 로 필터한다.
        //   종전에는 이 값을 보내지 않아 null 로 저장됐고, 등록에 성공해도 목록에 영영 나타나지 않았다.
        schdlSeCd: '1',
    });
    if (prevAuthKey !== authKey) {
        setPrevAuthKey(authKey);
        setSchedules([]);
        setFetchError(null);
        setPageInfo({ total: 0, size: 10 });
        setLoading(canReadSchedules);
        if (editingSchedule !== null) {
            setEditingSchedule(null);
            setIsDialogOpen(false);
            setFormData({
                schdlNm: '',
                schdlCn: '',
                schdlBgngYmd: todayStorageYmd(),
                schdlEndYmd: todayStorageYmd(),
                schdlPlcNm: '',
                schdlSeCd: '1',
            });
        }
    }
    const validation = useManualFormValidation(deptScheduleFormSchema, {
        labels: SCHEDULE_FORM_LABELS,
    });

    const runFetchList = useCallback(async (sequence: number) => {
        let redirectingToLastPage = false;
        try {
            const response = await getDeptScheduleList(params);
            if (sequence !== fetchSequence.current) return;
            const size = response?.size > 0 ? response.size : (params.size ?? 10);
            const total = response?.total ?? 0;
            const lastPage = Math.max(1, Math.ceil(total / size));
            if ((params.page ?? 1) > lastPage) {
                redirectingToLastPage = true;
                setLoading(true);
                setFetchError(null);
                setParams((current) => ({ ...current, page: lastPage, size }));
                return;
            }
            setFetchError(null);
            setPageInfo({ total, size });
            setSchedules(response?.list ?? []);
        } catch (err) {
            if (sequence !== fetchSequence.current) return;
            // 실패를 빈 목록으로 삼키면 화면이 "일정 0건"으로 거짓말한다 — 사유와 재시도 수단을 노출한다.
            setFetchError(toError(err));
            setSchedules([]);
        } finally {
            if (!redirectingToLastPage && sequence === fetchSequence.current) setLoading(false);
        }
    }, [params]);

    const fetchList = useCallback(async () => {
        if (!canReadSchedules) return;
        const sequence = ++fetchSequence.current;
        setLoading(true);
        setFetchError(null);
        await runFetchList(sequence);
    }, [canReadSchedules, runFetchList]);

    useEffect(() => {
        if (permissionPending) return;
        if (!canReadSchedules) {
            fetchSequence.current += 1;
            return;
        }
        const sequence = ++fetchSequence.current;
        void runFetchList(sequence);
        return () => { fetchSequence.current += 1; };
    }, [runFetchList, permissionPending, canReadSchedules, authKey]);

    const handleSearch = (keyword: string) => {
        if (!canReadSchedules) return;
        setLoading(true);
        setFetchError(null);
        setParams(prev => ({ ...prev, schdlNm: keyword, page: 1 }));
    };

    const handleCreate = () => {
        if (savingRef.current || deletePendingRef.current) return;
        setEditingSchedule(null);
        setFormData({
            schdlNm: '',
            schdlCn: '',
            schdlBgngYmd: todayStorageYmd(),
            schdlEndYmd: todayStorageYmd(),
            schdlPlcNm: '',
            schdlSeCd: '1', // 부서 일정 — GET /schedules/dept 의 필터 조건
        });
        validation.setFormErrors({}, false);
        setIsDirty(false);
        setIsDialogOpen(true);
    };

    const handleEdit = (schedule: DeptSchedule) => {
        if (savingRef.current || deletePendingRef.current) return;
        setEditingSchedule(schedule);
        /*
          ⚠ 목록 행을 통째로 넣으면 **수정이 항상 실패한다**.

          종전 구현은 `setFormData(schedule)` 이었다. 목록 행에는 schdlSn·schdlPicId·frstRgtrId·
          crtDt·lastMdfrId·mdfcnDt·schdlDeptId·schdlIpAddr 가 실려 있고, 이 8개는 전부
          `updateScheduleOperation.requestForbiddenPaths` 다(generated-operations.ts).
          검증 스키마가 `ScheduleDtoSchema.extend(...)` 라 그 키들은 **선언된 키**이므로
          zod 가 걷어내지 않고 그대로 통과시키고, 생성 API 클라이언트가
          `assertForbiddenPathsAbsent` 로 **HTTP 요청을 보내기 전에** throw 했다.
          그래서 등록은 되는데 수정만 '저장 중 오류가 발생했습니다.' 로 죽어 있었다.

          폼이 소유하는 필드 + 서버 updateAll 이 덮어쓰므로 왕복이 필요한 필드만 남긴다.
          atchFileSn 은 수정 시 첨부가 분리되지 않도록 함께 왕복시킨다.
        */
        setFormData({
            schdlNm: schedule.schdlNm ?? '',
            schdlCn: schedule.schdlCn ?? '',
            schdlBgngYmd: schedule.schdlBgngYmd ?? '',
            // 종료일은 서버에서 비어 있을 수 있지만(하루 일정) 이 폼에서는 필수다 — 비어 있으면 시작일로 채워 연다.
            schdlEndYmd: schedule.schdlEndYmd || schedule.schdlBgngYmd || '',
            schdlPlcNm: schedule.schdlPlcNm ?? '',
            // 이 화면은 부서 일정 전용이다 — GET /schedules/dept 가 schdlSeCd='1' 로 필터한다.
            schdlSeCd: schedule.schdlSeCd ?? '1',
            // 저장된 중요도를 그대로 왕복한다 — 비어 있으면 비워 둔다('A' 로 채우지 않는다).
            schdlImprtCd: schedule.schdlImprtCd ?? undefined,
            // [2026-11-10] 이 화면에서 등록한 일정은 종류·반복 코드가 비어(null) 있다 — null 을 그대로 실으면 폼 검증
            //   (z.string().optional())이 거부해 같은 화면에서 수정할 수 없었다. 중요도와 같게 비어 있으면 비워 둔다.
            schdlKndCd: schedule.schdlKndCd ?? undefined,
            reptSeCd: schedule.reptSeCd ?? undefined,
            // 기존 일정에 연결된 첨부파일 번호도 함께 왕복시켜 부서 일정 수정 시 첨부가 분리되지 않게 한다.
            atchFileSn: schedule.atchFileSn ?? undefined,
        });
        validation.setFormErrors({}, false);
        setIsDirty(false);
        setIsDialogOpen(true);
    };

    const handleDelete = async (schedule: DeptSchedule) => {
        if (!schedule.schdlSn || deletePendingRef.current || savingRef.current) return;
        if (typeof schedule.version !== 'number') {
            toast.error('일정 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.');
            await Promise.all([fetchList(), invalidateSchedules(queryClient)]);
            return;
        }
        const schdlSn = schedule.schdlSn;
        const version = schedule.version;
        deletePendingRef.current = true;
        setDeletingScheduleSn(schdlSn);
        try {
            // 네이티브 confirm → useConfirm 모달.
            const ok = await confirm({
                title: '일정 삭제',
                message: '이 일정을 삭제하시겠습니까? 삭제한 일정은 복구할 수 없습니다.',
                confirmText: '삭제',
                variant: 'destructive',
            });
            if (!ok) return;
            await deleteDeptSchedule(schdlSn, version);
            toast.success('일정이 삭제되었습니다.');
            await Promise.all([fetchList(), invalidateSchedules(queryClient)]);
        } catch (error) {
            if (isConflictError(error)) {
                await Promise.all([fetchList(), invalidateSchedules(queryClient)]);
            }
            toast.error(failureMessage(error, '삭제 중 오류가 발생했습니다.'));
        } finally {
            deletePendingRef.current = false;
            setDeletingScheduleSn(null);
        }
    };

    const handleSubmit = async () => {
        if (savingRef.current || deletePendingRef.current) return;
        const validated = validation.validate({
            ...formData,
            schdlSeCd: formData.schdlSeCd ?? '1',
            schdlNm: formData.schdlNm ?? '',
            schdlCn: formData.schdlCn ?? '',
            schdlBgngYmd: formData.schdlBgngYmd ?? '',
            schdlEndYmd: formData.schdlEndYmd ?? '',
            schdlPlcNm: formData.schdlPlcNm ?? '',
        });
        if (!validated) return;

        savingRef.current = true;
        setIsSaving(true);
        try {
            if (editingSchedule && editingSchedule.schdlSn) {
                // [2026-10-18] 창을 열 때 읽은 버전을 함께 보낸다 — 다른 사람이 먼저 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
                await updateDeptSchedule(editingSchedule.schdlSn, { ...validated, version: editingSchedule.version });
                toast.success('일정이 수정되었습니다.');
            } else {
                await createDeptSchedule(validated);
                toast.success('일정이 등록되었습니다.');
            }
            setIsDirty(false);
            setIsDialogOpen(false);
            validation.setFormErrors({}, false);
            void Promise.all([fetchList(), invalidateSchedules(queryClient)]);
        } catch (error) {
            const fieldErrors = extractFieldErrors(error);
            if (fieldErrors) validation.setFormErrors(fieldErrors);
            else if (isConflictError(error)) {
                // 다른 사람이 먼저 고쳤다(409) — 서버 사유를 보이고 목록을 다시 읽는다. 입력한 내용은 창에 남긴다.
                toast.error(failureMessage(error, '다른 사용자가 먼저 수정했습니다. 최신 내용을 다시 불러온 뒤 고쳐 주세요.'));
                void Promise.all([fetchList(), invalidateSchedules(queryClient)]);
            } else toast.error(failureMessage(error, '저장 중 오류가 발생했습니다.'));
        } finally {
            savingRef.current = false;
            setIsSaving(false);
        }
    };

    const closeDialog = useCallback(() => {
        if (savingRef.current || deletePendingRef.current) return;
        setIsDialogOpen(false);
        setIsDirty(false);
        validation.setFormErrors({}, false);
    }, [validation]);
    const requestCloseDialog = useDirtyCloseGuard(isDirty, closeDialog);

    const handleDialogOpenChange = (nextOpen: boolean) => {
        if (nextOpen) {
            setIsDialogOpen(true);
            return;
        }
        requestCloseDialog();
    };

    // 403 은 기다리거나 다시 시도해도 풀리지 않는다 — 일시 장애 안내와 재시도 단추 대신 권한 안내를 보인다.
    const fetchForbidden = fetchError !== null && getHttpStatus(fetchError) === 403;

    return (
        <div className="space-y-6 p-6">
            <nav aria-label="현재 위치" className="flex items-center gap-2 text-xs text-muted-foreground">
                <Link href="/smart-toolkit/schedule" className="hover:underline">일정</Link>
                <span aria-hidden="true">/</span>
                <span className="text-foreground font-medium">부서 일정 관리</span>
            </nav>
            <div className="flex justify-between items-center">
                <h1 className="text-2xl font-bold tracking-tight">부서 일정 관리</h1>
                {canCreateSchedule && (
                    <Button
                        onClick={handleCreate}
                        disabled={isSaving || deletingScheduleSn !== null}
                        className="rounded-lg shadow-lg font-bold"
                    >
                        <Plus className="mr-2 h-4 w-4" />
                        일정 등록
                    </Button>
                )}
            </div>

            <KeywordFilter
                label="일정명"
                placeholder="일정명으로 검색하세요"
                value={params.schdlNm ?? ''}
                onSearch={handleSearch}
            />

            <div className="rounded-lg border-2 border-border overflow-hidden shadow-sm bg-card">
                <Table scrollRegionLabel="부서 일정 표 스크롤 영역" scrollHint="표를 좌우로 움직여 장소와 관리 항목을 확인하세요.">
                    <TableHeader className="bg-muted/50">
                        <TableRow>
                            <TableHead className="w-[80px] text-center font-bold">번호</TableHead>
                            <TableHead className="min-w-36 font-bold">일정명</TableHead>
                            <TableHead className="font-bold">일시</TableHead>
                            <TableHead className="font-bold">장소</TableHead>
                            <TableHead className="w-[120px] text-center font-bold">관리</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {permissionPending ? (
                            <TableRow>
                                <TableCell colSpan={5} className="h-32 text-center">
                                    <span className="sr-only">부서 일정을 불러오는 중</span>
                                    <div aria-hidden="true" className="animate-pulse space-y-3 py-4">
                                        <div className="h-4 bg-muted rounded mx-8" />
                                        <div className="h-4 bg-muted rounded mx-8" />
                                        <div className="h-4 bg-muted rounded mx-8" />
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : !canReadSchedules ? (
                            <TableRow>
                                <TableCell colSpan={5} className="h-32 text-center">
                                    <p role="status" className="text-sm text-muted-foreground">
                                        부서 일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
                                    </p>
                                </TableCell>
                            </TableRow>
                        ) : loading ? (
                            <TableRow>
                                <TableCell colSpan={5} className="h-32 text-center">
                                    <span className="sr-only">부서 일정을 불러오는 중</span>
                                    <div aria-hidden="true" className="animate-pulse space-y-3 py-4">
                                        <div className="h-4 bg-muted rounded mx-8" />
                                        <div className="h-4 bg-muted rounded mx-8" />
                                        <div className="h-4 bg-muted rounded mx-8" />
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : fetchError ? (
                            // 조회 실패는 "0건"과 다른 상태다 — 사유를 밝히고 재시도 수단을 준다.
                            <TableRow>
                                <TableCell colSpan={5} className="h-32 text-center">
                                    <div role="alert" className="space-y-3">
                                        <p className="font-bold text-destructive-emphasis">부서 일정 목록을 불러오지 못했습니다.</p>
                                        {/* 전송 오류 원문(Network Error 등)은 사용자 문장이 아니다 — 서버 사유가 없으면 다시 시도 안내(403 은 권한 안내)로 둔다. */}
                                        <p className="text-sm text-muted-foreground">
                                            {fetchForbidden
                                                ? failureMessage(fetchError, '조회할 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')
                                                : failureMessage(fetchError, '잠시 뒤 다시 시도해 주세요.')}
                                        </p>
                                        {fetchForbidden ? null : (
                                            <Button variant="outline" onClick={fetchList} className="rounded-lg font-bold">
                                                다시 시도
                                            </Button>
                                        )}
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : schedules.length === 0 ? (
                                // <tbody> 직속 자식은 <tr> 이어야 한다. TableRow 없이 TableCell 을 두면
                                // 브라우저가 DOM 을 교정하면서 SSR 결과와 어긋나 hydration 오류가 난다.
                                <TableRow>
                                    <TableCell colSpan={5} className="h-32 text-center text-muted-foreground font-bold tracking-tight">
                                        {emptyResultMessage(params.schdlNm ?? '', '등록된 부서 일정이 존재하지 않습니다.')}
                                    </TableCell>
                                </TableRow>
                        ) : (
                            schedules.map((schedule, index) => {
                                const isDeleting = deletingScheduleSn === schedule.schdlSn;
                                return (
                                <TableRow key={schedule.schdlSn} className="hover:bg-muted/50 transition-colors">
                                    <TableCell className="text-center font-mono text-muted-foreground">{((params.page ?? 1) - 1) * pageInfo.size + index + 1}</TableCell>
                                    <TableCell className="font-bold text-foreground">{schedule.schdlNm}</TableCell>
                                    <TableCell className="text-sm font-medium">
                                        {formatYmd(schedule.schdlBgngYmd)}
                                        {schedule.schdlEndYmd && schedule.schdlEndYmd !== schedule.schdlBgngYmd
                                            ? ` ~ ${formatYmd(schedule.schdlEndYmd)}`
                                            : ''}
                                    </TableCell>
                                    <TableCell className="text-sm text-muted-foreground font-medium">{schedule.schdlPlcNm}</TableCell>
                                    <TableCell className="text-center">
                                        {/* [2026-09-26 DIP B4 P5] 등록자·관리자에게만 — 서버 힌트(editable·deletable)로 그린다. */}
                                        <div className="flex justify-center gap-1">
                                            {schedule.editable && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => handleEdit(schedule)}
                                                disabled={isSaving || deletingScheduleSn !== null}
                                                aria-label={`${schedule.schdlNm || '일정'} 수정`}
                                                className="rounded-lg hover:bg-primary/10"
                                            >
                                                <Pencil className="h-4 w-4 text-primary" />
                                            </Button>
                                            )}
                                            {schedule.deletable && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => { void handleDelete(schedule); }}
                                                disabled={isSaving || deletingScheduleSn !== null}
                                                aria-busy={isDeleting || undefined}
                                                aria-label={isDeleting ? `${schedule.schdlNm || '일정'} 삭제 중` : `${schedule.schdlNm || '일정'} 삭제`}
                                                className="rounded-lg hover:bg-destructive/10"
                                            >
                                                {isDeleting
                                                    ? <Loader2 className="h-4 w-4 animate-spin text-destructive-emphasis" aria-hidden="true" />
                                                    : <Trash2 className="h-4 w-4 text-destructive-emphasis" aria-hidden="true" />}
                                            </Button>
                                            )}
                                        </div>
                                    </TableCell>
                                </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
            </div>
            {!permissionPending && canReadSchedules && !loading && !fetchError && (
                <PagePagination
                    total={pageInfo.total}
                    page={params.page ?? 1}
                    size={pageInfo.size}
                    onPageChange={(page) => {
                        setLoading(true);
                        setFetchError(null);
                        setParams((current) => ({ ...current, page, size: pageInfo.size }));
                    }}
                />
            )}

            <Dialog open={isDialogOpen} onOpenChange={handleDialogOpenChange}>
                <DialogContent className="max-w-md rounded-lg border-none shadow-2xl p-8">
                    <DialogHeader>
                        <DialogTitle className="text-2xl font-bold tracking-tight">{editingSchedule ? '일정 수정' : '일정 등록'}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-6 py-4">
                        <FormErrorSummary
                            errors={validation.errors}
                            labels={SCHEDULE_FORM_LABELS}
                            onNavigate={validation.focusError}
                        />
                        <div className="space-y-2">
                            <Label htmlFor="schdlNm" className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                                일정명 <span aria-hidden="true" className="text-destructive-emphasis">*</span><span className="sr-only">(필수)</span>
                            </Label>
                            <Input
                                id="schdlNm"
                                maxLength={300}
                                aria-required="true"
                                {...validation.fieldProps('schdlNm')}
                                className="rounded-lg"
                                value={formData.schdlNm ?? ''}
                                onChange={(e) => {
                                    setIsDirty(true);
                                    setFormData(prev => ({ ...prev, schdlNm: e.target.value }));
                                    validation.clearError('schdlNm');
                                }}
                            />
                            {validation.errors.schdlNm ? <p {...validation.messageProps('schdlNm')} className="text-sm text-destructive-emphasis" /> : null}
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="schdlCn" className="text-xs font-bold text-muted-foreground uppercase tracking-widest">내용</Label>
                            <Textarea
                                id="schdlCn"
                                maxLength={4000}
                                {...validation.fieldProps('schdlCn')}
                                className="rounded-lg min-h-[100px]"
                                value={formData.schdlCn ?? ''}
                                onChange={(e) => {
                                    setIsDirty(true);
                                    setFormData(prev => ({ ...prev, schdlCn: e.target.value }));
                                    validation.clearError('schdlCn');
                                }}
                            />
                            {validation.errors.schdlCn ? <p {...validation.messageProps('schdlCn')} className="text-sm text-destructive-emphasis" /> : null}
                        </div>
                        {/* 날짜 입력. 저장은 'yyyyMMdd'(varchar 8) 이고 input[type=date] 는 'yyyy-MM-dd' 를
                            요구하므로 경계에서 변환한다. 종전에는 입력란 자체가 없어 항상 '오늘' 로만 등록됐다. */}
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label htmlFor="schdlBgngYmd" className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                                    시작일 <span aria-hidden="true" className="text-destructive-emphasis">*</span><span className="sr-only">(필수)</span>
                                </Label>
                                <Input
                                    id="schdlBgngYmd"
                                    type="date"
                                    aria-required="true"
                                    {...validation.fieldProps('schdlBgngYmd')}
                                    className="rounded-lg"
                                    value={ymdToInput(formData.schdlBgngYmd)}
                                    onChange={(e) => {
                                        setIsDirty(true);
                                        setFormData(prev => ({ ...prev, schdlBgngYmd: inputToYmd(e.target.value) }));
                                        validation.clearError('schdlBgngYmd');
                                    }}
                                />
                                {validation.errors.schdlBgngYmd ? <p {...validation.messageProps('schdlBgngYmd')} className="text-sm text-destructive-emphasis" /> : null}
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="schdlEndYmd" className="text-xs font-bold text-muted-foreground uppercase tracking-widest">
                                    종료일 <span aria-hidden="true" className="text-destructive-emphasis">*</span><span className="sr-only">(필수)</span>
                                </Label>
                                <Input
                                    id="schdlEndYmd"
                                    type="date"
                                    aria-required="true"
                                    {...validation.fieldProps('schdlEndYmd')}
                                    className="rounded-lg"
                                    value={ymdToInput(formData.schdlEndYmd)}
                                    onChange={(e) => {
                                        setIsDirty(true);
                                        setFormData(prev => ({ ...prev, schdlEndYmd: inputToYmd(e.target.value) }));
                                        validation.clearError('schdlEndYmd');
                                    }}
                                />
                                {validation.errors.schdlEndYmd ? <p {...validation.messageProps('schdlEndYmd')} className="text-sm text-destructive-emphasis" /> : null}
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor="schdlPlcNm" className="text-xs font-bold text-muted-foreground uppercase tracking-widest">장소</Label>
                            <Input
                                id="schdlPlcNm"
                                maxLength={100}
                                {...validation.fieldProps('schdlPlcNm')}
                                className="rounded-lg"
                                value={formData.schdlPlcNm || ''}
                                onChange={(e) => {
                                    setIsDirty(true);
                                    setFormData(prev => ({ ...prev, schdlPlcNm: e.target.value }));
                                    validation.clearError('schdlPlcNm');
                                }}
                            />
                            {validation.errors.schdlPlcNm ? <p {...validation.messageProps('schdlPlcNm')} className="text-sm text-destructive-emphasis" /> : null}
                        </div>
                    </div>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" disabled={isSaving || deletingScheduleSn !== null} onClick={() => handleDialogOpenChange(false)} className="rounded-lg px-10 font-bold shadow-sm">취소</Button>
                        <Button disabled={isSaving || deletingScheduleSn !== null} aria-busy={isSaving || undefined} onClick={handleSubmit} className="rounded-lg px-10 font-bold shadow-lg shadow-primary/20">
                            {isSaving ? '저장 중…' : '저장'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
