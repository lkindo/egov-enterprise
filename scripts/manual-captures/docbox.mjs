/**
 * 문서함(`docbox`) 도메인 매뉴얼 격리 캡처 플러그인.
 */
import { createApiClient, createSyntheticUserWithToken, esntlIdOf, withCapturePage } from './_shared.mjs';

export const moduleId = 'docbox';

const GB = 1024 ** 3;

async function seed(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const admin = await api.login(credentials.admin.id, credentials.admin.password);
  const reader = await esntlIdOf(api, admin, credentials.user.id);
  const keeper = await createSyntheticUserWithToken(api, admin, { userId: 'manual_docs', userNm: '윤지우', email: 'manual.docs@example.invalid' });
  const box = async (docBoxNm, docBoxExpln, limSz, targets) => (await api.call('POST', '/admin/operation/document-boxes', {
    token: admin,
    body: { version: null, docBoxNm, docBoxExpln, limSz, useYn: 'Y', targets: targets.map(([targetId, writes]) => ({ trgtSeCd: 'USER', targetId, writes })) },
  })).data;
  const docBoxSn = await box('사업관리팀 자료', '계약서와 회의 자료를 함께 둡니다.', 10 * GB, [[reader, true], [keeper.esntlId, false]]);
  await box('회계 지침', '예산 집행 기준과 서식입니다.', 2 * GB, [[keeper.esntlId, true], [reader, false]]);

  const token = await api.login(credentials.user.id, credentials.user.password);
  const root = (await api.call('GET', `/document-boxes/${docBoxSn}`, { token })).data.folders[0].docFldrSn;
  for (const fldrNm of ['계약', '회의 자료']) await api.call('POST', `/document-boxes/${docBoxSn}/folders`, { token, body: { upDocFldrSn: root, fldrNm } });
  const upload = async (docTtl, docCn) => (await api.uploadFile('/documents/with-file', {
    token, fieldName: 'file', filename: `${docTtl}.txt`, content: `${docTtl}\n`, json: { document: { docFldrSn: root, docTtl, docCn } },
  })).data;
  const kpngDocSn = await upload('시스템 유지관리 계약서', '2027년 유지관리 용역 계약서입니다.');
  await upload('월간 업무 점검표', '매달 첫 근무일에 확인합니다.');
  const { version } = (await api.call('GET', `/documents/${kpngDocSn}`, { token })).data;
  await api.uploadFile(`/documents/${kpngDocSn}/versions/with-file`, {
    token, fieldName: 'file', filename: '시스템 유지관리 계약서_2.txt', content: '고친 계약서\n', json: { version: { version, chgCn: '계약 금액과 기간 고침' } },
  });
  return { docBoxSn, kpngDocSn };
}

export async function run({ credentials, ...context }) {
  const { docBoxSn, kpngDocSn } = await seed(context.apiUrl, credentials);
  const manifestShots = [];
  await withCapturePage({ ...context, manifestShots, credentials: credentials.user, audience: 'user' }, async ({ page, open, shoot }) => {
    await open('/documents', '문서함');
    await page.getByRole('link', { name: '사업관리팀 자료', exact: true }).waitFor();
    await shoot('docbox-list', '문서함 목록 화면', '/documents');

    await open(`/documents/boxes/${docBoxSn}`, '사업관리팀 자료');
    await page.getByRole('link', { name: '시스템 유지관리 계약서', exact: true }).waitFor();
    await shoot('docbox-box', '문서함 안의 폴더와 문서', '/documents/boxes/[id]');

    await open(`/documents/${kpngDocSn}`, '시스템 유지관리 계약서');
    await page.getByText('계약 금액과 기간 고침', { exact: true }).waitFor();
    await shoot('docbox-document', '문서 상세와 올린 버전', '/documents/[id]');
  });
  const browserVersion = await withCapturePage({ ...context, manifestShots, credentials: credentials.admin, audience: 'admin' }, async ({ page, open, shoot }) => {
    await open('/admin/operation/document-boxes', '문서함 관리');
    await page.getByRole('row').filter({ hasText: '사업관리팀 자료' }).waitFor();
    await shoot('docbox-admin-list', '문서함 관리 목록 화면', '/admin/operation/document-boxes');

    await page.getByRole('button', { name: '사업관리팀 자료 수정', exact: true }).click();
    await page.getByRole('dialog', { name: '문서함 수정', exact: true }).getByRole('list', { name: '볼 대상 목록', exact: true }).getByRole('listitem').first().waitFor();
    await shoot('docbox-admin-form', '문서함 수정 창', '/admin/operation/document-boxes', { fullPage: false });
  });
  return { manifestShots, browserVersion };
}
