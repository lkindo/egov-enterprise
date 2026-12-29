import type { DocumentBoxView, DocumentDetail, DocumentSummary, ManagedDocumentBoxDetail } from '@/services/business/docbox/documentService';

export const boxView = (overrides: Partial<DocumentBoxView['box']> = {}): DocumentBoxView => ({
  box: { docBoxSn: 3, docBoxNm: '영업', docBoxExpln: '계약 자료', useYn: 'Y', limSz: 1024 ** 3, usedSz: 5 * 1024 ** 2, documents: 2, writable: true, ...overrides },
  folders: [
    { docFldrSn: 30, version: 0, upDocFldrSn: undefined, fldrNm: '맨 위', fldrDpth: 0, documents: 1 },
    { docFldrSn: 31, version: 2, upDocFldrSn: 30, fldrNm: '2026', fldrDpth: 1, documents: 0 },
    { docFldrSn: 32, version: 0, upDocFldrSn: 31, fldrNm: '계약', fldrDpth: 2, documents: 1 },
  ],
});

export const summary = (overrides: Partial<DocumentSummary> = {}): DocumentSummary => ({
  kpngDocSn: 9, version: 1, docTtl: '계약서', docBoxSn: 3, docBoxNm: '영업', docFldrSn: 30, verSeq: 2, orgnlFileNm: '계약서.pdf', fileSz: 2048, atchFileSn: 77,
  uploaderNm: '김영업', uploadedDt: '2026-12-28T09:00:00', ...overrides,
});

export const documentDetail = (overrides: Partial<DocumentDetail> = {}): DocumentDetail => ({
  kpngDocSn: 9, version: 1, docBoxSn: 3, docBoxNm: '영업', docFldrSn: 32, docTtl: '계약서', docCn: '본문', verSeq: 2, writable: true,
  versions: [
    { verSeq: 2, orgnlFileNm: '계약서2.pdf', fileSz: 2048, atchFileSn: 77, chgCn: '금액 고침', uploaderNm: '김영업', uploadedDt: '2026-12-28T09:00:00' },
    { verSeq: 1, orgnlFileNm: '계약서.pdf', fileSz: 1024, atchFileSn: 76, uploadedDt: '2026-12-27T09:00:00' },
  ],
  ...overrides,
});

export const managedBox = (overrides: Partial<ManagedDocumentBoxDetail> = {}): ManagedDocumentBoxDetail => ({
  docBoxSn: 3, version: 4, docBoxNm: '영업', docBoxExpln: '계약 자료', limSz: 1024 ** 3, usedSz: 0, useYn: 'Y',
  targets: [
    { trgtSeCd: 'DEPT', ognzId: 'D1', ognzNm: '영업부', writes: true },
    { trgtSeCd: 'USER', esntlId: 'USR_9', userNm: '박법무', ognzNm: '법무부', writes: false },
  ],
  ...overrides,
});

export const failure = (status: number, message = '거절') => Object.assign(new Error(message), { response: { status, data: { message } } });
export const pdf = (name = '새 계약서.pdf') => new File(['x'], name, { type: 'application/pdf' });
