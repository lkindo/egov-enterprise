import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import MeetingsClient from './MeetingsClient';

export const metadata: Metadata = {
  title: `회의록 | ${SITE_IDENTITY.frameworkName}`,
};

export default function MeetingsPage() {
  return <MeetingsClient />;
}
