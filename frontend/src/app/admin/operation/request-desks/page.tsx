import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import RequestDesksClient from './RequestDesksClient';

export const metadata: Metadata = {
  title: `요청 창구 관리 | ${SITE_IDENTITY.frameworkName}`,
};

export default function RequestDesksPage() {
  return <RequestDesksClient />;
}
