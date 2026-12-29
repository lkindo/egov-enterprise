/**
 * 업무 요청(`workrequest`) 도메인 매뉴얼 격리 캡처 플러그인.
 */
import { createApiClient, createSyntheticUserWithToken, esntlIdOf, kstYmd, withCapturePage } from './_shared.mjs';

export const moduleId = 'workrequest';

async function seed(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const admin = await api.login(credentials.admin.id, credentials.admin.password);
  const userId = await esntlIdOf(api, admin, credentials.user.id);
  // 창구를 만드는 사람은 자신을 담당자로 넣을 수 없다. 처리는 따로 만든 담당자가 한다.
  const handler = await createSyntheticUserWithToken(api, admin, { userId: 'manual_desk', userNm: '정하늘', email: 'manual.desk@example.invalid' });
  const desk = async (dmndCnterNm, dmndCnterExpln, handlerIds) => (await api.call('POST', '/admin/operation/request-desks', {
    token: admin, body: { dmndCnterNm, dmndCnterExpln, handlerIds, useYn: 'Y' },
  })).data;
  const it = await desk('전산 지원', '계정, 프로그램, 장비 문의를 받습니다.', [handler.esntlId]);
  await desk('시설 관리', '사무실 수리와 비품을 맡습니다.', [handler.esntlId, userId]);
  const user = await api.login(credentials.user.id, credentials.user.password);
  const ask = async (dmndTtl, dmndCn, days) => (await api.call('POST', '/work-requests', {
    token: user, body: { dmndCnterSn: it, dmndTtl, dmndCn, hopeYmd: kstYmd(days) },
  })).data;
  const step = async (id, action, body) => {
    const { version } = (await api.call('GET', `/work-requests/${id}`, { token: handler.token })).data;
    await api.call('PATCH', `/work-requests/${id}/${action}`, { token: handler.token, body: { version, ...body } });
  };
  const done = await ask('모니터 교체 요청', '화면이 깜빡여 바꿔 주시기 바랍니다.', 3);
  await step(done, 'assign', { picId: handler.esntlId });
  await step(done, 'complete', { prcsCn: '새 모니터로 바꿔 드렸습니다.' });
  const doing = await ask('회계 프로그램 설치', '새로 온 담당자의 PC에 설치가 필요합니다.', 2);
  await step(doing, 'assign', { picId: handler.esntlId });
  await api.call('POST', `/work-requests/${doing}/records`, { token: handler.token, body: { dmndCnterSn: it, prcsCn: '내일 오전에 방문해 설치하겠습니다. PC를 켜 두시면 됩니다.' } });
  await ask('공용 폴더 권한 요청', '사업관리팀 폴더를 읽을 수 있게 해 주시기 바랍니다.', 5);
  return { doing, handler: { id: handler.userId, password: handler.password } };
}

export async function run({ credentials, ...context }) {
  const { doing, handler } = await seed(context.apiUrl, credentials);
  const manifestShots = [];
  await withCapturePage({ ...context, manifestShots, credentials: credentials.user, audience: 'user' }, async ({ page, open, shoot }) => {
    await open('/requests', '업무 요청');
    await page.getByRole('row').filter({ hasText: '회계 프로그램 설치' }).waitFor();
    await shoot('workrequest-mine', '내 요청 화면', '/requests');

    await open(`/requests/${doing}`, '회계 프로그램 설치');
    await page.getByText('내일 오전에 방문해 설치하겠습니다.', { exact: false }).first().waitFor();
    await shoot('workrequest-detail', '요청 상세와 대화', '/requests/[id]');
  });
  await withCapturePage({ ...context, manifestShots, credentials: handler, audience: 'user' }, async ({ page, open, shoot }) => {
    await open('/requests/desk', '업무 요청 접수함');
    await page.getByRole('row').filter({ hasText: '공용 폴더 권한 요청' }).waitFor();
    await shoot('workrequest-inbox', '업무 요청 접수함 화면', '/requests/desk');
  });
  const browserVersion = await withCapturePage({ ...context, manifestShots, credentials: credentials.admin, audience: 'admin' }, async ({ page, open, shoot }) => {
    await open('/admin/operation/request-desks', '요청 창구 관리');
    await page.getByRole('row').filter({ hasText: '전산 지원' }).waitFor();
    await shoot('workrequest-admin-desks', '요청 창구 관리 화면', '/admin/operation/request-desks');
  });
  return { manifestShots, browserVersion };
}
