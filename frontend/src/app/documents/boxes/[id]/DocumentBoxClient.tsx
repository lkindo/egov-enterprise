'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Folder, FolderPlus, Upload } from 'lucide-react';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { useToast } from '@/app/components/ui/toast';
import { DocumentFolderDialog } from '@/components/business/docbox/DocumentFolderDialog';
import { DocumentTrashButtons } from '@/components/business/docbox/DocumentTrashButtons';
import { DocumentUploadDialog } from '@/components/business/docbox/DocumentUploadDialog';
import { DocumentUnavailable } from '@/components/business/docbox/DocumentUnavailable';
import { documentColumns } from '@/components/business/docbox/document-columns';
import { BoxUsage, documentMoment, fileSize, folderName, folderPath, ROOT_FOLDER } from '@/components/business/docbox/document-text';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { getHttpStatus, keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { documentKeys, documentService, refreshDocuments, type DocumentBoxView, type DocumentFolder, type DocumentSummary } from '@/services/business/docbox/documentService';

const MAX_DEPTH = 3;
const LIST_DEFAULTS = { view: 'documents', folder: 0, keyword: '', page: 1, size: 20 };
const VIEWS = [{ value: 'documents', label: '문서' }, { value: 'trash', label: '휴지통' }] as const;
const FOLDER_COLUMNS = documentColumns({});
const FOUND_COLUMNS = documentColumns({ folder: true });

const TRASH_COLUMNS: Column<DocumentSummary>[] = [
  { header: '제목', className: 'min-w-[12rem]', accessor: (item) => <Link href={`/documents/${item.kpngDocSn}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.docTtl}</Link> },
  { header: '크기', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{fileSize(item.fileSz)}</span> },
  { header: '지운 때', className: 'w-36', accessor: (item) => <span className="tabular-nums">{documentMoment(item.delDt)}</span> },
  { header: '두는 기한', className: 'w-36', accessor: (item) => <span className="tabular-nums">{documentMoment(item.purgeDt)}</span> },
  { header: '관리', className: 'w-56 text-right', accessor: (item) => <DocumentTrashButtons document={item} /> },
];

/** 문서함 하나의 폴더와 문서. 볼 수 없게 되면 앞서 읽은 문서도 남기지 않는다. */
export default function DocumentBoxClient({ docBoxSn }: { docBoxSn: number }) {
  const returnToList = useReturnToList({ fallback: '/documents', origins: ['/documents'] });
  const view = useQuery({
    queryKey: documentKeys.box(docBoxSn),
    queryFn: () => documentService.getBox(docBoxSn).catch((error: unknown) => {
      if ([403, 404].includes(getHttpStatus(error))) return null;
      throw error;
    }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
  });
  const data = view.data;
  if (data) return <LoadedBox view={data} />;
  return <DocumentUnavailable what="문서함을" reason="없는 문서함이거나, 나와 내 부서에 열려 있지 않습니다." loading={view.isPending} gone={data === null} retrying={view.isFetching} onRetry={() => { void view.refetch(); }} onLeave={returnToList} />;
}

function LoadedBox({ view }: { view: DocumentBoxView }) {
  const { box, folders } = view;
  const { user } = useAuth();
  const [state, setState] = useSessionListState(`docbox:box:${box.docBoxSn}`, LIST_DEFAULTS);
  const [uploading, setUploading] = useState(false);
  const [creating, setCreating] = useState<DocumentFolder | null>(null);
  const root = folders[0];
  // 보던 폴더가 지워졌으면 맨 위로 돌아간다.
  const current = folders.find((folder) => folder.docFldrSn === state.folder) ?? root;
  const trash = state.view === 'trash' && box.writable;
  const { keyword, page, size } = state;
  const everywhere = trash || keyword !== '';
  const docFldrSn = everywhere ? undefined : current?.docFldrSn;
  const queryClient = useQueryClient();
  const scope = [...documentKeys.list, box.docBoxSn, trash, docFldrSn ?? null, keyword, size] as const;
  const documents = useQuery({
    queryKey: [...documentKeys.list, box.docBoxSn, trash, docFldrSn ?? null, keyword, size, page],
    queryFn: () => documentService.search({ docBoxSn: box.docBoxSn, ...(docFldrSn === undefined ? {} : { docFldrSn }), trash, ...(keyword ? { keyword } : {}), page, size }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
    // 앞쪽을 남기는 것은 쪽을 넘길 때만이다. 폴더나 휴지통을 바꾼 사이 앞 목록을 남기면 다른 곳의 문서에 되돌리기나 영구 삭제가 붙는다.
    placeholderData: (previous, query) => (query && String(query.queryKey.slice(0, -1)) === String(scope) ? keepCachedPreviousPageData(queryClient, previous, query) : undefined),
  });
  const recovering = useQueryPageClamp({ query: documents, page, size, keyForPage: (next) => [...documentKeys.list, box.docBoxSn, trash, docFldrSn ?? null, keyword, size, next] as const, onPageChange: (next) => setState({ page: next }) });
  const total = documents.data?.total ?? 0;
  // 어디에 넣을지가 화면에 보일 때만 만든다. 찾는 동안에는 폴더 자리가 보이지 않는다.
  const canCreate = box.writable && !everywhere && canPermission(user, 'DOC_CREATE');

  return (
    <WorkListPage
      title={box.docBoxNm}
      description={box.docBoxExpln || (box.useYn === 'N' ? '사용하지 않는 문서함입니다. 읽고 내려받을 수만 있습니다.' : '폴더를 골라 문서를 보거나, 제목으로 문서함 전체에서 찾습니다.')}
      breadcrumbItems={[{ label: '나의 업무' }, { label: '문서함', href: '/documents' }, { label: box.docBoxNm }]}
      actions={canCreate && current && (
        <>
          {current.fldrDpth < MAX_DEPTH && <Button type="button" size="sm" variant="outline" onClick={() => setCreating(current)}><FolderPlus size={16} aria-hidden="true" /> 폴더 만들기</Button>}
          <Button type="button" size="sm" onClick={() => setUploading(true)}><Upload size={16} aria-hidden="true" /> 문서 올리기</Button>
        </>
      )}
      navigation={box.writable && (
        <div role="group" aria-label="보기" className={SEGMENT_LIST_CLASS}>
          {VIEWS.map((item) => {
            const selected = (item.value === 'trash') === trash;
            return <button key={item.value} type="button" aria-pressed={selected} className={segmentItemClass(selected)} onClick={() => setState({ view: item.value, page: 1 })}>{item.label}</button>;
          })}
        </div>
      )}
      scopeSettings={(
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">쓰는 양 <BoxUsage used={box.usedSz} limit={box.limSz} />{box.writable && ' (휴지통 포함)'}</p>
          {!everywhere && current && <FolderPath box={box.docBoxSn} writable={box.writable} folders={folders} current={current} onOpen={(folder) => setState({ folder: folder.docFldrSn, page: 1 })} />}
        </div>
      )}
      filter={<KeywordFilter label={trash ? '휴지통에서 찾기' : '문서 찾기'} placeholder="문서 제목" maxLength={200} value={keyword} clearable onSearch={(next) => setState({ keyword: next.trim(), page: 1 })} />}
      totalCount={documents.data === undefined ? undefined : total}
    >
      <StandardDataTable
        accessibleLabel={trash ? '휴지통의 문서' : keyword ? '찾은 문서' : `${current ? folderName(current) : ROOT_FOLDER}의 문서`}
        columns={trash ? TRASH_COLUMNS : keyword ? FOUND_COLUMNS : FOLDER_COLUMNS}
        data={documents.data?.list ?? []}
        keyField="kpngDocSn"
        loading={documents.isPending || recovering}
        error={documents.isError ? documents.error : null}
        onRetry={() => { void documents.refetch(); }}
        emptyMessage={emptyResultMessage(keyword, trash ? '휴지통이 비어 있습니다.' : '이 폴더에 문서가 없습니다.')}
        pagination={{
          currentPage: page, totalPages: Math.ceil(total / size), onPageChange: (next) => setState({ page: next }),
          pageSize: size, onPageSizeChange: (next) => setState({ size: next, page: 1 }),
        }}
      />
      {uploading && current && <DocumentUploadDialog initialFolder={current.docFldrSn} folders={folders} onClose={() => setUploading(false)} />}
      {creating && <DocumentFolderDialog docBoxSn={box.docBoxSn} parent={creating} onClose={() => setCreating(null)} />}
    </WorkListPage>
  );
}

/** 지금 폴더의 자리와 그 안의 폴더. 폴더를 누르면 그 안으로 들어간다. */
function FolderPath({ box, writable, folders, current, onOpen }: { box: number; writable: boolean; folders: DocumentFolder[]; current: DocumentFolder; onOpen: (folder: DocumentFolder) => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const [renaming, setRenaming] = useState<DocumentFolder | null>(null);
  const removing = useSingleFlight();
  const path = folderPath(folders, current);
  const parent = path.at(-2);
  const children = folders.filter((folder) => folder.upDocFldrSn === current.docFldrSn);
  const handleRemove = () => removing.run(async () => {
    if (!parent || !await confirm({ title: '폴더 삭제', message: `‘${current.fldrNm}’ 폴더를 지웁니다. 이 폴더에서 휴지통으로 간 문서는 맨 위 폴더로 되돌아옵니다.`, confirmText: '삭제', variant: 'destructive' })) return;
    try {
      await documentService.removeFolder(box, current);
      toast('폴더를 지웠습니다.', 'success');
      onOpen(parent);
    } catch (error) {
      toast(failureMessage(error, '폴더를 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient);
    }
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <nav aria-label="폴더 위치">
          <ol className="flex flex-wrap items-center gap-1 text-sm">
            {path.map((folder, index) => (
              <li key={folder.docFldrSn} className="flex min-w-0 items-center gap-1">
                {index > 0 && <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />}
                {folder === current ? <span aria-current="location" className="font-semibold wrap-anywhere">{folderName(folder)}</span>
                  : <button type="button" className="text-left underline-offset-4 hover:underline wrap-anywhere" onClick={() => onOpen(folder)}>{folderName(folder)}</button>}
              </li>
            ))}
          </ol>
        </nav>
        {writable && parent && (
          <div className="flex flex-wrap gap-2">
            {canPermission(user, 'DOC_UPDATE') && <Button type="button" size="sm" variant="ghost" disabled={removing.pending} onClick={() => setRenaming(current)}>이름 바꾸기</Button>}
            {canPermission(user, 'DOC_DELETE') && <Button type="button" size="sm" variant="ghost" disabled={removing.pending} aria-busy={removing.pending || undefined} onClick={() => { void handleRemove(); }}>폴더 삭제</Button>}
          </div>
        )}
      </div>
      {children.length > 0 && (
        <ul aria-label={`${folderName(current)}의 폴더`} className="flex flex-wrap gap-2">
          {children.map((folder) => (
            <li key={folder.docFldrSn} className="max-w-full">
              <Button type="button" variant="outline" size="sm" className="h-auto max-w-full whitespace-normal text-left" onClick={() => onOpen(folder)}>
                <Folder size={16} aria-hidden="true" className="shrink-0" /> <span className="wrap-anywhere">{folder.fldrNm}</span> <span className="shrink-0 text-muted-foreground tabular-nums">{`${folder.documents}건`}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {renaming && <DocumentFolderDialog docBoxSn={box} parent={parent ?? current} renaming={renaming} onClose={() => setRenaming(null)} />}
    </div>
  );
}
