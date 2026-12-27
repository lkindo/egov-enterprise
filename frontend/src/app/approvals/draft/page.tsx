import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import ApprovalDraftHubClient from './ApprovalDraftHubClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';

export const metadata: Metadata = {
  title: `새 결재 기안 | ${SITE_IDENTITY.frameworkName}`,
};

export default function ApprovalDraftPage() {
  return (
    <div className="space-y-4">
      <PageBreadcrumbSlot items={[{ label: '내 결재함', href: '/approvals' }, { label: '새 결재 기안' }]} currentLabel="새 결재 기안" />
      <ApprovalDraftHubClient />
    </div>
  );
}
