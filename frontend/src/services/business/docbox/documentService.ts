import type { QueryClient } from '@tanstack/react-query';
import { executeGeneratedMultipartOperation, executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { components } from '@/types/generated-api';
import {
  createDocumentBoxOperation, createDocumentFolderOperation, createDocumentOperation, createDocumentVersionOperation, deleteDocumentBoxOperation,
  deleteDocumentFolderOperation, discardDocumentOperation, getDocumentBoxesOperation, getDocumentBoxOperation, getDocumentOperation, getDocumentsOperation,
  getManagedDocumentBoxesOperation, getManagedDocumentBoxOperation, purgeDocumentOperation, renameDocumentFolderOperation, restoreDocumentOperation,
  updateDocumentBoxOperation, updateDocumentOperation,
} from '@/types/generated-operations';

/** 문서함(ADR-0088). 어느 문서함이 보이고 쓸 수 있는지는 서버가 정해 `writable` 에 싣는다. */
type With<T, Keys extends keyof T> = Omit<T, Keys> & Required<Pick<T, Keys>>;
export type DocumentBox = With<components['schemas']['DocumentBoxDto'], 'docBoxSn' | 'docBoxNm' | 'useYn' | 'limSz' | 'usedSz' | 'documents' | 'writable'>;
export type DocumentFolder = With<components['schemas']['DocumentFolderDto'], 'docFldrSn' | 'version' | 'fldrNm' | 'fldrDpth' | 'documents'>;
export interface DocumentBoxView { box: DocumentBox; folders: DocumentFolder[] }
export type DocumentSummary = With<components['schemas']['DocumentSummaryDto'], 'kpngDocSn' | 'version' | 'docTtl' | 'docBoxSn' | 'docBoxNm' | 'docFldrSn' | 'verSeq' | 'orgnlFileNm' | 'fileSz'>;
export type DocumentVersion = With<components['schemas']['DocumentVersionDto'], 'verSeq' | 'orgnlFileNm' | 'fileSz'>;
export type DocumentDetail = Omit<With<components['schemas']['DocumentDto'], 'kpngDocSn' | 'version' | 'docBoxSn' | 'docBoxNm' | 'docFldrSn' | 'docTtl' | 'verSeq' | 'writable'>, 'versions'>
  & { versions: DocumentVersion[] };
export type ManagedDocumentBox = With<components['schemas']['DocumentBoxAdminDto'], 'docBoxSn' | 'docBoxNm' | 'useYn' | 'limSz' | 'usedSz' | 'documents' | 'targets'>;
export type DocumentBoxTarget = With<components['schemas']['DocumentBoxTargetDto'], 'trgtSeCd' | 'writes'>;
export type ManagedDocumentBoxDetail = Omit<With<components['schemas']['DocumentBoxAdminDetailDto'], 'docBoxSn' | 'version' | 'docBoxNm' | 'useYn' | 'limSz' | 'usedSz'>, 'targets'>
  & { targets: DocumentBoxTarget[] };
export type DocumentBoxInput = components['schemas']['DocumentBoxSaveRequest'];

interface Page<T> { list: T[]; total: number }
/** 문서함을 비우면 볼 수 있는 모든 문서함에서, 폴더를 비우면 그 문서함 전체에서 찾는다. */
export interface DocumentSearch { docBoxSn?: number; docFldrSn?: number; trash: boolean; keyword?: string; page: number; size: number }

export const documentService = {
  async getBoxes() {
    return executeGeneratedOperation(getDocumentBoxesOperation, {}) as Promise<DocumentBox[]>;
  },
  async getBox(docBoxSn: number) {
    return executeGeneratedOperation(getDocumentBoxOperation, { path: { docBoxSn } }) as Promise<DocumentBoxView>;
  },
  async createFolder(docBoxSn: number, upDocFldrSn: number, fldrNm: string) {
    return executeGeneratedOperation(createDocumentFolderOperation, { path: { docBoxSn }, body: { upDocFldrSn, fldrNm } }) as Promise<number>;
  },
  async renameFolder(docBoxSn: number, folder: Pick<DocumentFolder, 'docFldrSn' | 'version'>, fldrNm: string) {
    await executeGeneratedOperation(renameDocumentFolderOperation, { path: { docBoxSn, docFldrSn: folder.docFldrSn }, body: { version: folder.version, fldrNm } });
  },
  async removeFolder(docBoxSn: number, folder: Pick<DocumentFolder, 'docFldrSn' | 'version'>) {
    await executeGeneratedOperation(deleteDocumentFolderOperation, { path: { docBoxSn, docFldrSn: folder.docFldrSn }, query: { version: folder.version } });
  },
  async search(query: DocumentSearch) {
    return executeGeneratedOperation(getDocumentsOperation, { query }) as Promise<Page<DocumentSummary>>;
  },
  async get(kpngDocSn: number) {
    return executeGeneratedOperation(getDocumentOperation, { path: { kpngDocSn } }) as Promise<DocumentDetail>;
  },
  async upload(document: components['schemas']['DocumentCreateRequest'], file: File) {
    return executeGeneratedMultipartOperation(createDocumentOperation, { body: { document, file } }) as Promise<number>;
  },
  async uploadVersion(kpngDocSn: number, version: components['schemas']['DocumentVersionRequest'], file: File) {
    return executeGeneratedMultipartOperation(createDocumentVersionOperation, { path: { kpngDocSn }, body: { version, file } }) as Promise<number>;
  },
  async update(kpngDocSn: number, body: components['schemas']['DocumentUpdateRequest']) {
    await executeGeneratedOperation(updateDocumentOperation, { path: { kpngDocSn }, body });
  },
  async discard(kpngDocSn: number, version: number) {
    await executeGeneratedOperation(discardDocumentOperation, { path: { kpngDocSn }, query: { version } });
  },
  async restore(kpngDocSn: number, version: number) {
    await executeGeneratedOperation(restoreDocumentOperation, { path: { kpngDocSn }, body: { version } });
  },
  async purge(kpngDocSn: number, version: number) {
    await executeGeneratedOperation(purgeDocumentOperation, { path: { kpngDocSn }, query: { version } });
  },
  async getManagedBoxes(query: { page: number; size: number }) {
    return executeGeneratedOperation(getManagedDocumentBoxesOperation, { query }) as Promise<Page<ManagedDocumentBox>>;
  },
  async getManagedBox(docBoxSn: number) {
    return executeGeneratedOperation(getManagedDocumentBoxOperation, { path: { docBoxSn } }) as Promise<ManagedDocumentBoxDetail>;
  },
  async createBox(body: DocumentBoxInput) {
    return executeGeneratedOperation(createDocumentBoxOperation, { body }) as Promise<number>;
  },
  async updateBox(docBoxSn: number, body: DocumentBoxInput) {
    await executeGeneratedOperation(updateDocumentBoxOperation, { path: { docBoxSn }, body });
  },
  async removeBox(docBoxSn: number, version: number) {
    await executeGeneratedOperation(deleteDocumentBoxOperation, { path: { docBoxSn }, query: { version } });
  },
};

export const documentKeys = {
  root: ['document-boxes'] as const,
  boxes: ['document-boxes', 'boxes'] as const,
  box: (docBoxSn: number) => ['document-boxes', 'box', docBoxSn] as const,
  list: ['document-boxes', 'documents'] as const,
  detail: (kpngDocSn: number) => ['document-boxes', 'document', kpngDocSn] as const,
  managed: ['document-boxes', 'managed'] as const,
  managedDetail: (docBoxSn: number) => ['document-boxes', 'managed-detail', docBoxSn] as const,
};

/** 문서를 바꾸면 목록·상세와 문서함의 쓰는 양·폴더별 건수가 함께 낡는다. 방금 지운 것(`gone`)은 그 창이 닫히는 중이어도 다시 읽지 않는다. */
export async function refreshDocuments(queryClient: QueryClient, gone?: readonly unknown[]): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: documentKeys.root, predicate: ({ queryKey }) => String(queryKey) !== String(gone) });
}
