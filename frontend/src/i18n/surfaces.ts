import { DEFAULT_LOCALE, readBrowserLocale, type AppLocale } from './locales';

/**
 * 번역을 마친 화면의 원장(ADR-0063 결정 4).
 *
 * <p>여기에 적힌 화면만 영어 로케일에서 영어로 그린다. 그 밖의 화면은 영어 로케일에서도 한국어로 그리고 문서 언어(`html[lang]`)를
 * 한국어로 두며 "한국어로만 제공" 안내를 둔다 — 한 화면 안에서 언어가 섞이지 않게 한다. `files` 는 그 화면이 그리는 고정 문구를 가진
 * 파일이다. 완결성 계약(src/__tests__/i18n-catalog-contract.test.ts)이 그 파일의 주석 밖 문자열에 한글이 남지 않았는지, 그 파일이
 * 가져오는 다른 모듈의 한글 문구가 화면에 닿지 않는지 본다.
 */
export interface TranslatedSurface {
  id: string;
  /** 정확히 같은 경로만 이 화면이다 — 아래 경로는 따로 번역을 마치고 적을 때까지 한국어 화면이다. */
  routes: readonly string[];
  files: readonly string[];
}

export const TRANSLATED_SURFACES: readonly TranslatedSurface[] = [
  {
    id: 'login',
    routes: ['/login'],
    files: [
      'src/app/login/page.tsx',
      'src/app/login/LoginClient.tsx',
      'src/app/login/SsoCallbackClient.tsx',
      'src/app/login/SsoLoginButton.tsx',
      'src/app/login/login-form-validation.ts',
      'src/components/account/MfaChallengePanel.tsx',
      'src/components/account/MfaEnrollmentGuide.tsx',
      'src/components/ui/form.tsx',
      'src/components/ui/form-error-summary.tsx',
      'src/hooks/useManualFormValidation.tsx',
      'src/hooks/useAppForm.ts',
      'src/i18n/form-validation-messages.ts',
      'src/app/loading.tsx',
      'src/app/components/layout/ApplicationFrame.tsx',
      'src/app/components/layout/ShellText.tsx',
      'src/app/components/layout/LocaleSwitcher.tsx',
      'src/app/components/layout/footer.tsx',
      'src/i18n/LocaleBoundary.tsx',
    ],
  },
  {
    id: 'shell',
    routes: [],
    files: [
      'src/app/layout.tsx',
      'src/app/components/layout/header.tsx',
      'src/app/components/layout/header-notifications.tsx',
      'src/app/components/layout/sidebar.tsx',
      'src/app/components/layout/NavItem.tsx',
      'src/app/components/layout/NavBookmarkToggle.tsx',
      'src/app/components/layout/sidebar-edge-toggle.tsx',
      'src/app/components/layout/DynamicBreadcrumb.tsx',
      'src/lib/layout/sidebar-collapse-script.ts',
      'src/app/components/ui/toast.tsx',
      'src/app/components/ui/confirm-modal.tsx',
      'src/components/ui/dialog.tsx',
      'src/components/ui/lazy-chunk.tsx',
      'src/app/components/ui/standard-modal.tsx',
      'src/hooks/useDirtyCloseGuard.ts',
      'src/contexts/UnsavedChangesContext.tsx',
      'src/app/components/ui/session-expiry-warning.tsx',
      'src/app/components/ui/global-command-center.tsx',
      'src/app/components/ui/smart-onboarding-hub.tsx',
      'src/app/components/ui/app-notification-drawer.tsx',
      'src/hooks/api/use-menu-bookmarks.ts',
      'src/lib/hooks/use-notifications.ts',
      'src/components/account/ProfileEditForm.tsx',
      'src/components/account/ChangePasswordForm.tsx',
      'src/components/account/MfaSettings.tsx',
      'src/components/account/SsoLinkSettings.tsx',
      'src/components/account/MyAttachments.tsx',
      'src/components/common/PagePagination.tsx',
      'src/components/ui/pagination.tsx',
    ],
  },
  {
    id: 'home',
    routes: ['/'],
    files: [
      'src/app/page.tsx',
      'src/app/home-metadata.ts',
      'src/app/home-data-boundary.tsx',
      'src/app/UnifiedDashboardClient.tsx',
      'src/app/components/dashboard/DashboardSkeleton.tsx',
      'src/app/components/dashboard/HomeSummaryCard.tsx',
      'src/app/components/dashboard/DeptJobHomeCard.tsx',
      'src/app/components/dashboard/BoardHome.tsx',
      'src/app/admin/community/boards/components/PostingStatusBadge.tsx',
      'src/app/components/dashboard/ApprovalHome.tsx',
      'src/app/components/dashboard/MemoReportHome.tsx',
      'src/app/components/dashboard/UnreadNotesCard.tsx',
      'src/app/components/dashboard/ScheduleHome.tsx',
      'src/app/components/dashboard/SurveyHome.tsx',
      'src/app/components/dashboard/PromotionHome.tsx',
      'src/app/components/dashboard/BannerSlider.tsx',
      'src/app/components/dashboard/PopupManager.tsx',
      'src/components/cms/CmsHomeIntro.tsx',
      'src/components/cms/CmsDocumentView.tsx',
      'src/components/cms/CmsFileList.tsx',
      'src/components/features/dashboard/RealTimeHomeSection.tsx',
      'src/components/features/dashboard/RealTimeDashboard.tsx',
      'src/app/components/ui/attachment-image.tsx',
    ],
  },
  {
    id: 'errors',
    routes: [],
    files: [
      'src/app/error.tsx',
      'src/app/not-found.tsx',
      'src/app/global-error.tsx',
      'src/app/admin/error.tsx',
      'src/app/components/ui/error-reference.tsx',
      'src/app/components/ui/standard-error-boundary.tsx',
    ],
  },
];

