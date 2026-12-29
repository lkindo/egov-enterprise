import type { SearchHits } from '@/extensions/slots';
import { toDisplayYmd } from '@/lib/format-date';
import { documentService } from './documentService';

const MAX_RESULTS = 10;

/** 통합 검색의 문서함 칸. 볼 수 있는 문서함의 문서를 제목으로 찾는다. 휴지통과 지난 버전은 찾지 않는다. */
export async function searchDocuments(keyword: string): Promise<SearchHits> {
  const { list, total } = await documentService.search({ trash: false, keyword, page: 1, size: MAX_RESULTS });
  return {
    hits: list.map((document) => ({
      key: String(document.kpngDocSn),
      title: document.docTtl,
      href: `/documents/${document.kpngDocSn}`,
      facts: [document.docBoxNm, `버전 ${document.verSeq}`, toDisplayYmd(document.uploadedDt?.slice(0, 10))],
    })),
    more: total > list.length,
  };
}
