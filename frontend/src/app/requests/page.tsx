import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import MyRequestsClient from './MyRequestsClient';

export const metadata: Metadata = {
  title: `업무 요청 | ${SITE_IDENTITY.frameworkName}`,
};

export default function MyRequestsPage() {
  return <MyRequestsClient />;
}
