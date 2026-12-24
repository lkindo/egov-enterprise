import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import ReportBoxClient from '../ReportBoxClient';

export const metadata: Metadata = {
  title: `보낸 보고 | ${SITE_IDENTITY.frameworkName}`,
};

export default function SentReportsPage() {
  return <ReportBoxClient box="SENT" />;
}
