import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import DocumentBoxesClient from './DocumentBoxesClient';

export const metadata: Metadata = {
  title: `문서함 | ${SITE_IDENTITY.frameworkName}`,
};

export default function DocumentBoxesPage() {
  return <DocumentBoxesClient />;
}
