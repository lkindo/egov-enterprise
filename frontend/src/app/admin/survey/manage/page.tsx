import { redirect } from 'next/navigation';

/**
 * `/admin/survey/manage` 는 `next.config.ts` 가 `/admin/survey/hub?tab=manage` 로 리다이렉트하는 별칭 경로다.
 * 설정 리다이렉트가 먼저 적용돼 이 페이지는 실행되지 않는다. `SurveyManageClient` 는 허브의 설문 관리 탭이 쓴다.
 */
export default function SurveyManageRedirectPage() {
  redirect('/admin/survey/hub?tab=manage');
}