/** proxy 가 문서 요청마다 다시 싣는 요청 경로 헤더 — 레이아웃은 경로를 받지 못해 이 값으로 그 화면의 로케일을 정한다. */
export const REQUEST_PATHNAME_HEADER = 'x-app-pathname';

function normalizedPath(pathname: string | null | undefined): string {
  return (pathname ?? '').replace(/\/+$/, '') || '/';
}

/** 이 경로가 번역을 마친 화면인가. 경로를 모르면 아니다. */
export function isTranslatedRoute(pathname: string | null | undefined): boolean {
  if (!pathname || !pathname.trim()) return false;
  const path = normalizedPath(pathname);
  return TRANSLATED_SURFACES.some((surface) => surface.routes.includes(path));
}

/**
 * 이 경로에서 실제로 그리는 로케일 — 사용자가 고른 로케일이 한국어가 아니면 번역을 마친 화면에서만 그것을 쓰고, 그 밖(경로를 모를 때
 * 포함)은 한국어다. 문서 언어·화면 카탈로그·API 의 Accept-Language 가 모두 이 값을 따른다.
 */
export function effectiveLocale(preferred: AppLocale, pathname: string | null | undefined): AppLocale {
  return preferred !== DEFAULT_LOCALE && isTranslatedRoute(pathname) ? preferred : DEFAULT_LOCALE;
}

/**
 * 이 탭이 지금 그린 로케일 — 로케일 경계가 그릴 때마다 알린다. 쿠키는 탭끼리 함께 쓰므로 다른 탭이 바꿀 수 있고, 선택기는 쿠키를 먼저
 * 쓰고 다시 그리기를 기다린다. 주소도 화면보다 먼저 바뀔 수 있다(뒤로 가기). 요청 언어는 쿠키·주소가 아니라 이 값을 본다(경계가 아직
 * 그리지 않았으면 쿠키와 주소로 정한다).
 */
let renderedLocale: { readonly effective: AppLocale } | undefined;

export function rememberRenderedLocale(effective: AppLocale): () => void {
  const rendered = { effective };
  renderedLocale = rendered;
  return () => {
    if (renderedLocale === rendered) renderedLocale = undefined;
  };
}

/** 브라우저에서 지금 화면의 로케일(서버에서는 기본값) — API 요청의 Accept-Language 다. */
export function effectiveBrowserLocale(): AppLocale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  return renderedLocale?.effective ?? effectiveLocale(readBrowserLocale(), window.location.pathname);
}
