import { expect, type Locator, type Page } from '@playwright/test';

// 주소는 서버 로그아웃보다 먼저 바뀔 수 있다. 이전 세션을 확인하거나 다시 로그인하기 전에 서버 처리를 기다린다.
export async function clickLogoutAndAwaitServer(page: Page, logoutButton: Locator) {
    const [logoutResponse] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/logout'
            && response.request().method() === 'POST', { timeout: 15000 }),
        logoutButton.click(),
    ]);
    expect(logoutResponse.status(), '화면 서버의 로그아웃 요청이 끝나야 한다').toBe(200);
    // HTTP 200 은 세 결과(confirmed·unconfirmed·not-requested)에 공통이다 — 평소의 로그아웃은 백엔드가 확인한 것까지 본다.
    expect((await logoutResponse.json())?.data?.serverLogout, '백엔드 로그아웃이 확인돼야 한다').toBe('confirmed');
}
