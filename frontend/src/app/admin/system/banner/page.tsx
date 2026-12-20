import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { bannerAdminService } from '@/services/foundation/system/BannerAdminService';
import { popupAdminService } from '@/services/foundation/system/PopupAdminService';
import { Banner, Popup } from '@/types/foundation/banner';
import { SITE_IDENTITY } from '@/config/site-identity';
import BannerAdminClient from './BannerAdminClient';

export const metadata = {
  title: `배너 및 팝업 관리 | ${SITE_IDENTITY.frameworkName}`,
  description: '시스템 전반에 노출되는 배너와 팝업 자산을 관리합니다.',
};

export default async function BannerAdminPage() {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get('accessToken')?.value;
  const axiosConfig = accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {};

  // [Eliminating Waterfalls] 병렬 데이터 호출
  let initialBanners: Banner[] = [];
  let initialPopups: Popup[] = [];
  // 실패하면 null(모름)로 남긴다 — 빈 1쪽 목록이 '0건'으로 읽히지 않게 한다.
  let initialBannerTotal: number | null = null;
  let initialPopupTotal: number | null = null;

  const [bannersResult, popupsResult] = await Promise.allSettled([
    bannerAdminService.getBannerList({ page: 1, size: 20 }, axiosConfig),
    popupAdminService.getPopupList({ page: 1, size: 20 }, axiosConfig),
  ]);

  const isUnauthorized = (result: PromiseSettledResult<unknown>) =>
    result.status === 'rejected'
    && (result.reason as { response?: { status?: number } })?.response?.status === 401;

  // 만약 어느 쪽이든 401 에러(인증 만료)라면 로그인 페이지로 리다이렉트
  if (isUnauthorized(bannersResult) || isUnauthorized(popupsResult)) {
    const { redirect } = await import('next/navigation');
    redirect('/login?expired=true&redirect=/admin/system/banner');
  }

  /*
   * 부분 권한(BANNER_ADMIN_READ 또는 POPUP_ADMIN_READ 단독)에서 한쪽이 403 이어도 다른 쪽 초기값을 살린다.
   * 그 외 실패는 클라이언트가 마운트 직후 권한에 따라 다시 조회하고 error/onRetry 로 드러낸다.
   */
  if (bannersResult.status === 'fulfilled') {
    initialBanners = bannersResult.value?.list ?? [];
    initialBannerTotal = bannersResult.value?.total ?? null;
  }
  if (popupsResult.status === 'fulfilled') {
    initialPopups = popupsResult.value?.list ?? [];
    initialPopupTotal = popupsResult.value?.total ?? null;
  }

  return (
    <Suspense fallback={<BannerAdminLoading />}>
      <BannerAdminClient
        initialBanners={initialBanners}
        initialPopups={initialPopups}
        initialBannerTotal={initialBannerTotal}
        initialPopupTotal={initialPopupTotal}
      />
    </Suspense>
  );
}

function BannerAdminLoading() {
  return (
    <div className="max-w-6xl mx-auto space-y-12 animate-pulse">
      <h1 className="sr-only">배너와 팝업 관리를 불러오는 중</h1>
      <div className="h-11 w-96 bg-muted rounded-lg" />
      <div className="flex justify-center">
        <div className="h-11 w-[400px] bg-muted rounded-lg" />
      </div>
      <div className="h-40 w-full bg-muted rounded-lg" />
      <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
        {[1, 2, 3, 4].map(i => <div key={i} className="h-48 bg-muted rounded-lg" />)}
      </div>
      <div className="h-96 w-full bg-muted/50 rounded-lg" />
    </div>
  );
}
