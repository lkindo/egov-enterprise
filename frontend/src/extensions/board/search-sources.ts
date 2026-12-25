import { MessageSquare } from 'lucide-react';
import { defineContributions } from '@/extensions/slots';
import { searchBoardPosts } from '@/lib/board/board-search';

/** 게시판 → 통합 검색의 게시글 칸. 노출은 검색 API 의 권한(BOARD_READ)이다 — 노출일 뿐 볼 수 있는 글은 서버가 정한다(H3). */
export default defineContributions('search-sources', [
  {
    id: 'articles',
    order: 10,
    label: '게시글',
    icon: MessageSquare,
    field: '제목과 본문',
    listHref: '/admin/community/boards/select-board-list',
    search: searchBoardPosts,
    visibleWhen: { permissions: ['BOARD_READ'] },
  },
]);
