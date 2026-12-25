import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import RequestInboxClient from './RequestInboxClient';

export const metadata: Metadata = {
  title: `업무 요청 접수함 | ${SITE_IDENTITY.frameworkName}`,
};

export default function RequestInboxPage() {
  return <RequestInboxClient />;
}
