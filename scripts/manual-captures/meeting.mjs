/**
 * 회의록(`meeting`) 도메인 매뉴얼 격리 캡처 플러그인.
 */
import { createApiClient, esntlIdOf, kstYmd, withCapturePage } from './_shared.mjs';

export const moduleId = 'meeting';

async function seed(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const admin = await api.login(credentials.admin.id, credentials.admin.password);
  const [adminId, writerId] = [await esntlIdOf(api, admin, credentials.admin.id), await esntlIdOf(api, admin, credentials.user.id)];
  const token = await api.login(credentials.user.id, credentials.user.password);
  const base = { version: null, atchFileSn: null };
  const mtgSn = (await api.call('POST', '/meetings', {
    token,
    body: {
      ...base, mtgNm: '정보시스템 월간 점검 회의', mtgYmd: kstYmd(0), mtgBgngHm: '1000', mtgEndHm: '1100', mtgPlcNm: '3층 소회의실', attendeeIds: [adminId],
      agendas: [
        { agndNm: '노후 장비 교체', agndCn: '세 곳에서 견적을 받아 다음 회의에서 정합니다.' },
        { agndNm: '연말 보안 점검 일정', agndCn: '마지막 주 월요일부터 사흘 동안 진행합니다.' },
      ],
      todos: [
        { mtgTodoSn: null, todoNm: '장비 견적 세 곳 받기', picId: writerId, ddlnYmd: kstYmd(5) },
        { mtgTodoSn: null, todoNm: '보안 점검 안내문 보내기', picId: adminId, ddlnYmd: kstYmd(7) },
      ],
    },
  })).data;
  const { version } = (await api.call('GET', `/meetings/${mtgSn}`, { token })).data;
  await api.call('PATCH', `/meetings/${mtgSn}/confirm`, { token, body: { version } });
  const { cfmtnCycl } = (await api.call('GET', `/meetings/${mtgSn}`, { token: admin })).data;
  await api.call('PATCH', `/meetings/${mtgSn}/acknowledge`, { token: admin, body: { cfmtnCycl } });
  await api.call('POST', '/meetings', {
    token,
    body: { ...base, mtgNm: '사업 계획 사전 협의', mtgYmd: kstYmd(1), mtgBgngHm: '1400', mtgEndHm: '1500', mtgPlcNm: null, attendeeIds: [], agendas: [], todos: [] },
  });
  return mtgSn;
}

export async function run({ credentials, ...context }) {
  const mtgSn = await seed(context.apiUrl, credentials);
  const manifestShots = [];
  const browserVersion = await withCapturePage({ ...context, manifestShots, credentials: credentials.user, audience: 'user' }, async ({ page, open, shoot }) => {
    await open('/meetings', '회의록');
    await page.getByRole('row').filter({ hasText: '정보시스템 월간 점검 회의' }).waitFor();
    await shoot('meeting-list', '회의록 목록 화면', '/meetings');

    await page.getByRole('button', { name: '내 할 일', exact: true }).click();
    await page.getByRole('row').filter({ hasText: '장비 견적 세 곳 받기' }).waitFor();
    await shoot('meeting-todos', '내 할 일 화면', '/meetings');

    await open(`/meetings/${mtgSn}`, '정보시스템 월간 점검 회의');
    await page.getByText('장비 견적 세 곳 받기', { exact: true }).first().waitFor();
    await shoot('meeting-detail', '확정한 회의록의 상세 화면', '/meetings/[id]');
  });
  return { manifestShots, browserVersion };
}
