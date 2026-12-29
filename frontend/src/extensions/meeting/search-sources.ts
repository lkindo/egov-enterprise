import { NotebookPen } from 'lucide-react';
import { defineContributions } from '@/extensions/slots';
import { searchMeetings } from '@/services/business/meeting/meeting-search';

/** 회의록 → 통합 검색의 회의록 칸. 내가 적었거나 참석한 회의록만 나온다. 노출은 목록 API 의 권한(MTG_READ)이다. */
export default defineContributions('search-sources', [
  {
    id: 'meetings',
    order: 35,
    label: '회의록',
    icon: NotebookPen,
    field: '제목',
    listHref: '/meetings',
    search: searchMeetings,
    visibleWhen: { permissions: ['MTG_READ'] },
  },
]);
