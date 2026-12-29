import { FolderOpen } from 'lucide-react';
import { defineContributions } from '@/extensions/slots';
import { searchDocuments } from '@/services/business/docbox/document-search';

/** 문서함 → 통합 검색의 문서함 칸. 볼 수 있는 문서함의 문서만 나온다. 노출은 목록 API 의 권한(DOC_READ)이다. */
export default defineContributions('search-sources', [
  {
    id: 'documents',
    order: 37,
    label: '문서함',
    icon: FolderOpen,
    field: '제목',
    listHref: '/documents',
    search: searchDocuments,
    visibleWhen: { permissions: ['DOC_READ'] },
  },
]);
