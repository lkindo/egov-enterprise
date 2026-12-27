import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import SurveyStatsClient from './SurveyStatsClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';

export const metadata: Metadata = {
  title: `설문 통계 | ${SITE_IDENTITY.frameworkName}`,
};

export default function SurveyStatsPage() {
  return (
    <div className="container mx-auto max-w-5xl space-y-4">
      <PageBreadcrumbSlot items={[{ label: '설문 참여', href: '/survey' }, { label: '설문 결과 통계' }]} currentLabel="설문 결과 통계" />
      <SurveyStatsClient />
    </div>
  );
}
