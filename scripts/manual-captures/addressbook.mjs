/**
 * 주소록(`addressbook`) 도메인 매뉴얼 격리 캡처 플러그인(4장: 사용자 4장).
 */
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  dismissNoticePopups,
  fail,
  loginViaUi,
} from './_shared.mjs';

export const moduleId = 'addressbook';

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

async function seedAddressBookData(apiUrl, credentials) {
  const api = await createApiClient(apiUrl);
  const userToken = await api.login(credentials.user.id, credentials.user.password);

  const books = [
    {
      adbkNm: '디지털행정 협력팀 연락처',
      rlsScopeCd: 'G',
      adbkMan: [
        { nm: '김민수', emlAddr: 'minsu.kim@example.go.kr', mblTelno: '01012345678' },
        { nm: '이서연', emlAddr: 'seoyeon.lee@example.go.kr', mblTelno: '01098765432' },
        { nm: '박준호', emlAddr: '', mblTelno: '01022223333' },
      ],
    },
    {
      adbkNm: '보안점검 외부 자문단',
      rlsScopeCd: 'G',
      adbkMan: [
        { nm: '정하은', emlAddr: 'haeun.jung@example.go.kr', mblTelno: '01055556666' },
      ],
    },
    {
      adbkNm: '연간 교육 담당자 목록',
      rlsScopeCd: 'G',
      adbkMan: [
        { nm: '최도윤', emlAddr: 'doyoon.choi@example.go.kr', mblTelno: '01077778888' },
      ],
    },
  ];
  let primaryId = null;
  for (let i = 0; i < books.length; i += 1) {
    const res = await api.call('POST', '/address-books', { token: userToken, body: books[i] });
    const id = extractId(res, 'adbkSn');
    if (i === 0) primaryId = id;
  }
  if (!primaryId) throw fail('주소록 시드 ID 를 받지 못했습니다.');
  return { primaryId };
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const seeded = await seedAddressBookData(apiUrl, credentials);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    const userCtx = await browser.newContext(CONTEXT_OPTIONS);
    const userPage = await userCtx.newPage();
    userPage.setDefaultTimeout(20_000);
    await loginViaUi(userPage, webUrl, credentials.user);
    await dismissNoticePopups(userPage);

    // 1. addressbook-list
    await userPage.goto(`${webUrl}/admin/collaboration/address-book/select-address-book-list`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '통합 주소록 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const listTable = userPage.getByRole('table', { name: '주소록 목록' });
    await listTable.getByText('디지털행정 협력팀 연락처').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'addressbook-list',
      file: 'addressbook-list.png',
      caption: '통합 주소록 관리 목록 화면',
      audience: 'user',
      route: '/admin/collaboration/address-book/select-address-book-list',
      expectRoute: { pathname: '/admin/collaboration/address-book/select-address-book-list', heading: '통합 주소록 관리' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.getByRole('textbox', { name: '주소록 검색', exact: true }) },
        { num: '②', locator: userPage.getByRole('button', { name: '주소록 등록', exact: true }), anchor: 'top-right' },
        { num: '③', locator: listTable },
      ],
    });

    // 2. addressbook-create-modal
    await userPage.getByRole('button', { name: '주소록 등록', exact: true }).click();
    const createDlg = userPage.getByRole('dialog', { name: '주소록 등록' });
    await createDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await createDlg.locator('#adbkNm').fill('신규 프로젝트 연락망');
    await createDlg.locator('#nm').fill('한지민');
    await createDlg.locator('#telNo').fill('010-3333-4444');
    await createDlg.locator('#email').fill('jimin.han@example.go.kr');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'addressbook-create-modal',
      file: 'addressbook-create-modal.png',
      caption: '주소록 등록 모달',
      audience: 'user',
      route: '/admin/collaboration/address-book/select-address-book-list',
      expectRoute: { pathname: '/admin/collaboration/address-book/select-address-book-list', dialog: true },
      badges: [],
    });
    await createDlg.getByRole('button', { name: '취소', exact: true }).click();

    // 3. addressbook-detail
    await userPage.goto(`${webUrl}/admin/collaboration/address-book/select-address-book-detail/${seeded.primaryId}`, { waitUntil: 'load' });
    await userPage.getByRole('heading', { level: 1, name: '주소록 상세', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    await userPage.getByText('김민수').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'addressbook-detail',
      file: 'addressbook-detail.png',
      caption: '주소록 상세 및 구성원 목록 화면',
      audience: 'user',
      route: '/admin/collaboration/address-book/select-address-book-detail/[id]',
      expectRoute: { pathname: `/admin/collaboration/address-book/select-address-book-detail/${seeded.primaryId}`, heading: '주소록 상세' },
      fullPage: true,
      badges: [
        { num: '①', locator: userPage.locator('#adbkNm') },
        { num: '②', locator: userPage.getByRole('button', { name: '구성원 추가', exact: true }), anchor: 'top-right' },
        { num: '③', locator: userPage.getByRole('table').first() },
      ],
    });

    // 4. addressbook-member-modal
    await userPage.getByRole('button', { name: '구성원 추가', exact: true }).click();
    const memberDlg = userPage.getByRole('dialog', { name: '구성원 추가' });
    await memberDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await memberDlg.locator('#member-nm').fill('송예린');
    await memberDlg.locator('#member-telNo').fill('010-4444-5555');
    await memberDlg.locator('#member-email').fill('yerin.song@example.go.kr');
    await captureShot(userPage, shotsDir, manifestShots, {
      id: 'addressbook-member-modal',
      file: 'addressbook-member-modal.png',
      caption: '주소록 구성원 추가·수정 모달',
      audience: 'user',
      route: '/admin/collaboration/address-book/select-address-book-detail/[id]',
      expectRoute: { pathname: `/admin/collaboration/address-book/select-address-book-detail/${seeded.primaryId}`, dialog: true },
      badges: [],
    });
    await memberDlg.getByRole('button', { name: '취소', exact: true }).click();
    await userCtx.close();
  } finally {
    await browser.close();
  }
  return { manifestShots, browserVersion };
}
