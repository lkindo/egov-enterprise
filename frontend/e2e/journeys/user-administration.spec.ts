import { screenDate } from '../helpers/screen-date';
import { randomBytes } from 'node:crypto';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import { expect,test } from '../fixtures/browser-test';
import { waitForHydration } from '../fixtures/hydration';
import { getAdminBearerToken } from '../utils/admin-token';
import { deleteDepartment } from '../helpers/department-delete';
import { xlsxFile } from '../helpers/xlsx-file';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
test.describe('사용자와 권한 관리', () => {
    test.describe('Admin System (Core Management)', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('부재 관리 화면은 현재 페이지의 사용자만 조회한다', async ({ page, request }) => {
            const absenceResponse = page.waitForResponse(response => response.request().method() === 'GET'
                && new URL(response.url()).pathname === '/api/v1/admin/system/user-absences');
            await page.goto('/admin/user/absences');

            const response = await absenceResponse;
            expect(response.ok()).toBeTruthy();
            const requestedIds = new URL(response.url()).searchParams.getAll('userIds');
            expect(requestedIds.length).toBeGreaterThan(0);
            expect(requestedIds.length).toBeLessThanOrEqual(10);
            const body = await response.json() as { data: { userId: string }[] };
            expect(Array.isArray(body.data)).toBeTruthy();
            for (const record of body.data) {
                expect(requestedIds).toContain(record.userId);
            }
            await expect(page.getByRole('heading', { name: '부재 상태 관리' })).toBeVisible();

            // 위 루프는 부재 행이 없으면 아무것도 보지 않는다. 부재 중인 사용자 둘을 만들고 한 사람만 검색해, 그 사람의 기록은
            //   돌아오고 목록에 없는 다른 부재자의 기록은 빠지는지 본다. 사용자를 지우면 부재 행도 함께 지워진다(UserService 삭제).
            const auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
            const suffix = randomBytes(3).toString('hex');
            const fixtures = [
                { userId: `e2e_abs_t_${suffix}`, userNm: `E2E Absence Target ${suffix.toUpperCase()}` },
                { userId: `e2e_abs_o_${suffix}`, userNm: `E2E Absence Other ${suffix.toUpperCase()}` },
            ];
            const created: string[] = [];
            try {
                const absentIds: string[] = [];
                for (const fixture of fixtures) {
                    const registered = await request.post('/api/v1/admin/system/users', {
                        headers: auth, data: { ...fixture, pswd: 'Tr8$ck-blue-91', role: 'USER' },
                    });
                    if (registered.ok())
                        created.push(fixture.userId);
                    expect(registered.status(), '부재 시험용 사용자 생성').toBe(201);
                    const detail = await request.get(`/api/v1/admin/system/users/${fixture.userId}`, { headers: auth });
                    expect(detail.status(), '부재 시험용 사용자 조회').toBe(200);
                    const esntlId = (await detail.json()).data.esntlId as string;
                    const absent = await request.put(`/api/v1/admin/system/user-absences/${esntlId}`, {
                        headers: auth, data: { userId: esntlId, userAbsnYn: 'Y' },
                    });
                    expect(absent.status(), '부재 지정').toBe(200);
                    absentIds.push(esntlId);
                }
                const [targetId, otherId] = absentIds;
                const search = page.getByRole('textbox', { name: '사용자 검색', exact: true });
                await waitForHydration(search);
                const narrowedResponse = page.waitForResponse(candidate => candidate.request().method() === 'GET'
                    && new URL(candidate.url()).pathname === '/api/v1/admin/system/user-absences'
                    && new URL(candidate.url()).searchParams.getAll('userIds').join(',') === targetId, { timeout: 30000 });
                await search.fill(fixtures[0]!.userNm);
                await search.press('Enter');
                const narrowed = await narrowedResponse;
                expect(narrowed.ok()).toBeTruthy();
                const records = ((await narrowed.json()) as { data: { userId: string; userAbsnYn: string }[] }).data
                    .map(record => ({ userId: record.userId, userAbsnYn: record.userAbsnYn }));
                expect(records, `검색한 사용자의 부재 기록만 돌아오고 목록 밖 부재자(${otherId})의 기록은 빠져야 한다`)
                    .toEqual([{ userId: targetId, userAbsnYn: 'Y' }]);

                const name = fixtures[0]!.userNm;
                const row = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
                const filter = page.getByRole('checkbox', { name: '부재자만 보기' });
                const filteredList = () => page.waitForResponse(response => {
                    const url = new URL(response.url());
                    return response.request().method() === 'GET' && url.pathname === '/api/v1/admin/system/users'
                        && url.searchParams.get('absentOnly') === 'true' && url.searchParams.get('searchKeyword') === name;
                });
                const filtered = filteredList();
                await filter.check();
                expect((await (await filtered).json()).data).toMatchObject({ total: 1, list: [{ esntlId: targetId }] });
                const changed = () => page.waitForResponse(response => response.request().method() === 'PUT'
                    && new URL(response.url()).pathname === `/api/v1/admin/system/user-absences/${targetId}`);
                const returned = filteredList();
                await row.getByRole('button', { name: /복귀 처리$/ }).click();
                expect((await (await returned).json()).data).toMatchObject({ total: 0, list: [] });
                await expect(row).toHaveCount(0);
                await expect(page.getByText(/검색 결과가 없습니다/).first()).toBeVisible();
                await filter.uncheck();
                const setAbsent = changed();
                await row.getByRole('button', { name: /부재 처리$/ }).click();
                expect((await setAbsent).ok()).toBeTruthy();
                await row.getByRole('button', { name: /복귀 처리$/ }).click();
                await expect(row.getByRole('button', { name: /부재 처리$/ })).toBeVisible();

                // 첫 검색에서 제외한 다른 부재자를 먼저 복귀시켜 대리결재 기간이 겹치지 않게 한다.
                await search.fill(fixtures[1]!.userNm);
                await search.press('Enter');
                const other = page.getByRole('row').filter({ has: page.getByText(fixtures[1]!.userNm, { exact: true }) });
                await other.getByRole('button', { name: /복귀 처리$/ }).click();
                await expect(other.getByRole('button', { name: /부재 처리$/ })).toBeVisible();
                await search.fill(name);
                await search.press('Enter');
                await row.getByRole('button', { name: /대리결재 지정$/ }).click();
                await page.getByRole('button', { name: '대리결재자 고르기' }).click();
                const picker = page.getByLabel('사용자 검색어 입력');
                await picker.fill(fixtures[1]!.userNm);
                await picker.press('Enter');
                await page.getByRole('button', { name: '사용자 선택: ' + fixtures[1]!.userNm }).click();
                const today = screenDate();
                await page.getByLabel('부재 시작일').fill(today);
                await page.getByLabel('부재 종료일').fill(today);
                const delegated = changed();
                await page.getByRole('dialog').getByRole('button', { name: '저장', exact: true }).click();
                expect((await delegated).ok()).toBeTruthy();
                await expect(row.getByRole('button', { name: /복귀 처리$/ })).toBeVisible();
                const detail = await request.get(`/api/v1/admin/system/user-absences/${targetId}`, { headers: auth });
                expect((await detail.json()).data).toMatchObject({ userAbsnYn: 'Y', sbtAprvrId: otherId });
                await page.reload();
                await search.fill(name);
                await search.press('Enter');
                await filter.check();
                await expect(row.getByRole('button', { name: /복귀 처리$/ })).toBeVisible();
            }
            finally {
                for (const userId of created) {
                    const removed = await request.delete(`/api/v1/admin/system/users/${userId}`, { headers: auth });
                    expect(removed.status(), '부재 시험용 사용자 정리').toBe(200);
                }
            }
        });

        test.describe('User Management Lifecycle', () => {
            const suffix = Math.random().toString(36).substring(7);
            const testId = `e2e_${suffix}`;
            const testName = `E2E User ${suffix.toUpperCase()}`;
            // [2026-09-25] 소속 부서는 이 테스트가 직접 만들어 고른다. 종전에는 목록의 첫 부서(index 1)를 골랐는데,
            //   CI 의 새 DB 에는 부서가 없어 그 자리를 동시에 도는 다른 스펙의 임시 부서가 차지했다. 사용자 등록은
            //   부서 존재를 확인하므로 그 스펙이 먼저 부서를 지우면 등록 POST 가 404 로 끝났다
            //   (PR #740 CI 에서 재시도 통과 1건). 사용자를 지운 뒤 부서도 지운다.
            const auth = () => ({ Authorization: `Bearer ${getAdminBearerToken()}` });
            let ownedDeptId: string | undefined;
            test.afterEach(async ({ request }) => {
                if (ownedDeptId) {
                    const removed = await deleteDepartment(request, ownedDeptId, auth());
                    expect(removed.status(), '테스트 부서 정리가 성공해야 한다').toBe(200);
                    ownedDeptId = undefined;
                }
            });
            // 이름이 약속하는 4단계를 실제로 모두 수행한다. (2026-08-10 감사에서 Update 가 한 번도
            // 존재한 적 없음이 드러났고, 채워 넣자 백엔드 결함이 확인돼 2026-08-11 에 함께 고쳤다.)
            test('Create-Search-Update-Delete Flow', async ({ page, request }) => {
                console.log(`\n>>> Starting User Lifecycle: id=${testId}, name=${testName}`);
                const createdDept = await request.post('/api/v1/admin/system/departments', {
                    headers: auth(),
                    data: { ognzNm: `E2E User Dept ${suffix.toUpperCase()}` },
                });
                expect(createdDept.ok(), '사용자 등록용 부서 생성이 성공해야 한다').toBeTruthy();
                const deptId = (await createdDept.json()).data as string;
                ownedDeptId = deptId;
                // --- Step 1: Navigate ---
                console.log('>>> Step 1: Navigating to User Management');
                await page.goto('/admin/user/manage');
                await expect(page.getByRole('heading', { name: '사용자 관리' }).first()).toBeVisible({ timeout: 20000 });
                // --- Step 2: Open Modal ---
                console.log('>>> Step 2: Opening Registration Modal');
                const addBtn = page.locator('button').filter({ hasText: '사용자 등록' }).first();
                await expect(addBtn).toBeVisible({ timeout: 10000 });
                await addBtn.click();
                await expect(page.locator('text=신규 사용자 등록')).toBeVisible({ timeout: 10000 });
                // --- Step 3: Fill Form ---
                console.log('>>> Step 3: Filling form fields');
                await page.locator('input[name="userId"]').fill(testId);
                await page.locator('input[name="userNm"]').fill(testName);
                await page.locator('input[name="pswd"]').fill('Tr8$ck-blue-91');
                await page.locator('input[name="emlAddr"]').fill(`${testId}@egov.kr`);
                // CRITICAL: Dept field is a native <select> tag, NOT a button/combobox
                console.log('>>> Step 3: Selecting department via native select');
                const deptSelect = page.locator('select[name="ognzId"]');
                await expect(deptSelect).toBeVisible({ timeout: 5000 });
                // 위에서 만든 이 테스트 소유의 부서를 값으로 고른다(다른 스펙의 부서에 기대지 않는다).
                await deptSelect.selectOption(deptId);
                // --- Step 4: Submit ---
                console.log('>>> Step 4: Clicking submit button');
                // Submit button is form button[type="submit"] with text "신규 등록"
                // [2026-09-26 DIP C9] 목록 검색도 form(조회) 이 되어, 제출 버튼은 등록 대화상자 안으로 한정한다.
                const submitBtn = page.getByRole('dialog').locator('form button[type="submit"]');
                await expect(submitBtn).toBeVisible({ timeout: 10000 });
                await expect(submitBtn).toBeEnabled({ timeout: 5000 });
                await submitBtn.click();
                // --- Step 5: Verify Toast ---
                // Toast renders as role="alert" with aria-live="assertive"
                console.log('>>> Step 5: Waiting for success alert');
                const successAlert = page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: '성공' });
                await expect(successAlert.first()).toBeVisible({ timeout: 20000 });
                console.log('>>> Step 5 Result: Registration SUCCESS');
                // --- Step 6: Search ---
                console.log('>>> Step 6: Searching for created user');
                await expect(page.locator('text=신규 사용자 등록')).not.toBeVisible({ timeout: 5000 });
                const searchInput = page.getByRole('textbox', { name: '사용자 검색', exact: true });
                // 등록 직후의 전체 목록에 이미 새 사용자 행이 있어 아래 '상세 열기' 단추는 검색 응답 전에도 보인다. 첫 조회가
                //   진행 중일 때 누른 새로고침은 그 조회에 합쳐져 재조회 요청이 나가지 않으므로, 검색어 응답을 받고 표의
                //   조회 중 표지(aria-busy)가 걷힌 뒤에 새로고침을 누른다.
                const searched = page.waitForResponse((r) => r.request().method() === 'GET'
                    && new URL(r.url()).pathname === '/api/v1/admin/system/users'
                    && new URL(r.url()).searchParams.get('searchKeyword') === testName, { timeout: 30000 });
                await searchInput.fill(testName);
                // 등록 창도 닫힐 때 '사용자 등록' 단추로 포커스를 되돌릴 수 있으므로 Enter 는 검색창에 포커스를 준 뒤 보낸다.
                await searchInput.press('Enter');
                expect((await searched).ok(), '사용자 검색이 성공해야 한다').toBeTruthy();
                await expect(page.getByRole('table', { name: '사용자 목록' })).not.toHaveAttribute('aria-busy', 'true', { timeout: 15000 });
                const createdUserAction = page.getByRole('button', {
                    name: `${testName} 상세 열기`,
                    exact: true,
                });
                await expect(createdUserAction).toBeVisible({ timeout: 15000 });
                // --- Step 6b: Refresh ---
                // [2026-11-10] 툴바의 '새로고침' 은 지금 검색어의 사용자 목록을 서버에서 다시 읽는다. 그 재조회가 실제로 나가고
                //   성공했는지 응답으로 보고, 다시 읽은 목록에도 방금 만든 사용자가 남아 있는지 본다.
                const refreshed = page.waitForResponse((r) => r.request().method() === 'GET'
                    && new URL(r.url()).pathname === '/api/v1/admin/system/users'
                    && new URL(r.url()).searchParams.get('searchKeyword') === testName, { timeout: 30000 });
                await page.getByRole('button', { name: '새로고침', exact: true }).click();
                expect((await refreshed).ok(), '새로고침의 사용자 목록 재조회가 성공해야 한다').toBeTruthy();
                await expect(createdUserAction).toBeVisible({ timeout: 15000 });
                // --- Step 7: Update ---
                // [2026-08-10 신설 → 2026-08-11 활성화] 이 테스트의 이름은 줄곧
                //   'Create-Search-Update-Delete Flow' 였지만 **Update 단계가 존재한 적이 없었다.**
                //   채워 넣고 CI 에서 처음 돌리자 앱이 400 을 돌려줬다 — 등록용 DTO 를 수정에도 재사용해
                //   `UserDto.pswd` 의 @NotBlank 가 수정 요청까지 막고 있었다(수정 폼은 비밀번호를 보내지
                //   않는 것이 옳은 설계다 — 변경은 전용 경로 책임). 서버의 검증 그룹을 한정해 고쳤고
                //   (UserValidationGroups.OnCreate) 이제 이 단계가 실제로 돈다.
                //   ⚠ 이름에 밑줄을 쓰지 않는다 — UserDto.userNm 의 @Pattern 이 밑줄을 불허한다.
                console.log('>>> Step 7: Updating user');
                const updatedName = `${testName} UPD`;
                await createdUserAction.click();
                // 사용자명 텍스트 자체가 아니라 StandardDataTable의 명시적 행 작업 버튼으로 상세를 연다.
                // 토스트/모바일 카드 등 같은 문자열이 추가되어도 선택 대상이 흔들리지 않는다.
                const editTrigger = page.getByRole('button', { name: '정보 수정', exact: true }).first();
                await expect(editTrigger).toBeVisible({ timeout: 15000 });
                await editTrigger.click();
                await expect(page.getByText('사용자 정보 수정')).toBeVisible({ timeout: 10000 });
                // 편집 폼에는 기존 값이 실려 있어야 한다 — 빈 폼이 뜨면 그것은 '수정'이 아니라 재등록이다.
                const nameInput = page.locator('input[name="userNm"]');
                await expect(nameInput).toHaveValue(testName, { timeout: 15000 });
                // [2026-08-11 신설] 등록 때 입력한 **이메일이 실제로 저장됐는지**를 여기서 닫는다.
                //   종전 registerUser 는 User.builder() 에 7개 필드만 넣어 폼이 보낸 이메일·연락처·소속 부서를
                //   **오류 없이 버렸다**(성공 토스트까지 뜬 채로). 그래서 이 칸은 항상 비어 있었고,
                //   그것이 emlAddr @Pattern 의 빈 문자열 거부와 겹쳐 "등록은 되는데 수정은 영원히 400" 을 만들었다.
                //   서비스 계층은 UserServiceTest 가 ArgumentCaptor 로 검증한다 — 여기서는 **화면까지 오는지**를 본다
                //   (목록 API 가 emlAddr 을 돌려주고 폼이 그것을 싣는 배선까지 포함).
                await expect(page.locator('input[name="emlAddr"]'), '등록 때 입력한 이메일이 수정 폼에 실려 오지 않았다 — 등록이 입력값을 버렸을 수 있다').toHaveValue(`${testId}@egov.kr`, { timeout: 15000 });
                // 등록 때 고른 소속 부서도 같은 경로로 본다 — 부서 select 의 배선이 끊기면 등록은 부서 없이 성공한다.
                await expect(page.locator('select[name="ognzId"]'), '등록 때 고른 부서가 수정 폼에 실려 오지 않았다 — 등록이 부서를 버렸을 수 있다').toHaveValue(deptId, { timeout: 15000 });
                await nameInput.fill(updatedName);
                // 제출 버튼의 라벨도 '정보 수정'이므로 form 스코프로 한정한다(등록 단계와 동일 패턴).
                //
                // [2026-08-11] 제출 결과를 **API 응답으로 직접** 단언한다. 종전에는 성공 토스트만 봤는데,
                //   그 방식은 실패했을 때 "토스트가 안 떴다"까지만 알려 준다 — 실제로 2026-08-11 CI 에서
                //   PUT 이 400 을 돌려줬는데 원인(어느 필드가 왜 거부됐는지)을 알 방법이 없어 원격
                //   디버깅이 여러 회차 헛돌았다. 응답 본문과 요청 페이로드를 단언 메시지에 실어
                //   **실패 자체가 원인을 말하게** 한다.
                const [updateResponse] = await Promise.all([
                    page.waitForResponse((r) => r.request().method() === 'PUT' && /\/api\/v1\/admin\/system\/users\//.test(r.url()), { timeout: 30000 }),
                    page.getByRole('dialog').locator('form button[type="submit"]').click(),
                ]);
                if (!updateResponse.ok()) {
                    // 진단은 실패 경로에서만 수집한다(성공 시 불필요한 본문 읽기를 하지 않는다).
                    const body = await updateResponse.text().catch(() => '(본문 읽기 실패)');
                    const sent = updateResponse.request().postData() ?? '(요청 본문 없음)';
                    expect(updateResponse.ok(), `사용자 수정 PUT 이 ${updateResponse.status()} 로 실패했다.\n`
                        + `  응답 본문: ${body}\n`
                        + `  보낸 페이로드: ${sent}`).toBeTruthy();
                }
                const updateSuccessAlert = page
                    .locator('[data-sonner-toast][data-type="success"]')
                    .filter({ hasText: '수정되었습니다' });
                await expect(updateSuccessAlert.first()).toBeVisible({ timeout: 20000 });
                // 수정 창은 닫힐 때 창을 연 '정보 수정' 단추로 포커스를 되돌릴 수 있다 — 그 단추가 Enter 를 받으면 창이 다시 열려
                //   목록을 가린다. 닫힘을 기다리고, Enter 는 검색창에 포커스를 준 뒤 보낸다.
                await expect(page.getByRole('dialog', { name: '사용자 정보 수정' })).toBeHidden({ timeout: 10000 });
                // 목록은 이름만 보이므로 수정이 손대지 않은 칸을 비우거나 덮어써도 드러나지 않는다 — 서버에 저장된 값으로 이름만 바뀌고
                //   이메일·소속 부서는 그대로인지 본다(UserService.updateUser 의 부분 수정 계약).
                const stored = await request.get(`/api/v1/admin/system/users/${testId}`, { headers: auth() });
                expect(stored.status(), '수정한 사용자 재조회').toBe(200);
                const storedUser = (await stored.json()).data as { userNm?: string; emlAddr?: string | null; ognzId?: string | null };
                expect({ userNm: storedUser.userNm, emlAddr: storedUser.emlAddr ?? null, ognzId: storedUser.ognzId ?? null },
                    '수정은 이름만 바꾸고 이메일·소속 부서를 보존해야 한다').toEqual({ userNm: updatedName, emlAddr: `${testId}@egov.kr`, ognzId: deptId });
                // 토스트만 보고 통과하지 않는다 — 이 저장소에는 **API 를 부르지 않고 성공 토스트만 띄우던**
                // 결재 상신 사례가 있다(11 티어 주석). 목록에 실제로 반영됐는지까지 확인한다.
                await searchInput.fill(updatedName);
                await searchInput.press('Enter');
                const updatedUserAction = page.getByRole('button', {
                    name: `${updatedName} 상세 열기`,
                    exact: true,
                });
                await expect(updatedUserAction).toBeVisible({ timeout: 15000 });
                // --- Step 8: Delete ---
                console.log('>>> Step 8: Deleting user');
                await updatedUserAction.click();
                // [2026-07-27 정정] 종전 셀렉터는 '접근 차단' / '접근차단실행' / 토스트 '말소' 였다.
                // 그러나 앱이 의도적으로 문구를 고쳤다 — UserOrgHubClient 주석: "실제 동작은 계정 삭제다.
                // '접근 차단'은 무엇을 하는지 오인시킨다"(관리자 메뉴 감사 P1). 실측 문구로 맞춘다.
                //   버튼='사용자 삭제'(부서 탭이면 '부서 삭제') · 확인=confirmText '삭제' · 토스트='… 삭제했습니다.'
                const deleteBtn = page.getByRole('button', { name: '사용자 삭제' }).first();
                await expect(deleteBtn).toBeVisible({ timeout: 10000 });
                await deleteBtn.click();
                // 확인 버튼 이름('삭제')은 상세 패널의 '사용자 삭제' 에도 부분일치하므로 다이얼로그로 한정한다.
                const confirmBtn = page.getByRole('dialog').getByRole('button', { name: '삭제', exact: true });
                await expect(confirmBtn).toBeVisible({ timeout: 5000 });
                await confirmBtn.click();
                const deleteSuccessAlert = page
                    .locator('[data-sonner-toast][data-type="success"]')
                    .filter({ hasText: '삭제했습니다' });
                await expect(deleteSuccessAlert.first()).toBeVisible({ timeout: 15000 });
                // [2026-11-10] 토스트만 보고 끝내지 않는다 — 삭제 뒤 화면은 같은 검색어로 목록을 다시 읽는다. 그 목록에서 사용자가
                //   빠지고 서버가 0건이라고 답한 빈 상태 문구가 보여야 서버에서 지워진 것이다.
                await expect(updatedUserAction).toHaveCount(0, { timeout: 15000 });
                await expect(page.getByText(`"${updatedName}"에 대한 검색 결과가 없습니다.`, { exact: true }).first()).toBeVisible({ timeout: 15000 });
                console.log('>>> User Lifecycle Completed Successfully');
            });
            // [2026-08-11 해소] 여기에 `test.fixme('User Update: … 현재 PUT 400')` 가 있었다.
            //   원인이던 백엔드 결함(등록용 UserDto 의 pswd @NotBlank 가 수정 요청까지 막던 것)을
            //   검증 그룹 한정으로 고쳤으므로(UserValidationGroups.OnCreate), Update 단계를 위
            //   메인 흐름(Step 7)으로 되돌리고 fixme 를 제거한다.
            //
            //   ⚠ 별도 테스트로 두지 않은 이유: 이 describe 의 testName 은 메인 테스트가 만들고
            //     **마지막에 삭제**한다. 분리된 테스트는 그 사용자를 찾지 못하는 순서 의존 결함을
            //     안게 된다(fixme 라 한 번도 실행되지 않아 드러나지 않았다).
            //
            //   회귀 방어는 두 층에 있다:
            //     · 백엔드 UserApiControllerTest — 비밀번호 없는 수정 200 / 등록은 여전히 400 (양방향)
            //     · 여기 E2E Step 7 — 화면에서 실제로 저장되고 목록에 반영되는지
        });
    });
});
test.describe('인증 경계', () => {
    // ──────────────── E12: 결정적 empty-state(그레이스풀 no-results, .or 폴백 금지) ────────────────
    test.describe('Deterministic empty state', () => {
        test.use({ storageState: 'playwright/.auth/admin.json' });
        test('user search with guaranteed-nonexistent term shows a real empty state', async ({ page }) => {
            await page.goto('/admin/user/manage');
            await expect(page.getByRole('heading', { name: '사용자 관리' }).first()).toBeVisible({ timeout: 20000 });
            const searchInput = page.getByRole('textbox', { name: '사용자 검색', exact: true });
            await expect(searchInput).toBeVisible({ timeout: 15000 });
            await searchInput.fill('ZZZ_NONEXISTENT_USER_9x8y7z');
            await page.keyboard.press('Enter');
            // 결과 없음 메시지가 결정적으로 표시되어야 한다(허브/목록 컴포넌트의 실제 빈-상태 텍스트).
            // (과거: 광역 정규식이 사이드바 숨김 '하위 메뉴가 없습니다'를 잘못 매칭했음 → 실제 빈-상태 텍스트로 한정)
            await expect(page.getByText(/검색 결과가 없습니다|데이터가 존재하지 않습니다/).first()).toBeVisible({ timeout: 15000 });
        });
    });
});

