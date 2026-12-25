import type { SearchHits } from '@/extensions/slots';
import { toDisplayYmd } from '@/lib/format-date';
import { STATUS_FILTER_OPTIONS } from '@/app/approvals/approval-hub-model';
import { approvalUserService } from '@/services/business/user/approval/ApprovalUserService';

/** 서버가 한 번에 돌려주는 문서 수(InformalSanctionService.SEARCH_MAX_RESULTS). 이만큼 왔으면 더 있을 수 있다. */
const MAX_RESULTS = 10;

/** 통합 검색의 결재 칸. 내가 올린·처리할·처리한·참조된 문서를 제목과 문서 번호로 찾는다. */
export async function searchApprovals(keyword: string): Promise<SearchHits> {
  const documents = await approvalUserService.search(keyword);
  return {
    hits: documents.map((document) => {
      const status = STATUS_FILTER_OPTIONS.find((option) => option.value !== '' && option.value === document.aprvYn);
      return {
        key: String(document.ifmlAtrzSn),
        title: document.docTtl?.trim() || '(제목 없음)',
        href: `/approvals?doc=${document.ifmlAtrzSn}`,
        ...(status ? { badge: { kind: '상태', label: status.label } } : {}),
        facts: [`문서 번호 ${document.ifmlAtrzSn}`, `기안자 ${document.aplcntNm || '알 수 없는 사용자'}`, toDisplayYmd(document.reqYmd)],
      };
    }),
    more: documents.length >= MAX_RESULTS,
  };
}
