'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { documentColumns } from '@/components/business/docbox/document-columns';
import { BoxUsage } from '@/components/business/docbox/document-text';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { documentKeys, documentService, type DocumentBox } from '@/services/business/docbox/documentService';

const LIST_DEFAULTS = { keyword: '', page: 1, size: 20 };
const FRAME = {
  title: '문서함',
  description: '부서 문서를 폴더와 버전으로 보관합니다. 나와 내 부서에 열린 문서함만 보입니다.',
  breadcrumbItems: [{ label: '나의 업무' }, { label: '문서함' }],
};
const RESULT_COLUMNS = documentColumns({ box: true, folder: true });

const boxColumns = (canCreate: boolean): Column<DocumentBox>[] => [
  { header: '문서함', className: 'min-w-[12rem]', accessor: (item) => (
    <div className="space-y-0.5">
      <Link href={`/documents/boxes/${item.docBoxSn}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.docBoxNm}</Link>
      {item.docBoxExpln && <p className="line-clamp-2 text-muted-foreground wrap-anywhere">{item.docBoxExpln}</p>}
    </div>
  ) },
  { header: '문서', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{`${item.documents.toLocaleString('ko-KR')}건`}</span> },
  { header: '쓰는 양', className: 'w-44', accessor: (item) => <BoxUsage used={item.usedSz} limit={item.limSz} /> },
  { header: '할 수 있는 일', className: 'w-32', accessor: (item) => (item.useYn === 'N' ? <Badge variant="outline">사용 안 함</Badge> : item.writable && canCreate ? '읽고 올리기' : '읽기') },
];

/** 볼 수 있는 문서함. 검색어를 넣으면 모든 문서함의 문서를 제목으로 찾는다. */
export default function DocumentBoxesClient() {
  const [state, setState] = useSessionListState('docbox:list', LIST_DEFAULTS);
  const filter = <KeywordFilter label="문서 찾기" placeholder="문서 제목" maxLength={200} value={state.keyword} clearable onSearch={(next) => setState({ keyword: next.trim(), page: 1 })} />;
  if (state.keyword) return <DocumentResults keyword={state.keyword} page={state.page} size={state.size} filter={filter} onChange={setState} />;
  return <Boxes filter={filter} />;
}

function Boxes({ filter }: { filter: React.ReactNode }) {
  const { user } = useAuth();
  const boxes = useQuery({
    queryKey: documentKeys.boxes,
    queryFn: () => documentService.getBoxes(),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  return (
    <WorkListPage {...FRAME} totalCount={boxes.data?.length} filter={filter}>
      <StandardDataTable
        accessibleLabel="문서함 목록"
        columns={boxColumns(canPermission(user, 'DOC_CREATE'))}
        data={boxes.data ?? []}
        keyField="docBoxSn"
        loading={boxes.isPending}
        error={boxes.isError ? boxes.error : null}
        onRetry={() => { void boxes.refetch(); }}
        emptyMessage="볼 수 있는 문서함이 없습니다. 필요하면 문서함 관리자에게 열어 달라고 해 주세요."
      />
    </WorkListPage>
  );
}

function DocumentResults({ keyword, page, size, filter, onChange }: {
  keyword: string; page: number; size: number; filter: React.ReactNode; onChange: (next: Partial<typeof LIST_DEFAULTS>) => void;
}) {
  const documents = useQuery({
    queryKey: [...documentKeys.list, 'everywhere', keyword, size, page],
    queryFn: () => documentService.search({ trash: false, keyword, page, size }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({ query: documents, page, size, keyForPage: (next) => [...documentKeys.list, 'everywhere', keyword, size, next] as const, onPageChange: (next) => onChange({ page: next }) });
  const total = documents.data?.total ?? 0;
  return (
    <WorkListPage {...FRAME} totalCount={documents.data === undefined ? undefined : total} filter={filter}>
      <StandardDataTable
        accessibleLabel="찾은 문서"
        columns={RESULT_COLUMNS}
        data={documents.data?.list ?? []}
        keyField="kpngDocSn"
        loading={documents.isPending || recovering}
        error={documents.isError ? documents.error : null}
        onRetry={() => { void documents.refetch(); }}
        emptyMessage={emptyResultMessage(keyword, '문서가 없습니다.')}
        pagination={{
          currentPage: page, totalPages: Math.ceil(total / size), onPageChange: (next) => onChange({ page: next }),
          pageSize: size, onPageSizeChange: (next) => onChange({ size: next, page: 1 }),
        }}
      />
    </WorkListPage>
  );
}
