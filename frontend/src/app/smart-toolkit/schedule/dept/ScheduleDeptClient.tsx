'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import Link from 'next/link';

import { Button } from "@/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Loader2, Pencil,  Trash2,  Plus } from "lucide-react";
import { useQueryClient } from '@tanstack/react-query';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { invalidateSchedules } from '../schedule-query-keys';
import { getDeptScheduleList } from '@/services/business/schedule/deptScheduleService';
import { DeptSchedule, ScheduleSearchParams } from '@/types/business/schedule';
import { ScheduleCreateDialog } from '@/components/business/schedule/ScheduleCreateDialog';
import { ScheduleDeleteDialog, ScheduleEditDialog, useScheduleEditor } from '@/components/business/schedule/ScheduleEditor';
import { ScheduleWhen } from '@/components/business/schedule/ScheduleDetail';
import { todayStorageYmd } from '@/lib/format-date';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { PagePagination } from '@/components/common/PagePagination';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';

/** 조회 실패 사유를 Error 로 정규화한다(목록 영역에 그대로 노출하기 위함). */
const toError = (value: unknown): Error => {
    if (value instanceof Error) return value;
    if (typeof value === 'string' && value) return new Error(value);
    return new Error('부서 일정 목록을 불러오지 못했습니다.');
};

export default function ScheduleDeptClient() {
    const queryClient = useQueryClient();
    const { user, loading: permissionPending } = useAuth();
    const canReadSchedules = canPermission(user, 'SCHEDULE_READ');
    // 등록 단추는 등록 기능 권한으로 보인다. 수정·삭제는 서버가 준 값(editable·deletable)과 기능 권한을 함께 본다(useScheduleEditor).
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
    if (prevAuthKey !== authKey) {
        setPrevAuthKey(authKey);
        setSchedules([]);
        setFetchError(null);
        setPageInfo({ total: 0, size: 10 });
        setLoading(canReadSchedules);
    }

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

    // 이 목록은 부서 공유 일정만 보이므로 등록·수정도 부서 공유로 고정한다.
    const refresh = () => Promise.all([fetchList(), invalidateSchedules(queryClient)]);
    const editor = useScheduleEditor({ departmentOnly: true, onChanged: refresh });
    const [createYmd, setCreateYmd] = useState<string | null>(null);
    const isBusy = editor.pendingAction !== null || editor.editing !== null || editor.removing !== null || createYmd !== null;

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
                        onClick={() => setCreateYmd(todayStorageYmd())}
                        disabled={isBusy}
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
                                const isDeleting = editor.pendingAction?.type === 'delete' && editor.pendingAction.id === schedule.schdlSn;
                                return (
                                <TableRow key={schedule.schdlSn} className="hover:bg-muted/50 transition-colors">
                                    <TableCell className="text-center font-mono text-muted-foreground">{((params.page ?? 1) - 1) * pageInfo.size + index + 1}</TableCell>
                                    <TableCell className="font-bold text-foreground">{schedule.schdlNm}</TableCell>
                                    <TableCell className="font-medium"><ScheduleWhen schedule={schedule} /></TableCell>
                                    <TableCell className="text-sm text-muted-foreground font-medium">{schedule.schdlPlcNm}</TableCell>
                                    <TableCell className="text-center">
                                        {/* 등록자·관리자에게만 보인다. */}
                                        <div className="flex justify-center gap-1">
                                            {editor.canEdit(schedule) && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => { void editor.openEdit(schedule); }}
                                                disabled={isBusy}
                                                aria-busy={editor.pendingAction?.type === 'open' && editor.pendingAction.id === schedule.schdlSn || undefined}
                                                aria-label={`${schedule.schdlNm || '일정'} 수정`}
                                                className="rounded-lg hover:bg-primary/10"
                                            >
                                                <Pencil className="h-4 w-4 text-primary" />
                                            </Button>
                                            )}
                                            {editor.canRemove(schedule) && (
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => { void editor.handleRemove(schedule); }}
                                                disabled={isBusy}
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

            <ScheduleEditDialog editor={editor} />
            <ScheduleDeleteDialog editor={editor} />
            <ScheduleCreateDialog defaultYmd={createYmd} departmentOnly onClose={() => setCreateYmd(null)} onCreated={refresh} />
        </div>
    );
}
