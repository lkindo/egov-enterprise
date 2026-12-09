import { Suspense } from 'react';
import IntelligenceHubClient from '../IntelligenceHubClient';
import { StatsHubFallback } from '../StatsHubFallback';
import { SITE_IDENTITY } from '@/config/site-identity';

export const metadata = {
  title: `사용자 통계 | ${SITE_IDENTITY.frameworkName}`,
  description: '인증 사용자의 요청 구분별(조회·등록·수정·삭제) API 요청 수 추이를 분석합니다',
};

export default function UserStatsPage() {
  // Suspense 경계 필수 — 허브가 `useSearchParams()` 로 탭 상태를 URL 에서 파생한다(감사 P1-7).
  return (
    <Suspense fallback={<StatsHubFallback />}>
      <IntelligenceHubClient defaultTab="USER_STATS" />
    </Suspense>
  );
}
