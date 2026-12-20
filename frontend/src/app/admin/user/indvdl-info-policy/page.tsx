import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import UserOrgHubPage from '../UserOrgHubPage';

export const metadata: Metadata = {
  title: `조직 정책 | ${SITE_IDENTITY.frameworkName}`,
};

export default function PrivacyPolicyPage() {
  return <UserOrgHubPage tab="POLICIES" loadingTitle="조직 정책을 불러오는 중" />;
}
