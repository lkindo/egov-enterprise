/**
 * 실시간 대시보드(`dashboard`) 도메인 매뉴얼 격리 캡처 플러그인(1장: 사용자 1장).
 * 최초 STOMP SUBSCRIBE 직후 초기 스냅샷이 없으므로 5초 주기 프레임 도착까지 대기한 뒤 촬영한다.
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  dismissNoticePopups,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'dashboard';

export async function run({ webUrl, chromium, credentials, shotsDir }) {
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    await userPage.goto(`${webUrl}/`, { waitUntil: 'load' });
    const heading = userPage.locator('#home-realtime');
    await heading.waitFor({ state: 'visible', timeout: 20_000 });
    const section = heading.locator('xpath=ancestor::section[1]');
    await section.scrollIntoViewIfNeeded();

    // 5초 브로드캐스트 프레임이 도착해 '통계 수신 대기 중'이 사라질 때까지 대기 (최대 15초)
    await userPage.waitForFunction(() => {
      const h = document.getElementById('home-realtime');
      const sec = h?.closest('section');
      if (!sec) return false;
      const text = sec.textContent || '';
      return text.includes('실시간 연결됨') && !text.includes('통계 수신 대기 중');
    }, null, { timeout: 15_000 }).catch(() => null);
    await pause(300);

    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'dash-home-realtime-connected',
      file: 'dash-home-realtime-connected.png',
      caption: '업무 홈 — 실시간 상태 구역(연결 및 수치 수신 완료)',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/' },
      cropLocator: section,
      badges: [],
    });
    await userCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
