'use client';

import dynamic from 'next/dynamic';

const BoardMakerWizard = dynamic(
  () => import('./components/BoardMakerWizard').then(mod => mod.BoardMakerWizard),
  {
    ssr: false,
    // 진행 중임을 보이게 한다 — 제목만 화면 낭독기에 두면 앞을 보는 사용자는 청크가 올 때까지 빈 본문을 본다(헌법 제8조 3항).
    loading: () => (
      <div className="space-y-4 p-6">
        <h1 className="sr-only">게시판 만들기를 불러오는 중</h1>
        <p role="status" className="text-sm text-muted-foreground">게시판 만들기를 불러오는 중…</p>
        <div aria-hidden="true" className="h-64 animate-pulse rounded-lg bg-muted" />
      </div>
    ),
  }
);

/**
 * 게시판 빌더 마법사 페이지 (Admin)
 * /admin/community/boards/maker
 */
export default function BoardMakerPage() {
  // 쪽 여백·최대 폭은 셸(ApplicationFrame)이 준다 — 여기서 다시 주면 여백이 두 번 걸린다.
  return (
    <div className="min-h-screen bg-muted/30">
      <BoardMakerWizard />
    </div>
  );
}
