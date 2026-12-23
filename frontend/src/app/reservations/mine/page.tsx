import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import MyReservationsClient from './MyReservationsClient';

export const metadata: Metadata = {
  title: `내 예약 | ${SITE_IDENTITY.frameworkName}`,
};

export default function MyReservationsPage() {
  return <MyReservationsClient />;
}
