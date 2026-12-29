import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import AccessReviewClient from './AccessReviewClient';

export const metadata: Metadata = {
  title: `정기 점검 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function AccessReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const reviewId = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(reviewId) || reviewId <= 0) notFound();
  return <AccessReviewClient key={reviewId} id={reviewId} />;
}
