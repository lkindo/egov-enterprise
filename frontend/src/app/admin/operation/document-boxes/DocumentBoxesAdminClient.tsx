'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { DocumentBoxFormDialog } from '@/components/business/docbox/DocumentBoxFormDialog';
import { DocumentBoxInfoDialog } from '@/components/business/docbox/DocumentBoxInfoDialog';
import { BoxUsage } from '@/components/business/docbox/document-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { documentKeys, documentService, type ManagedDocumentBox, type ManagedDocumentBoxDetail } from '@/services/business/docbox/documentService';

/**
 * 고른 문서함을 지금 상태로 읽어, 수정 권한이 있으면 고치는 창으로 없으면 읽는 창으로 연다. 연 뒤에는 다시 읽혀도 폼을 바꾸지 않는다 — 거절된 저장이 목록을
 * 다시 읽을 때 고치던 내용이 사라지지 않고, 그 사이 바뀐 대상은 처음 읽은 버전이 409 로 막는다.
 */
function BoxOpening({ docBoxSn, editable, onClose }: { docBoxSn: number; editable: boolean; onClose: () => void }) {
  const detail = useQuery({
    queryKey: documentKeys.managedDetail(docBoxSn),
    queryFn: () => documentService.getManagedBox(docBoxSn),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    throwOnError: false,
  });
  const [opened, setOpened] = useState<ManagedDocumentBoxDetail | null>(null);
  if (!opened && detail.data && !detail.isFetching) setOpened(detail.data);
  if (opened) return editable ? <DocumentBoxFormDialog box={opened} onClose={onClose} /> : <DocumentBoxInfoDialog box={opened} onClose={onClose} />;
  return (
    <StandardModal isOpen onClose={onClose} title={editable ? '문서함 수정' : '문서함 정보'} maxWidth="lg">
      {detail.isError ? <ErrorStateDisplay error={detail.error} onRetry={() => { void detail.refetch(); }} />
        : <p role="status" className="py-8 text-center text-sm text-muted-foreground">문서함을 불러오는 중입니다…</p>}
    </StandardModal>
  );
}

/** 문서함의 볼 사람과 저장 한도. 문서의 제목과 내용은 보이지 않는다. */
export default function DocumentBoxesAdminClient() {
  const { user } = useAuth();
  const canUpdate = canPermission(user, 'DOC_BOX_UPDATE');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [opening, setOpening] = useState<number | 'new' | null>(null);
  const boxes = useQuery({
    queryKey: [...documentKeys.managed, page, pageSize],
    queryFn: () => documentService.getManagedBoxes({ page, size: pageSize }),
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({
    query: boxes, page, size: pageSize, keyForPage: (next) => [...documentKeys.managed, next, pageSize] as const, onPageChange: setPage,
  });
  const total = boxes.data?.total ?? 0;

  const columns: Column<ManagedDocumentBox>[] = [
    { header: '문서함', className: 'min-w-[10rem]', accessor: (item) => <span className="font-medium text-foreground wrap-anywhere">{item.docBoxNm}</span> },
    { header: '대상', className: 'w-24', accessor: (item) => (item.targets > 0 ? `${item.targets}곳` : <Badge variant="warning-soft">볼 사람 없음</Badge>) },
    { header: '문서(휴지통 포함)', className: 'w-36 text-right', accessor: (item) => <span className="tabular-nums">{`${item.documents.toLocaleString('ko-KR')}건`}</span> },
    { header: '쓰는 양', className: 'w-44', accessor: (item) => <BoxUsage used={item.usedSz} limit={item.limSz} /> },
    { header: '사용 여부', className: 'w-28', accessor: (item) => (item.useYn === 'Y' ? '사용' : <Badge variant="outline">사용 안 함</Badge>) },
    { header: canUpdate ? '관리' : '상세', className: 'w-24 text-right', accessor: (item) => (
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpening(item.docBoxSn)}><span className="sr-only">{item.docBoxNm}</span> {canUpdate ? '수정' : '보기'}</Button>
    ) },
  ];

  return (
    <WorkListPage
      title="문서함 관리"
      description="문서함을 만들고 볼 사람과 저장 한도를 정합니다. 문서의 제목과 내용은 보이지 않습니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '업무 지원' }, { label: '문서함 관리' }]}
      totalCount={boxes.data === undefined ? undefined : total}
      actions={canPermission(user, 'DOC_BOX_CREATE') && <Button type="button" size="sm" onClick={() => setOpening('new')}><Plus size={16} aria-hidden="true" /> 문서함 등록</Button>}
    >
      <StandardDataTable
        accessibleLabel="문서함 관리 목록"
        columns={columns}
        data={boxes.data?.list ?? []}
        keyField="docBoxSn"
        loading={boxes.isPending || recovering}
        error={boxes.isError ? boxes.error : null}
        onRetry={() => { void boxes.refetch(); }}
        emptyMessage="등록된 문서함이 없습니다."
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / pageSize),
          onPageChange: setPage,
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
        }}
      />
      {opening === 'new' && <DocumentBoxFormDialog onClose={() => setOpening(null)} />}
      {typeof opening === 'number' && <BoxOpening key={opening} docBoxSn={opening} editable={canUpdate} onClose={() => setOpening(null)} />}
    </WorkListPage>
  );
}
