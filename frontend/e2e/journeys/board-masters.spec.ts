import { createOperator } from '../helpers/screen-operator';
import {
  button,
  visibleText,
  dialog,
  tab,
  click,
  row,
  search,
  nextPage,
  readData,
  writeData,
  waitForAction,
  openScreen,
  uniqueSuffix,
  prefix,
  sys,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import type { APIRequestContext } from '@playwright/test';

import { expect,test } from '../fixtures/browser-test';
import { BoardMasterPage } from '../pages/BoardMasterPage';
import { screenDate } from '../helpers/screen-date';
import { buildSpecScope } from '../fixtures/error-detector';
test.describe('Board Master Management (Admin Flow)', () => {
    // Inject Admin Session
    test.use({ storageState: 'playwright/.auth/admin.json' });
    let boardMasterPage: BoardMasterPage;
    test.beforeEach(async ({ page }) => {
        // [2026-08-10 제거] `test.setTimeout(300000)` — playwright.config 가 2026-07-28 에 전역
        //   timeout 을 300s → 180s 로 내린 근거(실측 최장 테스트 50.2s · CI 는 retries 가 곱해져
        //   한 테스트의 상한이 timeout×(1+retries) 가 된다)를 **이 파일만 되돌리고 있었다**.
        //   180s 도 실측 최장의 3.6배라 여유는 충분하다. 유독 이 스펙만 5분이 필요하다는 근거는 없었다.
        boardMasterPage = new BoardMasterPage(page);
        // [E2E 감사 C5] 수동 ConsoleErrorGuard 이중 설치 제거 — base-test의 auto consoleGuard가 전역 적용됨.
        // Handle ANY dialog early
        page.on('dialog', async (dialog) => {
            console.log(`>>> Dialog detected: [${dialog.message()}] - Auto-accepting.`);
            await dialog.accept();
        });
    });
    test("게시판 만들기(사용 안 함·메뉴 없음) → 운영 화면 설정 저장 → 목록에서 사용 안 함으로 바꾸기", async ({ page, adminRequest }) => {
        // [2026-10-23 ADR-0040 §5.2·5.3·5.5] 설정 편집은 운영 화면 설정 탭으로, 단건 비활성화는 목록의 일괄 사용 상태 바꾸기로 옮겼다.
        // [2026-10-26 ADR-0043 결정 1] 마법사는 메뉴를 만들지 않는다 — 단계는 용도·기본정보 → 화면·기능 → 최종 확인 셋이다.
        const uniqueId = Date.now();
        const boardName = `E2E_Console_Test_${uniqueId}`;
        const boardDesc = `Automated test board created via E2E wizard at ${new Date().toISOString()}`;
        const updatedName = `${boardName}_UPDATED`;
        const updatedDesc = `Updated description via E2E test`;
        console.log('>>> [PRE-REQ] Creating a temporary board via Wizard');
        await boardMasterPage.gotoMaster();
        // 화면의 파일당 상한은 서버가 문서에 실어 준 값이다 — 이 스택은 배포 설정을 주지 않아 서버 기본값(10MB)이다.
        await expect(page.locator('html')).toHaveAttribute('data-upload-max-file-bytes', String(10 * 1024 * 1024));
        await boardMasterPage.startWizard();
        await boardMasterPage.fillStep1(boardName, boardDesc);
        // 마법사의 기본 화면 유형이 '지식 허브'라 그것을 고르면 선택이 저장되는지 가릴 수 없다 — 기본값이 아닌 유형을 고른다.
        await boardMasterPage.fillStep2('Enterprise List');
        await boardMasterPage.fillStep3();
        await boardMasterPage.verifySuccess(boardName);
        console.log('\n>>> Step 1: Continuing to the operations screen (publication readiness)');
        await boardMasterPage.continuePublicationReadiness();
        const createdBbsId = /\/master\/(BBSMSTR_[A-Z0-9]{12})/.exec(page.url())?.[1];
        expect(createdBbsId, '공개 준비 화면 주소에 만든 게시판 ID 가 있어야 한다').toBeTruthy();
        const created = await adminRequest.get(`/api/v1/admin/system/board-masters/${createdBbsId}`);
        await expect(created).toBeOK();
        // 유형 코드와 템플릿은 함께 저장돼야 목록·운영 화면이 같은 유형을 보인다(서버는 둘의 짝을 따로 검사하지 않는다).
        expect((await created.json()).data, '고른 화면 유형이 저장돼야 한다')
            .toMatchObject({ bbsTtl: boardName, tmpltId: 'TMPLT_LIST', bbsTypeCd: 'BBST02' });
        console.log('\n>>> Step 2: Saving settings on the operations screen');
        await boardMasterPage.updateSettingsOnOperations({
            name: updatedName,
            description: updatedDesc,
            useYn: 'Y'
        });
        console.log('\n>>> Step 3: Verifying the update in the list');
        await boardMasterPage.gotoMaster();
        // 새로 만든 게시판은 최신순 첫 쪽에 있어 검색이 무시돼도 행은 보인다 — 서버가 검색어로 거른 결과를 본다.
        const searched = await boardMasterPage.search(updatedName);
        expect(searched.total, '게시판명 검색은 바꾼 이름의 게시판 하나만 돌려줘야 한다').toBe(1);
        expect(searched.list.map(board => ({ bbsId: board.bbsId, bbsTtl: board.bbsTtl }))).toEqual([{ bbsId: createdBbsId, bbsTtl: updatedName }]);
        const row = page.locator('tr').filter({ hasText: updatedName }).first();
        await expect(row).toBeVisible({ timeout: 15000 });
        await expect(row.getByText('사용', { exact: true })).toBeVisible({ timeout: 15000 });
        console.log('\n>>> Step 4: Switching the board to unused from the list');
        await boardMasterPage.deactivateFromList(updatedName);
        await expect(row.getByText('사용 안 함', { exact: true })).toBeVisible({ timeout: 15000 });
    });

    test('게시판 설정 충돌 시 최신 값과 내 입력을 다시 비교한 뒤 저장한다', async ({ page, adminPage, adminRequest, consoleGuard }, testInfo) => {
        const boardName = `E2E_설정충돌_${Date.now()}`;
        const originalDescription = '처음 저장한 소개';
        const concurrentDescription = '다른 화면에서 먼저 저장한 소개';
        const draftDescription = '내가 확인하고 다시 저장할 소개';
        const boardMasters = '/api/v1/admin/system/board-masters';
        const created = await adminRequest.post(boardMasters, {
            data: {
                bbsTtl: boardName, bbsExpln: originalDescription, bbsTypeCd: 'BBST02', bbsAtrbCd: 'BBSA01', tmpltId: 'TMPLT_LIST',
                fileAtchPsbltyYn: 'Y', atchPsbltyFileQty: 3, atchPsbltyFileSz: 0, useYn: 'N',
            },
        });
        expect(created.status()).toBe(201);
        const bbsId = (await created.json()).data as string;
        const endpoint = `${boardMasters}/${bbsId}`;
        const settings = `/admin/community/boards/master/${bbsId}?tab=settings`;

        try {
            await page.goto(settings);
            const panel = page.getByRole('tabpanel', { name: '설정' });
            const title = panel.getByRole('textbox', { name: '게시판 명칭', exact: true });
            const description = panel.getByRole('textbox', { name: '게시판 소개', exact: true });
            const review = page.getByRole('dialog', { name: '변경 내용 확인' });
            const openReview = panel.getByRole('button', { name: '변경 내용 확인' });
            const save = review.getByRole('button', { name: '설정 저장' });
            await expect(description).toHaveValue(originalDescription);
            await description.fill(draftDescription);
            await openReview.click();
            await expect(review.getByRole('cell', { name: originalDescription, exact: true })).toBeVisible();

            const concurrentTitle = `${boardName}_변경`;
            await adminPage.goto(settings);
            await new BoardMasterPage(adminPage).updateSettingsOnOperations({ name: concurrentTitle, description: concurrentDescription });

            consoleGuard.expectErrors([{
                id: 'E2E-BOARD-SETTINGS-VERSION-CONFLICT',
                specScope: buildSpecScope(testInfo.file, testInfo.title),
                channel: 'response', urlPattern: new RegExp(`${endpoint}$`),
                messagePattern: null, method: 'PUT', status: 409, minOccurrences: 1, maxOccurrences: 1,
                reason: '오래된 게시판 설정은 한 번 거부되고 최신 설정을 확인한 뒤에만 저장한다.',
                expiresAt: '2027-06-30',
            }]);
            const saveThroughBrowser = async () => {
                const [response] = await Promise.all([
                    page.waitForResponse(res => new URL(res.url()).pathname === endpoint && res.request().method() === 'PUT'),
                    save.click(),
                ]);
                return response.status();
            };
            expect(await saveThroughBrowser()).toBe(409);
            await expect(review).toBeHidden();
            await expect(panel.getByRole('alert')).toContainText('다른 사용자가 먼저 수정해 저장하지 않았습니다.');
            await expect(title).toHaveValue(concurrentTitle);
            await expect(description).toHaveValue(draftDescription);
            const stillCurrent = await adminRequest.get(endpoint);
            await expect(stillCurrent).toBeOK();
            expect((await stillCurrent.json()).data).toMatchObject({ bbsTtl: concurrentTitle, bbsExpln: concurrentDescription });

            await openReview.click();
            await expect(review.getByRole('cell', { name: concurrentDescription, exact: true })).toBeVisible();
            await expect(review.getByRole('cell', { name: draftDescription, exact: true })).toBeVisible();
            expect(await saveThroughBrowser()).toBe(200);
            await expect(review).toBeHidden();
            const saved = await adminRequest.get(endpoint);
            await expect(saved).toBeOK();
            expect((await saved.json()).data).toMatchObject({ bbsTtl: concurrentTitle, bbsExpln: draftDescription });
        } finally {
            await expect(await adminRequest.delete(endpoint)).toBeOK();
        }
    });

    // [2026-10-23 ADR-0040 §5.4 B1] 예약 게시판의 예약 글을 운영 화면에서 찾아 일정 바꾸기로 공개하고, 종료일을 한꺼번에 바꾸면
    //   변경 이력에 게시 기간이 남는다. 날짜는 앱과 같은 Asia/Seoul 로 만든다 — 러너는 UTC 다.
    // [B2] 관리자에게는 상단 고정 권한(BOARD_PIN)이 기본 배정되지 않는다(결정 5) — 고정을 받는 게시판이어도 고정 단추가 없고
    //   고정 API 는 403 이다. 고정 성공 경로(상한·만료)는 단위·백엔드 통합 시험이 맡는다(R-11).
    test('운영 화면 게시물 탭 — 예약 글 조회·일정 바꾸기로 공개·종료일 일괄 바꾸기·상단 고정 기본 상태', async ({ page, adminRequest }) => {
        const today = screenDate(0);
        const nextWeek = screenDate(7);
        const nextMonth = screenDate(30);
        const uniqueId = Date.now();
        const boardName = `E2E_예약게시판_${uniqueId}`;
        const scheduledTitle = `E2E 예약 글 ${uniqueId}`;
        const postingTitle = `E2E 게시 중 글 ${uniqueId}`;

        const createdBoard = await adminRequest.post('/api/v1/admin/system/board-masters', {
            data: {
                bbsTtl: boardName, bbsExpln: 'B1 예약 게시 E2E', bbsTypeCd: 'BBST02', bbsAtrbCd: 'BBSA01', tmpltId: 'TMPLT_LIST',
                fileAtchPsbltyYn: 'Y', atchPsbltyFileQty: 3, atchPsbltyFileSz: 0, useYn: 'Y', rsvtPstgPsbltyYn: 'Y',
                upendFixPsbltyYn: 'Y', upendFixUplmtNocs: 5, upendFixBscDayCnt: 30,
            },
        });
        expect(createdBoard.status()).toBe(201);
        const bbsId = (await createdBoard.json()).data as string;
        const pstSns: number[] = [];
        try {
            for (const [title, start] of [[scheduledTitle, nextWeek.replace(/-/g, '')], [postingTitle, undefined]] as const) {
                const created = await adminRequest.post('/api/v1/boards/posts', {
                    data: { bbsId, pstTtl: title, pstCn: '<p>B1 운영 화면 E2E</p>', ...(start ? { pstBgngYmd: start } : {}) },
                });
                expect(created.status()).toBe(201);
                pstSns.push((await created.json()).data as number);
            }

            await boardMasterPage.openPostsTab(bbsId);
            const rowOf = (title: string) => page.getByRole('row', { name: new RegExp(title) });
            await expect(rowOf(scheduledTitle).getByText('예약', { exact: true })).toBeVisible({ timeout: 15000 });
            await expect(rowOf(postingTitle).getByText('게시 중', { exact: true })).toBeVisible();

            // 게시 상태 조건은 조회로 적용하고 서버가 거른다 — 예약 글만 남는다.
            await boardMasterPage.filterPostsByStatus('예약', 'postingStatus=SCHEDULED');
            await expect(rowOf(scheduledTitle)).toBeVisible({ timeout: 15000 });
            await expect(rowOf(postingTitle)).toHaveCount(0, { timeout: 15000 });
            // 앞서 받은 '전체' 로 돌아가면 캐시가 그릴 수 있다 — 응답 대신 행으로 확인한다.
            await boardMasterPage.filterPostsByStatus('전체');
            await expect(rowOf(postingTitle)).toBeVisible({ timeout: 15000 });

            // [B2] 고정을 받는 게시판이라 상한·기본 일수를 보이지만, 관리자에게 상단 고정 권한이 없어 고정 단추는 없다.
            await expect(page.getByText('고정 상한 5건 · 기본 30일')).toBeVisible();
            await expect(page.getByRole('button', { name: `${postingTitle} 상단 고정 바꾸기` })).toHaveCount(0);
            await page.getByRole('checkbox', { name: `${postingTitle} 선택` }).check();
            await expect(page.getByRole('button', { name: /^종료일 바꾸기$/ })).toBeVisible();
            await expect(page.getByRole('button', { name: /^상단 고정하기$/ })).toHaveCount(0);
            await expect(page.getByRole('button', { name: /^고정 해제하기$/ })).toHaveCount(0);
            await page.getByRole('checkbox', { name: `${postingTitle} 선택` }).uncheck();
            const pinDenied = await adminRequest.patch(`/api/v1/admin/system/board-masters/${bbsId}/posts/${pstSns[1]}/pin`, {
                data: { upendFixYn: 'Y' },
            });
            expect(pinDenied.status()).toBe(403);
            // 상단 고정 조건도 조회로 적용하고 서버가 거른다 — 고정한 글이 없으니 빈 결과다.
            await boardMasterPage.filterPostsByPinned('고정 글', 'pinned=true');
            await expect(page.getByText('조건에 맞는 글이 없습니다.')).toBeVisible({ timeout: 15000 });
            await boardMasterPage.filterPostsByPinned('전체');
            await expect(rowOf(postingTitle)).toBeVisible({ timeout: 15000 });

            // 키보드만으로 일정 바꾸기를 열고 Esc 로 닫는다(입력이 없으면 바로 닫힌다).
            await page.getByRole('button', { name: `${scheduledTitle} 일정 바꾸기` }).focus();
            await page.keyboard.press('Enter');
            await expect(page.getByRole('dialog', { name: '일정 바꾸기' })).toBeVisible({ timeout: 10000 });
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog', { name: '일정 바꾸기' })).not.toBeVisible({ timeout: 10000 });

            // 이미 예약된 글은 시작일을 오늘로 당겨 바로 공개한다.
            await boardMasterPage.changePostPeriod(scheduledTitle, { begin: today });
            await expect(rowOf(scheduledTitle).getByText('게시 중', { exact: true })).toBeVisible({ timeout: 15000 });

            await boardMasterPage.bulkChangeEnd([scheduledTitle, postingTitle], nextMonth);
            await expect(rowOf(scheduledTitle)).toContainText(`${today} ~ ${nextMonth}`, { timeout: 15000 });
            await expect(rowOf(postingTitle)).toContainText(nextMonth);

            // 운영 화면에서 바꾼 게시 기간은 게시판 변경 이력에 남는다.
            // 탭은 URL 로 바뀌어 한 박자 늦게 그려지고, '변경 이력' 단추는 게시물 탭에도 있다. 패널이 바뀌기 전에 누르면 사라질
            //   게시물 탭의 단추를 눌러 대화상자가 탭과 함께 닫힌다(2026-10-28 CI trace) — 설정 패널 안의 단추를 누른다.
            await page.getByRole('tab', { name: '설정' }).click();
            const settingsPanel = page.getByRole('tabpanel', { name: '설정' });
            await expect(settingsPanel).toBeVisible({ timeout: 10000 });
            await settingsPanel.getByRole('button', { name: '변경 이력' }).click();
            const history = page.getByRole('dialog', { name: `${boardName} 변경 이력` });
            await expect(history).toBeVisible({ timeout: 10000 });
            await expect(history.getByRole('cell', { name: '게시 기간', exact: true }).first()).toBeVisible({ timeout: 15000 });
        } finally {
            for (const pstSn of pstSns) await adminRequest.delete(`/api/v1/boards/${bbsId}/posts/${pstSn}`);
            await adminRequest.post('/api/v1/admin/system/board-masters/batch/status', { data: { bbsIds: [bbsId], useYn: 'N' } });
        }
    });
    test('Validation Edge Case: Creation Failure with Empty Name', async ({ page }) => {
        console.log('>>> Navigating to Maker to test validation failure');
        await boardMasterPage.gotoMaker();
        // Fill description but leave name empty
        await boardMasterPage.bbsIntrcnInput.fill('This should fail due to empty name');
        // Attempt to click Next - should be disabled or show error
        const nextBtn = boardMasterPage.nextButton;
        const isNextDisabled = await nextBtn.isDisabled();
        if (!isNextDisabled) {
            await nextBtn.click();
            // 색상 구현 클래스가 아니라 사용자가 실제로 받는 Zod 검증 문구를 단언한다.
            const boardNameInput = page.getByRole('textbox', { name: '게시판 명칭', exact: true });
            await expect(page.locator('#bbsTtl-error'))
                .toHaveText('게시판 명칭을 입력해 주세요.', { timeout: 15000 });
            await expect(boardNameInput).toHaveAttribute('aria-invalid', 'true');
            await expect(boardNameInput).toBeFocused();
        }
        else {
            // [E2E 감사 B] else 무단언 제거 — 빈 이름일 때 다음 버튼이 실제로 비활성인지 단언한다.
            await expect(nextBtn).toBeDisabled();
            console.log('>>> Next button correctly disabled for empty name');
        }
    });
});

test.describe('게시판 운영과 게시 기간', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });
  const boards = prefix + '/boards',
    masters = sys + '/board-masters';
  const makeBoard = (adminApi: APIRequestContext, bbsTtl: string) =>
    writeData(adminApi, masters, {
      bbsTtl,
      bbsExpln: '합성 게시판',
      bbsTypeCd: 'BBST02',
      bbsAtrbCd: 'BBSA01',
      tmpltId: 'TMPLT_LIST',
      fileAtchPsbltyYn: 'Y',
      atchPsbltyFileQty: 3,
      atchPsbltyFileSz: 0,
      useYn: 'Y',
      rsvtPstgPsbltyYn: 'Y',
      upendFixPsbltyYn: 'Y',
      upendFixUplmtNocs: 5,
      upendFixBscDayCnt: 30,
    }) as Promise<string>;
  const post = (adminApi: APIRequestContext, bbsId: string, pstTtl: string) =>
    writeData(adminApi, boards + '/posts', { bbsId, pstTtl, pstCn: '<p>브라우저 점검</p>' });

  test('게시판 검색과 목록 갱신 후 선택한 게시판만 일괄 변경한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const tag = '마스터' + uniqueSuffix(),
      name = tag + '활성',
      other = tag + '보존',
      id = await makeBoard(adminApi, name),
      keep = await makeBoard(adminApi, other);
    const b = new BoardMasterPage(page);
    await openScreen(page, '/admin/community/boards/master');
    const res = await b.search(tag);
    expect(res.total).toBe(2);
    const record = async (key: string) => (await readData(adminApi, masters + '/' + key)).useYn;
    await b.deactivateFromList(name);
    await expect.poll(() => record(id)).toBe('N');
    expect(await record(keep)).toBe('Y');

    await openScreen(page, '/admin/community/boards/master');
    await expect(page.getByRole('search').getByRole('textbox', { name: '게시판명', exact: true })).toHaveValue(tag);
    await b.search(name);
    await page.locator('#board-master-use-filter').selectOption('N');
    await click(page, '조회');
    await expect(row(page, name)).toBeVisible();
    await row(page, name).getByRole('checkbox').check();
    await button(page, /사용으로 바꾸기/)
      .first()
      .click();
    await click(dialog(page), '사용으로 바꾸기');
    await expect.poll(() => record(id)).toBe('Y');
    expect(await record(keep)).toBe('Y');

    await openScreen(page, '/admin/community/boards/master');
    await expect(page.locator('#board-master-use-filter')).toHaveValue('N');
    await click(page, '초기화');
    await expect(page.locator('#board-master-use-filter')).toHaveValue('');
    await b.search(name);
    await click(row(page, name), /이용 화면 열기/);
    await expect(page).toHaveURL(new RegExp(id));
  });

  test('운영 화면의 다음 쪽과 게시 상태 필터에서 선택한 게시물을 연다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const name = '운영' + uniqueSuffix(),
      id = await makeBoard(adminApi, name),
      tag = '원고' + uniqueSuffix();
    for (let i = 0; i < 21; i++) await post(adminApi, id, tag + String(i).padStart(2, '0'));
    const b = new BoardMasterPage(page);
    await b.openPostsTab(id);
    await expect(row(page, tag + '20')).toBeVisible();
    await expect(row(page, tag + '20')).toContainText('게시 중');
    const cnt = await row(page, tag).count();
    expect(cnt).toBeGreaterThan(0);
    await nextPage(page);
    await expect(row(page, tag + '20')).toHaveCount(0);
    await b.filterPostsByStatus('예약');
    await expect(visibleText(page, '조건에 맞는 글이 없습니다.')).toBeVisible();
    await b.filterPostsByStatus('전체');
    await expect(row(page, tag + '20')).toBeVisible();
    await search(page.getByPlaceholder('제목 검색'), tag + '20');
    await expect(row(page, tag)).toHaveCount(1);

    await click(page, tag + '20 글 상세 열기');
    await expect(page.locator('main').last()).toContainText(tag + '20');
    await expect(page).toHaveURL(/pstSn=/);
  });

  test('두 게시물에 종료일을 지정했다가 해제하고 상세에서 대조한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const name = '종료' + uniqueSuffix(),
      id = await makeBoard(adminApi, name),
      tag = '일정' + uniqueSuffix();
    const one = await post(adminApi, id, tag + '1'),
      two = await post(adminApi, id, tag + '2');
    const b = new BoardMasterPage(page);
    await b.openPostsTab(id);
    const titles = [tag + '1', tag + '2'];
    const endDate = screenDate(60);
    await b.bulkChangeEnd(titles, endDate);
    for (const name of titles) await expect(row(page, name)).toContainText(endDate);
    for (const name of titles) await page.getByRole('checkbox', { name: name + ' 선택' }).check();
    await click(page, '종료일 해제하기');
    await click(dialog(page), '종료일 해제하기');
    for (const name of titles) await expect(row(page, name)).not.toContainText(endDate);
    for (const sn of [one, two]) expect((await readData(adminApi, boards + '/' + id + '/posts/' + sn)).pstEndYmd || '').toBe('');
  });

  test('합성 게시판의 영구 삭제를 취소하고 최종 삭제를 확인한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const name = '빈게시판' + uniqueSuffix(),
      id = await makeBoard(adminApi, name);
    await writeData(adminApi, masters + '/batch/status', { bbsIds: [id], useYn: 'N' });
    expect((await readData(adminApi, masters + '/' + id)).useYn).toBe('N');
    await openScreen(page, '/admin/community/boards/master' + '/' + id);
    await click(page, '게시판 영구 삭제');
    await expect(dialog(page)).toContainText(name);
    await click(dialog(page), '취소');
    await expect(dialog(page)).toHaveCount(0);
    expect((await readData(adminApi, masters + '/' + id)).useYn).toBe('N');
    await click(page, '게시판 영구 삭제');
    await expect(dialog(page)).toContainText(name);
    const inp = dialog(page).getByRole('textbox');
    if (await inp.count()) await inp.first().fill(name);
    await waitForAction(page, masters + '/' + id + '/physical', () => click(dialog(page), /영구 삭제/), 'DELETE');
    expect((await adminApi.get(masters + '/' + id)).status()).toBe(404);
  });

  test('게시판 접근 상태와 메뉴 설정으로 이어지는 경로를 확인한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const name = '진입' + uniqueSuffix(),
      id = await makeBoard(adminApi, name);
    const b = new BoardMasterPage(page);
    await b.openPostsTab(id);
    await tab(page, '메뉴·접근');
    await expect(page.locator('main').last()).toContainText('이 게시판을 가리키는 메뉴가 없습니다');
    await expect(button(page, '메뉴에 붙이기').first()).toBeVisible();
    await button(page, '메뉴에 붙이기').first().click();
    await expect(page).toHaveURL(/\/admin\/system\/menus/);
    await expect(dialog(page)).toContainText(name);
    await expect(dialog(page)).toContainText(id);
  });

  test('게시판 템플릿을 등록하고 저장된 이름을 수정한 뒤 삭제한다', async ({ adminPage: page, adminRequest: adminApi }) => {
    const tag = 'RV_' + uniqueSuffix().toUpperCase(),
      name = '구성' + uniqueSuffix(),
      api = sys + '/templates',
      d = dialog(page);
    await openScreen(page, '/admin/community/templates');
    await click(page, '신규 템플릿 등록');
    await d.getByPlaceholder('예: TMPLT_NOTICE').fill(tag);
    await d.getByPlaceholder('템플릿 명...').fill(name);
    await d.getByPlaceholder('/src/templates/...').fill('/e2e/metadata-only');
    await waitForAction(page, api, () => click(d, '템플릿 등록'), 'POST');
    await click(page, name + ' 수정');
    await d.getByPlaceholder('템플릿 명...').fill(name + '변경');
    await waitForAction(page, api + '/' + tag, () => click(d, '템플릿 저장'), 'PUT');
    await expect(row(page, tag)).toContainText(name + '변경');
    await click(page, name + '변경 삭제');
    await waitForAction(page, api + '/' + tag, () => click(d, '삭제'), 'DELETE');
    await expect(row(page, tag)).toHaveCount(0);
    expect(JSON.stringify(await readData(adminApi, api))).not.toContain(tag);
  });

  test('상단 고정 권한으로 한 글과 여러 글을 고정하고 해제한 결과를 원본과 비교한다', async ({
    adminRequest: adminApi,
    actorPage,
    baseURL,
  }) => {
    const actor = await createOperator(adminApi, baseURL!, '/admin/community/boards/master');
    try {
      const page = (await actorPage({ storageState: actor.storageState })).page;
      const id = await makeBoard(adminApi, '고정' + uniqueSuffix()),
        tag = '글' + uniqueSuffix(),
        one = await post(adminApi, id, tag + 1),
        two = await post(adminApi, id, tag + 2);
      const b = new BoardMasterPage(page);
      await b.openPostsTab(id);
      const state = async (sn: number) => {
        const found = await readData(adminApi, boards + '/' + id, { pinned: 'true', page: 1, size: 10 });
        return found.list.some((r: { pstSn: number }) => r.pstSn === sn) ? 'Y' : 'N';
      };
      for (const pinned of ['Y', 'N']) {
        await click(page, tag + '1 상단 고정 바꾸기');
        await dialog(page).locator('#post-pin-switch').click();
        await waitForAction(page, /\/pin$/, () => click(dialog(page), '상단 고정 저장'), 'PATCH');
        await expect(dialog(page)).toHaveCount(0);
        expect(await state(one)).toBe(pinned);
        expect(await state(two)).toBe('N');
      }

      for (const pinned of ['Y', 'N']) {
        for (const k of [1, 2]) await page.getByRole('checkbox', { name: tag + k + ' 선택' }).check();
        const label = pinned === 'Y' ? '상단 고정하기' : '고정 해제하기';
        await click(page, label);
        await waitForAction(page, /posts\/batch\/pin$/, () => click(dialog(page), new RegExp(label + '$')), 'POST');
        await expect(dialog(page)).toHaveCount(0);
        expect(await state(one)).toBe(pinned);
        expect(await state(two)).toBe(pinned);
      }
    } finally {
      await actor.dispose();
    }
  });
});
