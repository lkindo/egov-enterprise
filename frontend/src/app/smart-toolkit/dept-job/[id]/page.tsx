import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SITE_IDENTITY } from '@/config/site-identity';
import DeptJobDetailClient from './DeptJobDetailClient';

export const metadata: Metadata = {
  title: `부서 업무 상세 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
    // 등록·목록의 옛 문자열 경로도 동적 세그먼트와 일치하므로 서버에서 걸러 낸다.
    const { id } = await params;
    if (!/^\d+$/.test(id)) notFound();
    const deptTaskSn = Number(id);
    if (!Number.isSafeInteger(deptTaskSn) || deptTaskSn <= 0) notFound();
    return <DeptJobDetailClient deptTaskSn={deptTaskSn} />;
}
