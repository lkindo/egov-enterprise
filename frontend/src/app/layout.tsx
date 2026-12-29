import React from 'react';
import type { Metadata } from 'next';
// [2026-11-15] 본문 글꼴 Nuri Sans — Pretendard 가변 글꼴을 글자 범위별 조각으로 나눈 OFL 수정본(scripts/fonts/build-nuri-sans.py).
//   한글 전체를 담은 2MB 한 벌은 모든 화면이 받아 첫 방문이 느렸다(Lighthouse 모의 첫 그림 11초). 브라우저는 unicode-range 가
//   화면 글자와 겹치는 조각만 받는다 — 로그인은 기본 라틴·화면 문구 음절 세 조각(185KB)이다. next/font/local 은
//   unicode-range 를 지원하지 않아 @font-face 를 생성 CSS 로 둔다. 미리 불러오지 않고 font-display 는 optional 이다 —
//   느린 첫 방문은 대체 글꼴을 유지해 늦은 글꼴 전환을 막고, 받은 조각은 다음 방문에 쓴다.
import './fonts/nuri-sans.css';
import './globals.css';
import { ThemeProvider } from './components/theme-provider';
import Providers from './providers';
import { ApplicationFrame } from './components/layout/ApplicationFrame';
import { Header } from './components/layout/header';
import { Sidebar } from './components/layout/sidebar';
import { Footer } from './components/layout/footer';
import { Inter, Outfit } from 'next/font/google';
import { PageTransition } from './components/layout/page-transition';
import { resolveBrandTheme } from '@/lib/theme/brand-theme';
import { resolveDensity } from '@/lib/theme/density';
import { serverUploadLimitAttributes } from '@/lib/attachments/server-upload-limits';
import { serverSsoLabel, ssoAttributes } from '@/lib/auth/sso-setting';
import { GlobalUIComponents } from './components/layout/GlobalUIComponents';
import { cookies, headers } from 'next/headers';
import { getInitialMenus } from '@/lib/api/menu-loader';
import { Suspense } from 'react';
import { getServerUser } from '@/lib/auth/server-user';
import { SITE_IDENTITY } from '@/config/site-identity';
import { POPSTATE_GATE_SCRIPT } from '@/lib/navigation/popstate-gate';
import { SIDEBAR_COLLAPSE_SCRIPT } from '@/lib/layout/sidebar-collapse-script';
import { LocaleBoundary } from '@/i18n/LocaleBoundary';
import { contentLang } from '@/i18n/content-lang';
import { messagesFor } from '@/i18n/messages';
import { requestEffectiveLocale, requestLocale, serverTranslator } from '@/i18n/server-locale';
import { CommonText } from './components/layout/ShellText';

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  variable: '--font-inter',
});

const outfit = Outfit({
  subsets: ['latin'],
  display: 'swap',
  preload: false,
  variable: '--font-outfit',
});

export const metadata: Metadata = {
  title: SITE_IDENTITY.siteName,
  description: SITE_IDENTITY.siteDescription,
};

// [csp Phase 4] nonce CSP 는 모든 문서가 요청 시점에 렌더된다는 전제 위에 서 있다 —
// 정적 프리렌더 HTML 의 inline script 에는 그 요청의 nonce 가 없어 통째로 차단된다.
// 아래 cookies() 사용만으로도 현재는 전 라우트가 동적이지만, 그 사실은 리팩터링 한 번에
// 조용히 사라질 수 있는 부수효과라 명시적 불변식으로 고정한다(csp-policy 계약이 유지를 강제).
export const dynamic = 'force-dynamic';

