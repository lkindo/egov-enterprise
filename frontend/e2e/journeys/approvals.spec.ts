import {
  button,
  visibleText,
  labelled,
  dialog,
  textbox,
  tab,
  click,
  search,
  ready,
  readData,
  writeData,
  waitForAction, readPage,
  createUser,
  openScreen,
  uniqueSuffix,
  prefix,
  sys,
} from '../helpers/list-journey';
import { assertIsolatedTarget } from '../../../scripts/e2e-isolation.mjs';
import type { Page, APIRequestContext } from '@playwright/test';

import fs from 'fs';
import path from 'path';
import { expect, test as baseTest } from '../fixtures/browser-test';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { screenDate } from '../helpers/screen-date';
type ApprovalActor = Awaited<ReturnType<typeof createVisualAdmin>>;
// 결재자는 신청자와 다른 계정이어야 한다(자기 결재 금지). 일회용 관리자는 현재 관리자와
// 표시 이름이 같아(동명이인) 검색 결과 순서에 의존하지 않고 고유 ID 로 고르는 경로도 함께 검증한다.
const test = baseTest.extend<{
    drafter: ApprovalActor;
    approver: ApprovalActor;
    finalApprover: ApprovalActor;
    referee: ApprovalActor;
}>({
    // 결재 완주 시험의 기안자. 공유 관리자(webmaster)는 다른 시험도 기안자로 써서 '내가 올린 결재' 맨 위에 그 시험의 문서가
    // 올 수 있다. 결재함은 고른 문서가 없으면 맨 위 문서를 열어 첨부 목록까지 읽으므로, 이 시험이 자기 문서를 고르면 그 읽기가
    // 취소되고(ERR_ABORTED) 오류 감시가 결함으로 센다. 목록에 이 시험의 문서만 있도록 기안자를 따로 둔다.
    drafter: async ({ playwright, baseURL }, use) => {
        const fixtureRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
        try {
            const actor = await createVisualAdmin(fixtureRequest, baseURL!);
            try {
                await use(actor);
            }
            finally {
                await actor.dispose();
            }
        }
        finally {
            await fixtureRequest.dispose();
        }
    },
    approver: async ({ playwright, baseURL }, use) => {
        const fixtureRequest = await playwright.request.newContext({
            baseURL, ...anonymousCsrfRequestState(baseURL),
        });
        try {
            const approver = await createVisualAdmin(fixtureRequest, baseURL!);
            try {
                await use(approver);
            }
            finally {
                await approver.dispose();
            }
        }
        finally {
            await fixtureRequest.dispose();
        }
    },
    finalApprover: async ({ playwright, baseURL }, use) => {
        const fixtureRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
        try {
            const actor = await createVisualAdmin(fixtureRequest, baseURL!);
            try {
                await use(actor);
            }
            finally {
                await actor.dispose();
            }
        }
        finally {
            await fixtureRequest.dispose();
        }
    },
    // [2026-10-04 D4] 결재하지 않고 읽기만 하는 참조자. 결재선과 다른 세 번째 계정이다(참조자는 같은 차수 결재선에 들 수 없다).
    referee: async ({ playwright, baseURL }, use) => {
        const fixtureRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
        try {
            const actor = await createVisualAdmin(fixtureRequest, baseURL!);
            try {
                await use(actor);
            }
            finally {
                await actor.dispose();
            }
        }
        finally {
            await fixtureRequest.dispose();
        }
    },
});
/**
 * Enterprise Workflow & Productivity
 * 전자결재 및 스마트 툴킷(일정, 업무보고) 등 핵심 기업 워크플로우 검증
 */
