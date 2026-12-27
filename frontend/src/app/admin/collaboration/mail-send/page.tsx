import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import MailSendHubClient from './MailSendHubClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';

export const metadata: Metadata = {
  title: `메일 발송 | ${SITE_IDENTITY.frameworkName}`,
};

export default function MailSendPage() {
  return (
    <div className="space-y-4">
      <PageBreadcrumbSlot items={[{ label: '소통·지식' }, { label: '메시지·연락처' }, { label: '메일발송' }]} currentLabel="메일발송" />
      <MailSendHubClient />
    </div>
  );
}
