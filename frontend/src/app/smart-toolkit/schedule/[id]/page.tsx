import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import ScheduleDetailClient from './ScheduleDetailClient';

export const metadata: Metadata = {
  title: `일정 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const schdlSn = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(schdlSn) || schdlSn <= 0) notFound();
  return <ScheduleDetailClient schdlSn={schdlSn} />;
}
