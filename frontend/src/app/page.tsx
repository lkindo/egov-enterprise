import { Suspense } from 'react';
import { DashboardSkeleton } from '@/app/components/dashboard/DashboardSkeleton';
import { HomeText } from '@/app/components/layout/ShellText';
import { HomeDataBoundary } from './home-data-boundary';
import UnifiedDashboardClient from './UnifiedDashboardClient';
import { HomeAccessNotice } from './HomeAccessNotice';

export { generateHomeMetadata as generateMetadata } from './home-metadata';

function DashboardLoading() {
  return (
    <>
      <h1 className="sr-only"><HomeText k="loadingDashboard" /></h1>
      <DashboardSkeleton />
    </>
  );
}

export default async function UnifiedDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;

  return (
    <>
      {params.auth_error === 'unauthorized' && <HomeAccessNotice />}
      {/*
        [Phase 2 9단계] 업무 데이터는 기능이 업무 홈에 기여한 조회(home-sections)를 서버 자식이 이 Suspense 안에서 미리 채운다.
        page 본문은 searchParams 만 기다린다 — 데이터를 여기서 기다리면 대기 동안 루트 전체화면 덮개(loading.tsx)가 보인다.
        [2026-10-23] 카드는 미리 채운 캐시(HomeDataBoundary 의 HydrationBoundary)와 같은 하이드레이션 단위여야 해서 next/dynamic 으로
        감싸지 않는다. 감싸면 카드만 늦게 하이드레이션되고, 그 사이 로그아웃이 캐시를 비우면 카드가 옛 사용자·빈 캐시로 동기
        하이드레이션돼 서버의 'N건' 과 '확인 중' 이 갈렸다(React #418 text, USER 홈 E2E flaky). 'use client' 모듈이라 서버
        컴포넌트에서 정적으로 불러도 별도 청크로 나뉘고, 대기 표시는 위 Suspense 가 맡는다.
      */}
      <Suspense fallback={<DashboardLoading />}>
        <HomeDataBoundary>
          <UnifiedDashboardClient />
        </HomeDataBoundary>
      </Suspense>
    </>
  );
}
