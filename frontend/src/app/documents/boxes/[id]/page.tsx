import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import DocumentBoxClient from './DocumentBoxClient';

export const metadata: Metadata = {
  title: `문서함의 문서 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function DocumentBoxPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const docBoxSn = Number(id);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(docBoxSn) || docBoxSn <= 0) notFound();
  return <DocumentBoxClient key={docBoxSn} docBoxSn={docBoxSn} />;
}
