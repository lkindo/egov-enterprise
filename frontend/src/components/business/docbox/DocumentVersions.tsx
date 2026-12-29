import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import type { DocumentVersion } from '@/services/business/docbox/documentService';
import { DocumentDownloadButton } from './DocumentDownloadButton';
import { documentMoment, fileSize, uploaderName } from './document-text';

const VERSION_COLUMNS: Column<DocumentVersion>[] = [
  { header: '버전', className: 'w-16 text-right', accessor: (item) => <span className="tabular-nums">{item.verSeq}</span> },
  { header: '파일', className: 'min-w-[12rem] wrap-anywhere', accessor: (item) => item.orgnlFileNm },
  { header: '크기', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{fileSize(item.fileSz)}</span> },
  { header: '바뀐 점', className: 'min-w-[10rem] wrap-anywhere', accessor: (item) => item.chgCn || '-' },
  { header: '올린 사람', className: 'w-28 break-keep', accessor: (item) => uploaderName(item.uploaderNm) },
  { header: '올린 때', className: 'w-36', accessor: (item) => <span className="tabular-nums">{documentMoment(item.uploadedDt)}</span> },
  { header: '받기', className: 'w-28 text-right', accessor: (item) => <DocumentDownloadButton atchFileSn={item.atchFileSn} fileName={item.orgnlFileNm} label={`버전 ${item.verSeq}`} /> },
];

/** 문서에 올린 버전. 최근 것부터 보이고 지난 버전도 받는다. */
export function DocumentVersions({ versions }: { versions: DocumentVersion[] }) {
  return (
    <section aria-labelledby="document-versions" className="space-y-3">
      <h2 id="document-versions" className="text-base font-semibold">{`버전 (${versions.length}개)`}</h2>
      <StandardDataTable accessibleLabel="올린 버전" columns={VERSION_COLUMNS} data={versions} keyField="verSeq" emptyMessage="올린 버전이 없습니다." />
    </section>
  );
}
