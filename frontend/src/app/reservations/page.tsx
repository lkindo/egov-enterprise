import type { Metadata } from 'next';
import { connection } from 'next/server';
import { SITE_IDENTITY } from '@/config/site-identity';
import { getTodayYmd } from '@/lib/date/today-ymd';
import ReservationTimetableClient from './ReservationTimetableClient';

export const metadata: Metadata = {
  title: `회의실·차량 예약 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function ReservationsPage() {
  await connection();
  return <ReservationTimetableClient todayYmd={getTodayYmd()} />;
}
