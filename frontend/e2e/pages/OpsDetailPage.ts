import { Page, expect } from '@playwright/test';

export class OpsDetailPage {
    constructor(private page: Page) {}

    async goto() {
        console.log('>>> [OpsDetail] Navigating to Event Ops Center');
        await this.page.goto('/admin/operation/events');
        await expect(this.page.getByRole('heading', { name: /행사 운영 센터/i })).toBeVisible({ timeout: 15000 });
    }

    async searchEvents(keyword: string) {
        console.log(`>>> [OpsDetail] Searching events with keyword: ${keyword}`);
        /*
          [2026-08-28] placeholder 가 '행사 검색' → '행사 명칭 또는 상세 내용으로 검색' 으로 바뀌었다.
          서버가 evntCn·evntNm 을 함께 찾는데 라벨이 명칭만 말해, 제목에 없는 검색어로 행이 섞여
          나오는 이유를 화면이 설명하지 못하던 것을 정정한 결과다(카탈로그 G15).
        */
        const searchInput = this.page.getByPlaceholder(/행사 명칭 또는 상세 내용으로 검색/i);
        await expect(searchInput).toBeVisible({ timeout: 10000 });
        
        await searchInput.click();
        await searchInput.fill('');

        // [DIP C9] 검색어는 조회/Enter 로 적용한다 — 입력만으로는 조회하지 않는다(카탈로그 G2).
        const [response] = await Promise.all([
            this.page.waitForResponse(
                resp => resp.url().includes('/events') && resp.status() === 200,
                { timeout: 60000 }
            ),
            searchInput.fill(keyword).then(() => searchInput.press('Enter'))
        ]);
        
        console.log(`>>> [OpsDetail] Search API responded (status: ${response.status()})`);
    }

    // [2026-07-27 정정] 종전 시그니처엔 recruitDate/recruitEndDate 가 있었고 date 입력이 4개라고 가정해
    // nth(2)/nth(3) 을 채웠다. 그러나 EventInfo 엔티티에는 모집일 컬럼이 **존재하지 않으며**(실측)
    // 폼의 date 입력도 행사 시작일·종료일 2개뿐이다. 도메인에 없던 팬텀 파라미터라 제거한다.
    async createEvent(data: { name: string, desc: string, capacity: number, startDate: string, endDate: string }) {
        console.log(`>>> [OpsDetail] Creating New Event: ${data.name}`);
        // Button text is "행사 등록"
        await this.page.getByRole('button', { name: /행사 등록/i }).click();
        
        // [2026-07-27 정정] 종전엔 /Dispatch New Event/i 를 기다렸으나 그 문구는 저장소에 존재하지 않는다.
        // 실측 제목은 '신규 행사 등록'(EventManagementClient DialogTitle).
        await expect(this.page.getByRole('heading', { name: '신규 행사 등록' })).toBeVisible({ timeout: 10000 });
        
        await this.page.getByPlaceholder(/행사 명칭을 입력해 주세요/i).fill(data.name);
        await this.page.getByPlaceholder(/상세 내용을 입력해 주세요/i).fill(data.desc);
        
        // [V2_152] 신청 마감일(date)·신청 정원(number)이 더해져 입력을 순서·타입으로 고르면 엉뚱한 칸을 채운다 — 라벨로 고른다.
        const dialog = this.page.getByRole('dialog');
        const startDate = dialog.getByLabel('행사 시작일', { exact: true });
        await expect(startDate).toBeVisible({ timeout: 10000 });
        await startDate.fill(data.startDate);
        await dialog.getByLabel('행사 종료일', { exact: true }).fill(data.endDate);

        await dialog.getByLabel('참여 정원 (명)', { exact: true }).fill(data.capacity.toString());
        
        // 제출 버튼도 '행사 등록' 이라 목록의 등록 트리거와 이름이 겹친다 → 다이얼로그로 한정한다.
        // (종전 /Deploy Protocol/i 역시 실존하지 않는 문구였다.)
        const deployBtn = this.page.getByRole('dialog').getByRole('button', { name: '행사 등록' });
        
        const [response] = await Promise.all([
            this.page.waitForResponse(resp => resp.url().includes('/events') && resp.request().method() === 'POST', { timeout: 60000 }),
            deployBtn.click()
        ]);
        
        console.log(`>>> [OpsDetail] Create API responded (status: ${response.status()})`);
        if (!response.ok()) {
            console.log(`>>> [OpsDetail] Create API Error Body: ${await response.text()}`);
        }
        
        // Wait for either: success toast OR modal close (either proves submission succeeded)
        await Promise.race([
            this.page.getByRole('alert').filter({ hasText: /성공|생성되었습니다/i }).first()
                .waitFor({ state: 'visible', timeout: 25000 }),
            this.page.getByRole('heading', { name: '신규 행사 등록' })
                .waitFor({ state: 'hidden', timeout: 25000 })
        ]);
        console.log('>>> [OpsDetail] Event creation confirmed (toast or modal closed).');
        
        // 호출자는 검색 응답과 기대 행을 기다려 DB 반영을 확인한다.
    }

