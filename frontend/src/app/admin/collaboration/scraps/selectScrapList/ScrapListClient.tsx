'use client';

import React from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { ScrapFormDialog, type ScrapFormValues } from '../ScrapFormDialog';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Scrap } from '@/services/business/user/ScrapService';
import { scrapMutationOptions, scrapQueryOptions } from '@/queries/scrap-query-options';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { Button } from "@/components/ui/button";
import { Plus, Pencil, Trash2, ExternalLink, RefreshCcw } from "lucide-react";
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { parseScrapUrl } from '../scrap-url';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { failureMessage } from '@/lib/safe-error-log';

export { parseScrapUrl } from '../scrap-url';

const DEFAULT_PAGE_UNIT = 10;

/**
 * A1(조회형 목록) archetype 이행 — docs/02-architecture/work-screen-grammar-catalog.md §5 A1.
 *
 * 종전에는 Card + 그라데이션 헤더 + 장식 카운트 칩이 표를 감싸고, 총 건수가 상단 칩과 표 하단
 * 요약에 두 번 나왔다. 셸로 옮기면서 장식을 걷어내고 총 건수 출처를 툴바 한 곳으로 모았으며,
 * A1 필수인 열 정렬과 페이지당 건수 선택을 채웠다.
 */
const ScrapListClient = () => {
    const { user } = useAuth();
    const canCreate = canPermission(user, 'SCRAP_CREATE');
    const canUpdate = canPermission(user, 'SCRAP_UPDATE');
    const canDelete = canPermission(user, 'SCRAP_DELETE');
    const { toast } = useToast();
    const confirm = useConfirm();
    const queryClient = useQueryClient();
    const [pageNo, setPageNo] = React.useState(1);
    const [pageUnit, setPageUnit] = React.useState(DEFAULT_PAGE_UNIT);
    const deleteFlight = useSingleFlight<number>();
    const [formMode, setFormMode] = React.useState<'create' | 'edit' | null>(null);
    const [editTarget, setEditTarget] = React.useState<{ scrapSn: number; values: ScrapFormValues } | null>(null);

    const openEdit = (item: Scrap) => {
        if (item.scrapSn == null) return;
        setEditTarget({
            scrapSn: item.scrapSn,
            values: {
                editToken: item.editToken,
                scrapNm: item.scrapNm ?? '',
                scrapUrl: item.scrapUrl ?? '',
                scrapExpln: item.scrapExpln ?? '',
            },
        });
        setFormMode('edit');
    };

    // 백엔드(ScrapApiController)는 page(1부터)·size 를 읽는다(ADR-0036).
    const { data, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = useQuery(
        scrapQueryOptions.list({ page: pageNo, size: pageUnit }),
    );

    const list: Scrap[] = data?.list ?? [];
    const totalCount = data?.total ?? 0;
    const totalPages = data?.totalPage ?? 0;

    const deleteMutation = useMutation({
        ...scrapMutationOptions.remove(queryClient),
        onSuccess: () => {
            toast('스크랩이 삭제되었습니다.', 'success');
        },
        onError: (error: Error) => {
            toast(failureMessage(error, '삭제에 실패했습니다.'), 'error');
        },
    });

    /** [P1-9] native confirm → useConfirm. 본문에 대상 스크랩명을 노출한다. */
    const handleDelete = async (item: Scrap) => {
        const { scrapSn } = item;
        if (!scrapSn) return;
        await deleteFlight.runFor(scrapSn, async () => {
            const ok = await confirm({
                title: '스크랩 삭제',
                message: `'${item.scrapNm ?? '제목 없음'}' 스크랩을 삭제합니다. 삭제한 항목은 복구할 수 없습니다.`,
                confirmText: '삭제',
                variant: 'destructive',
            });
            if (!ok) return;
            try {
                await deleteMutation.mutateAsync(scrapSn);
            } catch {
                // mutation onError가 사용자 안내를 소유한다. 목록과 선택 상태는 그대로 둔다.
            }
        });
    };

    const columns: Column<Scrap>[] = [
        {
            header: '번호',
            accessor: (_, index) => (
                <span className="font-mono text-xs font-bold text-muted-foreground">
                    {totalCount - ((pageNo - 1) * pageUnit) - (index ?? 0)}
                </span>
            ),
            className: 'w-20 text-center'
        },
        {
            header: '스크랩명',
            accessor: (item) => canUpdate ? (
                <button
                    type="button"
                    onClick={() => openEdit(item)}
                    className="font-bold text-foreground hover:text-primary transition-colors text-left"
                >
                    {item.scrapNm}
                </button>
            ) : item.scrapNm,
            sortKey: 'scrapNm',
            className: 'w-[220px] break-keep'
        },
        {
            header: 'URL / 설명',
            accessor: (item) => {
                const parsed = parseScrapUrl(item.scrapUrl);
                const targetUnavailable = item.targetAvailable === false;
                const displayUrl = (item.scrapUrl?.length ?? 0) > 70
                    ? `${item.scrapUrl?.substring(0, 70)}...`
                    : item.scrapUrl;

                return (
                    <div className="flex flex-col gap-1 py-1">
                        {parsed && !targetUnavailable ? (
                            parsed.isInternal ? (
                                <Link
                                    href={parsed.resolvedHref}
                                    className="text-sm text-hub-blue hover:underline flex items-center gap-1.5 font-medium group/link"
                                >
                                    {displayUrl}
                                </Link>
                            ) : (
                                <a
                                    href={parsed.resolvedHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-sm text-hub-blue hover:underline flex items-center gap-1.5 font-medium group/link"
                                >
                                    {displayUrl}
                                    <ExternalLink className="w-3.5 h-3.5 opacity-0 group-hover/link:opacity-100 transition-opacity" />
                                </a>
                            )
                        ) : (
                            <span className="text-sm text-muted-foreground font-medium">
                                {(parsed ? displayUrl : item.scrapUrl) || 'URL 없음'}
                            </span>
                        )}
                        {targetUnavailable ? (
                            <span className="text-xs font-semibold text-destructive-emphasis">
                                원본 글을 지금은 열 수 없습니다(삭제·비공개 전환·게시 기간 종료 등).
                            </span>
                        ) : null}
                        <span className="text-sm text-muted-foreground font-medium truncate max-w-[360px]">
                            {item.scrapExpln || '설명 없음'}
                        </span>
                    </div>
                );
            }
        },
        {
            header: '등록일',
            accessor: (item) => (
                <span className="whitespace-nowrap text-sm text-muted-foreground font-medium tabular-nums">{item.crtDt?.substring(0, 10)}</span>
            ),
            sortKey: 'crtDt',
            className: 'w-28 whitespace-nowrap text-center'
        },
    ];
    if (canUpdate || canDelete) {
        columns.push({
            header: '관리',
            accessor: (item) => (
                <div className="flex items-center md:justify-center gap-1">
                    {canUpdate && (
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${item.scrapNm ?? '스크랩'} 수정`}
                            disabled={deleteFlight.pendingKey !== null}
                            onClick={() => openEdit(item)}
                            className="text-muted-foreground hover:text-primary hover:bg-primary/10 transition-all"
                        >
                            <Pencil className="w-4 h-4" />
                        </Button>
                    )}
                    {canDelete && (
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${item.scrapNm ?? '스크랩'} ${deleteFlight.pendingKey === item.scrapSn ? '삭제 중' : '삭제'}`}
                            aria-busy={deleteFlight.pendingKey === item.scrapSn || undefined}
                            disabled={deleteFlight.pendingKey !== null}
                            onClick={() => { void handleDelete(item); }}
                            className="text-muted-foreground hover:text-destructive-emphasis hover:bg-destructive/10 transition-all"
                        >
                            <Trash2 className="w-4 h-4" />
                        </Button>
                    )}
                </div>
            ),
            className: 'w-[100px] text-center'
        });
    }

    return (
        <WorkListPage
            title="스크랩 목록"
            description="나중에 다시 볼 중요한 페이지와 정보를 관리합니다."
            // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다 — 숫자를 찍으면 빈 결과와 구분되지 않는다.
            // 받은 값이 없을 때(첫 조회 중·오프라인 멈춤)도 같다 — isLoading 은 오프라인 멈춤에서 false 다.
            totalCount={isError || data === undefined ? undefined : totalCount}
            actions={
                <>
                    <Button
                        variant="outline"
                        size="sm"
                        aria-label="스크랩 목록 새로고침"
                        onClick={() => { void refetch(); }}
                        className="gap-2"
                    >
                        <RefreshCcw className="w-4 h-4" aria-hidden="true" />
                        새로고침
                    </Button>
                    {canCreate && (
                        <Button size="sm" className="gap-2" onClick={() => { setEditTarget(null); setFormMode('create'); }}>
                            <Plus className="w-4 h-4" aria-hidden="true" /> 신규 등록
                        </Button>
                    )}
                </>
            }
        >
            <StandardDataTable<Scrap>
                accessibleLabel="스크랩 목록"
                columns={columns}
                data={list}
                keyField="scrapSn"
                loading={isListPending}
                refreshing={isPlaceholderData && isFetching}
                error={isError ? (error as Error) : null}
                onRetry={() => { void refetch(); }}
                emptyMessage="저장된 스크랩이 없습니다. 유익한 정보를 저장해보세요."
                pagination={{
                    currentPage: pageNo,
                    totalPages,
                    onPageChange: setPageNo,
                    // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
                    pageSize: pageUnit,
                    onPageSizeChange: (size) => {
                        setPageUnit(size);
                        setPageNo(1);
                    },
                }}
            />
            {formMode && (formMode === 'edit' ? canUpdate : canCreate) ? (
                <ScrapFormDialog
                    isOpen
                    mode={formMode}
                    scrapSn={editTarget?.scrapSn}
                    initialValues={editTarget?.values}
                    onClose={() => { setFormMode(null); setEditTarget(null); }}
                    // 저장 후 목록만 다시 읽는다 — 현재 페이지가 보존되는 것이 이 이행의 실질이다.
                    onSaved={() => { void refetch(); }}
                />
            ) : null}
        </WorkListPage>
    );
};

export default ScrapListClient;
