import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import MeetingDetailClient from './MeetingDetailClient';

export const metadata: Metadata = {
  title: `회의록 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function MeetingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const mtgSn = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(mtgSn) || mtgSn <= 0) notFound();
  return <MeetingDetailClient key={mtgSn} mtgSn={mtgSn} />;
}
