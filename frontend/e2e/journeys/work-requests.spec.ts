import { expect, test } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { buildSpecScope } from '../fixtures/error-detector';
import { waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { screenDate } from '../helpers/screen-date';

const REQUEST_API = '/api/v1/work-requests';
const DESK_API = '/api/v1/admin/operation/request-desks';
const RESPONSE_WAIT = { timeout: 20_000 };

test.describe('업무 요청', () => {
  test.use({ storageState: 'playwright/.auth/admin.json', viewport: { width: 1440, height: 1000 } });

  test('창구에 요청하면 담당자가 맡아 대화하고 넘기며, 새 담당자가 완료한 뒤 요청자가 다시 연다', async ({ page, adminRequest, actorPage, baseURL, playwright }, info) => {
    const stamp = Date.now();
    const [computers, building] = [`E2E26_전산_${stamp}`, `E2E26_시설_${stamp}`];
    const title = `E2E26_노트북_${stamp}`;
    const memberRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    const people: Awaited<ReturnType<typeof createVisualAdmin>>[] = [];
    const openPages = [page];
    const join = async () => {
      const person = await createVisualAdmin(memberRequest, baseURL!, { group: 'ROLE_USER' });
      people.push(person);
      const actor = await actorPage({ storageState: person.storageState });
      openPages.push(actor.page);
      return { ...person, ...actor };
    };
    const desks: { sn: number; name: string; handlerId: string }[] = [];
    try {
      const asker = await join();
      const first = await join();
      const second = await join();
      first.guard.expectErrors([{
        id: 'E2E-WORK-REQUEST-MOVED-AWAY',
        specScope: buildSpecScope(info.file, info.title),
        channel: 'response',
        urlPattern: /\/api\/v1\/work-requests\/\d+$/,
        messagePattern: null,
        method: 'GET',
        status: 404,
        minOccurrences: 1,
        maxOccurrences: 2,
        reason: '다른 창구로 넘긴 요청을 앞 창구의 담당자가 더 볼 수 없는지 확인한다.',
        expiresAt: '2027-06-30',
      }]);
      /** 알림 센터에서 그 제목의 알림을 열어 요청 상세로 간다. */
      const openNotice = async (target: typeof page, name: string, taskDmndSn: number) => {
        await target.goto('/admin/notifications');
        const notice = target.getByRole('button', { name: `${name} 열기` });
        await waitForHydration(notice);
        await notice.click();
        await expect(target).toHaveURL(new RegExp(`/requests/${taskDmndSn}$`), { timeout: 30_000 });
        await expect(target.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
      };
      const saved = (target: typeof page, method: string, path: string) => target.waitForResponse((response) =>
        new URL(response.url()).pathname === path && response.request().method() === method, RESPONSE_WAIT);
      const history = (target: typeof page) => target.getByRole('list', { name: '대화와 처리 기록', exact: true });

      // 관리자 — 전산 창구를 만들고 담당자를 정한다. 요청의 내용은 보이지 않고 건수만 보인다.
      await page.goto('/admin/operation/request-desks');
      const register = page.getByRole('button', { name: '요청 창구 등록', exact: true });
      await waitForHydration(register);
      await register.click();
      const form = page.getByRole('dialog', { name: '요청 창구 등록', exact: true });
      await form.getByLabel(/^창구 이름/).fill(computers);
      await form.getByLabel(/^안내글/).fill('자산 번호를 함께 적어 주세요.');
      await form.getByRole('button', { name: '담당자 추가', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '담당자 검색', exact: true });
      await picker.getByRole('textbox', { name: '사용자 검색어 입력' }).fill('최고관리자');
      await picker.getByRole('button', { name: '검색', exact: true }).click();
      await picker.getByRole('button').filter({ has: page.getByText(`고유 ID: ${first.esntlId}`, { exact: true }) }).click();
      await expect(form.getByRole('group', { name: /^담당자 \(1명\)/ })).toBeVisible();
      const [opened] = await Promise.all([saved(page, 'POST', DESK_API), form.getByRole('button', { name: '등록', exact: true }).click()]);
      expect(opened.status(), '창구 등록이 성공해야 한다').toBe(201);
      desks.push({ sn: (await opened.json()).data as number, name: computers, handlerId: first.esntlId });
      const other = await adminRequest.post(DESK_API, { data: { dmndCnterNm: building, handlerIds: [second.esntlId], useYn: 'Y' } });
      expect(other.status(), await other.text()).toBe(201);
      desks.push({ sn: (await other.json()).data as number, name: building, handlerId: second.esntlId });

      // 요청자 — 창구를 골라 안내글을 보고 첨부와 함께 요청한다. 아무도 맡지 않은 동안 고칠 수 있다.
      await asker.page.goto('/requests');
      const ask = asker.page.getByRole('button', { name: '요청하기', exact: true });
      await waitForHydration(ask);
      await expect(asker.page.getByRole('navigation', { name: '업무 요청 화면' }), '담당자가 아니면 접수함이 없다').toHaveCount(0);
      await ask.click();
      const asking = asker.page.getByRole('dialog', { name: '업무 요청', exact: true });
      await asking.getByLabel(/^창구/).selectOption({ label: computers });
      await expect(asking.getByText('자산 번호를 함께 적어 주세요.', { exact: true })).toBeVisible();
      await asking.getByLabel(/^제목/).fill(title);
      await asking.getByLabel(/^내용/).fill('전원이 켜지지 않습니다.');
      await asking.getByLabel(/^희망일/).fill(screenDate(3));
      await asking.getByLabel('파일 첨부 선택').setInputFiles({ name: 'e2e-asset.txt', mimeType: 'text/plain', buffer: Buffer.from('자산 번호 A-1024') });
      const [asked] = await Promise.all([saved(asker.page, 'POST', REQUEST_API), asking.getByRole('button', { name: '요청하기', exact: true }).click()]);
      expect(asked.status(), '요청이 성공해야 한다').toBe(201);
      const taskDmndSn = (await asked.json()).data as number;
      await expect(asker.page).toHaveURL(new RegExp(`/requests/${taskDmndSn}$`), { timeout: 30_000 });
      const steps = (target: typeof page) => target.getByRole('group', { name: '요청 처리', exact: true });
      await steps(asker.page).getByRole('button', { name: '수정', exact: true }).click();
      const editing = asker.page.getByRole('dialog', { name: '요청 수정', exact: true });
      await editing.getByLabel(/^내용/).fill('전원이 켜지지 않습니다. 자산 번호는 A-1024입니다.');
      const [edited] = await Promise.all([saved(asker.page, 'PUT', `${REQUEST_API}/${taskDmndSn}`), editing.getByRole('button', { name: '수정 저장', exact: true }).click()]);
      expect(edited.status(), '아무도 맡지 않은 요청의 수정이 성공해야 한다').toBe(200);
      await expect(asker.page.getByText('전원이 켜지지 않습니다. 자산 번호는 A-1024입니다.', { exact: true })).toBeVisible();

      // 담당자 — 알림에서 열어 첨부를 보고 맡은 뒤 말을 남긴다.
      await openNotice(first.page, '새 요청이 왔습니다', taskDmndSn);
      await expect(first.page.getByText('e2e-asset.txt')).toBeVisible();
      const [taken] = await Promise.all([saved(first.page, 'PATCH', `${REQUEST_API}/${taskDmndSn}/assign`), steps(first.page).getByRole('button', { name: '내가 맡기', exact: true }).click()]);
      expect(taken.status(), '맡기가 성공해야 한다').toBe(200);
      await expect(first.page.getByText('진행 중', { exact: true })).toBeVisible();
      const say = async (target: typeof page, words: string) => {
        await target.getByLabel(/^남길 말/).fill(words);
        const [said] = await Promise.all([saved(target, 'POST', `${REQUEST_API}/${taskDmndSn}/records`), target.getByRole('button', { name: '말 남기기', exact: true }).click()]);
        expect(said.status(), '말을 남기는 저장이 성공해야 한다').toBe(201);
        await expect(history(target).getByText(words, { exact: true })).toBeVisible();
      };
      await say(first.page, '전원 어댑터부터 확인하겠습니다.');
      await first.page.getByRole('button', { name: '목록으로', exact: true }).click();
      await first.page.goto('/requests/desk');
      await expect(first.page.getByRole('row').filter({ has: first.page.getByRole('link', { name: title, exact: true }) })).toContainText('진행 중');

      // 요청자 — 같은 탭에서 목록을 거쳐 상세를 다시 열어도 새 말이 보이고, 맡은 뒤에는 고칠 수 없다.
      await asker.page.getByRole('button', { name: '목록으로', exact: true }).click();
      await expect(asker.page).toHaveURL(/\/requests$/);
      await asker.page.getByRole('link', { name: title, exact: true }).click();
      await expect(history(asker.page).getByText('전원 어댑터부터 확인하겠습니다.', { exact: true })).toBeVisible();
      await expect(steps(asker.page)).toHaveCount(0);
      await say(asker.page, '콘센트도 나간 것 같습니다.');

      // 담당자 — 쓰던 말을 버리고 시설 창구로 넘기면 옛 화면에 머물지 않고, 더 볼 수 없다.
      await first.page.goto(`/requests/${taskDmndSn}`);
      const transfer = steps(first.page).getByRole('button', { name: '다른 창구로 넘기기', exact: true });
      await waitForHydration(transfer);
      await expect(history(first.page).getByText('콘센트도 나간 것 같습니다.', { exact: true })).toBeVisible();
      await first.page.getByLabel(/^남길 말/).fill('보내지 않은 말');
      await transfer.click();
      await first.page.getByRole('dialog', { name: '쓰던 말이 있습니다', exact: true }).getByRole('button', { name: '계속 넘기기', exact: true }).click();
      const moving = first.page.getByRole('dialog', { name: '다른 창구로 넘기기', exact: true });
      await moving.getByLabel(/^넘길 창구/).selectOption({ label: building });
      await moving.getByLabel(/^넘기는 사유/).fill('콘센트 수리가 필요합니다.');
      const [moved] = await Promise.all([saved(first.page, 'PATCH', `${REQUEST_API}/${taskDmndSn}/transfer`), moving.getByRole('button', { name: '넘기기', exact: true }).click()]);
      expect(moved.status(), '넘기기가 성공해야 한다').toBe(200);
      await expect(first.page).toHaveURL(/\/requests\/desk$/, { timeout: 30_000 });
      await first.page.goto(`/requests/${taskDmndSn}`);
      await expect(first.page.getByRole('heading', { name: '요청을 볼 수 없습니다.', exact: true })).toBeVisible();

      // 새 담당자 — 지난 대화까지 보고 맡아 완료한다.
      await openNotice(second.page, '다른 창구에서 요청이 넘어왔습니다', taskDmndSn);
      await expect(history(second.page).getByText('콘센트 수리가 필요합니다.', { exact: true })).toBeVisible();
      await expect(history(second.page).getByText('전원 어댑터부터 확인하겠습니다.', { exact: true })).toBeVisible();
      await steps(second.page).getByRole('button', { name: '내가 맡기', exact: true }).click();
      await steps(second.page).getByRole('button', { name: '완료', exact: true }).click();
      const completing = second.page.getByRole('dialog', { name: '요청 완료', exact: true });
      await completing.getByLabel(/^처리한 내용/).fill('콘센트를 바꿨습니다.');
      const [completed] = await Promise.all([saved(second.page, 'PATCH', `${REQUEST_API}/${taskDmndSn}/complete`), completing.getByRole('button', { name: '완료', exact: true }).click()]);
      expect(completed.status(), '완료가 성공해야 한다').toBe(200);

      // 요청자 — 완료 알림에서 열어 사유를 적고 다시 연다. 맡던 담당자가 이어서 처리한다.
      await openNotice(asker.page, '요청이 완료되었습니다', taskDmndSn);
      await expect(history(asker.page).getByText('콘센트를 바꿨습니다.', { exact: true })).toBeVisible();
      await steps(asker.page).getByRole('button', { name: '다시 열기', exact: true }).click();
      const reopening = asker.page.getByRole('dialog', { name: '요청 다시 열기', exact: true });
      await reopening.getByLabel(/^다시 여는 사유/).fill('아직 켜지지 않습니다.');
      const [reopened] = await Promise.all([saved(asker.page, 'PATCH', `${REQUEST_API}/${taskDmndSn}/reopen`), reopening.getByRole('button', { name: '다시 열기', exact: true }).click()]);
      expect(reopened.status(), '다시 열기가 성공해야 한다').toBe(200);
      await openNotice(second.page, '완료한 요청이 다시 열렸습니다', taskDmndSn);
      await expect(second.page.getByText('진행 중', { exact: true })).toBeVisible();
      await steps(second.page).getByRole('button', { name: '반려', exact: true }).click();
      const rejecting = second.page.getByRole('dialog', { name: '요청 반려', exact: true });
      await rejecting.getByLabel(/^반려 사유/).fill('노트북 교체로 새로 요청해 주세요.');
      const [rejected] = await Promise.all([saved(second.page, 'PATCH', `${REQUEST_API}/${taskDmndSn}/reject`), rejecting.getByRole('button', { name: '반려', exact: true }).click()]);
      expect(rejected.status(), '반려가 성공해야 한다').toBe(200);

      // 요청자 — 새로 요청했다가 아무도 맡기 전에 취소한다.
      const again = await memberRequest.post(REQUEST_API, { headers: asker.authorization, data: { dmndCnterSn: desks[1]!.sn, dmndTtl: `${title}_취소`, dmndCn: '취소할 요청입니다.' } });
      expect(again.status(), await again.text()).toBe(201);
      const cancelSn = (await again.json()).data as number;
      await asker.page.goto(`/requests/${cancelSn}`);
      const cancel = steps(asker.page).getByRole('button', { name: '요청 취소', exact: true });
      await waitForHydration(cancel);
      await cancel.click();
      const [cancelled] = await Promise.all([saved(asker.page, 'PATCH', `${REQUEST_API}/${cancelSn}/cancel`),
        asker.page.getByRole('dialog', { name: '요청 취소', exact: true }).getByRole('button', { name: '요청 취소', exact: true }).click()]);
      expect(cancelled.status(), '취소가 성공해야 한다').toBe(200);
      await expect(steps(asker.page)).toHaveCount(0);
    }
    finally {
      try {
        // 열린 요청 화면은 늦게 온 알림에도 다시 읽는다. 계정을 지우기 전에 모두 닫는다.
        for (const target of openPages) await target.goto('about:blank');
        for (const desk of desks) {
          // 창구는 지우는 기능이 없다. 다른 시험의 창구 목록에 나오지 않게 사용하지 않음으로 바꾼다.
          const { version } = (await (await adminRequest.get(`${DESK_API}/${desk.sn}`)).json()).data as { version: number };
          const closed = await adminRequest.put(`${DESK_API}/${desk.sn}`, { data: { dmndCnterNm: desk.name, handlerIds: [desk.handlerId], useYn: 'N', version } });
          expect(closed.status(), '이 시험이 만든 창구를 닫는다').toBe(200);
        }
      }
      finally {
        for (const person of people) await person.dispose();
        await memberRequest.dispose();
      }
    }
  });
});
