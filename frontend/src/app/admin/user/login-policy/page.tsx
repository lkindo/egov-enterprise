import { redirect } from 'next/navigation';

/**
 * `/admin/user/login-policy` 는 `next.config.ts` 가 `/admin/user/indvdl-info-policy` 로 리다이렉트하는 구 경로다.
 * 미사용 클라이언트 번들을 싣지 않도록 서버 리다이렉트 스텁만 둔다.
 */
export default function LoginPolicyRedirectPage() {
  redirect('/admin/user/indvdl-info-policy');
}
