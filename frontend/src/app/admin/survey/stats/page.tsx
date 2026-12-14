import { redirect } from 'next/navigation';

/**
 * `/admin/survey/stats` 는 `next.config.ts` 가 `/admin/survey/hub?tab=stats` 로 리다이렉트하는 별칭 경로다.
 * 설정 리다이렉트가 먼저 적용돼 이 페이지는 실행되지 않는다. `SurveyStatsClient` 는 허브의 통계 탭이 쓴다.
 */
export default function SurveyStatsRedirectPage() {
  redirect('/admin/survey/hub?tab=stats');
}
