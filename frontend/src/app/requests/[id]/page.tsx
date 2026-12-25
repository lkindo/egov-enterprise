import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import WorkRequestDetailClient from './WorkRequestDetailClient';

export const metadata: Metadata = {
  title: `업무 요청 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function WorkRequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const taskDmndSn = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(taskDmndSn) || taskDmndSn <= 0) notFound();
  return <WorkRequestDetailClient key={taskDmndSn} taskDmndSn={taskDmndSn} />;
}