async function AppShell({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get('accessToken')?.value;
  // [2026-10-21 GAP-FE-003] 머리글·사이드바는 셸과 함께 보낸다 — 각자 Suspense 로 따로 스트리밍하면 늦게 공개된 사이드바가
  //   그 사이 바뀐 주소(빠른 이동)로 하이드레이션해 서버 HTML 과 어긋났다(React #418). 메뉴 조회는 같은 백엔드라 첫 화면을
  //   크게 늦추지 않고, 실패하면 빈 메뉴다. 자리표시가 없으니 자리표시가 사이드바로 바뀌며 포커스가 떨어지는 일도 없다(2.4.3).
  const initialMenus = await getInitialMenus(accessToken);

  return (
    <ApplicationFrame
      header={<Header initialMenus={initialMenus} />}
      sidebar={<Sidebar initialMenus={initialMenus} />}
      footer={<Footer />}
    >
      <PageTransition>
        <Suspense fallback={<div className="flex min-h-64 items-center justify-center text-muted-foreground"><h1 className="sr-only"><CommonText k="loadingPageTitle" /></h1><p role="status"><CommonText k="loadingPageStatus" /></p></div>}>
          {children}
        </Suspense>
      </PageTransition>
    </ApplicationFrame>
  );
}

async function ProvidersWithAuth({ children }: { children: React.ReactNode }) {
  // 인증 정보를 서버 사이드에서 미리 조회 (성능 최적화 및 플리커 방지). 요청 하나에서 한 번만 읽는다 — 업무 홈 서버 자식도 같은
  // 함수로 읽어 '/' 요청의 /auth/me 가 두 번 나가지 않는다(lib/auth/server-user.ts).
  const initialUser = await getServerUser();

  return (
    <Providers initialUser={initialUser}>
      <Suspense fallback={null}>
        <GlobalUIComponents />
      </Suspense>
      <Suspense fallback={
        <main className="min-h-screen flex items-center justify-center font-bold text-lg text-primary">
          <div>
            <h1 className="sr-only" lang={contentLang(SITE_IDENTITY.siteAccessibleName)}>{SITE_IDENTITY.siteAccessibleName}</h1>
            <p role="status" aria-live="polite"><CommonText k="preparingApp" /></p>
          </div>
        </main>
      }>
        <AppShell>
          {children}
        </AppShell>
      </Suspense>
    </Providers>
  );
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // [csp Phase 4] next-themes 는 FOUC 방지 inline <script> 를 직접 렌더하는데, Next 의 자동
  // nonce 부착은 Next 가 생성하는 태그에만 미쳐 이 스크립트는 nonce 없이 나간다 — 그러면
  // CSP 가 테마 초기화만 조용히 차단한다(2026-08-20 CI e2e 실측: sha256-J9cZ… 전 페이지 차단,
  // 로컬 프로드 렌더에서 inline 11개 중 유일한 무-nonce 스크립트로 해시까지 일치 확인).
  // proxy.ts(nextWithCsp)가 요청당 x-nonce 를 실어 주고 여기서 prop 으로 넘긴다.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // 브랜드 프로필은 배포 단위 서버 설정이다 — allowlist 검증을 거쳐 <html> 한 곳에만 배선한다
  // (라우트별 배정은 ADR-0004 금지, 미설정 시 premium). theme-token-contract 가 이 배선을 강제한다.
  const brandTheme = resolveBrandTheme(process.env.BRAND_THEME);
  // 밀도 축은 브랜드와 직교하는 배포 단위 서버 설정이다(D1) — 같은 규칙으로
  // allowlist 검증 뒤 <html> 한 곳에만 배선한다(미설정 시 comfortable = 렌더링 무변경).
  const density = resolveDensity(process.env.UI_DENSITY);
  // 파일당 업로드 상한도 배포 단위 서버 설정이다 — API 가 읽는 것과 같은 변수를 읽어 <html> 에 싣고, 브라우저의 업로더·게시판
  // 설정 화면이 그 값을 상한으로 쓴다(server-upload-limits.ts). 미설정이면 서버 기본값이다.
  const uploadLimitAttributes = serverUploadLimitAttributes(process.env.FILE_UPLOAD_MAX_SIZE);
  // [2026-11-26 ADR-0063] 화면 로케일은 쿠키로 고르고 <html lang> 과 카탈로그가 같은 값을 쓴다. 미번역 화면 영역은 ApplicationFrame 이 ko 로 다시 감싼다.
  // [2026-11-26 ADR-0063] 고른 로케일(쿠키)과 이 화면에서 실제로 그리는 로케일 — 번역을 마치지 않은 화면은 한국어다. 문서 언어는
  //   실제 로케일이고, 화면을 옮기면 로케일 경계가 맞춘다.
  const locale = await requestLocale();
  const effective = await requestEffectiveLocale();
  const t = await serverTranslator('common', effective);
  // [2026-09-16 GAP-UIF-001] next/font 변수는 <html>(:root)에 둔다. globals.css 의 @theme 는
  // --font-sans 를 :root 에서 계산하는데, 변수를 body 에만 두면 그 시점에 값이 없어 별칭 전체가
  // 무효가 되고 브라우저는 시스템 대체 글꼴로 떨어졌다 — 번들한 본문 글꼴이 쓰이지 않았다.
  return (
    <html
      lang={effective}
      className={`${inter.variable} ${outfit.variable} scroll-pt-16`}
      data-brand-theme={brandTheme}
      data-density={density}
      {...uploadLimitAttributes}
      {...ssoAttributes(serverSsoLabel('SSO'))}
      suppressHydrationWarning
    >
      <body className="antialiased font-sans">
        {/* [2026-10-03] 뒤로 가기 미저장 확인의 문지기 — 앱 번들(Next 라우터의 popstate 처리기)보다 먼저 등록돼야 한다
            (popstate-gate.ts). 정적 문자열이고 요청 nonce 를 붙인다. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: POPSTATE_GATE_SCRIPT }} />
        {/* [2026-10-05] 넓은 화면 사이드바 접힘을 그리기 전에 되살린다 — 본문보다 먼저 실행돼야 첫 화면이 펼쳤다가 접히지
            않는다(sidebar-collapse-script.ts). 정적 문자열이고 요청 nonce 를 붙인다. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: SIDEBAR_COLLAPSE_SCRIPT }} />
        <ThemeProvider
          attribute="class"
          defaultTheme="light"
          enableSystem
          disableTransitionOnChange
          enableColorScheme
          nonce={nonce}
        >
          {/* [a11y] 이 폴백은 최외곽이라 표시되는 동안 헤더/사이드바/main 이 전혀 렌더되지 않는다.
              종전 순수 div 였던 탓에 이 상태에서는 landmark-one-main·region·page-has-heading-one 이
              모두 위반이었다(2026-07-27 axe 감사에서 실제로 이 노드가 지목됨).
              로딩 상태도 랜드마크 안에 있어야 하고, 진행 상황은 스크린리더에 알려야 한다. */}
          <Suspense fallback={
            <main className="min-h-screen flex items-center justify-center font-bold text-lg text-primary">
              <div>
                <h1 className="sr-only" lang={contentLang(SITE_IDENTITY.siteAccessibleName)}>{SITE_IDENTITY.siteAccessibleName}</h1>
                <p role="status" aria-live="polite">{t('checkingSession')}</p>
              </div>
            </main>
          }>
            <LocaleBoundary preferred={locale} messages={messagesFor(locale)} koreanMessages={locale === 'ko' ? undefined : messagesFor('ko')}>
              <ProvidersWithAuth>
                {children}
              </ProvidersWithAuth>
            </LocaleBoundary>
          </Suspense>
        </ThemeProvider>
      </body>
    </html>
  );
}
