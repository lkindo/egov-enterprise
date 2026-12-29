import Link from 'next/link';
import type { Column } from '@/app/components/ui/standard-data-table';
import type { DocumentSummary } from '@/services/business/docbox/documentService';
import { DocumentDownloadButton } from './DocumentDownloadButton';
import { documentMoment, fileSize, ROOT_FOLDER, uploaderName } from './document-text';

/** 문서 목록의 열. 여러 문서함에서 찾은 결과면 문서함을, 폴더를 가리지 않은 결과면 폴더를 함께 보인다. */
export function documentColumns({ box = false, folder = false }: { box?: boolean; folder?: boolean }): Column<DocumentSummary>[] {
  return [
    { header: '제목', className: 'min-w-[12rem]', accessor: (item) => <Link href={`/documents/${item.kpngDocSn}`} className="font-medium text-foreground underline-offset-4 hover:underline wrap-anywhere">{item.docTtl}</Link> },
    ...(box ? [{ header: '문서함', className: 'break-keep wrap-anywhere lg:w-40', accessor: (item: DocumentSummary) => <Link href={`/documents/boxes/${item.docBoxSn}`} className="underline-offset-4 hover:underline">{item.docBoxNm}</Link> }] : []),
    ...(folder ? [{ header: '폴더', className: 'break-keep wrap-anywhere lg:w-36', accessor: (item: DocumentSummary) => item.fldrNm || ROOT_FOLDER }] : []),
    { header: '버전', className: 'w-16 text-right', accessor: (item) => <span className="tabular-nums">{item.verSeq}</span> },
    { header: '크기', className: 'w-24 text-right', accessor: (item) => <span className="tabular-nums">{fileSize(item.fileSz)}</span> },
    { header: '올린 사람', className: 'w-28 break-keep', accessor: (item) => uploaderName(item.uploaderNm) },
    { header: '올린 때', className: 'w-36', accessor: (item) => <span className="tabular-nums">{documentMoment(item.uploadedDt)}</span> },
    { header: '파일', className: 'w-28 text-right', accessor: (item) => <DocumentDownloadButton atchFileSn={item.atchFileSn} fileName={item.orgnlFileNm} label={item.docTtl} /> },
  ];
}
