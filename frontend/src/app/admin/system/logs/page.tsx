import type { Metadata } from 'next';
import { SITE_IDENTITY } from '@/config/site-identity';
import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { systemLogAdminService } from '@/services/foundation/system/SystemLogAdminService';
import LogDashboardClient, { type InitialSystemLogs } from './LogDashboardClient';
import { failureMessage } from '@/lib/safe-error-log';
import { canPermission } from '@/lib/auth/permissions';
import { getServerUser } from '@/lib/auth/server-user';

export const metadata: Metadata = {
  title: `통합 로그 조회 | ${SITE_IDENTITY.frameworkName}`,
};

export default async function LogDashboardPage() {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get('accessToken')?.value;
  const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};
  const user = await getServerUser();

  // [Waterfall Elimination] 첫 페이지(SYS)를 await 없이 선행 요청한다.
  // 실패를 빈 목록(`{ list: [] }`)으로 삼키면 화면이 "데이터 0건"이라고 거짓말하고,
  // initialData 가 채워져 클라이언트 재조회조차 일어나지 않는다.
  // 성공/실패를 구분해 넘기고, 실패 시 클라이언트가 다시 조회해 실제 오류를 노출하게 한다.
  // 화면이 읽지 못할 분류는 서버에서도 부르지 않는다(관리자 홈 선조회와 같은 규칙, 화면과 같은 조회 권한).
  const systemLogsPromise: Promise<InitialSystemLogs> = canPermission(user, 'SYS_LOG_READ')
    ? systemLogAdminService
      .getSystemLogs({ page: 1, size: 10, searchWrd: '' }, axiosConfig)
      .then((data) => ({ ok: true as const, data }))
      .catch((error: unknown) => ({
        ok: false as const,
        message: failureMessage(error, '시스템 로그를 불러오지 못했습니다.'),
      }))
    : Promise.resolve({ ok: false as const, message: '시스템 로그 조회 권한이 없어 미리 불러오지 않았습니다.' });

  return (
    <Suspense fallback={<div className="p-24 text-center font-black text-xs tracking-widest animate-pulse text-muted-foreground"><h1 className="sr-only">통합 로그를 불러오는 중</h1>로그 데이터를 불러오는 중...</div>}>
      <LogDashboardClient systemLogsPromise={systemLogsPromise} />
    </Suspense>
  );
}
