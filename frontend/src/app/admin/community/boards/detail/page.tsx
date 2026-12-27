import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import { getServerUser } from '@/lib/auth/server-user';
import { BoardDetailClient } from './BoardDetailClient';
import { getInitialBoardDetailData } from './BoardDetailServer';

export const metadata: Metadata = {
  title: `게시글 상세 | ${SITE_IDENTITY.frameworkName}`,
};

function BoardDetailSkeleton() {
  return (
    <div className="flex flex-col items-center justify-center min-h-[600px] space-y-6">
      <h1 className="sr-only">게시글 상세를 불러오는 중</h1>
      <div className="w-16 h-11 border-4 border-primary/20 border-t-primary rounded-full animate-spin" />
      <p className="text-xs font-bold tracking-widest text-muted-foreground">게시글을 불러오는 중...</p>
    </div>
  );
}

export default async function BoardDetailPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const bbsId = params.bbsId as string;
  const pstSn = Number(params.pstSn || params.nttId);
  if (!Number.isSafeInteger(pstSn) || pstSn <= 0) notFound();

  // [P1: Waterfall Elimination] Initiate data promise on server
  const dataPromise = getInitialBoardDetailData(bbsId, pstSn);
  // 글을 볼 수 있는지와 본인 글 여부는 읽는 사람마다 다르다 — 누구의 첫 자료인지 함께 넘긴다.
  const initialPrincipal = initialDataPrincipalOf(await getServerUser());

  return (
    <div className="mx-auto max-w-[var(--page-max-w)] space-y-4">
      <PageBreadcrumbSlot
        items={[{ label: '게시판', href: bbsId ? `/admin/community/boards/select-board-list?bbsId=${encodeURIComponent(bbsId)}` : undefined }, { label: '글 상세' }]}
        currentLabel="글 상세"
      />
      <Suspense fallback={<BoardDetailSkeleton />}>
        <BoardDetailClient dataPromise={dataPromise} initialPrincipal={initialPrincipal} />
      </Suspense>
    </div>
  );
}
