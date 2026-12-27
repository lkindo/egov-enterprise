import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import DeptJobCreateClient from './DeptJobCreateClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';

export const metadata: Metadata = {
  title: `부서 업무 등록 | ${SITE_IDENTITY.frameworkName}`,
};

export default function Page() {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageBreadcrumbSlot items={[{ label: '업무 관리', href: '/smart-toolkit/dept-job' }, { label: '업무 등록' }]} currentLabel="업무 등록" />
      <DeptJobCreateClient />
    </div>
  );
}
