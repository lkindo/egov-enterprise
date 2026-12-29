import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import DocumentDetailClient from './DocumentDetailClient';

export const metadata: Metadata = {
  title: `문서 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function DocumentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const kpngDocSn = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(kpngDocSn) || kpngDocSn <= 0) notFound();
  return <DocumentDetailClient key={kpngDocSn} kpngDocSn={kpngDocSn} />;
}