    async deleteEvent(name: string) {
        console.log(`>>> [OpsDetail] Deleting Event: ${name}`);
        
        // Retry search logic
        let found = false;
        for (let i = 0; i < 3; i++) {
            await this.searchEvents(name);
            const candidate = this.page.locator('tr').filter({ hasText: name }).first();
            if (await candidate.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)) {
                found = true;
                break;
            }
            console.log(`>>> [OpsDetail] Event not found in search, retrying (${i+1}/3)...`);
            await this.page.reload();
            await this.page.waitForLoadState('networkidle');
        }

        if (!found) {
            throw new Error(`[OpsDetail] CRITICAL: Event "${name}" not found after retries. Deletion impossible.`);
        }
        
        const eventRow = this.page.locator('tr').filter({ hasText: name }).first();
        await expect(eventRow).toBeVisible({ timeout: 10000 });
        
        const deleteBtn = eventRow.getByTestId('delete-event-btn');
        await expect(deleteBtn).toBeVisible({ timeout: 10000 });
        
        await deleteBtn.click();

        // [2026-07-27 정정] 종전 코드는 page.once('dialog') 로 **네이티브** window.confirm 을 수락하려 했다.
        // 그러나 앱은 커스텀 확인 다이얼로그(useConfirm, Radix Dialog)를 쓴다 — 핸들러가 한 번도 불리지 않는
        // 死코드였고 확인 버튼은 아무도 누르지 않아 삭제가 진행되지 않았다. 실제 다이얼로그를 누른다.
        const confirmDeleteBtn = this.page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true });
        await expect(confirmDeleteBtn).toBeVisible({ timeout: 10000 });
        // 등록 알림('…성공적으로 생성되었습니다.')이 남아 있을 수 있어 삭제 응답과 삭제 알림 문구로 좁힌다.
        const deleted = this.page.waitForResponse(resp => /^\/api\/v1\/admin\/operation\/events\/\d+$/.test(new URL(resp.url()).pathname)
            && resp.request().method() === 'DELETE', { timeout: 20000 });
        await confirmDeleteBtn.click();
        expect((await deleted).status(), '행사 삭제 응답').toBe(200);

        await expect(this.page.getByText('행사가 성공적으로 삭제되었습니다.').first()).toBeVisible({ timeout: 20000 });
        console.log(`>>> [OpsDetail] Event "${name}" deleted successfully.`);
    }

    async verifyEventListVisible() {
        console.log('>>> [OpsDetail] Verifying event list is rendered');
        // 종전 /Global Event Matrix/i 는 저장소에 존재하지 않는 문구였다. 실측 제목으로 맞춘다.
        await expect(this.page.getByText('행사 운영 센터').first()).toBeVisible({ timeout: 15000 });
    }
}
