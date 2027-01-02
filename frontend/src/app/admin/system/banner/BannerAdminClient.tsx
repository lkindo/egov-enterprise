'use client';

import { useCallback } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { Banner, Popup } from '@/types/foundation/banner';
import { Image as ImageIcon, Monitor } from 'lucide-react';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useBannerAssetsPanel } from './BannerAssetsPanel';
import { usePopupAssetsPanel } from './PopupAssetsPanel';
import { usePromotionWriteCoordination, type PromotionAssetKind } from './promotion-asset-form';

/*
  [2026-10-20] 배너/팝업 관리 셸. 종전에는 이 한 파일(1,140줄)이 배너·팝업의 조회·표·등록 창·삭제를 토글로 오가며 모두 들고 있었다.
  자산별 조각을 BannerAssetsPanel·PopupAssetsPanel 로 나눴고(동작 변경 없음), 이 셸은 URL(탭·페이지)·페이지
  크기·쓰기 잠금과 업무 목록 셸 조립만 소유한다. 셸 하나가 그대로 남으므로 탭을 바꿔도 머리글·토글이 다시 그려지지 않는다(초점이 남는다).
*/

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 탭과 페이지를 함께 읽는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const LIST_PARAM_KEYS = ['page', 'tab'] as const;

interface BannerAdminClientProps {
  initialBanners: Banner[];
  initialPopups: Popup[];
  /** 서버 렌더가 받은 전체 건수. 실패했거나 주지 않으면 모름이다 — 1쪽 목록의 길이로 대신하지 않는다. */
  initialBannerTotal?: number | null;
  initialPopupTotal?: number | null;
}

/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
const DEFAULT_PAGE_SIZE = 20;

