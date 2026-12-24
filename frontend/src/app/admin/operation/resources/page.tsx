import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import ReservationResourcesClient from './ReservationResourcesClient';

export const metadata: Metadata = {
  title: `예약 자원 관리 | ${SITE_IDENTITY.frameworkName}`,
};

export default function ReservationResourcesPage() {
  return <ReservationResourcesClient />;
}
