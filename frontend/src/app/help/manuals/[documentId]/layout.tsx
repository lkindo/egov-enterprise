import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SITE_IDENTITY } from '@/config/site-identity';

/** 매뉴얼 화면의 기본 문서 제목. 매뉴얼을 받으면 page 의 generateMetadata 가 그 제목으로 덮는다. */
export const metadata: Metadata = {
  title: `매뉴얼 | ${SITE_IDENTITY.frameworkName}`,
};

export default function ManualLayout({ children }: { children: ReactNode }) {
  return children;
}
