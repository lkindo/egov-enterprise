'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Upload } from 'lucide-react';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { DocumentEditDialog } from '@/components/business/docbox/DocumentEditDialog';
import { DocumentTrashButtons } from '@/components/business/docbox/DocumentTrashButtons';
import { DocumentUnavailable } from '@/components/business/docbox/DocumentUnavailable';
import { DocumentVersionDialog } from '@/components/business/docbox/DocumentVersionDialog';
import { DocumentVersions } from '@/components/business/docbox/DocumentVersions';
import { documentMoment, folderPathName } from '@/components/business/docbox/document-text';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { useReturnToList } from '@/lib/navigation/use-return-to-list';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { documentKeys, documentService, refreshDocuments, type DocumentDetail } from '@/services/business/docbox/documentService';

const MAX_VERSIONS = 50;

/** 문서 하나와 그 버전. */
export default function DocumentDetailClient({ kpngDocSn }: { kpngDocSn: number }) {
  const returnToList = useReturnToList({ fallback: '/documents', origins: ['/documents', '/documents/boxes/*'] });
  const [removed, setRemoved] = useState(false);
  const detail = useQuery({
    queryKey: documentKeys.detail(kpngDocSn),
    // 볼 수 없게 된 문서는 값(null)으로 남긴다. 오류로 두면 그 뒤에 잠시 읽지 못했을 때 앞서 읽은 내용이 다시 나온다.
    queryFn: () => documentService.get(kpngDocSn).catch((error: unknown) => {
      if ([403, 404].includes(getHttpStatus(error))) return null;
      throw error;
    }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    throwOnError: false,
    enabled: !removed,
  });
  const document = detail.data;
  if (document && !removed) return <LoadedDocument document={document} onLeave={returnToList} onPurged={() => { setRemoved(true); returnToList(); }} />;
  return <DocumentUnavailable what="문서를" reason="없는 문서이거나, 그 문서함이 나와 내 부서에 열려 있지 않습니다." loading={removed || detail.isPending} gone={document === null} retrying={detail.isFetching} onRetry={() => { void detail.refetch(); }} onLeave={returnToList} />;
}

function LoadedDocument({ document, onLeave, onPurged }: { document: DocumentDetail; onLeave: () => void; onPurged: () => void }) {
  const view = useQuery({ queryKey: documentKeys.box(document.docBoxSn), queryFn: () => documentService.getBox(document.docBoxSn), staleTime: 0, throwOnError: false });
  const folders = view.data?.folders ?? [];
  const folder = folders.find((candidate) => candidate.docFldrSn === document.docFldrSn);
  const facts: [string, React.ReactNode][] = [
    ['문서함', <Link key="box" href={`/documents/boxes/${document.docBoxSn}`} className="underline-offset-4 hover:underline">{document.docBoxNm}</Link>],
    ['폴더', folder ? folderPathName(folders, folder) : '-'],
    ['버전', `${document.verSeq}`],
    ['설명', document.docCn || '-'],
  ];
  return (
    <div className="mx-auto max-w-5xl space-y-8 p-6 md:p-10">
      <PageBreadcrumbSlot items={[{ label: '나의 업무' }, { label: '문서함', href: '/documents' }, { label: document.docBoxNm, href: `/documents/boxes/${document.docBoxSn}` }, { label: '문서 상세' }]} currentLabel="문서 상세" />
      <header className="space-y-3">
        <h1 className="text-xl font-bold wrap-anywhere">{document.docTtl}</h1>
        {document.delDt ? (
          <div className="space-y-3 rounded-md border border-warning/40 bg-warning/10 p-4 text-sm">
            <p>{`휴지통에 있는 문서입니다. ${documentMoment(document.purgeDt)}이 지나면 모든 버전의 파일까지 저절로 지워집니다. 휴지통에 있는 동안에는 내려받을 수 없습니다.`}</p>
            {document.writable && <DocumentTrashButtons document={document} onPurged={onPurged} />}
          </div>
        ) : document.writable && <DocumentActions document={document} folders={folders} />}
      </header>
      <dl className="grid gap-x-8 gap-y-3 rounded-md border border-border p-4 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="flex gap-3">
            <dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <DocumentVersions versions={document.versions} />
      <Button type="button" variant="ghost" onClick={onLeave}><ArrowLeft size={16} aria-hidden="true" /> 목록으로</Button>
    </div>
  );
}

function DocumentActions({ document, folders }: { document: DocumentDetail; folders: React.ComponentProps<typeof DocumentEditDialog>['folders'] }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const [opened, setOpened] = useState<'version' | 'edit' | null>(null);
  const discarding = useSingleFlight();
  const canUpdate = canPermission(user, 'DOC_UPDATE');
  const full = document.verSeq >= MAX_VERSIONS;
  const handleDiscard = () => discarding.run(async () => {
    if (!await confirm({ title: '문서 지우기', message: '문서를 휴지통으로 옮깁니다. 30일 동안 되돌릴 수 있고, 그 뒤에는 모든 버전의 파일까지 지워집니다.', confirmText: '휴지통으로', variant: 'destructive' })) return;
    try {
      await documentService.discard(document.kpngDocSn, document.version);
      toast('문서를 휴지통으로 옮겼습니다.', 'success');
    } catch (error) {
      toast(failureMessage(error, '문서를 지우지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      await refreshDocuments(queryClient);
    }
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canUpdate && <Button type="button" size="sm" disabled={full || discarding.pending} aria-describedby={full ? 'document-version-limit' : undefined} onClick={() => setOpened('version')}><Upload size={16} aria-hidden="true" /> 새 버전 올리기</Button>}
      {canUpdate && <Button type="button" size="sm" variant="outline" disabled={folders.length === 0 || discarding.pending} onClick={() => setOpened('edit')}>고치기</Button>}
      {canPermission(user, 'DOC_DELETE') && <Button type="button" size="sm" variant="outline" disabled={discarding.pending} aria-busy={discarding.pending || undefined} onClick={() => { void handleDiscard(); }}>지우기</Button>}
      {canUpdate && full && <p id="document-version-limit" className="text-sm text-muted-foreground">{`버전은 ${MAX_VERSIONS}개까지 올릴 수 있습니다. 새 문서로 올려 주세요.`}</p>}
      {opened === 'version' && <DocumentVersionDialog document={document} onClose={() => setOpened(null)} />}
      {opened === 'edit' && <DocumentEditDialog document={document} folders={folders} onClose={() => setOpened(null)} />}
    </div>
  );
}
