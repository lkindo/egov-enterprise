import { expect,test } from '../fixtures/api-test';
test.describe('Quality & Resilience', () => {
    test.describe('Security & RBAC Integrity', () => {
        test.use({ storageState: 'playwright/.auth/user.json' });
        test("일반 사용자 쿠키와 잘못된 CSRF 헤더의 관리자 쓰기 요청을 거부한다", async ({ request }) => {
            // 일반 사용자는 이 쓰기 권한이 없어 CSRF 검사가 빠져도 같은 403(C010)이 난다. 둘은 문구로만 갈리므로
            //   (GlobalExceptionHandler.securityChainDenied) 이중 제출 토큰 거부의 문구까지 본다. 문구는 로케일을 따르므로 한국어로 고정한다.
            const response = await request.post('/api/v1/admin/system/users', {
                headers: { 'X-XSRF-TOKEN': 'invalid-token', 'Accept-Language': 'ko' },
                data: { userId: 'csrf_attacker' }
            });
            expect(response.status(), '쿠키 자격을 실은 쓰기 요청의 토큰 불일치는 403 이다').toBe(403);
            const body = await response.json() as { code?: string; message?: string };
            expect(body.code).toBe('C010');
            expect(body.message, '권한 부족이 아니라 이중 제출 토큰 불일치로 거부돼야 한다').toContain('요청 확인 토큰이 없거나 맞지 않습니다');
        });
    });
});