test.describe('Enterprise Workflow & Productivity', () => {
    test.use({
        storageState: 'playwright/.auth/admin.json',
        viewport: { width: 1920, height: 1080 }
    });
    /*
     * 결재함의 '새 결재 기안' 다이얼로그가 `POST /api/v1/approvals` 로 저장하고, 세 탭(대기·내가 올린·
     * 내가 처리한)이 각각 자기 축의 API 를 부른다.
     *
     * 자기 결재는 서버가 막으므로 기안자(drafter)와 두 결재자는 서로 다른 일회용 관리자다. 각 결재자는 자기
     * 세션에서 차례대로 처리하고, 본인에게 올리는 상신은 400 이어야 한다.
     *
     * ⚠ 업무 구분은 공통코드 COM075 의 상세코드다. 시드에는 상세코드가 없으므로(PD-DB-003 — 원천
     *   없는 임의 시드 금지) 테스트가 관리자 API 로 코드 하나를 보장한 뒤 시작한다. 이미 있으면
     *   등록 응답은 실패해도 되고, 실제 판정은 `/approvals/task-types` 가 그 코드를 돌려주는지다.
     */
    // 역순 teardown: actor page의 관찰·종료를 마친 뒤 기안자와 두 임시 결재자를 삭제한다.
    test('Workflow: 결재를 올리고 승인해 세 탭을 완주한다', async ({ request, drafter, approver, finalApprover, actorPage }) => {
        const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080/api/v1').replace(/\/$/, '');
        const authData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json'), 'utf-8'));
        const adminToken: string | undefined = authData.cookies.find((cookie: {
            name: string;
            value: string;
        }) => cookie.name === 'accessToken')?.value;
        expect(adminToken, '업무 구분 코드를 준비할 관리자 세션이 있어야 한다').toBeTruthy();
        const adminHeaders = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
        const headers = { ...drafter.authorization, 'Content-Type': 'application/json' };
        const taskCode = 'E2ETASK';
        const taskName = 'E2E 업무';
        const documentTitle = `E2E 출장 결재 ${Date.now()}`;
        const revisedTitle = `${documentTitle} 보완`;
        await request.post(`${API_BASE}/admin/system/codes/detail`, { headers: adminHeaders, data: { cdId: 'COM075', dtlCd: taskCode, dtlCdNm: taskName, dtlCdExpln: 'e2e 결재 완주용', useYn: 'Y' } });
        const typesRes = await request.get(`${API_BASE}/approvals/task-types`, { headers });
        expect(typesRes.ok()).toBeTruthy();
        expect(((await typesRes.json()).data as Array<{
            dtlCd: string;
        }>).some(code => code.dtlCd === taskCode)).toBe(true);
        const meRes = await request.get(`${API_BASE}/users/me`, { headers });
        expect(meRes.ok()).toBeTruthy();
        const me: {
            userNm?: string;
            esntlId?: string;
        } = (await meRes.json()).data;
        expect(me.userNm).toBeTruthy();
        expect(me.esntlId).toBeTruthy();
        expect(approver.esntlId).not.toBe(me.esntlId);
        expect(finalApprover.esntlId).not.toBe(me.esntlId);
        expect(finalApprover.esntlId).not.toBe(approver.esntlId);
        const selfDraft = await request.post(`${API_BASE}/approvals`, { headers, data: { taskSeCd: taskCode, docTtl: '자기 결재 거절 확인', stages: [{ kind: 'APPROVAL', approverIds: [me.esntlId] }] } });
        expect(selfDraft.status(), '새 단계 요청도 자기 결재를 거부해야 한다').toBe(400);
        const { page } = await actorPage({ storageState: drafter.storageState, viewport: { width: 1920, height: 1080 } });
        await page.goto('/approvals');
        await expect(page.getByRole('heading', { name: '결재 허브' }).first()).toBeVisible();
        await page.getByRole('button', { name: '새 결재 기안' }).click();
        const dialog = page.getByRole('dialog', { name: '새 결재 기안' });
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('제목 (필수)').fill(documentTitle);
        await dialog.getByLabel('본문 (선택)').fill('출장 일정과 예산 검토 요청');
        await dialog.locator('#approval-draft-task-type').click();
        await page.getByRole('option', { name: taskName }).click();
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        const pickActor = async (stage: number, actor: ApprovalActor) => {
            // 결재자는 단계 안에 펼친 피커에서 고른다. 임시 결재자는 이름이 같아 ID 로 가른다.
            await dialog.getByRole('button', { name: `${stage}단계 결재자 선택`, exact: true }).click();
            const picker = dialog.getByRole('group', { name: `${stage}단계 결재자 고르기` });
            await picker.getByRole('textbox', { name: '결재자 이름 검색' }).fill(me.userNm!);
            await picker.getByRole('button', { name: '찾기', exact: true }).click();
            const candidate = picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${actor.esntlId}`, { exact: true }) });
            await expect(candidate).toBeEnabled();
            await candidate.click();
            await expect(candidate).toHaveAttribute('aria-pressed', 'true');
            await picker.getByRole('button', { name: '후보 목록 닫기', exact: true }).click();
            await expect(picker).toBeHidden();
        };
        await pickActor(1, approver);
        await dialog.getByRole('button', { name: '다음 단계 추가' }).click();
        await pickActor(2, finalApprover);
        await dialog.getByLabel('단계 유형').nth(1).selectOption('AGREEMENT');
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        await expect(dialog.getByLabel('상신 결재선 미리보기')).toContainText('1단계 · 결재 · 전원 승인 (1명)');
        await expect(dialog.getByLabel('상신 결재선 미리보기')).toContainText('2단계 · 합의 · 전원 동의 (1명)');
        await expect(dialog.getByText(/누구든 한 명이 반려하면 문서 전체가 반려/)).toBeVisible();
        const [submittedResponse] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals'),
            dialog.getByRole('button', { name: '결재 상신', exact: true }).click(),
        ]);
        expect(submittedResponse.ok()).toBe(true);
        expect(submittedResponse.request().postDataJSON().stages).toEqual([{ kind: 'APPROVAL', approverIds: [approver.esntlId] }, { kind: 'AGREEMENT', approverIds: [finalApprover.esntlId] }]);
        const approvalId: number = (await submittedResponse.json()).data;
        expect(Number.isInteger(approvalId) && approvalId > 0).toBe(true);
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('tab', { name: '내가 올린 결재' })).toHaveAttribute('aria-selected', 'true');
        const item = (actorPage: typeof page, title: string) => actorPage.getByTestId('approval-item').filter({ has: actorPage.getByRole('button', { name: `${title} #${approvalId} 상세 열기`, exact: true }) });
        await expect(item(page, documentTitle).getByText('대기 중', { exact: true })).toBeVisible();
        await expect(item(page, documentTitle)).toContainText('1/2단계');
        await page.getByRole('tab', { name: '대기 중인 결재' }).click();
        await expect(item(page, documentTitle)).toHaveCount(0);
        const { page: firstPage } = await actorPage({ storageState: approver.storageState });
        const { page: finalPage } = await actorPage({ storageState: finalApprover.storageState });
        await firstPage.goto('/approvals');
        await finalPage.goto('/approvals');
        // 다음 단계 사용자는 문서를 조회해도 현재 차례를 처리할 수 없다.
        const premature = await request.get(`${API_BASE}/approvals/${approvalId}`, { headers: finalApprover.authorization });
        expect(premature.ok()).toBe(true);
        const prematureDocument = (await premature.json()).data;
        expect(prematureDocument.canApprove).toBe(false);
        // canApprove 는 화면 힌트다 — 화면을 거치지 않고 승인을 보내도 서버가 차례를 따져 거부해야 한다(앞 단계 진행 중 403).
        const prematureConfirm = await request.put(`${API_BASE}/approvals/${approvalId}/confirm`, {
            headers: { ...finalApprover.authorization, 'Content-Type': 'application/json' },
            data: { status: 'C', version: prematureDocument.version },
        });
        expect(prematureConfirm.status(), '다음 단계 결재자의 이른 승인은 거부되어야 한다').toBe(403);
        await expect(finalPage.getByText('대기 중인 결재가 없습니다.', { exact: true })).toBeVisible();
        await expect(item(finalPage, documentTitle)).toHaveCount(0);
        await item(firstPage, documentTitle).getByRole('button').click();
        await expect(firstPage.getByRole('list', { name: '결재선 진행', exact: true })).toContainText('내 차례');
        // 단건 승인은 확인 대화상자 대신 10초 동안 되돌릴 수 있다 — '지금 처리' 로 기다리지 않고 보낸다.
        await firstPage.getByRole('button', { name: '결재 승인', exact: true }).click();
        await expect(firstPage.getByRole('button', { name: '되돌리기' })).toBeVisible();
        await firstPage.getByRole('button', { name: '지금 처리' }).click();
        await expect(firstPage.getByText(`‘${documentTitle}’ 승인했습니다.`)).toBeVisible();
        await firstPage.getByRole('tab', { name: '내가 처리한 결재' }).click();
        await expect(item(firstPage, documentTitle)).toBeVisible();
        // 단계 승인만으로 문서 전체가 승인된 것처럼 보이면 red다.
        await expect(item(firstPage, documentTitle).getByText('대기 중', { exact: true })).toBeVisible();
        await expect(item(firstPage, documentTitle)).toContainText('2/2단계');
        await finalPage.reload();
        await item(finalPage, documentTitle).getByRole('button').click();
        await expect(finalPage.getByRole('button', { name: '합의 동의', exact: true })).toBeVisible();
        await finalPage.getByRole('textbox', { name: '결재 의견 (반려·보완 요청 시 필수)' }).fill('예산 근거 보완 필요');
        await finalPage.getByRole('button', { name: '결재 반려', exact: true }).click();
        await expect(finalPage.getByRole('dialog')).toContainText('남은 모든 결재는 종료');
        await finalPage.getByRole('dialog').getByRole('button', { name: '결재 반려', exact: true }).click();
        await expect(finalPage.getByText('성공적으로 반려되었습니다.')).toBeVisible();
        await page.reload();
        await page.getByRole('tab', { name: '내가 올린 결재' }).click();
        await item(page, documentTitle).getByRole('button').click();
        await expect(item(page, documentTitle).getByText('반려', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: '수정 후 재상신' }).click();
        const resubmitDialog = page.getByRole('dialog', { name: '결재 재상신' });
        await expect(resubmitDialog.getByLabel('본문 (선택)')).toHaveValue('출장 일정과 예산 검토 요청');
        await resubmitDialog.getByLabel('제목 (필수)').fill(revisedTitle);
        await resubmitDialog.getByLabel('본문 (선택)').fill('예산 근거를 보완한 출장 요청');
        await resubmitDialog.getByRole('button', { name: '다음', exact: true }).click();
        await expect(resubmitDialog.getByText(/결재자와 순서를 다시 확인/)).toBeVisible();
        await resubmitDialog.getByRole('button', { name: '다음', exact: true }).click();
        const [resubmitted] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/approvals/${approvalId}/resubmissions`),
            resubmitDialog.getByRole('button', { name: '새 차수로 재상신' }).click(),
        ]);
        expect(resubmitted.ok()).toBe(true);
        expect((await resubmitted.json()).data).toBe(approvalId);
        await expect(resubmitDialog).toBeHidden();
        await expect(page.getByLabel('이전 차수 이력')).toContainText(`1차 · ${documentTitle} · 반려`);
        await page.getByLabel('이전 차수 이력').getByText(`1차 · ${documentTitle} · 반려`, { exact: true }).click();
        await expect(page.getByLabel('이전 차수 이력').getByText('출장 일정과 예산 검토 요청', { exact: true })).toBeVisible();
        await expect(page.getByLabel('문서 내용')).toContainText('2차');
        await firstPage.reload();
        await firstPage.getByRole('tab', { name: '대기 중인 결재' }).click();
        await item(firstPage, revisedTitle).getByRole('button').click();
        await firstPage.getByRole('button', { name: '결재 승인', exact: true }).click();
        await firstPage.getByRole('button', { name: '지금 처리' }).click();
        await expect(firstPage.getByText(`‘${revisedTitle}’ 승인했습니다.`)).toBeVisible();
        await finalPage.reload();
        await item(finalPage, revisedTitle).getByRole('button').click();
        await finalPage.getByRole('button', { name: '합의 동의', exact: true }).click();
        await finalPage.getByRole('button', { name: '지금 처리' }).click();
        await expect(finalPage.getByText(`‘${revisedTitle}’ 동의했습니다.`)).toBeVisible();
        await finalPage.getByRole('tab', { name: '내가 처리한 결재' }).click();
        await expect(item(finalPage, revisedTitle).getByText('승인 완료', { exact: true })).toBeVisible();
        await page.reload();
        await page.getByRole('tab', { name: '내가 올린 결재' }).click();
        await expect(item(page, revisedTitle).getByText('승인 완료', { exact: true })).toBeVisible();
        await expect(page.locator('text=결재 상신이 완료되었습니다')).toHaveCount(0);
        await expect(page).toHaveURL(/\/approvals$/);
        // 알림 링크는 탭과 문서 번호로 그 문서를 바로 연다(2026-10-03 D1).
        await page.goto(`/approvals?tab=SUBMITTED&doc=${approvalId}`);
        await expect(page.getByRole('tab', { name: '내가 올린 결재' })).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByLabel('문서 내용')).toContainText(revisedTitle);
        // 결재 문서/차수는 삭제 API로 지우지 않는다. 이력 보존 계약을 검증한 합성 데이터이며
        // 일회용 사용자만 fixture.dispose로 정리하고 문서는 격리 E2E DB 수명과 함께 폐기한다.
    });
    test('Workflow: 휴가 신청을 승인하면 부재로 보이고 신청자가 부재 표시를 거둔다', async ({ request, drafter, approver, actorPage }) => {
        const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080/api/v1').replace(/\/$/, '');
        const authData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json'), 'utf-8'));
        const adminToken: string | undefined = authData.cookies.find((cookie: { name: string; value: string }) => cookie.name === 'accessToken')?.value;
        expect(adminToken, '업무 구분 코드를 준비할 관리자 세션이 있어야 한다').toBeTruthy();
        const taskName = 'E2E 업무';
        const documentTitle = `E2E 휴가 신청 ${Date.now()}`;
        await request.post(`${API_BASE}/admin/system/codes/detail`, { headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, data: { cdId: 'COM075', dtlCd: 'E2ETASK', dtlCdNm: taskName, dtlCdExpln: 'e2e 결재 완주용', useYn: 'Y' } });
        const absent = async () => {
            const response = await request.get(`${API_BASE}/admin/system/user-absences/periods/today?userIds=${drafter.esntlId}`, { headers: drafter.authorization });
            expect(response.ok(), '오늘의 부재를 읽을 수 있어야 한다').toBe(true);
            return ((await response.json()).data.userIds as string[]).includes(drafter.esntlId);
        };
        expect(await absent()).toBe(false);

        const { page } = await actorPage({ storageState: drafter.storageState, viewport: { width: 1920, height: 1080 } });
        await page.goto('/approvals');
        await page.getByRole('button', { name: '새 결재 기안' }).click();
        const dialog = page.getByRole('dialog', { name: '새 결재 기안' });
        await dialog.getByLabel('제목 (필수)').fill(documentTitle);
        await dialog.locator('#approval-draft-task-type').click();
        await page.getByRole('option', { name: taskName }).click();
        await dialog.locator('#approval-draft-form').click();
        await page.getByRole('option', { name: '휴가 신청', exact: true }).click();
        // 빠뜨린 항목은 상신하기 전에 그 칸에서 알린다.
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        await expect(dialog.getByRole('alert')).toContainText('시작일 항목을 선택해 주세요.');
        // 빠뜨린 칸을 찾아 내려가도 창의 제목 줄은 밀려 올라가지 않는다.
        await expect(dialog.getByLabel('사용 일수 (일) (필수)')).toHaveAttribute('aria-invalid', 'true');
        await dialog.getByLabel('신청일').scrollIntoViewIfNeeded();
        await expect(dialog.getByRole('heading', { name: '새 결재 기안', exact: true })).toBeInViewport({ ratio: 1 });
        await dialog.locator('#approval-draft-form-leaveType').click();
        await page.getByRole('option', { name: '연차', exact: true }).click();
        const from = screenDate(0);
        const to = screenDate(1);
        await dialog.getByLabel('시작일 (필수)').fill(from);
        await dialog.getByLabel('종료일 (필수)').fill(to);
        await dialog.getByLabel('사용 일수 (일) (필수)').fill('2');
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        await dialog.getByRole('button', { name: '1단계 결재자 선택', exact: true }).click();
        const picker = dialog.getByRole('group', { name: '1단계 결재자 고르기' });
        const me: { userNm?: string } = (await (await request.get(`${API_BASE}/users/me`, { headers: drafter.authorization })).json()).data;
        await picker.getByRole('textbox', { name: '결재자 이름 검색' }).fill(me.userNm!);
        await picker.getByRole('button', { name: '찾기', exact: true }).click();
        await picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${approver.esntlId}`, { exact: true }) }).click();
        await picker.getByRole('button', { name: '후보 목록 닫기', exact: true }).click();
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        await expect(dialog.getByText('연차', { exact: true })).toBeVisible();
        const [submitted] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals'),
            dialog.getByRole('button', { name: '결재 상신', exact: true }).click(),
        ]);
        expect(submitted.status(), await submitted.text()).toBeLessThan(300);
        const approvalId: number = (await submitted.json()).data;

        // 결재자는 상세에서 기간을 읽고 승인한다.
        const { page: approverPage } = await actorPage({ storageState: approver.storageState });
        await approverPage.goto(`/approvals?tab=PENDING&doc=${approvalId}`);
        const content = approverPage.getByLabel('문서 내용');
        await expect(content.getByText(from, { exact: true })).toBeVisible();
        await expect(content.getByText(to, { exact: true })).toBeVisible();
        await expect(content.getByText('2일', { exact: true })).toBeVisible();
        await approverPage.getByRole('button', { name: '결재 승인', exact: true }).click();
        await approverPage.getByRole('button', { name: '지금 처리' }).click();
        await expect(approverPage.getByText(`‘${documentTitle}’ 승인했습니다.`)).toBeVisible();
        expect(await absent(), '승인된 휴가 기간에는 부재로 보인다').toBe(true);

        await page.goto(`/approvals?tab=SUBMITTED&doc=${approvalId}`);
        await page.getByRole('button', { name: '부재 표시 거두기', exact: true }).click();
        await page.getByRole('dialog', { name: '부재 표시 거두기' }).getByRole('button', { name: '거두기', exact: true }).click();
        await expect(page.getByText('부재 표시를 거두었습니다.')).toBeVisible();
        await expect(page.getByRole('button', { name: '부재 표시 거두기', exact: true })).toHaveCount(0);
        expect(await absent()).toBe(false);
    });
    test('Workflow: 구매 신청의 품목 표를 상신하고 그 문서를 인쇄한다', async ({ request, drafter, approver, actorPage }) => {
        const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080/api/v1').replace(/\/$/, '');
        const authData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json'), 'utf-8'));
        const adminToken: string | undefined = authData.cookies.find((cookie: { name: string; value: string }) => cookie.name === 'accessToken')?.value;
        expect(adminToken, '업무 구분 코드를 준비할 관리자 세션이 있어야 한다').toBeTruthy();
        const taskName = 'E2E 업무';
        const documentTitle = `E2E 구매 신청 ${Date.now()}`;
        await request.post(`${API_BASE}/admin/system/codes/detail`, { headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' }, data: { cdId: 'COM075', dtlCd: 'E2ETASK', dtlCdNm: taskName, dtlCdExpln: 'e2e 결재 완주용', useYn: 'Y' } });

        const { page } = await actorPage({ storageState: drafter.storageState, viewport: { width: 1920, height: 1080 } });
        await page.goto('/approvals');
        await page.getByRole('button', { name: '새 결재 기안' }).click();
        const dialog = page.getByRole('dialog', { name: '새 결재 기안' });
        await dialog.getByLabel('제목 (필수)').fill(documentTitle);
        await dialog.locator('#approval-draft-task-type').click();
        await page.getByRole('option', { name: taskName }).click();
        await dialog.locator('#approval-draft-form').click();
        await page.getByRole('option', { name: '구매 신청', exact: true }).click();
        await dialog.getByLabel('필요한 날 (필수)').fill(screenDate(14));
        await dialog.getByLabel('1번째 줄 품목').fill('노트북');
        await dialog.getByLabel('1번째 줄 단가').fill('1500000');
        // 빠뜨린 칸은 그 칸에서 알린다.
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        await expect(dialog.getByLabel('1번째 줄 수량')).toHaveAttribute('aria-invalid', 'true');
        await dialog.getByLabel('1번째 줄 수량').fill('2');
        await dialog.getByRole('button', { name: /^줄 추가/ }).click();
        await dialog.getByLabel('2번째 줄 품목').fill('마우스');
        await dialog.getByLabel('2번째 줄 수량').fill('3');
        await dialog.getByLabel('2번째 줄 단가').fill('20000');
        await expect(dialog.getByText('합계 3,060,000원', { exact: true })).toBeVisible();
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        await expect(dialog.getByRole('heading', { name: '결재선 지정' })).toBeVisible();
        await dialog.getByRole('button', { name: '1단계 결재자 선택', exact: true }).click();
        const picker = dialog.getByRole('group', { name: '1단계 결재자 고르기' });
        const me: { userNm?: string } = (await (await request.get(`${API_BASE}/users/me`, { headers: drafter.authorization })).json()).data;
        await picker.getByRole('textbox', { name: '결재자 이름 검색' }).fill(me.userNm!);
        await picker.getByRole('button', { name: '찾기', exact: true }).click();
        await picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${approver.esntlId}`, { exact: true }) }).click();
        await picker.getByRole('button', { name: '후보 목록 닫기', exact: true }).click();
        await dialog.getByRole('button', { name: '다음', exact: true }).click();
        const [submitted] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals'),
            dialog.getByRole('button', { name: '결재 상신', exact: true }).click(),
        ]);
        expect(submitted.status(), await submitted.text()).toBeLessThan(300);
        const approvalId: number = (await submitted.json()).data;

        // 금액과 합계는 서버가 센 값이다. 인쇄 창은 자동화가 닫을 수 없어 부른 것만 센다.
        await page.addInitScript(() => { window.print = () => { document.documentElement.dataset.printCalls = String(Number(document.documentElement.dataset.printCalls ?? 0) + 1); }; });
        await page.goto(`/approvals?tab=SUBMITTED&doc=${approvalId}`);
        const content = page.getByLabel('문서 내용');
        await expect(content.getByRole('row').filter({ hasText: '노트북' })).toContainText('3,000,000원');
        await expect(content.getByRole('row').filter({ hasText: '합계' })).toContainText('3,060,000원');
        await page.getByRole('button', { name: '인쇄', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-print-calls', '1');
        const printed = page.locator('[data-print-document]');
        await expect(printed, '화면에서는 보이지 않는다').toBeHidden();
        await page.emulateMedia({ media: 'print' });
        await expect(printed.getByRole('heading', { name: documentTitle })).toBeVisible();
        await expect(printed.getByText('결재 진행 중', { exact: true })).toBeVisible();
        await expect(printed.getByRole('row').filter({ hasText: '합계' })).toContainText('3,060,000원');
        await expect(printed.getByText('처리 전', { exact: true })).toBeVisible();
        await expect(content, '인쇄할 때는 화면의 문서가 보이지 않는다').toBeHidden();
        await page.emulateMedia({ media: null });
    });
    /*
     * [2026-10-03 D3] 기안 서버 임시저장 — 저장 → 닫기 → 이어 쓰기 → 상신 → 목록에서 사라짐.
     *
     * 상신은 이어 쓴 임시저장의 번호·버전을 쿼리로 함께 보내고, 서버가 상신과 같은 트랜잭션에서 그 임시저장을 지운다.
     *
     * ⚠ 기안자는 공유 관리자 세션(webmaster)이라 지울 수 없는 계정이다. 남은 임시저장은 1인 20건 상한을 채워 다른 샤드·
     *   재시도의 기안 흐름을 막으므로, 이 테스트가 만든 임시저장은 실패해도 반드시 지운다 — 실행마다 고유한 제목으로 골라 지운다.
     */
    test('Workflow: 기안을 임시저장하고 닫았다가 이어 써서 상신한다', async ({ page, request, approver }) => {
        const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080/api/v1').replace(/\/$/, '');
        const authData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json'), 'utf-8'));
        const adminToken: string | undefined = authData.cookies.find((cookie: {
            name: string;
            value: string;
        }) => cookie.name === 'accessToken')?.value;
        expect(adminToken, '기안자 인증 세션이 있어야 한다').toBeTruthy();
        const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
        const taskCode = 'E2ETASK';
        const taskName = 'E2E 업무';
        const documentTitle = `E2E 임시저장 기안 ${Date.now()}`;
        type TemporaryDraftRow = { temporaryDraftSn: number; docTtl?: string; version?: number };
        const listTemporaryDrafts = async (): Promise<TemporaryDraftRow[]> => {
            const listed = await request.get(`${API_BASE}/approvals/temporary-drafts`, { headers });
            expect(listed.ok(), '임시저장 목록을 읽을 수 있어야 한다').toBe(true);
            return ((await listed.json()).data ?? []) as TemporaryDraftRow[];
        };
        try {
            await request.post(`${API_BASE}/admin/system/codes/detail`, { headers, data: { cdId: 'COM075', dtlCd: taskCode, dtlCdNm: taskName, dtlCdExpln: 'e2e 결재 완주용', useYn: 'Y' } });
            const meRes = await request.get(`${API_BASE}/users/me`, { headers });
            expect(meRes.ok()).toBeTruthy();
            const me: { userNm?: string; esntlId?: string } = (await meRes.json()).data;
            expect(me.userNm).toBeTruthy();
            expect(approver.esntlId).not.toBe(me.esntlId);

            await page.goto('/approvals/draft');
            const dialog = page.getByRole('dialog', { name: '새 결재 기안' });
            await expect(dialog).toBeVisible();
            await dialog.getByLabel('제목 (필수)').fill(documentTitle);
            await dialog.getByLabel('본문 (선택)').fill('임시저장 후 이어 쓰는 출장 요청');
            await dialog.locator('#approval-draft-task-type').click();
            await page.getByRole('option', { name: taskName }).click();
            await dialog.getByRole('button', { name: '다음', exact: true }).click();
            await dialog.getByRole('button', { name: '1단계 결재자 선택', exact: true }).click();
            const picker = dialog.getByRole('group', { name: '1단계 결재자 고르기' });
            await picker.getByRole('textbox', { name: '결재자 이름 검색' }).fill(me.userNm!);
            await picker.getByRole('button', { name: '찾기', exact: true }).click();
            const candidate = picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${approver.esntlId}`, { exact: true }) });
            await expect(candidate).toBeEnabled();
            await candidate.click();
            await picker.getByRole('button', { name: '후보 목록 닫기', exact: true }).click();
            await expect(picker).toBeHidden();

            // 1) 임시저장 — 결재선까지 서버에 보관된다.
            const [saved] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals/temporary-drafts'),
                dialog.getByRole('button', { name: '기안 임시저장', exact: true }).click(),
            ]);
            expect(saved.ok()).toBe(true);
            expect(saved.request().postDataJSON().stages).toEqual([{ kind: 'APPROVAL', approverIds: [approver.esntlId] }]);
            const savedDraft: { temporaryDraftSn: number; version: number } = (await saved.json()).data;
            expect(Number.isInteger(savedDraft.temporaryDraftSn) && savedDraft.temporaryDraftSn > 0).toBe(true);
            await expect(dialog.getByText(/^임시저장했습니다 · /)).toBeVisible();

            // 2) 닫기 — 저장했으므로 버릴 입력을 묻지 않고 바로 닫힌다.
            await dialog.getByRole('button', { name: '취소', exact: true }).click();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await page.getByRole('link', { name: '결재함으로', exact: true }).click();
            await expect(page).toHaveURL(/\/approvals$/);

            // 3) 기안 전용 화면에 다시 들어가 빈 기안의 목록에서 골라 이어 쓴다.
            const [reopenList] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/approvals/temporary-drafts'),
                page.goto('/approvals/draft'),
            ]);
            expect(reopenList.ok()).toBe(true);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByLabel('제목 (필수)')).toHaveValue('');
            const [resumed] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === `/api/v1/approvals/temporary-drafts/${savedDraft.temporaryDraftSn}`),
                dialog.getByRole('button', { name: `‘${documentTitle}’ 이어 쓰기`, exact: true }).click(),
            ]);
            expect(resumed.ok()).toBe(true);
            await expect(dialog.getByLabel('제목 (필수)')).toHaveValue(documentTitle);
            await expect(dialog.getByLabel('본문 (선택)')).toHaveValue('임시저장 후 이어 쓰는 출장 요청');
            await expect(dialog.getByText('지금 이어 쓰는 중', { exact: true })).toBeVisible();
            await dialog.getByRole('button', { name: '다음', exact: true }).click();
            await expect(dialog.getByRole('list', { name: '1단계 결재자' }).getByRole('listitem')).toHaveCount(1);
            await dialog.getByRole('button', { name: '다음', exact: true }).click();
            await expect(dialog.getByLabel('상신 결재선 미리보기')).toContainText('1단계 · 결재 · 전원 승인 (1명)');

            // 4) 상신 — 이어 쓴 임시저장의 번호·버전을 함께 보낸다.
            const submitButton = dialog.getByRole('button', { name: '결재 상신', exact: true });
            await expect(submitButton).toBeEnabled();
            const [submitted] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals'),
                submitButton.click(),
            ]);
            expect(submitted.ok()).toBe(true);
            const submittedUrl = new URL(submitted.url());
            expect(submittedUrl.searchParams.get('temporaryDraftSn')).toBe(String(savedDraft.temporaryDraftSn));
            expect(submittedUrl.searchParams.get('temporaryDraftVersion')).toBe(String(savedDraft.version));
            expect(submitted.request().postDataJSON().stages).toEqual([{ kind: 'APPROVAL', approverIds: [approver.esntlId] }]);
            await expect(dialog).toBeHidden();
            await expect(page).toHaveURL(/\/approvals$/);

            // 5) 상신한 임시저장은 서버에서도, 기안 창의 목록에서도 사라진다.
            expect((await listTemporaryDrafts()).some(draft => draft.temporaryDraftSn === savedDraft.temporaryDraftSn)).toBe(false);
            const [afterList] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/approvals/temporary-drafts'),
                page.getByRole('button', { name: '새 결재 기안' }).click(),
            ]);
            expect(((await afterList.json()).data as TemporaryDraftRow[]).some(draft => draft.temporaryDraftSn === savedDraft.temporaryDraftSn)).toBe(false);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole('button', { name: `‘${documentTitle}’ 이어 쓰기`, exact: true })).toHaveCount(0);
            await dialog.getByRole('button', { name: '취소', exact: true }).click();
            await expect(dialog).toBeHidden();
            // 상신한 문서는 이력 보존 계약상 지우지 않는다(위 완주 테스트와 같다).
        }
        finally {
            // 실패했어도 이 실행이 만든 임시저장은 남기지 않는다 — 공유 관리자 계정의 20건 상한을 지킨다.
            const listed = await request.get(`${API_BASE}/approvals/temporary-drafts`, { headers });
            if (listed.ok()) {
                const leftovers = (((await listed.json()).data ?? []) as TemporaryDraftRow[]).filter(draft => draft.docTtl === documentTitle);
                for (const draft of leftovers) {
                    await request.delete(`${API_BASE}/approvals/temporary-drafts/${draft.temporaryDraftSn}`, { headers });
                }
            }
        }
    });
    /*
     * [2026-10-04 D4] 참조자 — 기안자가 세 번째 계정을 참조자로 지정해 상신하면, 그 계정은 '참조된 결재' 탭에서 문서를 읽기만 하고
     * (처리 버튼 없음) 최종 결과 뒤에도 계속 읽는다. 참조자는 결재 대기가 아니라 대기함에는 섞이지 않는다.
     *
     * 참조자도 임시저장에 실리는지 함께 본다 — 임시저장 뒤 같은 창에서 상신하면 서버가 그 임시저장을 지운다. 실패해도 이 실행이
     * 만든 임시저장은 반드시 지운다(공유 관리자 계정의 20건 상한, 위 임시저장 테스트와 같은 이유). 결재 문서는 이력 보존 계약상 지우지 않는다.
     *
     * ⚠ createVisualAdmin 은 관리자 그룹이라 결재 권한도 가진다. '결재 권한 없이도 참조자가 될 수 있다' 는 서비스·통합 테스트가 맡는다.
     */
    test('Workflow: 참조자로 지정된 사람은 참조된 결재 탭에서 읽기만 하고 최종 결과 뒤에도 읽는다', async ({ page, request, approver, referee, actorPage }) => {
        const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080/api/v1').replace(/\/$/, '');
        const authData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'playwright', '.auth', 'admin.json'), 'utf-8'));
        const adminToken: string | undefined = authData.cookies.find((cookie: {
            name: string;
            value: string;
        }) => cookie.name === 'accessToken')?.value;
        expect(adminToken, '기안자 인증 세션이 있어야 한다').toBeTruthy();
        const headers = { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' };
        const taskCode = 'E2ETASK';
        const taskName = 'E2E 업무';
        const documentTitle = `E2E 참조 결재 ${Date.now()}`;
        type TemporaryDraftRow = { temporaryDraftSn: number; docTtl?: string };
        try {
            await request.post(`${API_BASE}/admin/system/codes/detail`, { headers, data: { cdId: 'COM075', dtlCd: taskCode, dtlCdNm: taskName, dtlCdExpln: 'e2e 결재 완주용', useYn: 'Y' } });
            const meRes = await request.get(`${API_BASE}/users/me`, { headers });
            expect(meRes.ok()).toBeTruthy();
            const me: { userNm?: string; esntlId?: string } = (await meRes.json()).data;
            expect(me.userNm).toBeTruthy();
            expect(new Set([me.esntlId, approver.esntlId, referee.esntlId]).size).toBe(3);

            await page.goto('/approvals');
            await expect(page.getByRole('heading', { name: '결재 허브' }).first()).toBeVisible();
            await page.getByRole('button', { name: '새 결재 기안' }).click();
            const dialog = page.getByRole('dialog', { name: '새 결재 기안' });
            await expect(dialog).toBeVisible();
            await dialog.getByLabel('제목 (필수)').fill(documentTitle);
            await dialog.getByLabel('본문 (선택)').fill('참조자가 읽을 출장 요청');
            await dialog.locator('#approval-draft-task-type').click();
            await page.getByRole('option', { name: taskName }).click();
            await dialog.getByRole('button', { name: '다음', exact: true }).click();
            // 결재자와 참조자는 같은 이름의 일회용 계정이라 ID 로 가른다.
            await dialog.getByRole('button', { name: '1단계 결재자 선택', exact: true }).click();
            const linePicker = dialog.getByRole('group', { name: '1단계 결재자 고르기' });
            await linePicker.getByRole('textbox', { name: '결재자 이름 검색' }).fill(me.userNm!);
            await linePicker.getByRole('button', { name: '찾기', exact: true }).click();
            const approverCandidate = linePicker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${approver.esntlId}`, { exact: true }) });
            await expect(approverCandidate).toBeEnabled();
            await approverCandidate.click();
            await linePicker.getByRole('button', { name: '후보 목록 닫기', exact: true }).click();
            await expect(linePicker).toBeHidden();

            await dialog.getByRole('button', { name: '참조자 선택', exact: true }).click();
            const refereePicker = dialog.getByRole('group', { name: '참조자 고르기' });
            await refereePicker.getByRole('textbox', { name: '참조자 이름 검색' }).fill(me.userNm!);
            await refereePicker.getByRole('button', { name: '찾기', exact: true }).click();
            // 결재선에 든 사람은 참조자로 고를 수 없다.
            await expect(refereePicker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${approver.esntlId}`, { exact: true }) })).toBeDisabled();
            const refereeCandidate = refereePicker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${referee.esntlId}`, { exact: true }) });
            await expect(refereeCandidate).toBeEnabled();
            await refereeCandidate.click();
            await expect(refereeCandidate).toHaveAttribute('aria-pressed', 'true');
            await refereePicker.getByRole('button', { name: '후보 목록 닫기', exact: true }).click();
            await expect(refereePicker).toBeHidden();
            await expect(dialog.getByRole('list', { name: '참조자', exact: true }).getByRole('listitem')).toHaveCount(1);

            // 임시저장에도 참조자가 실린다.
            const [saved] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals/temporary-drafts'),
                dialog.getByRole('button', { name: '기안 임시저장', exact: true }).click(),
            ]);
            expect(saved.ok()).toBe(true);
            expect(saved.request().postDataJSON().references).toEqual([referee.esntlId]);
            await expect(dialog.getByText(/^임시저장했습니다 · /)).toBeVisible();

            await dialog.getByRole('button', { name: '다음', exact: true }).click();
            await expect(dialog.getByRole('region', { name: '상신 참조자 미리보기' })).toContainText('참조자 · 읽기만 함 (1명)');
            await expect(dialog.getByText(/지정은 되돌릴 수 없으며/)).toBeVisible();
            const submitButton = dialog.getByRole('button', { name: '결재 상신', exact: true });
            await expect(submitButton).toBeEnabled();
            const [submitted] = await Promise.all([
                page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/approvals'),
                submitButton.click(),
            ]);
            expect(submitted.ok()).toBe(true);
            expect(submitted.request().postDataJSON().references).toEqual([referee.esntlId]);
            expect(submitted.request().postDataJSON().stages).toEqual([{ kind: 'APPROVAL', approverIds: [approver.esntlId] }]);
            const approvalId: number = (await submitted.json()).data;
            expect(Number.isInteger(approvalId) && approvalId > 0).toBe(true);
            await expect(dialog).toBeHidden();

            const item = (actorPage: typeof page) => actorPage.getByTestId('approval-item').filter({ has: actorPage.getByRole('button', { name: `${documentTitle} #${approvalId} 상세 열기`, exact: true }) });
            // 참조자는 처리 힌트가 모두 거짓이다 — 서버가 판정한다.
            const asReferee = await request.get(`${API_BASE}/approvals/${approvalId}`, { headers: referee.authorization });
            expect(asReferee.ok()).toBe(true);
            const refereeView = (await asReferee.json()).data;
            expect(refereeView.referenceViewer).toBe(true);
            expect(refereeView.canApprove).toBe(false);

            const { page: refereePage } = await actorPage({ storageState: referee.storageState });
            await refereePage.goto('/approvals');
            // 참조는 결재 대기가 아니다 — 대기함에는 없다.
            await expect(refereePage.getByText('대기 중인 결재가 없습니다.', { exact: true })).toBeVisible();
            await refereePage.getByRole('tab', { name: '참조된 결재' }).click();
            await expect(item(refereePage).getByText('참조', { exact: true })).toBeVisible();
            await expect(item(refereePage).getByText('대기 중', { exact: true })).toBeVisible();
            await item(refereePage).getByRole('button').click();
            await expect(refereePage.getByLabel('문서 내용')).toContainText('참조자가 읽을 출장 요청');
            await expect(refereePage.getByText('참조로 받은 문서입니다. 읽기만 할 수 있으며, 문서가 승인·반려·회수되어도 계속 읽을 수 있습니다.')).toBeVisible();
            for (const name of ['결재 승인', '결재 반려', '보완 요청', '결재 회수', '참조자 추가']) {
                await expect(refereePage.getByRole('button', { name, exact: true })).toHaveCount(0);
            }

            // 결재자가 최종 승인한다.
            const { page: approverPage } = await actorPage({ storageState: approver.storageState });
            await approverPage.goto('/approvals');
            await item(approverPage).getByRole('button').click();
            await approverPage.getByRole('button', { name: '결재 승인', exact: true }).click();
            await approverPage.getByRole('button', { name: '지금 처리' }).click();
            await expect(approverPage.getByText(`‘${documentTitle}’ 승인했습니다.`)).toBeVisible();

            // 최종 결과 뒤에도 참조자는 읽는다 — 알림 링크와 같은 주소로 연다.
            await refereePage.goto(`/approvals?tab=REFERENCED&doc=${approvalId}`);
            await expect(refereePage.getByRole('tab', { name: '참조된 결재' })).toHaveAttribute('aria-selected', 'true');
            await expect(item(refereePage).getByText('승인 완료', { exact: true })).toBeVisible();
            await expect(refereePage.getByLabel('문서 내용')).toContainText('참조자가 읽을 출장 요청');
            await expect(refereePage.getByRole('button', { name: '결재 승인', exact: true })).toHaveCount(0);
        }
        finally {
            const listed = await request.get(`${API_BASE}/approvals/temporary-drafts`, { headers });
            if (listed.ok()) {
                const leftovers = (((await listed.json()).data ?? []) as TemporaryDraftRow[]).filter(draft => draft.docTtl === documentTitle);
                for (const draft of leftovers) {
                    await request.delete(`${API_BASE}/approvals/temporary-drafts/${draft.temporaryDraftSn}`, { headers });
                }
            }
        }
    });
});

