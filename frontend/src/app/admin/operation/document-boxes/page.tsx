import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import DocumentBoxesAdminClient from './DocumentBoxesAdminClient';

export const metadata: Metadata = {
  title: `문서함 관리 | ${SITE_IDENTITY.frameworkName}`,
};

export default function DocumentBoxesAdminPage() {
  return <DocumentBoxesAdminClient />;
}
