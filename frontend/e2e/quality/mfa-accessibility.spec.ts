import { createHmac, randomBytes } from 'node:crypto';
import { Page } from '@playwright/test';
import { expect,test } from '../fixtures/browser-test';
import { clickLogoutAndAwaitServer } from '../helpers/logout';
import { expectNoAccessibilityViolations } from '../fixtures/accessibility';
import { SITE_IDENTITY } from '../../src/config/site-identity';

// Scope worker-level artifact options to this synthetic-secret workflow only.
// Console/HTTP assertions stay active; finally closes pages before DOM error-context capture.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function fixtureTotp(secret: string, step: number): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = [...secret].map(character => alphabet.indexOf(character).toString(2).padStart(5, '0')).join('');
    const key = Buffer.from(bits.match(/.{8}/g)!.map(byte => Number.parseInt(byte, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = createHmac('sha1', key).update(counter).digest();
    const offset = digest[digest.length - 1]! & 15;
    return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

async function openAnonymousLogin(page: Page, url: string) {
    // SSR heading/font checks can finish before hydration sends the session request.
    // Observe the expected 401 before teardown checks that its ledger was consumed.
    await Promise.all([
        page.waitForResponse(response =>
            new URL(response.url()).pathname === '/api/v1/auth/me'
            && response.request().method() === 'GET'
            && response.status() === 401),
        page.goto(url),
    ]);
    await expect(page).toHaveTitle(`로그인 | ${SITE_IDENTITY.frameworkName}`);
}

test.describe('실제 추가 인증과 키보드 접근성', () => {
    test('선택 등록부터 추가 인증 로그인까지 제한 쿠키·키보드·오류 초점을 검증한다', async ({ actorPage, adminRequest }) => {
        const userId = `e2e_mfa_${randomBytes(5).toString('hex')}`;
        const password = `Mfa1!${randomBytes(16).toString('hex')}`;
        const created = await adminRequest.post('/api/v1/admin/system/users', {
            data: { userId, pswd: password, userNm: 'E2E 인증 사용자', role: 'USER' },
        });
        expect(created.status(), '격리된 MFA 사용자 생성').toBe(201);
        const actor = await actorPage({ storageState: { cookies: [], origins: [] } });
        const { page, context, guard } = actor;
        const specScope = 'mfa-accessibility.spec.ts :: 선택 등록부터 추가 인증 로그인까지 제한 쿠키·키보드·오류 초점을 검증한다';
        guard.expectErrors([{
            id: 'E2E-MFA-LOGIN-ME-401',
            specScope,
            channel: 'response', urlPattern: /\/api\/v1\/auth\/me(?:\?|$)/,
            messagePattern: null, method: 'GET', status: 401, minOccurrences: 1, maxOccurrences: 4,
            reason: '최초 비로그인 진입과 명시적 로그아웃 뒤의 세션 확인이다.', expiresAt: '2027-06-30',
        }, {
            // 등록 시작은 일반 세션을 폐기한다. 업무 홈 카드·홍보 조각(배너·팝업)·머리글 조회는 첫 화면 뒤 늦게 시작해(실측 카드 약 0.7초,
            //   홍보 조각은 그 뒤 — dynamic 청크를 받은 뒤라 가장 늦다) 등록 시작과 겹칠 수 있고, 그때 응답 전이던 조회는 401 을 받는다 —
            //   피할 수 없는 정상 결과다(run 40054825686·40064558263, 느린 CI 에서만 겹쳤다). 앱은 그 401 을 세션 만료로 다루지 않는다
            //   (lib/api/client.ts) — 아래 '등록 모달을 제거하지 않는다' 단언이 그 동작을 본다.
            id: 'E2E-MFA-ENROLLMENT-REVOKED-QUERY-401',
            specScope,
            channel: 'response',
            urlPattern: /\/api\/v1\/(?:notes\/received\/unread-count|memo-reports\/received|schedules\/monthly|surveys|dept-jobs|notifications(?:\/unread-count)?|banners\/reflected|popups\/active)(?:\?|$)/,
            messagePattern: null, method: 'GET', status: 401, minOccurrences: 0, maxOccurrences: 12,
            reason: '등록 시작이 일반 세션을 폐기할 때 응답 전이던 업무 홈 카드·홍보 조각·머리글 조회다.', expiresAt: '2027-06-30',
        }, {
            // 위 조회의 401 이 등록 응답보다 먼저 오면 인터셉터가 재발급을 시도하고, 폐기된 세션이라 401 이다. 재발급은 한 번에 하나지만
            //   앞 재발급이 끝난 뒤 늦게 온 401 이 다시 부를 수 있다(lib/api/client.ts 의 단일 실행은 진행 중일 때만 묶는다).
            id: 'E2E-MFA-ENROLLMENT-REVOKED-REISSUE-401',
            specScope,
            channel: 'response', urlPattern: /\/api\/auth\/reissue(?:\?|$)/,
            messagePattern: null, method: 'POST', status: 401, minOccurrences: 0, maxOccurrences: 3,
            reason: '등록 시작 전 조회의 401 이 부른 재발급이 폐기된 세션이라 거절된 것이다.', expiresAt: '2027-06-30',
        }]);
        // A failed secret-bearing fill must not copy its value into an assertion/call log.
        const fillSecret = async (label: string, value: string) => {
            try {
                const input = page.getByLabel(label, { exact: true });
                await input.waitFor({ state: 'visible' });
                // Avoid fill(value) call-log arguments as well as media snapshots.
                await input.evaluate((element, nextValue) => {
                    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
                    setter.call(element, nextValue);
                    element.dispatchEvent(new Event('input', { bubbles: true }));
                }, value);
            }
            catch { throw new Error(`민감 입력 컨트롤에 값을 입력하지 못했습니다: ${label}`); }
        };
        const login = async () => {
            await page.getByRole('textbox', { name: '아이디', exact: true }).fill(userId);
            await fillSecret('비밀번호', password);
            const [response] = await Promise.all([
                page.waitForResponse(candidate => new URL(candidate.url()).pathname === '/api/auth/login'
                    && candidate.request().method() === 'POST', { timeout: 20_000 }),
                page.getByRole('button', { name: /로그인/ }).click(),
            ]);
            expect(response.status(), '로그인 Route Handler 응답 상태').toBe(200);
            await response.finished();
        };
        try {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await openAnonymousLogin(page, '/login');
            await login();
            await expect(page.getByRole('button', { name: /사용자 계정 메뉴$/ })).toBeVisible();
            await page.getByRole('button', { name: /사용자 계정 메뉴$/ }).click();
            await page.getByRole('button', { name: '추가 인증 관리', exact: true }).click();
            await expect(page.getByText('인증앱을 아직 등록하지 않았습니다.')).toBeVisible();
            await fillSecret('현재 비밀번호', password);
            const started = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/mfa/enrollment/start'
                && response.request().method() === 'POST', { timeout: 20_000 });
            await page.getByRole('button', { name: '인증앱 등록', exact: true }).click();
            expect((await started).status(), '등록 시작 응답 상태').toBe(200);
            // 넓은 화면은 QR 이 먼저고 등록 키는 접혀 있다 — QR 이 실제 브라우저(CSP 포함)에서 그려지는지 본 뒤 키를 펼쳐 읽는다.
            await expect(page.getByRole('img', { name: '인증앱 등록용 QR 코드', exact: true })).toBeVisible();
            await page.getByRole('button', { name: /등록 키 직접 입력/ }).click();
            const key = page.getByLabel('인증앱 등록 키', { exact: true });
            await expect.poll(() => key.isVisible(), { message: '등록 키 표시' }).toBe(true);
            await expect(page, '일반 권한 폐기가 진행 중인 등록 모달을 제거하지 않는다').toHaveURL(/\/$/);
            const secret = (await key.textContent())?.trim() ?? '';
            expect(/^[A-Z2-7]{32}$/.test(secret), '등록 키의 형식').toBe(true);
            const enrollmentStep = Math.floor(Date.now() / 30_000);
            await fillSecret('인증앱 코드', fixtureTotp(secret, enrollmentStep));
            await page.getByRole('button', { name: '코드 확인하고 등록 완료' }).click();
            await expect.poll(() => page.getByRole('list', { name: '일회용 복구 코드' }).isVisible(), { message: '일회용 복구 코드 표시' }).toBe(true);
            // 서버는 등록마다 복구 코드 10개를 16바이트 base64url(22자)로 만든다(MfaService.replaceRecoveryCodes·MfaOpaqueTokens).
            // 값은 단언 기록에 남기지 않도록 개수·참거짓만 비교한다.
            const recoveryItems = page.getByRole('list', { name: '일회용 복구 코드' }).getByRole('listitem');
            await expect(recoveryItems, '복구 코드 발급 개수').toHaveCount(10);
            const recoveryCodes = (await recoveryItems.allTextContents()).map(code => code.trim());
            expect(recoveryCodes.every(code => /^[A-Za-z0-9_-]{22}$/.test(code)), '복구 코드의 형식').toBe(true);
            expect(new Set(recoveryCodes).size, '복구 코드는 서로 달라야 한다').toBe(10);
            expect(await key.count(), '등록 완료 후 등록 키 제거').toBe(0);
            await expect(page.getByRole('button', { name: '보관을 확인하면 계속할 수 있습니다' })).toBeDisabled();
            await page.getByRole('checkbox', { name: /안전한 곳에 보관했습니다/ }).check();
            await page.getByRole('button', { name: '계속', exact: true }).click();
            await expect(page.getByRole('button', { name: /사용자 계정 메뉴$/ })).toBeVisible();
            await page.getByRole('button', { name: /사용자 계정 메뉴$/ }).click();
            await clickLogoutAndAwaitServer(page, page.getByRole('button', { name: '로그아웃', exact: true }));
            await expect(page).toHaveURL(/\/login/);
            await login();
            await expect(page.getByRole('heading', { name: '추가 인증', exact: true })).toBeFocused();
            const restricted = await context.cookies();
            expect(restricted.some(cookie => cookie.name === 'accessToken' || cookie.name === 'refreshToken')).toBe(false);
            // The response headers and MFA view can become observable just before Chromium's cookie
            // store catches up. Keep the immediate no-session assertion above, then wait only for the
            // restricted challenge to appear with the exact security attributes.
            await expect.poll(async () => {
                const challenge = (await context.cookies()).find(cookie => cookie.name === 'mfa_challenge');
                return challenge ? { httpOnly: challenge.httpOnly, sameSite: challenge.sameSite } : null;
            }, { message: '제한 MFA 쿠키와 보안 속성 반영', timeout: 10_000 }).toEqual({
                httpOnly: true,
                sameSite: 'Strict',
            });
            let verificationRequests = 0;
            page.on('request', request => { if (new URL(request.url()).pathname === '/api/auth/mfa/verify') verificationRequests += 1; });
            await page.keyboard.press('Tab');
            await expect(page.getByLabel('인증앱 코드', { exact: true })).toBeFocused();
            await page.keyboard.type('123');
            await page.keyboard.press('Enter');
            await expect(page.getByRole('region', { name: '추가 인증', exact: true }).getByRole('alert')).toContainText('6자리');
            await expect(page.getByLabel('인증앱 코드', { exact: true })).toBeFocused();
            expect(verificationRequests).toBe(0);
            // 감사할 상태(오류 문구·초점)는 바로 위에서 단언했다 — 공용 감사는 준비 대기 없이 동작만 멈추고 본문을 감사한다.
            await expectNoAccessibilityViolations(page, '추가 인증 오류 상태', { include: 'main', ready: false });
            // Enrollment consumed its counter. Wait for a new real counter instead of weakening replay checks.
            while (Math.floor(Date.now() / 30_000) <= enrollmentStep) await new Promise(resolve => setTimeout(resolve, 250));
            await fillSecret('인증앱 코드', fixtureTotp(secret, Math.floor(Date.now() / 30_000)));
            await page.getByRole('button', { name: '인증 확인' }).click();
            await expect(page.getByRole('button', { name: /사용자 계정 메뉴$/ })).toBeVisible();
            const authenticated = await context.cookies();
            expect(authenticated.some(cookie => cookie.name === 'accessToken' && cookie.httpOnly)).toBe(true);
            expect(authenticated.some(cookie => cookie.name === 'mfa_challenge')).toBe(false);
        } finally {
            // Close before the failure reaches Playwright's DOM error-context recorder.
            await context.close();
            const removed = await adminRequest.delete(`/api/v1/admin/system/users/${userId}`);
            expect(removed.status(), '격리된 MFA 사용자 정리').toBe(200);
        }
    });
});
