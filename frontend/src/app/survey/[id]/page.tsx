import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { getTodayYmd } from '@/lib/date/today-ymd';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import { getServerUser } from '@/lib/auth/server-user';
import { surveyParticipationService } from '@/services/foundation/survey/SurveyParticipationService';
import SurveyDetailClient from './SurveyDetailClient';
import { PageBreadcrumbSlot } from '@/app/components/patterns/page-breadcrumb-slot';
import { notFound } from 'next/navigation';

export const metadata: Metadata = {
  title: `설문 참여 | ${SITE_IDENTITY.frameworkName}`,
};

/**
 * 종전에는 {@code params} 를 받지도, 넘기지도 않았다 — `[id]` 세그먼트가 장식이었다.
 * (Next.js 15+ 는 동적 세그먼트 params 를 Promise 로 전달한다.)
 */
export default async function SurveyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const srvySn = Number(id);
  if (!Number.isSafeInteger(srvySn) || srvySn <= 0) notFound();
  // 응답 여부와, 배포 전 설문을 볼 수 있는지는 읽는 사람마다 다르다 — 누구의 첫 자료인지 함께 넘긴다.
  const [survey, questions, serverUser] = await Promise.allSettled([
    surveyParticipationService.getSurvey(srvySn),
    surveyParticipationService.getQuestions(srvySn),
    getServerUser(),
  ]);
  return (
    <div className="container mx-auto max-w-5xl space-y-4">
      <PageBreadcrumbSlot items={[{ label: '설문 참여', href: '/survey' }, { label: '설문 응답' }]} currentLabel="설문 응답" />
      <SurveyDetailClient
        srvySn={srvySn}
        initialSurvey={survey.status === 'fulfilled' ? survey.value : undefined}
        initialQuestions={questions.status === 'fulfilled' ? questions.value : undefined}
        initialPrincipal={initialDataPrincipalOf(serverUser.status === 'fulfilled' ? serverUser.value : null)}
        initialTodayYmd={getTodayYmd()}
      />
    </div>
  );
}