export default function BannerAdminClient({
  initialBanners,
  initialPopups,
  initialBannerTotal = null,
  initialPopupTotal = null,
}: BannerAdminClientProps) {
  /*
   * [P1-7] 탭·페이지를 URL 에 반영한다. activeTab/page 는 URL 파생값이라
   * 공유·새로고침·뒤로가기가 그대로 복원되고 사이드바 활성 표시도 유지된다.
   * (검색어는 이 화면에 없으므로 URL 반영 대상 자체가 없다.)
   */
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user, loading: authLoading } = useAuth();

  const tabParam = searchParams.get('tab');
  const canReadBanners = canPermission(user, 'BANNER_ADMIN_READ');
  const canReadPopups = canPermission(user, 'POPUP_ADMIN_READ');
  const defaultTab: PromotionAssetKind = !authLoading && !canReadBanners && canReadPopups ? 'popup' : 'banner';
  const activeTab: PromotionAssetKind = tabParam === 'popup' ? 'popup' : tabParam === 'banner' ? 'banner' : defaultTab;
  const page = parsePositivePage(searchParams.get('page'));

  const syncUrl = useCallback((tab: PromotionAssetKind, nextPage: number) => {
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    params.set('tab', tab);
    params.set('page', String(nextPage));
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }, [router, pathname, searchParams]);

  /** 탭 전환 시 페이지는 1로 리셋한다(3페이지에서 탭을 바꾸면 빈 목록이 되던 문제). */
  const setTab = useCallback((tab: PromotionAssetKind) => syncUrl(tab, 1), [syncUrl]);
  const setPage = useCallback((nextPage: number) => syncUrl(activeTab, nextPage), [syncUrl, activeTab]);

  // 세션 저장소 키는 `size` 로 두어 표 pagination 의 `pageSize` 가 queryKey 와 올바르게 대조되도록 한다.
  const [listState, updateListState] = useSessionListState('system-banner', { size: DEFAULT_PAGE_SIZE });
  const pageSize = listState.size;
  const setPageSize = useCallback((size: number) => updateListState({ size }), [updateListState]);
  // 배너·팝업 어느 쪽이든 쓰기(검증·저장·삭제)는 한 번에 하나다 — 셸이 두 패널의 잠금과 삭제 중 표시를 잇는다.
  const coordination = usePromotionWriteCoordination();
  const shared = { page, pageSize, onPageChange: setPage, changePageSize: setPageSize, coordination };

  const bannerAssets = useBannerAssetsPanel({
    ...shared, active: activeTab === 'banner', initialItems: initialBanners, initialTotal: initialBannerTotal,
  });
  const popupAssets = usePopupAssetsPanel({
    ...shared, active: activeTab === 'popup', initialItems: initialPopups, initialTotal: initialPopupTotal,
  });
  const activeAssets = activeTab === 'banner' ? bannerAssets : popupAssets;
  const bannerCount = bannerAssets.canRead ? (bannerAssets.error ? '조회 실패' : bannerAssets.total) : null;
  const popupCount = popupAssets.canRead ? (popupAssets.error ? '조회 실패' : popupAssets.total) : null;
  // 모르는 건수는 0 이나 쪽 길이로 채우지 않고 요약째 두지 않는다(온라인 투표 관리와 같다).
  // 권한이 없는 자산은 요약에서 제외해 부분 권한 계정에 '조회 실패'를 보이지 않는다.
  const summaryUnknown = (bannerAssets.canRead && bannerCount === undefined)
    || (popupAssets.canRead && popupCount === undefined)
    || (!bannerAssets.canRead && !popupAssets.canRead);

  return (
    <>
      <WorkListPage
        title="배너 및 팝업 관리"
        description={activeTab === 'banner'
          ? '포털 메인·서브 영역에 노출되는 배너를 조회하고 게시 상태를 관리합니다.'
          : '기간을 지정해 노출하는 공지 팝업을 조회하고 게시 상태를 관리합니다.'}
        breadcrumbItems={[{ label: '시스템 설정' }, { label: '배너 및 팝업 관리' }]}
        filterStateKey="system-banner"
        filter={activeAssets.filter}
        activeFilters={activeAssets.activeFilters}
        totalCount={activeAssets.canRead && !activeAssets.error ? activeAssets.total : undefined}
        navigation={
          /*
            토글 시맨틱은 aria-pressed 다. role="tab" 으로 바꾸지 않는다 —
            e2e POM(PromotionPage.ts)이 getByRole('button', {name:/배너 설정/}) 로 잡고 있어
            역할을 바꾸면 타 소유 파일까지 동반 수정해야 한다.
          */
          <div className={SEGMENT_LIST_CLASS}>
            <button
              type="button"
              aria-pressed={activeTab === 'banner'}
              onClick={() => setTab('banner')}
              className={segmentItemClass(activeTab === 'banner')}
            >
              <ImageIcon size={14} aria-hidden="true" /> 배너 설정
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'popup'}
              onClick={() => setTab('popup')}
              className={segmentItemClass(activeTab === 'popup')}
            >
              <Monitor size={14} aria-hidden="true" /> 팝업 설정
            </button>
          </div>
        }
        actions={activeAssets.createButton}
        toolbarActions={
          /* 지표 카드 4장을 한 줄 요약으로 수렴한다. '전체 자산'(단순 합)과 장식 카드는 제거했고,
             서버 집계가 없는 '예약 자산'은 현재 페이지 기준임을 문구로 밝힌다. */
          summaryUnknown ? undefined : (
          <span className="text-[length:var(--font-size-body)] text-muted-foreground">
            {bannerAssets.canRead && (
              <>
                배너 <span className="font-bold text-foreground">{bannerCount}</span>
                {activeTab !== 'banner' && bannerAssets.hasActiveFilter && ' (조건 적용)'}
              </>
            )}
            {bannerAssets.canRead && popupAssets.canRead && ' · '}
            {popupAssets.canRead && (
              <>
                팝업 <span className="font-bold text-foreground">{popupCount}</span>
                {activeTab !== 'popup' && popupAssets.hasActiveFilter && ' (조건 적용)'}
              </>
            )}
            {/* 게시 예정 수는 '게시 여부' 열과 같은 판정·같은 오늘로 센다. 오늘을 모르는 서버 렌더에서는 요약을 두지 않는다. */}
            {activeTab === 'popup' && popupAssets.canRead && popupAssets.scheduledOnPage !== null && (
              <> · 현재 페이지 게시 예정 <span className="font-bold text-foreground">
                {popupAssets.scheduledOnPage}
              </span>건</>
            )}
          </span>
          )
        }
      >
        {/* 배너/팝업은 키 필드가 달라 union 캐스팅 대신 타입별로 분리 렌더한다. */}
        {activeAssets.table}
      </WorkListPage>

      {bannerAssets.modal}
      {popupAssets.modal}
    </>
  );
}
