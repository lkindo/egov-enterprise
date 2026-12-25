import { FileText } from 'lucide-react';
import { defineContributions } from '@/extensions/slots';
import { searchReports } from '@/services/business/report/report-search';

/** 업무 보고 → 통합 검색의 보고 칸. 보고함에 있는 업무 보고와 메모 보고가 함께 나온다. 노출은 보고함의 권한(WORK_RPT_READ)이다. */
export default defineContributions('search-sources', [
  {
    id: 'reports',
    order: 50,
    label: '보고',
    icon: FileText,
    field: '제목',
    listHref: '/reports',
    search: searchReports,
    visibleWhen: { permissions: ['WORK_RPT_READ'] },
  },
]);
