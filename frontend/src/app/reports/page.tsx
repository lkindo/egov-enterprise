import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import ReportBoxClient from './ReportBoxClient';

export const metadata: Metadata = {
  title: `받은 보고 | ${SITE_IDENTITY.frameworkName}`,
};

export default function ReceivedReportsPage() {
  return <ReportBoxClient box="RECEIVED" />;
}
