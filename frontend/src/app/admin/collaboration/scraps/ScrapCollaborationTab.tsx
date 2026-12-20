'use client';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { failureMessage } from '@/lib/safe-error-log';
import type { Scrap } from '@/services/business/user/ScrapService';
import { scrapKeys, scrapMutationOptions, scrapQueryOptions } from '@/queries/scrap-query-options';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { CollaborationHubFrame } from '@/app/admin/collaboration/collaboration-hub-frame';
import { ScrapFormDialog, type ScrapFormValues } from './ScrapFormDialog';
import { parseScrapUrl } from './scrap-url';

const DEFAULT_PAGE_SIZE = 10;

/**
 * 협업 허브의 스크랩 탭(스크랩 소유 hub-tabs-collaboration 기여의 뷰, 허브 분해 H1). 내 스크랩을 조회하고, 등록·수정·삭제는 목록 위 모달로 한다.
 * 스크랩 API 는 검색 파라미터가 없어 조회 조건 칸을 두지 않는다 — 동작하지 않는 입력을 만들지 않는다.
 */
export function ScrapCollaborationTab() {
  const { user } = useAuth();
  const canCreate = canPermission(user, 'SCRAP_CREATE');
  const canUpdate = canPermission(user, 'SCRAP_UPDATE');
  const canDelete = canPermission(user, 'SCRAP_DELETE');
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const deleteFlight = useSingleFlight<number>();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const scrapsQuery = useQuery(scrapQueryOptions.list({ page, size: pageSize }));
  const keyForPage = useCallback((targetPage: number) => scrapKeys.list({ page: targetPage, size: pageSize }), [pageSize]);
  const recovering = useQueryPageClamp({ query: scrapsQuery, page, size: pageSize, keyForPage, onPageChange: setPage });
  const scraps: Scrap[] = scrapsQuery.data?.list ?? [];
  const totalPages = Math.max(1, scrapsQuery.data?.totalPage ?? 1);

  const [scrapFormMode, setScrapFormMode] = useState<'create' | 'edit' | null>(null);
  const [scrapEditTarget, setScrapEditTarget] = useState<{ scrapSn: number; values: ScrapFormValues } | null>(null);

  const deleteMutation = useMutation({
    ...scrapMutationOptions.remove(queryClient),
    onSuccess: () => toast('스크랩이 삭제되었습니다.', 'success'),
    onError: (err: Error) => toast(failureMessage(err, '삭제에 실패했습니다.'), 'error'),
  });

  const handleDelete = useCallback(async (item: Scrap) => {
    const { scrapSn } = item;
    if (!scrapSn || !canDelete) return;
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
        // mutation onError가 사용자 안내를 소유한다.
      }
    });
  }, [canDelete, confirm, deleteFlight, deleteMutation]);

  const openScrapEdit = useCallback((item: Scrap) => {
    if (item.scrapSn == null) return;
    setScrapEditTarget({
      scrapSn: item.scrapSn,
      values: {
        editToken: item.editToken,
        scrapNm: item.scrapNm ?? '',
        scrapUrl: item.scrapUrl ?? '',
        scrapExpln: item.scrapExpln ?? '',
      },
    });
    setScrapFormMode('edit');
  }, []);

  /** 조회 실패를 "데이터 없음"으로 위장하지 않기 위해 테이블에 그대로 전달한다(P1-1). */
  const tableError = scrapsQuery.error as Error | null;
  const refetch = scrapsQuery.refetch;
  const handleRetry = useCallback(() => { void refetch(); }, [refetch]);

  const columns: Column<Scrap>[] = useMemo(() => {
    const cols: Column<Scrap>[] = [
      {
        header: '번호',
        accessor: (_, index) => <span className="font-mono text-xs font-bold text-muted-foreground">{(((page - 1) * pageSize) + (index ?? 0) + 1).toString().padStart(2, '0')}</span>,
        className: 'w-20 text-center',
      },
      {
        header: '스크랩 제목',
        accessor: (item) => {
          const parsed = parseScrapUrl(item.scrapUrl);
          return (
            <div className="min-w-0">
              <span className="block truncate text-sm font-bold text-foreground group-hover:text-primary transition-colors tracking-tight">{item.scrapNm}</span>
              {parsed && <span className="block truncate text-xs text-muted-foreground">{item.scrapUrl}</span>}
            </div>
          );
        },
      },
      {
        header: '등록일자',
        accessor: (item) => <span className="text-xs font-bold text-muted-foreground tabular-nums tracking-tighter">{item.crtDt?.substring(0, 10)}</span>,
        className: 'w-48',
      },
    ];
    if (canDelete) {
      cols.push({
        header: '관리',
        className: 'w-20 text-center',
        accessor: (item) => (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${item.scrapNm ?? '스크랩'} ${deleteFlight.pendingKey === item.scrapSn ? '삭제 중' : '삭제'}`}
            aria-busy={deleteFlight.pendingKey === item.scrapSn || undefined}
            disabled={deleteFlight.pendingKey !== null}
            onClick={(event) => { event.stopPropagation(); void handleDelete(item); }}
            className="text-muted-foreground hover:text-destructive-emphasis"
          >
            <Trash2 className="size-4" aria-hidden="true" />
          </Button>
        ),
      });
    }
    return cols;
  }, [canDelete, deleteFlight.pendingKey, handleDelete, page, pageSize]);

  return (
    <CollaborationHubFrame
      description="내가 저장한 스크랩을 조회합니다. 전체 목록에서 원본 링크와 설명을 확인할 수 있습니다."
      totalCount={tableError ? undefined : scrapsQuery.data?.total}
      primaryAction={canCreate && (
        <Button size="sm" onClick={() => { setScrapEditTarget(null); setScrapFormMode('create'); }}>
          <Plus size={16} aria-hidden="true" /> 스크랩 등록
        </Button>
      )}
      toolbarActions={
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/collaboration/scraps/selectScrapList">스크랩 전체 목록</Link>
          </Button>
          <Button variant="outline" size="sm" aria-label="현재 목록 새로고침" onClick={handleRetry}>
            <RefreshCcw size={16} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <StandardDataTable<Scrap>
        accessibleLabel="스크랩 목록"
        columns={columns}
        data={scraps}
        keyField="scrapSn"
        loading={scrapsQuery.isLoading || recovering}
        error={tableError}
        onRetry={handleRetry}
        {...(canUpdate ? {
          onRowClick: openScrapEdit,
          rowActionLabel: (item: Scrap) => `${item.scrapNm || `${item.scrapSn}번`} 스크랩 열기`,
          rowActionText: '스크랩 열기',
        } : { onRowClick: undefined })}
        emptyMessage="저장된 스크랩이 없습니다."
        pagination={{
          currentPage: page,
          totalPages,
          onPageChange: setPage,
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
        }}
      />
      {scrapFormMode && (scrapFormMode === 'edit' ? canUpdate : canCreate) ? (
        <ScrapFormDialog
          isOpen
          mode={scrapFormMode}
          scrapSn={scrapEditTarget?.scrapSn}
          initialValues={scrapEditTarget?.values}
          onClose={() => { setScrapFormMode(null); setScrapEditTarget(null); }}
          onSaved={() => { setScrapFormMode(null); setScrapEditTarget(null); }}
        />
      ) : null}
    </CollaborationHubFrame>
  );
}
