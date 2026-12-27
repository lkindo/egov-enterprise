import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import SurveyResponseDetailClient from './SurveyResponseDetailClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { notFound } from 'next/navigation';

export const metadata: Metadata = {
  title: `설문 응답 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const srvyRspnsSn = Number(id);
    if (!Number.isSafeInteger(srvyRspnsSn) || srvyRspnsSn <= 0) notFound();
    return (
        <div className="container mx-auto max-w-4xl space-y-4">
            <PageBreadcrumbSlot items={[{ label: '설문 응답 목록', href: '/survey/response' }, { label: '설문 응답 상세' }]} currentLabel="설문 응답 상세" />
            <SurveyResponseDetailClient srvyRspnsSn={srvyRspnsSn} />
        </div>
    );
}
