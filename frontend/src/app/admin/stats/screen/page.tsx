import { Suspense } from 'react';
import IntelligenceHubClient from '../IntelligenceHubClient';
import { StatsHubFallback } from '../StatsHubFallback';
import { SITE_IDENTITY } from '@/config/site-identity';

export const metadata = {
  title: `시스템 활성 통계 | ${SITE_IDENTITY.frameworkName}`,
  description: '일자별 성공 로그인 수를 분석합니다',
};

export default function ScreenStatsPage() {
  // Suspense 경계 필수 — 허브가 `useSearchParams()` 로 탭 상태를 URL 에서 파생한다(감사 P1-7).
  return (
    <Suspense fallback={<StatsHubFallback />}>
      <IntelligenceHubClient defaultTab="SYSTEM_STATS" />
    </Suspense>
  );
}