test('엑셀 파일로 부서와 사용자를 한꺼번에 등록하고, 받은 첫 비밀번호로 로그인한다', async ({ adminPage: page, playwright, request }) => {
    const auth = { Authorization: `Bearer ${getAdminBearerToken()}` };
    const suffix = randomBytes(4).toString('hex');
    const parent = `E2E일괄본부${suffix}`;
    const child = `E2E일괄팀${suffix}`;
    const ids = [`e2e_blk_a_${suffix}`, `e2e_blk_b_${suffix}`];
    const departments: string[] = [];
    const users: string[] = [];
    const openBulk = async (path: string, title: string) => {
        await page.goto(path);
        const open = page.getByRole('button', { name: '엑셀 등록', exact: true });
        await waitForHydration(open);
        await open.click();
        return page.getByRole('dialog', { name: title });
    };
    try {
        await test.step('부서 파일은 상위 부서를 나중에 적어도 등록된다', async () => {
            const dialog = await openBulk('/admin/user/departments', '부서 엑셀 등록');
            await dialog.getByLabel('등록할 엑셀 파일').setInputFiles(xlsxFile('부서.xlsx', [
                ['부서 경로', '설명'], [`${parent} > ${child}`, '일괄 등록 확인용'], [parent, ''],
            ]));
            await expect(dialog.getByRole('status')).toHaveText('새 부서 2개, 이미 있는 부서 0개입니다.');
            const registered = page.waitForResponse((response) => response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/v1/admin/system/departments/bulk');
            await dialog.getByRole('button', { name: '새 부서 2개 등록', exact: true }).click();
            expect((await registered).status()).toBe(200);
            await expect(dialog).toBeHidden();
            const found = await request.get('/api/v1/admin/system/departments', { headers: auth, params: { keyword: suffix, size: 10 } });
            const saved = (await found.json()).data.content as { ognzId: string; ognzNm: string; upOgnzId: string | null }[];
            // 아래 부서를 먼저 지워야 위 부서를 지울 수 있다.
            for (const name of [child, parent]) {
                const row = saved.find((candidate) => candidate.ognzNm === name);
                if (row) departments.push(row.ognzId);
            }
            expect(departments).toHaveLength(2);
            expect(saved.find((row) => row.ognzNm === child)?.upOgnzId).toBe(departments[1]);
        });

        await test.step('어긋난 행이 있으면 등록할 수 없고, 고친 파일은 등록된다', async () => {
            const header = ['아이디', '이름', '부서'];
            const dialog = await openBulk('/admin/user/manage', '사용자 엑셀 등록');
            const input = dialog.getByLabel('등록할 엑셀 파일');
            await input.setInputFiles(xlsxFile('사용자.xlsx', [header, [ids[0]!, '일괄 하나', child], [ids[1]!, '일괄 둘', '없는 부서']]));
            await expect(dialog.getByRole('status')).toContainText('고칠 행이 1개 있습니다.');
            await expect(dialog.getByRole('button', { name: '1명 등록', exact: true })).toBeDisabled();
            await input.setInputFiles(xlsxFile('사용자.xlsx', [header, [ids[0]!, '일괄 하나', child], [ids[1]!, '일괄 둘', '']]));
            users.push(...ids);
            await dialog.getByRole('button', { name: '2명 등록', exact: true }).click();
            await expect(dialog.getByRole('status')).toContainText('등록됨 2');

            const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: '비밀번호 목록 받기', exact: true }).click()]);
            const chunks: Buffer[] = [];
            for await (const chunk of await file.createReadStream()) chunks.push(Buffer.from(chunk));
            await file.delete();
            const line = Buffer.concat(chunks).toString('utf8').split(/\r?\n/).find((candidate) => candidate.includes(ids[0]!));
            const password = line?.split(',').at(-1)?.replace(/^"|"$/g, '');
            expect(password, '받은 목록에 첫 비밀번호가 있어야 한다').toBeTruthy();

            const { apiUrl } = await assertIsolatedTarget();
            const visitor = await playwright.request.newContext({ baseURL: `${apiUrl}/`, ...anonymousCsrfRequestState(`${apiUrl}/`) });
            try {
                const login = await visitor.post('/api/v1/auth/login', { data: { userId: ids[0], password } });
                expect(login.status(), '받은 첫 비밀번호로 로그인').toBe(200);
            } finally {
                await visitor.dispose();
            }
            const stored = await request.get(`/api/v1/admin/system/users/${ids[0]}`, { headers: auth });
            expect((await stored.json()).data.ognzId).toBe(departments[0]);
        });
    } finally {
        for (const userId of users) await request.delete(`/api/v1/admin/system/users/${userId}`, { headers: auth });
        for (const id of departments) expect((await deleteDepartment(request, id, auth)).status(), '시험 부서 정리').toBe(200);
    }
});

test('조직 정책에서 세 전용 화면을 열고 해당 목록을 서버에서 읽는다', async ({ adminPage: page }) => {
    const links = [
        ['로그인 정책 관리', '/admin/security/login-policy', '로그인 보안 정책 관리', '/api/v1/admin/system/login-policies'],
        ['개인정보처리방침 · 이용약관', '/admin/system/policies', '시스템 정책 관리', '/api/v1/admin/system/policies'],
        ['권한 그룹 관리', '/admin/security/authority', '권한 그룹 관리', '/api/v1/admin/authorization/groups'],
    ] as const;
    for (const [label, destination, title, api] of links) {
        await page.goto('/admin/user/indvdl-info-policy');
        const go = page.getByRole('button', { name: new RegExp('^' + label) });
        await go.focus();
        await expect(go).toBeFocused();
        const list = page.waitForResponse(response => new URL(response.url()).pathname === api
            && response.request().method() === 'GET');
        await go.press('Enter');
        await expect(page).toHaveURL(url => url.pathname === destination);
        expect((await list).status()).toBe(200);
        await expect(page.getByRole('heading', { name: title, exact: true }).first()).toBeVisible();
    }
});
