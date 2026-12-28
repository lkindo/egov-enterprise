import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import AccessReviewsClient from './AccessReviewsClient';

export const metadata: Metadata = {
  title: `정기 점검 | ${SITE_IDENTITY.frameworkName}`,
};

export default function AccessReviewsPage() {
  return <AccessReviewsClient />;
}
