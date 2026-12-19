import { Page, expect } from '@playwright/test';

export class CommunityPage {
    constructor(private page: Page) {}

    async goto() {
        console.log('>>> [Community] Navigating to Community Matrix');
        // /admin/community 는 /admin/help?tab=COMMUNITY 로의 page-redirect 별칭이 됐다
        //   (같은 KnowledgeHubClient COMMUNITY 탭을 중복 렌더하던 주소). 정본으로 직접 들어간다.
        await this.page.goto('/admin/help?tab=COMMUNITY');
        // 선택한 지식 카테고리가 페이지의 유일한 h1이다.
        await expect(this.page.getByRole('heading', { level: 1, name: '커뮤니티', exact: true })).toBeVisible({ timeout: 15000 });
    }

    async selectCategory(category: 'WIKI' | 'FAQ' | 'QNA' | 'COMMUNITY') {
        // 이름은 KnowledgeHubClient 의 탭 이름과 같아야 한다. 탭은 <button type="button" role="tab"> 이라 명시적 role 이
        // 암시적 button 역할을 덮어쓴다 — getByRole('button') 으로는 잡히지 않는다. 탭의 접근 이름에는 설명 글자도 들어가므로
        // 정확 일치(exact)로 찾지 않는다.
        const categoryMap: Record<string, string> = {
            'WIKI': '위키',
            'FAQ': '자주 묻는 질문',
            'QNA': '질의응답',
            'COMMUNITY': '커뮤니티'
        };
        console.log(`>>> [Community] Selecting category: ${category}`);
        const categoryTab = this.page.getByRole('tab', { name: categoryMap[category] });
        await categoryTab.click();
        await expect(categoryTab).toHaveAttribute('aria-selected', 'true');
    }

    /**
     * 커뮤니티 탭의 주 목록에 `title` 글이 보이는지 본다. 목록 제목 단추의 이름은 `{제목} 상세 보기` 다 — 인기 문서 단추는
     * 순위·조회수까지 이름에 들어 정확 일치로 갈린다. 표는 탭 이름을 붙인 캡션으로 골라 다른 탭의 목록과 섞지 않는다.
     */
    async verifyCOPList(title: string) {
        console.log('>>> [Community] Verifying COP (Community) List');
        await this.selectCategory('COMMUNITY');
        await expect(this.page.getByRole('link', { name: '글쓰기', exact: true })).toBeVisible();
        const list = this.page.getByRole('table', { name: '커뮤니티 문서 목록', exact: true });
        await expect(list.getByRole('button', { name: `${title} 상세 보기`, exact: true })).toBeVisible({ timeout: 15000 });
    }

    async gotoMaster() {
        console.log('>>> [Community] Navigating to Community Master Console');
        // 종전 /Master Console/i 는 실존하지 않는 문구. 실측 라벨은 '게시판 관리'(관리자에게만 노출).
        await this.page.getByRole('button', { name: /게시판 관리/ }).click();
        await expect(this.page).toHaveURL(/\/admin\/community\/boards\/master/);
    }
}
