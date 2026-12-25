import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('use-intl');
vi.unmock('@/app/components/ui/toast');
vi.unmock('@/app/components/ui/confirm-modal');

const nav = vi.hoisted(() => ({ pathname: '/', refresh: vi.fn() }));
const reqState = vi.hoisted(() => ({
  locale: 'en' as 'ko' | 'en',
  pathname: '/' as string | null,
  passwordChangeRequired: false,
}));
const authUser = vi.hoisted(() => ({
  user: {
    id: 'hong',
    name: '홍길동',
    deptNm: '디지털정부본부',
    groups: ['ROLE_USER', 'ROLE_ADMIN'],
    permissions: [
      'DASHBOARD_READ',
      'DEPT_JOB_READ',
      'BOARD_READ',
      'APPROVAL_READ',
      'MEMO_RPT_READ',
      'SCHEDULE_READ',
      'SURVEY_READ',
      'CMS_READ',
      'BANNER_READ',
      'POPUP_READ',
      'NOTE_READ',
      'NOTI_READ',
      'MENU_READ',
    ],
    authorizationVersion: 'v1',
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: nav.refresh }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

vi.mock('next-themes', () => ({
  useTheme: () => ({ resolvedTheme: 'light', setTheme: vi.fn() }),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'NEXT_LOCALE' ? { value: reqState.locale } : undefined),
  }),
  headers: async () => new Headers(reqState.pathname ? { 'x-app-pathname': reqState.pathname } : {}),
}));

vi.mock('@/lib/auth/server-user', () => ({
  getServerUser: async () => (
    reqState.passwordChangeRequired ? { id: 'hong', passwordChangeRequired: true } : { id: 'hong', passwordChangeRequired: false }
  ),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: authUser.user, loading: false, mfaPending: false, logout: vi.fn() }),
  useOptionalAuth: () => ({ user: authUser.user, loading: false, mfaPending: false, logout: vi.fn() }),
}));

vi.mock('@/contexts/websocket-context', () => ({
  useWebSocket: () => ({ client: null, isConnected: true, subscribe: () => () => {} }),
}));

vi.mock('@/lib/api/generated-api-client', () => ({
  executeGeneratedOperation: vi.fn(async () => ({ list: [], total: 0, unreadCount: 0 })),
}));

vi.mock('@/services/business/user/MenuService', () => ({
  menuService: {
    getHeadMenus: vi.fn(async () => [
      { menuNo: 1000000, menuNm: '워크스페이스', upperMenuNo: 0, chkUrl: '/', modernRoute: '/', menuOrdr: 1 },
      { menuNo: 1000001, menuNm: '전자결재함', upperMenuNo: 1000000, chkUrl: '/approvals', modernRoute: '/approvals', menuOrdr: 2 },
    ]),
    getLeftMenus: vi.fn(async () => []),
    getMyBookmarkStatus: vi.fn(async () => ({
      bookmarks: [{ menuNo: 1000001, menuNm: '전자결재함', chkUrl: '/approvals', modernRoute: '/approvals' }],
      unavailableCount: 0,
    })),
  },
}));

vi.mock('@/services/business/user/userService', () => ({
  userService: { getMyProfile: vi.fn(async () => null) },
}));

vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    getDeptJobList: vi.fn(async () => ({
      total: 1,
      list: [{ deptTaskId: 1, deptTaskNm: '보안 점검 결과 보고' }],
    })),
  },
}));

vi.mock('@/services/business/memoreport/memoReportService', () => ({
  memoReportService: {
    getReceivedReports: vi.fn(async () => ({
      total: 1,
      list: [{ rptId: 1, rptTtl: '주간 보고서', rptrInqDt: null }],
    })),
  },
}));

vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptScheduleMonthList: vi.fn(async () => []),
}));

vi.mock('@/services/foundation/survey/SurveyParticipationService', () => ({
  surveyParticipationService: {
    getSurveys: vi.fn(async () => ({
      total: 1,
      list: [{ qestnrId: 'S1', qestnrSj: '시스템 만족도 조사', rlsYn: 'Y', responded: false, qestnrBgngDe: '20200101', qestnrEndDe: '20991231' }],
    })),
  },
}));

