import { expect,test } from '../fixtures/browser-test';
import { waitForHydration } from '../fixtures/hydration';
test.describe('오류 피드백', () => {
    test.describe('Advanced Resilience', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test("주입한 API 500 응답의 오류 알림과 사용자 관리 제목을 표시한다", async ({ page, consoleGuard }) => {
            consoleGuard.expectErrors([{
                    id: 'E2E-RESILIENCE-USERS-500',
                    specScope: 'error-recovery.spec.ts :: 주입한 API 500 응답의 오류 알림과 사용자 관리 제목을 표시한다',
                    channel: 'response',
                    urlPattern: /\/api\/v1\/admin\/system\/users(?:\?|$)/,
                    messagePattern: null,
                    method: 'GET',
                    status: 500,
                    // 전역 QueryClient retry:1 때문에 같은 fault injection이 최대 두 번 관측될 수 있다.
                    maxOccurrences: 2,
                    reason: '사용자 목록의 graceful degradation을 검증하려고 이 테스트가 500 응답을 주입한다.',
                    expiresAt: '2027-06-30',
                }]);
            console.log('>>> Step 1: Navigating to User Management');
            await page.goto('/admin/user/manage');
            await expect(page.getByRole('heading', { name: '사용자 관리' }).first()).toBeVisible();
            console.log('>>> Step 2: Intercepting User List API to return 500');
            // Intercept the users list API and force it to fail
            await page.route('**/api/v1/admin/system/users*', async (route) => {
                console.log(`>>> Blocking request to: ${route.request().url()}`);
                await route.fulfill({
                    status: 500,
                    contentType: 'application/json',
                    body: JSON.stringify({ message: 'Internal Server Error (Simulated)' })
                });
            });
            console.log('>>> Step 3: Triggering Refresh/Search to cause failure');
            // Use a more specific locator to avoid announcer or other inputs
            const searchInput = page.locator('input[placeholder*="identity"], input[placeholder*="검색"]').first();
            await expect(searchInput).toBeVisible({ timeout: 20000 });
            // 하이드레이션 전 입력은 React 가 되돌린다 — 아래에서 검색이 만든 목록 상태를 단언하므로 먼저 기다린다.
            await waitForHydration(searchInput);
            await searchInput.clear();
            await searchInput.fill('ForceFail');
            await page.keyboard.press('Enter');
            console.log('>>> Step 4: Verifying Error Surface (Sonner toast)');
            // /admin/user/manage(UserOrgHubClient)는 500을 client.ts 인터셉터의 전역
            // 'api-error' 이벤트 → ToastProvider → Sonner 토스트(role="status")로도 노출하며,
            // 백엔드 메시지(모의 500 body의 message)를 그대로 표시한다.
            // 과거 셀렉터 [role="alert"]는 Sonner의 '빈' aria-live announcer만 매칭해 타임아웃되었으므로,
            // 실제 렌더 텍스트('Internal Server Error (Simulated)')로 단언한다.
            const errorToast = page.getByText('Internal Server Error (Simulated)').first();
            await expect(errorToast).toBeVisible({ timeout: 15000 });
            const alertText = await errorToast.innerText();
            console.log(`>>> Detected Error Surface Text: ${alertText}`);
            console.log('>>> Error surface successfully detected and verified.');
            // 목록 자리도 실패를 말해야 한다 — 전역 알림만 보고 표가 '검색 결과 없음'이나 직전 행을 그리면 실패가 정상 결과로 보인다.
            //   전역 알림의 빈 announcer 와 섞이지 않게 표 안의 alert 로 좁힌다.
            const usersTable = page.getByRole('table', { name: '사용자 목록' });
            await expect(usersTable.getByRole('alert')).toContainText('데이터를 불러오지 못했습니다', { timeout: 15000 });
            await expect(usersTable.getByTestId('empty-table-msg')).toHaveCount(0);
            await expect(usersTable.getByRole('button', { name: /상세 열기$/ })).toHaveCount(0);
            // UI should still be interactable
            await expect(page.getByRole('heading', { name: '사용자 관리' }).first()).toBeVisible();
        });
        test("게시글 제목 256자 제한과 우회 입력의 오류·포커스·aria 연결을 검증한다", async ({ page }) => {
            // 경계값(257자) 제출은 zod 검증 실패를 의도한다. 기대된 입력 오류는 console error가 아니라
            // field와 프로그램적으로 연결된 inline 메시지·aria-invalid·focus 이동으로 안내되어야 한다.
            await page.goto('/admin/community/boards/insert-board-article?bbsId=BBSMSTR_AAAAAAAAAAAA');
            const hugeTitle = 'B'.repeat(257); // 표준 제목 한도 256자의 바로 다음 경계
            const validContent = 'Content '.repeat(100);
            console.log('>>> Step 1: Filling form with large payload');
            const titleInput = page.locator('input[name="pstTtl"], input[name="nttSj"], [data-testid="article-title-input"]').first();
            // 실제 사용자 입력은 maxlength가 256자로 잘라 준다. 여기서는 native 방어를 먼저 확인한 뒤
            // legacy draft/autofill/DOM 조작처럼 제한을 우회해 들어온 값도 Zod가 거부하고 오류 위치로
            // 안내하는 defense-in-depth 경계를 검증한다.
            await expect(titleInput).toHaveAttribute('maxlength', '256');
            await titleInput.evaluate((element) => element.removeAttribute('maxlength'));
            await titleInput.fill(hugeTitle);
            await expect(titleInput).toHaveValue(hugeTitle);
            // Using locator for TipTap/ProseMirror editor with robust fallbacks
            const editor = page.locator('.ProseMirror, textarea[name="pstCn"], textarea[name="nttCn"]').first();
            await editor.fill(validContent);
            console.log('>>> Step 2: Attempting to submit');
            const submitBtn = page.locator('button[type="submit"]').first();
            await submitBtn.click();
            // native 제한을 우회한 pstTtl(257자)은 zod max(256)을 초과하므로 제출 시 검증이 '항상' 실패한다.
            // providers.tsx의 zod 에러맵이 too_big(string)을 '최대 {maximum}자 이하로 입력해야 합니다.'로
            // 매핑하고, 이 메시지는 pstTtl FormItem의 inline FormMessage(및 useAppForm의 Sonner 토스트)에
            // 렌더된다. 과거 getByRole('alert')는 Sonner의 '빈' announcer를 매칭하던 오탐이었으므로,
            // 실제 검증 메시지를 그 렌더 surface에서 단언한다.
            const validationMessage = page.getByText('최대 256자 이하로 입력해야 합니다').first();
            await expect(validationMessage).toBeVisible({ timeout: 30000 });
            await expect(titleInput).toBeFocused();
            await expect(titleInput).toHaveAttribute('aria-invalid', 'true');
            const errorMessageId = await titleInput.getAttribute('aria-errormessage');
            expect(errorMessageId, 'invalid title은 inline 오류 id를 aria-errormessage로 참조해야 함').toBeTruthy();
            await expect(page.locator(`[id="${errorMessageId}"]`)).toContainText('최대 256자 이하로 입력해야 합니다');
            const alertText = await validationMessage.innerText();
            console.log(`>>> Submission Validation Text: '${alertText}'`);
            // 경계값 초과 제출은 반드시 최대 길이 검증 메시지를 노출해야 한다(계약 단언).
            expect(alertText, `경계값(257자) 제출은 최대 길이 검증 메시지를 노출해야 함 (실제: '${alertText}')`)
                .toContain('최대 256자 이하로 입력해야 합니다');
        });
    });
});
test.describe('잘못된 입력', () => {
    test.describe('Deep Security Guard', () => {
        test.describe('URL Integrity & Navigation Guards', () => {
            test.use({ storageState: 'playwright/.auth/admin.json' });
            test("잘못된 게시글 식별자에서도 전역 셸을 유지한다", async ({ page }) => {
                // 쿼리 문자열 자체는 오류가 아니다. 종전 패턴은 해당 문자열이 포함된 모든 콘솔/HTTP 오류를
                // 상태·횟수와 무관하게 숨겼다. 셸 생존 외의 브라우저 오류가 생기면 그대로 실패시킨다.
                const malformedPaths = [
                    '/admin/community/boards/detail?bbsId=INVALID_ID&pstSn=999999',
                    '/admin/user/manage?userId=../../../etc/passwd',
                    '/admin/system/menus?menuId=--'
                ];
                for (const path of malformedPaths) {
                    console.log(`>>> Checking malformed path: ${path}`);
                    await page.goto(path);
                    // 핵심 계약: 화이트 스크린(React 런타임 크래시)이 아니어야 한다 → 관리자 셸이 생존해야 함.
                    // (auto consoleGuard가 pageerror/console.error/hydration을 이미 실패로 잡으므로 이중 방어)
                    await expect(page.locator('aside, nav, header').first()).toBeVisible({ timeout: 15000 });
                    console.log(`>>> Malformed path ${path} handled gracefully (shell survived).`);
                }
            });
        });
    });
});
