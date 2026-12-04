import { redirect } from 'next/navigation';

/**
 * `/admin/survey/stats` 는 `next.config.ts` 가 `/admin/survey/hub?tab=stats` 로 리다이렉트하는 별칭 경로다.
 * 미사용 클라이언트 번들을 싣지 않도록 서버 리다이렉트 스텁만 두고, `SurveyStatsClient` 는 계약 시험을 위해 보존한다.
 */
export default function SurveyStatsRedirectPage() {
  redirect('/admin/survey/hub?tab=stats');
}