vi.mock('@/services/business/user/NoteService', () => ({
  noteService: { getUnreadReceivedCount: vi.fn(async () => 2) },
}));

vi.mock('@/services/business/user/BannerService', () => ({
  bannerService: {
    getReflectedBanners: vi.fn(async () => [
      { bnrSn: 1, bnrNm: '정기 점검 안내 배너', bnrExpln: '시스템 점검 안내', linkUrl: '/pages/intro', atchFileSn: null },
    ]),
  },
}));

vi.mock('@/services/business/user/PopupService', () => ({
  popupService: { getActivePopups: vi.fn(async () => []) },
}));

import { LocaleBoundary } from '@/i18n/LocaleBoundary';
import { messagesFor } from '@/i18n/messages';
import type { AppLocale } from '@/i18n/locales';
import { SITE_IDENTITY } from '@/config/site-identity';
import { ApplicationFrame } from '@/app/components/layout/ApplicationFrame';
import { Header } from '@/app/components/layout/header';
import { Sidebar } from '@/app/components/layout/sidebar';
import { Footer } from '@/app/components/layout/footer';
import UnifiedDashboardClient from '@/app/UnifiedDashboardClient';
import { generateHomeMetadata } from '@/app/home-metadata';
import { LayoutProvider } from '@/contexts/LayoutContext';
import { ToastProvider } from '@/app/components/ui/toast';
import { ConfirmProvider } from '@/app/components/ui/confirm-modal';
import { pendingApprovalCountQuery } from '@/queries/approval-home-query';
import { boardHomeQuery, type BoardHomeData } from '@/queries/board-home-query';
import { cmsHomeIntroQuery } from '@/queries/cms-query-options';

const HANGUL = /\p{Script=Hangul}/u;
const ATTRS = ['aria-label', 'title', 'placeholder', 'alt'] as const;

function hasKoreanLang(el: Element | null): boolean {
  for (let cur = el; cur; cur = cur.parentElement) {
    if (cur.getAttribute('lang') === 'ko') return true;
  }
  return false;
}

function unmarkedHangul(root: Element): string[] {
  const issues: string[] = [];
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    if (text && HANGUL.test(text) && !hasKoreanLang(node.parentElement)) issues.push(text);
  }
  for (const el of root.querySelectorAll('*')) {
    if (hasKoreanLang(el)) continue;
    for (const attr of ATTRS) {
      const value = el.getAttribute(attr);
      if (value && HANGUL.test(value)) issues.push(`${attr}=${value}`);
    }
  }
  return issues;
}

function makeQueryClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(pendingApprovalCountQuery.queryKey, { list: [], total: 3, page: 1, size: 1, totalPage: 1 });
  const boardData: BoardHomeData = {
    initialNotiList: [{ id: '1', title: '하반기 보안 점검 공지', date: '2026-12-01', isNew: true }],
    initialTaskList: [{ id: '2', title: '업무 기안 확인', date: '2026-12-01', isNew: false }],
    notiListTotal: 1,
    taskListTotal: 1,
    notiListUnavailable: false,
    taskListUnavailable: false,
  };
  client.setQueryData<BoardHomeData | null>(boardHomeQuery.queryKey, boardData);
  client.setQueryData(cmsHomeIntroQuery.queryKey, null);
  return client;
}

function renderShellAndHome(preferred: AppLocale, initialMenus: Parameters<typeof Header>[0]['initialMenus']) {
  const client = makeQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <LocaleBoundary preferred={preferred} messages={messagesFor(preferred)} koreanMessages={preferred === 'ko' ? undefined : messagesFor('ko')}>
        <ToastProvider>
          <ConfirmProvider>
            <LayoutProvider>
              <ApplicationFrame
                header={<Header initialMenus={initialMenus} />}
                sidebar={<Sidebar initialMenus={initialMenus} />}
                footer={<Footer />}
              >
                <UnifiedDashboardClient />
              </ApplicationFrame>
            </LayoutProvider>
          </ConfirmProvider>
        </ToastProvider>
      </LocaleBoundary>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  document.documentElement.lang = 'ko';
  nav.pathname = '/';
  reqState.locale = 'en';
  reqState.pathname = '/';
  reqState.passwordChangeRequired = false;
});

