import { expect, test } from '../fixtures/browser-test';
import { anonymousCsrfRequestState } from '../fixtures/csrf';
import { waitForHydration } from '../fixtures/hydration';
import { createVisualAdmin } from '../fixtures/visual-admin';
import { screenDate } from '../helpers/screen-date';
import { deleteOwnedVersionedFixture } from '../helpers/versioned-cleanup';

const MEETING_API = '/api/v1/meetings';
const RESPONSE_WAIT = { timeout: 20_000 };

test.describe('회의록', () => {
  test.use({ storageState: 'playwright/.auth/admin.json', viewport: { width: 1440, height: 1000 } });

  test('안건을 적어 확정하면 참석자가 확인하고, 할 일을 부서 업무로 만들고, 다시 열어 고친다', async ({ adminRequest, actorPage, baseURL, playwright }) => {
    const stamp = Date.now();
    const title = `E2E27_주간회의_${stamp}`;
    const task = `E2E27_견적받기_${stamp}`;
    const memberRequest = await playwright.request.newContext({ baseURL, ...anonymousCsrfRequestState(baseURL) });
    const cleanups: (() => Promise<unknown>)[] = [() => memberRequest.dispose()];
    try {
      const join = async () => {
        const person = await createVisualAdmin(memberRequest, baseURL!, { group: 'ROLE_USER' });
        cleanups.push(person.dispose);
        const actor = await actorPage({ storageState: person.storageState });
        // 열린 회의록 화면은 늦게 온 알림에도 다시 읽는다. 계정을 지우기 전에 닫는다.
        cleanups.push(() => actor.page.goto('about:blank'));
        return { ...person, page: actor.page };
      };
      const writer = await join();
      const attendee = await join();
      const saved = (target: typeof writer.page, method: string, path: string) => target.waitForResponse((response) =>
        new URL(response.url()).pathname === path && response.request().method() === method, RESPONSE_WAIT);
      const press = async (target: typeof writer.page, name: string, method: string, path: string, status = 200) => {
        const [response] = await Promise.all([saved(target, method, path), target.getByRole('dialog').getByRole('button', { name, exact: true }).click()]);
        expect(response.status(), `${name} 저장이 성공해야 한다`).toBe(status);
        await expect(target.getByRole('dialog')).toHaveCount(0);
        return response;
      };

      // 쓰는 사람 — 회의 정보만 적어 만들면 이어서 편집기가 열린다. 참석자·안건·할 일을 한 번에 저장한다.
      await writer.page.goto('/meetings');
      const start = writer.page.getByRole('button', { name: '회의록 쓰기', exact: true });
      await waitForHydration(start);
      await expect(writer.page.getByRole('button', { name: '모든 회의록', exact: true }), '전체 조회 권한이 없으면 그 보기도 없다').toHaveCount(0);
      await start.click();
      const starting = writer.page.getByRole('dialog', { name: '회의록 쓰기', exact: true });
      await starting.getByLabel(/^회의 제목/).fill(title);
      await starting.getByLabel(/^시작 시각/).fill('10:00');
      await starting.getByLabel(/^종료 시각/).fill('11:00');
      const created = await press(writer.page, '만들고 이어서 쓰기', 'POST', MEETING_API, 201);
      const mtgSn = (await created.json()).data as number;
      const meetingPath = `${MEETING_API}/${mtgSn}`;
      await expect(writer.page).toHaveURL(new RegExp(`/meetings/${mtgSn}$`), { timeout: 30_000 });
      const editor = writer.page.getByRole('form', { name: '회의록 편집', exact: true });
      await editor.getByRole('button', { name: '참석자 추가', exact: true }).click();
      const picker = writer.page.getByRole('dialog', { name: '참석자 검색', exact: true });
      await picker.getByRole('textbox', { name: '사용자 검색어 입력' }).fill('최고관리자');
      await picker.getByRole('button', { name: '검색', exact: true }).click();
      await picker.getByRole('button').filter({ has: writer.page.getByText(`고유 ID: ${attendee.esntlId}`, { exact: true }) }).click();
      await expect(editor.getByRole('list', { name: '참석자 목록', exact: true }).getByRole('listitem')).toHaveCount(1);
      await editor.getByRole('button', { name: '안건 추가', exact: true }).click();
      await editor.getByLabel(/^안건 1 제목/).fill('장비 구매');
      await editor.getByLabel('안건 1 논의와 결정', { exact: true }).fill('세 곳에서 견적을 받는다.');
      await editor.getByRole('button', { name: '할 일 추가', exact: true }).click();
      const todoName = editor.getByRole('textbox', { name: '할 일 1 (필수)', exact: true });
      await todoName.fill(task);
      await editor.getByLabel('할 일 1 담당자', { exact: true }).selectOption(attendee.esntlId);
      await editor.getByLabel('할 일 1 기한', { exact: true }).fill(screenDate(3));
      const save = async () => {
        const [response] = await Promise.all([saved(writer.page, 'PUT', meetingPath), editor.getByRole('button', { name: '저장', exact: true }).click()]);
        expect(response.status(), '회의록 저장이 성공해야 한다').toBe(200);
        await expect(editor).toHaveCount(0);
      };
      await save();
      const confirm = async () => {
        await writer.page.getByRole('button', { name: '확정', exact: true }).click();
        await press(writer.page, '확정', 'PATCH', `${meetingPath}/confirm`);
        await expect(writer.page.getByRole('button', { name: '다시 열기', exact: true })).toBeVisible();
      };
      await confirm();

      // 참석하지 않은 사람에게는 관리자여도 없는 회의록이다.
      expect((await adminRequest.get(meetingPath)).status(), '회의에 오지 않은 사람은 볼 수 없다').toBe(404);

      // 참석자 — 맡은 할 일 알림에서 열어 읽고 확인을 남긴다.
      await attendee.page.goto('/admin/notifications');
      const notice = attendee.page.getByRole('button', { name: '회의에서 맡은 할 일이 있습니다 열기' });
      await waitForHydration(notice);
      await notice.click();
      await expect(attendee.page).toHaveURL(new RegExp(`/meetings/${mtgSn}$`), { timeout: 30_000 });
      await expect(attendee.page.getByText('세 곳에서 견적을 받는다.', { exact: true })).toBeVisible();
      const acknowledge = attendee.page.getByRole('button', { name: '읽고 확인함', exact: true });
      const [read] = await Promise.all([saved(attendee.page, 'PATCH', `${meetingPath}/acknowledge`), acknowledge.click()]);
      expect(read.status(), '확인을 남기는 저장이 성공해야 한다').toBe(200);
      await expect(acknowledge).toHaveCount(0);

      // 쓰는 사람 — 할 일 하나를 부서 업무로 만든다.
      await writer.page.goto(`/meetings/${mtgSn}`);
      const make = writer.page.getByRole('button', { name: `${task} 업무로 만들기`, exact: true });
      await waitForHydration(make);
      await expect(writer.page.getByRole('region', { name: /^참석자/ })).toContainText('확인 2');
      await make.click();
      const todos = `${meetingPath}/todos/`;
      const [made] = await Promise.all([
        writer.page.waitForResponse((response) => new URL(response.url()).pathname.startsWith(todos) && response.request().method() === 'POST', RESPONSE_WAIT),
        writer.page.getByRole('dialog', { name: '부서 업무로 만들기', exact: true }).getByRole('button', { name: '업무로 만들기', exact: true }).click(),
      ]);
      expect(made.status(), '부서 업무로 만드는 저장이 성공해야 한다').toBe(201);
      const deptTaskSn = (await made.json()).data as number;
      cleanups.push(async () => {
        const removed = await deleteOwnedVersionedFixture(memberRequest, `/api/v1/dept-jobs/${deptTaskSn}`, attendee.authorization);
        expect(removed.ok(), '담당자가 이 시험이 만든 부서 업무를 지운다').toBeTruthy();
      });
      await expect(make).toHaveCount(0);

      // 참석자 — 내 할 일에서 그 업무로 간다.
      await attendee.page.goto('/meetings');
      const mine = attendee.page.getByRole('button', { name: '내 할 일', exact: true });
      await waitForHydration(mine);
      await mine.click();
      await attendee.page.getByRole('button', { name: '부서 업무로 만든 일', exact: true }).click();
      await attendee.page.getByRole('row').filter({ hasText: task }).getByRole('link', { name: /^부서 업무/ }).click();
      await expect(attendee.page).toHaveURL(new RegExp(`/smart-toolkit/dept-job/${deptTaskSn}$`), { timeout: 30_000 });
      await expect(attendee.page.getByRole('heading', { name: task })).toBeVisible();

      // 쓰는 사람 — 사유를 적어 다시 열고 고친다. 업무로 만든 할 일은 고칠 수 없다.
      await writer.page.getByRole('button', { name: '다시 열기', exact: true }).click();
      await writer.page.getByRole('dialog', { name: '회의록 다시 열기', exact: true }).getByLabel(/^다시 여는 사유/).fill('견적은 네 곳에서 받습니다.');
      await press(writer.page, '다시 열기', 'PATCH', `${meetingPath}/reopen`);
      await writer.page.getByRole('button', { name: '고치기', exact: true }).click();
      await expect(todoName).toHaveAttribute('readonly');
      await editor.getByLabel('안건 1 논의와 결정', { exact: true }).fill('네 곳에서 견적을 받는다.');
      await save();
      await confirm();
      await expect(writer.page.getByText(/\(2번째\)$/)).toBeVisible();

      // 참석자 — 다시 확정하면 앞의 확인은 지워지고, 왜 고쳤는지 기록에 보인다.
      await attendee.page.goto(`/meetings/${mtgSn}`);
      await expect(attendee.page.getByText('네 곳에서 견적을 받는다.', { exact: true })).toBeVisible();
      await expect(attendee.page.getByText(/다시 엶: 견적은 네 곳에서 받습니다\.$/)).toBeVisible();
      await expect(acknowledge).toBeVisible();
    }
    finally {
      const failures: unknown[] = [];
      for (const cleanup of cleanups.reverse()) await cleanup().catch((error: unknown) => failures.push(error));
      expect(failures, '이 시험이 만든 자료를 모두 지운다').toEqual([]);
    }
  });
});
