'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'use-intl';
import { homeKeys } from '@/queries/home-keys';
import { useAuth } from '@/contexts/AuthContext';
import { useSurveyToday } from '@/app/survey/use-survey-today';
import { surveyParticipationService } from '@/services/foundation/survey/SurveyParticipationService';
import { HomeSummaryCard, useSummaryValue } from './HomeSummaryCard';

const MAX_ITEMS = 2;

export function SurveyToAnswerCard() {
  const t = useTranslations('home');
  const { user } = useAuth();
  const today = useSurveyToday();
  const surveys = useQuery({
    // 한국 자정에 진행 중인 설문이 달라진다. 전체 건수는 서버가 필터를 적용한 뒤 페이지를 나누기 전에 센다.
    queryKey: [...homeKeys.all, 'surveys-to-answer', user?.id, today] as const,
    queryFn: () => surveyParticipationService.getSurveys({ page: 1, size: MAX_ITEMS, status: 'ACTIVE', responded: false }),
    placeholderData: undefined,
    retry: false,
    // 홈 카드의 보조 조회다 — 첫 5xx 도 오류 경계로 올리지 않고 카드 안에서 '조회 실패'로 말한다.
    throwOnError: false,
  });
  const list = surveys.data?.list ?? [];
  const value = useSummaryValue(surveys, surveys.data?.total);
  return (
    <HomeSummaryCard
      href="/survey"
      label={t('surveyToAnswerLabel')}
      value={value}
      items={list.slice(0, MAX_ITEMS).map(survey => survey.srvyTtl || t('surveyFallback', { sn: survey.srvySn }))}
    />
  );
}