describe('공통 쉘·업무 홈 영어 완결성 (ADR-0063 2단계)', () => {
  it('기본 설정에서는 헤더와 모바일 서랍에 언어 선택기를 렌더링하지 않는다', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', undefined);
    await act(async () => {
      renderShellAndHome('ko', []);
    });
    expect(screen.getByRole('heading', { name: '업무 홈' })).toBeInTheDocument();
    expect(screen.queryAllByRole('group', { name: '언어', hidden: true })).toHaveLength(0);
  });

  it('unmarkedHangul 빨간 검증: lang="ko" 표지가 없는 한글 텍스트·속성은 적발하고 표지가 있으면 통과한다', () => {
    document.documentElement.lang = 'en';
    const view = render(
      <div>
        <span>미표지 텍스트</span>
        <button type="button" aria-label="미표지 속성">OK</button>
        <span lang="ko">표지된 텍스트</span>
      </div>,
    );
    expect(unmarkedHangul(view.container)).toEqual(['미표지 텍스트', 'aria-label=미표지 속성']);
  });

  it('영어 로케일의 업무 홈(/)·헤더·사이드바·바닥글은 고정 문구를 영어로 그리고 DB 데이터는 lang="ko" 표지를 달아 표지 없는 한글이 없다', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', 'true');
    nav.pathname = '/';
    const initialMenus = [
      { menuNo: 1000000, menuNm: '워크스페이스', upperMenuNo: 0, chkUrl: '/', modernRoute: '/', menuOrdr: 1 },
      { menuNo: 1000001, menuNm: '전자결재함', upperMenuNo: 1000000, chkUrl: '/approvals', modernRoute: '/approvals', menuOrdr: 2 },
    ];
    await act(async () => {
      renderShellAndHome('en', initialMenus);
    });

    await waitFor(
      () => {
        expect(screen.getByRole('heading', { name: 'Work home' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: '정기 점검 안내 배너' })).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    expect(document.documentElement.lang).toBe('en');
    expect(screen.getAllByRole('group', { name: 'Language', hidden: true })).toHaveLength(2);
    expect(screen.getByText('Skip to main content')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Service areas' })).toBeInTheDocument();
    const nameMatches = screen.getAllByText('홍길동');
    expect(nameMatches.length).toBeGreaterThanOrEqual(2);
    for (const el of nameMatches) expect(el).toHaveAttribute('lang', 'ko');
    expect(screen.getByText('하반기 보안 점검 공지').closest('[lang="ko"]')).not.toBeNull();
    expect(unmarkedHangul(document.body)).toEqual([]);
  });

  it('미번역 경로(/approvals)에서는 영어 쿠키여도 쉘이 한국어로 그려지고 언어 안내만 영어로 표시된다', async () => {
    nav.pathname = '/approvals';
    await act(async () => {
      renderShellAndHome('en', []);
    });

    const notice = screen.getByTestId('korean-only-notice');
    expect(notice).toHaveTextContent('This page is available in Korean only.');
    expect(notice).toHaveAttribute('lang', 'en');
    expect(document.documentElement.lang).toBe('ko');
    expect(screen.getByRole('heading', { name: '업무 홈' })).toBeInTheDocument();
  });

  it('generateHomeMetadata 는 영어·한국어 및 임시 비밀번호 관문 상태를 구분해 제목을 낸다', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_I18N', 'true');
    reqState.locale = 'en';
    reqState.pathname = '/';
    reqState.passwordChangeRequired = false;
    expect(await generateHomeMetadata()).toEqual({
      title: `Work home | ${SITE_IDENTITY.frameworkName}`,
    });

    reqState.locale = 'ko';
    expect(await generateHomeMetadata()).toEqual({
      title: `업무 홈 | ${SITE_IDENTITY.frameworkName}`,
    });

    reqState.locale = 'en';
    reqState.passwordChangeRequired = true;
    expect(await generateHomeMetadata()).toEqual({
      title: `비밀번호 변경 | ${SITE_IDENTITY.frameworkName}`,
    });
  });
});
