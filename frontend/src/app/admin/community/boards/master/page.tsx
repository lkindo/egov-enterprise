'use client';

import dynamic from 'next/dynamic';

const BoardMasterListClient = dynamic(
  () => import('./BoardMasterListClient').then(mod => mod.BoardMasterListClient),
  {
    ssr: false,
    // 진행 중임을 보이게 한다 — 제목만 화면 낭독기에 두면 앞을 보는 사용자는 청크가 올 때까지 빈 본문을 본다(헌법 제8조 3항).
    loading: () => (
      <div className="space-y-4 p-6">
        <h1 className="sr-only">게시판 관리를 불러오는 중</h1>
        <p role="status" className="text-sm text-muted-foreground">게시판 관리를 불러오는 중…</p>
        <div aria-hidden="true" className="h-64 animate-pulse rounded-lg bg-muted" />
      </div>
    ),
  }
);

/**
 * 게시판 마스터 목록 콘솔 페이지 (Admin)
 * /admin/community/boards/master
 */
export default function BoardMasterListPage() {
  return <BoardMasterListClient />;
}