test.describe('결재함 상태 전환', () => {
  test.beforeEach(async () => {
    await assertIsolatedTarget();
  });
  const app = prefix + '/approvals';
  const submit = async (adminApi: APIRequestContext, participantApi: APIRequestContext) => {
    const code = 'T' + uniqueSuffix().toUpperCase(),
      title = '점검' + uniqueSuffix();
    const approver = await readData(participantApi, prefix + '/users/me');
    await writeData(adminApi, sys + '/codes/detail', {
      cdId: 'COM075',
      dtlCd: code,
      dtlCdNm: '검토' + code,
      dtlCdExpln: '검토',
      useYn: 'Y',
    });
    const id = await writeData(adminApi, app, {
      taskSeCd: code,
      docTtl: title,
      stages: [{ kind: 'APPROVAL', approverIds: [approver.esntlId] }],
    });
    expect(Number.isInteger(id)).toBe(true);
    return { id, title, approver, detail: app + '/' + id };
  };
  async function mine(page: Page, title: string) {
    await openScreen(page, '/approvals');
    await tab(page, '내가 올린 결재');
    await click(page, new RegExp(title + '.*상세 열기'));
  }

  test('결재함에서 최근 문서를 새로 조회하고 제목으로 찾는다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const { title } = await submit(adminApi, participantApi);
    await openScreen(page, '/approvals');
    await tab(page, '내가 올린 결재');
    await expect(button(page, new RegExp(title))).toBeVisible();
    await click(page, '최근 1일');
    await waitForAction(page, app + '/my', () => click(page, '결재함 목록 새로고침'));
    const field = page.getByPlaceholder('결재 문서 제목 또는 번호');
    const missing = title + '없는';
    expect((await readPage(page, app + '/my', () => search(field, missing), 1, missing)).total).toBe(0);
    await expect(button(page, new RegExp(title))).toHaveCount(0);
    expect((await readPage(page, app + '/my', () => search(field, title), 1, title)).total).toBe(1);
    await expect(button(page, new RegExp(title))).toBeVisible();
  });

  test('결재자를 다른 사용자로 변경하고 문서를 다시 열어 확인한다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const { title, detail, approver } = await submit(adminApi, participantApi);
    const y = await createUser(adminApi, uniqueSuffix());
    await mine(page, title);
    await click(page, approver.userNm + ' 결재자 바꾸기');
    await search(labelled(page, '사용자 검색어 입력'), y.userNm);
    await click(page, '사용자 선택: ' + y.userNm);
    await waitForAction(page, detail + '/approvers', () => click(dialog(page), '결재자 바꾸기'), 'PUT');
    await mine(page, title);
    await expect(button(page, y.userNm + ' 결재자 바꾸기')).toBeVisible();
  });

  test('보완 요청과 답변이 결재자와 기안자의 문서에 남는다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
    userPage: participantPage,
  }) => {
    const { title, detail } = await submit(adminApi, participantApi);
    const msg = '확인사항' + uniqueSuffix(),
      ans = '보완' + uniqueSuffix();
    await openScreen(participantPage, '/approvals');
    await click(participantPage, new RegExp(title + '.*상세 열기'));
    await textbox(participantPage, /결재 의견/).fill(msg);
    await waitForAction(participantPage, detail + '/supplement-requests', () => click(participantPage, '보완 요청'), 'POST');
    await mine(page, title);
    await expect(visibleText(page, msg).first()).toBeVisible();

    await labelled(page, '보완 답변 (필수)').fill(ans);
    await waitForAction(page, detail + '/supplement-answers', () => click(page, '보완 답변 보내기'), 'POST');
    await openScreen(participantPage, '/approvals');
    await click(participantPage, new RegExp(title + '.*상세 열기'));
    await expect(visibleText(participantPage, ans).first()).toBeVisible();
  });

  test('현재 결재자에게 재알림을 보낸 뒤 문서를 다시 열어 중복 전송 제한을 확인한다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const { title, detail } = await submit(adminApi, participantApi);
    await mine(page, title);
    await ready(page);
    const manage = page.getByRole('region', { name: '결재 진행 관리', exact: true });
    await expect(manage).toHaveCount(1);
    await waitForAction(page, detail + '/reminders', () => button(manage, '차례인 결재자에게 재알림').click(), 'POST');
    await expect(button(page, '오늘 재알림함')).toBeVisible();
    await mine(page, title);
    await expect(button(page, '오늘 재알림함')).toBeVisible();
  });

  test('결재를 회수한 뒤 다시 열어 재상신 가능 상태를 확인한다', async ({
    adminPage: page,
    adminRequest: adminApi,
    userRequest: participantApi,
  }) => {
    const { title, detail } = await submit(adminApi, participantApi);
    await mine(page, title);
    await ready(page);
    await click(page, '결재 회수');
    await waitForAction(page, detail, () => click(dialog(page), '결재 회수'), 'DELETE');
    await mine(page, title);
    await expect(button(page, '수정 후 재상신')).toBeVisible();
  });
});
