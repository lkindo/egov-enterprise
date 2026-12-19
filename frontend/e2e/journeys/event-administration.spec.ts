import { expect, test } from '../fixtures/browser-test';
test.describe('Admin System (Core Management)', () => {
    test.use({ storageState: 'playwright/.auth/admin.json' });
    test.describe('Advanced Operations & Analytics', () => {
        test('Event Operations: Full Event Lifecycle', async ({ opsDetailPage, page, adminRequest }) => {
            const events = '/api/v1/admin/operation/events';
            const eventName = `E2E Event ${Math.random().toString(36).substring(7)}`;
            const description = 'Automated E2E Test Event Description';
            await opsDetailPage.goto();
            // 1. Create Event
            const created = page.waitForResponse(response => new URL(response.url()).pathname === events
                && response.request().method() === 'POST');
            await opsDetailPage.createEvent({
                name: eventName,
                desc: description,
                capacity: 100,
                startDate: '2026-05-01',
                endDate: '2026-05-03'
            });
            const createResponse = await created;
            expect(createResponse.status()).toBe(201);
            const eventId = (await createResponse.json() as { data: number }).data;
            const detail = await adminRequest.get(`${events}/${eventId}`);
            expect(detail.status()).toBe(200);
            // [2026-10-19] 행사 승인 흐름이 없어 승인 여부·승인일을 계약에서 걷었다 — 응답이 대기 상태를 말하지 않는다.
            const detailData = (await detail.json()).data;
            expect(detailData).not.toHaveProperty('evntAprvYn');
            expect(detailData).not.toHaveProperty('evntAprvYmd');
            // 화면에 넣은 값이 그대로 저장된다 — 날짜 입력(YYYY-MM-DD)은 저장형(YYYYMMDD)으로 바뀌고, 행사 연도는 시작일의 연도다.
            const registered = {
                evntNm: eventName,
                bizYr: '2026',
                evntCn: description,
                evntBgngYmd: '20260501',
                evntEndYmd: '20260503',
                evntUseCnt: 100,
            };
            expect(detailData).toMatchObject(registered);
            await opsDetailPage.searchEvents(eventName);
            await page.getByRole('button', { name: `${eventName} 수정`, exact: true }).click();
            const dialog = page.getByRole('dialog');
            await expect(dialog.getByLabel('행사 명칭', { exact: true })).toHaveValue(eventName);
            await expect(dialog.getByLabel(/승인/)).toHaveCount(0);
            const corrected = `${eventName} corrected`;
            await dialog.getByLabel('행사 명칭', { exact: true }).fill(corrected);
            const updated = page.waitForResponse(response => new URL(response.url()).pathname === `${events}/${eventId}`
                && response.request().method() === 'PUT');
            await dialog.getByRole('button', { name: '변경 사항 저장', exact: true }).click();
            expect((await updated).status()).toBe(200);
            const saved = await adminRequest.get(`${events}/${eventId}`);
            const savedData = (await saved.json()).data;
            // 수정은 행 전체를 바꾼다 — 이름만 고쳐도 나머지 값은 등록한 값 그대로다.
            expect(savedData).toMatchObject({ ...registered, evntNm: corrected });
            expect(savedData).not.toHaveProperty('evntAprvYn');
            await opsDetailPage.deleteEvent(corrected);
            // 알림만으로는 서버가 행을 남긴 삭제도 통과한다 — 상세를 다시 읽고, 목록에서도 빠졌는지 본다.
            expect((await adminRequest.get(`${events}/${eventId}`)).status(), '삭제한 행사 상세').toBe(404);
            await expect(page.getByRole('button', { name: `${corrected} 수정`, exact: true })).toHaveCount(0);
        });
    });
});
