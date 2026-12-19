/**
 * 시연·참조(`showcase`) 도메인 매뉴얼 격리 캡처 플러그인(5장: 관리자 5장).
 * 주의: demo 전용 미노출/비활성 라우트이므로 직접 URL 로 이동하며, finally 에서 localStorage['hub-theme-config'] 를 비운다.
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  dismissNoticePopups,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'showcase';

export async function run({ webUrl, chromium, credentials, shotsDir }) {
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  let adminPage = null;
  try {
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);
    await dismissNoticePopups(adminPage);

    // 1. show-patterns-overview
    await adminPage.goto(`${webUrl}/admin/patterns`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '업무 화면 패턴 갤러리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await adminPage.getByText('RQ-2026-0012').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'show-patterns-overview',
      file: 'show-patterns-overview.png',
      caption: '업무 화면 패턴 갤러리 전체 화면',
      audience: 'admin',
      route: '/admin/patterns',
      expectRoute: { pathname: '/admin/patterns', heading: '업무 화면 패턴 갤러리' },
      fullPage: true,
      badges: [],
    });

    // 2. show-patterns-a2-editing (COM001 편집 → COM002 클릭 시 미저장 경고 노출)
    const a2Section = adminPage.locator('[data-testid="master-detail-page"]').first();
    await a2Section.scrollIntoViewIfNeeded();
    await a2Section.getByText('COM001').first().click();
    const nameInput = a2Section.getByRole('textbox', { name: /^이름/ }).first();
    await nameInput.waitFor({ state: 'visible', timeout: 10_000 });
    await nameInput.fill('사용 여부(편집 예시)');
    await a2Section.getByText('COM002').first().click();
    await a2Section.getByText(/저장하지 않은 변경이 있습니다/).first().waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'show-patterns-a2-editing',
      file: 'show-patterns-a2-editing.png',
      caption: 'A2+A3 코드 그룹 관리 — 인라인 편집 및 미저장 전환 경고',
      audience: 'admin',
      route: '/admin/patterns',
      expectRoute: { pathname: '/admin/patterns' },
      cropLocator: a2Section,
      badges: [],
    });
    await a2Section.getByRole('button', { name: '변경 버리고 이동', exact: true }).click().catch(() => null);

    // 3. show-patterns-a7-report
    const a7Section = adminPage.locator('[data-testid="report-page"]').first();
    await a7Section.scrollIntoViewIfNeeded();
    await a7Section.getByTestId('report-basis').waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'show-patterns-a7-report',
      file: 'show-patterns-a7-report.png',
      caption: 'A7 부서별 요청 처리 현황(요약·막대·원본 데이터)',
      audience: 'admin',
      route: '/admin/patterns',
      expectRoute: { pathname: '/admin/patterns' },
      cropLocator: a7Section,
      badges: [],
    });

    // 4. show-layout-default (clean localStorage)
    await adminPage.goto(`${webUrl}/admin/system/layout`, { waitUntil: 'load' });
    await adminPage.evaluate(() => window.localStorage.removeItem('hub-theme-config'));
    await adminPage.reload({ waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '시스템 테마 및 디자인 토큰 제어', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'show-layout-default',
      file: 'show-layout-default.png',
      caption: '디자인 토큰 제어 기본 화면',
      audience: 'admin',
      route: '/admin/system/layout',
      expectRoute: { pathname: '/admin/system/layout', heading: '시스템 테마 및 디자인 토큰 제어' },
      fullPage: true,
      badges: [],
    });

    // 5. show-layout-preview-modified (적용 전 미리보기)
    await adminPage.locator('#theme-base-radius').fill('1.2');
    await adminPage.getByRole('button', { name: '브랜드 색상 #10b981 선택', exact: true }).click();
    await pause(250);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'show-layout-preview-modified',
      file: 'show-layout-preview-modified.png',
      caption: '곡률·색상 조정 미리보기(이 브라우저에 적용 전)',
      audience: 'admin',
      route: '/admin/system/layout',
      expectRoute: { pathname: '/admin/system/layout' },
      fullPage: true,
      badges: [],
    });

    await adminPage.evaluate(() => window.localStorage.removeItem('hub-theme-config')).catch(() => {});
    await adminCtx.close();
  } finally {
    await adminPage?.evaluate(() => window.localStorage.removeItem('hub-theme-config')).catch(() => {});
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
