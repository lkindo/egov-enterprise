import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { serverTranslator } from '@/i18n/server-locale';
import { getServerUser } from '@/lib/auth/server-user';

/**
 * 업무 홈 문서 제목(ADR-0063). 임시 비밀번호 사용자에게는 변경 관문(한국어 전용)이 대신 그려지므로 관문의 한국어 제목을 내고,
 * 그 밖에는 화면 로케일에 맞는 목적 이름과 사이트 정체 접미사를 함께 둔다.
 */
export async function generateHomeMetadata(): Promise<Metadata> {
  if ((await getServerUser())?.passwordChangeRequired) {
    const korean = await serverTranslator('login', 'ko');
    return { title: `${korean('passwordChangeTitle')} | ${SITE_IDENTITY.frameworkName}` };
  }
  const t = await serverTranslator('home');
  return { title: `${t('pageTitle')} | ${SITE_IDENTITY.frameworkName}` };
}
