import { ClipboardCheck } from 'lucide-react';
import { defineContributions } from '@/extensions/slots';
import { searchApprovals } from '@/queries/approval-search';

/** 약식 전자결재 → 통합 검색의 결재 칸. 네 결재함에 있는 문서만 나온다. 노출은 검색 API 의 권한(APPROVAL_READ)이다. */
export default defineContributions('search-sources', [
  {
    id: 'approvals',
    order: 40,
    label: '결재',
    icon: ClipboardCheck,
    field: '제목과 문서 번호',
    listHref: '/approvals',
    search: searchApprovals,
    visibleWhen: { permissions: ['APPROVAL_READ'] },
  },
]);
