import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import SurveyManageDetailClient from './SurveyManageDetailClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';

export const metadata: Metadata = {
  title: `설문 상세 관리 | ${SITE_IDENTITY.frameworkName}`,
};

export default function Page() {
    return (
        <div className="mx-auto max-w-4xl space-y-4">
            <PageBreadcrumbSlot items={[{ label: '설문·투표 관리', href: '/admin/survey/hub?tab=manage' }, { label: '설문 상세' }]} currentLabel="설문 상세" />
            <SurveyManageDetailClient />
        </div>
    );
}
