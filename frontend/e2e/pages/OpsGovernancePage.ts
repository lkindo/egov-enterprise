import { Page, Locator, expect } from '@playwright/test';

export class OpsGovernancePage {
    readonly page: Page;
    readonly roleSelectTrigger: Locator;
    readonly roleSelectContent: Locator;

    constructor(page: Page) {
        this.page = page;

        // Menu by Authority selectors
        this.roleSelectTrigger = page.getByRole('combobox', { name: '권한 그룹', exact: true });
        this.roleSelectContent = page.locator('[role="listbox"]');
    }

    /**
     * 사용자·조직 허브의 정책 탭으로 이동한다.
     *
     * [2026-08-27 목적지 교정] 종전에는 /admin/user/login-policy 가 모니터링 허브로 리다이렉트되고
     * 그 허브의 별칭이 ?tab=policy 를 LOGIN(로그인 **로그** 목록)으로 떨어뜨렸다. 즉 이 page object
     * 는 **틀린 목적지를 계약으로 고정**하고 있었다. 이 alias 의 정본은 page.tsx 가 실제로 렌더하는
     * UserOrgHubClient(defaultTab="POLICIES") = /admin/user/indvdl-info-policy 다.
     */
    async gotoLoginPolicy() {
        console.log(`>>> Navigating to user policy tab (alias → /admin/user/indvdl-info-policy)`);
        await this.page.goto('/admin/user/login-policy');
        await expect(this.page).toHaveURL(/\/admin\/user\/indvdl-info-policy/);
    }

    async verifyPolicyTab() {
        console.log(`>>> Verifying the policies tab is selected in the user/org hub`);
        // UserOrgHubClient 의 NavButton 은 role="tab" 이 아니라 aria-current="page" 로 현재 탭을
        // 표시한다(실측). role 을 가정하면 CI 에서만 못 찾는다.
        // 탭이 실제로 선택됐는지를 본다 — 텍스트 가시성보다 강한 단언이다.
        await expect(this.page.getByRole('button', { name: '조직 정책' }))
            .toHaveAttribute('aria-current', 'page');
    }

    async gotoMenuByAuthority() {
        console.log(`>>> Navigating to Menu By Authority`);
        await this.page.goto('/admin/system/menus/by-authority');
        await expect(this.page.getByRole('heading', { name: '그룹별 메뉴 현황', exact: true })).toBeVisible();
    }

    /** 메뉴 계층 영역. 왼쪽 메뉴·머리글에 같은 이름이 있으므로 이 영역 안에서만 찾는다. */
    get menuHierarchy(): Locator {
        return this.page.locator('section[aria-labelledby="menu-hierarchy-title"]');
    }

    /**
     * 권한 그룹을 코드로 골라 그 그룹의 메뉴 트리가 그려질 때까지 기다린다.
     * 그 그룹의 조회 응답을 받은 뒤에 노드를 본다 — 앞서 고른 그룹의 트리가 남은 순간을 새 트리로 읽지 않기 위해서다.
     */
    async selectRole(authrtCd: string) {
        console.log(`>>> Selecting role: ${authrtCd}`);
        await this.roleSelectTrigger.first().waitFor({ state: 'visible' });
        await this.roleSelectTrigger.first().click();
        const menusLoaded = this.page.waitForResponse(response =>
            response.request().method() === 'GET'
            && new URL(response.url()).pathname.endsWith(`/authorities/${authrtCd}/menus`));
        await this.page.getByRole('option', { name: new RegExp(`\\(${authrtCd}\\)$`) }).click();
        expect((await menusLoaded).status()).toBe(200);
        await expect(this.page.getByRole('heading', { name: /메뉴 계층$/ })).toBeVisible();

        // 메뉴가 배정된 그룹을 고른다 — 빈 상태도 통과로 받으면, 조회가 그룹을 잘못 넘겨 모든 그룹의 트리가 비는 결함을 놓친다.
        await expect(this.menuHierarchy.locator('.lucide-folder, .lucide-file').first()).toBeVisible({ timeout: 10000 });
        await expect(this.menuHierarchy.getByText('할당된 메뉴 없음')).toHaveCount(0);
    }

    /** 메뉴 계층에 그려진 메뉴 이름. */
    menuNode(name: string): Locator {
        return this.menuHierarchy.getByText(name, { exact: true });
    }
}
