/**
 * 배너·팝업(`promotion`) 도메인 매뉴얼 격리 캡처 플러그인(7장: 사용자 3장 + 관리자 4장).
 * 주의: --module all 연속 실행 시 후속 모듈의 '/' 캡처를 막지 않도록 finally 에서 활성 팝업을 모두 비활성(ntceYn='N') 처리한다.
 */
import { deflateSync } from 'node:zlib';
import {
  CONTEXT_OPTIONS,
  captureShot,
  createApiClient,
  fail,
  loginViaUi,
  pause,
} from './_shared.mjs';

export const moduleId = 'promotion';

function kstIsoDate(offsetDays = 0) {
  const target = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(target);
}

function extractId(res, field) {
  if (typeof res?.data === 'string' || typeof res?.data === 'number') return res.data;
  if (res?.data && res.data[field] !== undefined) return res.data[field];
  return null;
}

// CRC32 + deflate 기반 최소 합성 PNG 생성기 (외부 의존성 없음)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeSolidBannerPng(width, height, topRgb, bottomRgb) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const t = y / Math.max(1, height - 1);
    const r = Math.round(topRgb[0] * (1 - t) + bottomRgb[0] * t);
    const g = Math.round(topRgb[1] * (1 - t) + bottomRgb[1] * t);
    const b = Math.round(topRgb[2] * (1 - t) + bottomRgb[2] * t);
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const band = (x > 24 && x < width - 24 && y > 24 && y < height - 24 && (y % 48 < 4 || x < 44)) ? 24 : 0;
      raw[rowOff + 1 + x * 3] = Math.min(255, r + band);
      raw[rowOff + 1 + x * 3 + 1] = Math.min(255, g + band);
      raw[rowOff + 1 + x * 3 + 2] = Math.min(255, b + band);
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

async function seedPromotionData(api, adminToken) {
  const bannerPng1 = makeSolidBannerPng(960, 240, [29, 78, 216], [15, 23, 42]);
  const bannerPng2 = makeSolidBannerPng(960, 240, [15, 118, 110], [17, 24, 39]);
  const popupPng = makeSolidBannerPng(600, 320, [37, 99, 235], [30, 58, 138]);

  const f1 = extractId(await api.uploadFile('/admin/system/files', { token: adminToken, filename: 'promo-banner-1.png', content: bannerPng1, contentType: 'image/png' }), 'atchFileSn');
  const f2 = extractId(await api.uploadFile('/admin/system/files', { token: adminToken, filename: 'promo-banner-2.png', content: bannerPng2, contentType: 'image/png' }), 'atchFileSn');
  const f3 = extractId(await api.uploadFile('/admin/system/files', { token: adminToken, filename: 'promo-popup-1.png', content: popupPng, contentType: 'image/png' }), 'atchFileSn');

  await api.call('POST', '/admin/system/banners', {
    token: adminToken,
    body: { bnrNm: '포털 통합 매뉴얼 오픈 안내', linkUrl: '/help', bnrImgNm: 'promo-banner-1.png', bnrExpln: '도움말 센터 안내 배너', sortOrdr: 1, rfltYn: 'Y', atchFileSn: f1 },
  });
  await api.call('POST', '/admin/system/banners', {
    token: adminToken,
    body: { bnrNm: '하반기 정보보안 교육 캠페인', linkUrl: 'https://www.egovframe.go.kr', bnrImgNm: 'promo-banner-2.png', bnrExpln: '보안 교육 외부 안내 배너', sortOrdr: 2, rfltYn: 'Y', atchFileSn: f2 },
  });
  await api.call('POST', '/admin/system/banners', {
    token: adminToken,
    body: { bnrNm: '차기 업데이트 예고 배너(대기)', linkUrl: '/pages', bnrImgNm: 'promo-banner-1.png', bnrExpln: '게시 대기 배너 예시', sortOrdr: 3, rfltYn: 'N', atchFileSn: f1 },
  });

  // 초기에는 오늘 범위 팝업 2건을 ntceYn='N' 으로 생성해 배너 캡처를 가리지 않게 한다.
  const p1 = extractId(await api.call('POST', '/admin/system/popups', {
    token: adminToken,
    body: {
      popupTtlNm: '시스템 정기 점검 안내',
      fileUrl: f3 ? `/api/v1/files/${f3}` : '/pages',
      popupWdthPstn: '120',
      popupVrtcPstn: '90',
      popupWdthSz: '420',
      popupVrtcSz: '320',
      ntceBgnde: kstIsoDate(-1),
      ntceEndde: kstIsoDate(7),
      stopvewSetupYn: 'Y',
      ntceYn: 'N',
    },
  }), 'popupSn');
  const p2 = extractId(await api.call('POST', '/admin/system/popups', {
    token: adminToken,
    body: {
      popupTtlNm: '연말 보안 체크리스트 확인 요청',
      fileUrl: f3 ? `/api/v1/files/${f3}` : '/pages',
      popupWdthPstn: '140',
      popupVrtcPstn: '110',
      popupWdthSz: '420',
      popupVrtcSz: '320',
      ntceBgnde: kstIsoDate(-2),
      ntceEndde: kstIsoDate(5),
      stopvewSetupYn: 'Y',
      ntceYn: 'N',
    },
  }), 'popupSn');
  await api.call('POST', '/admin/system/popups', {
    token: adminToken,
    body: {
      popupTtlNm: '신년 업무 계획 수립 안내(게시 예정)',
      fileUrl: f3 ? `/api/v1/files/${f3}` : '/pages',
      popupWdthPstn: '100',
      popupVrtcPstn: '100',
      popupWdthSz: '400',
      popupVrtcSz: '300',
      ntceBgnde: kstIsoDate(3),
      ntceEndde: kstIsoDate(14),
      stopvewSetupYn: 'Y',
      ntceYn: 'Y',
    },
  });

  if (!p1 || !p2) throw fail('팝업 시드 ID 를 받지 못했습니다.');
  return { p1, p2 };
}

async function setPopupActive(api, token, popupSn, ntceYn) {
  const detail = (await api.call('GET', `/admin/system/popups/${popupSn}`, { token }))?.data;
  if (!detail) return;
  await api.call('PUT', `/admin/system/popups/${popupSn}`, {
    token,
    body: {
      popupTtlNm: detail.popupTtlNm,
      fileUrl: detail.fileUrl,
      popupWdthPstn: String(detail.popupWdthPstn ?? '100'),
      popupVrtcPstn: String(detail.popupVrtcPstn ?? '100'),
      popupWdthSz: String(detail.popupWdthSz ?? '400'),
      popupVrtcSz: String(detail.popupVrtcSz ?? '300'),
      ntceBgnde: detail.ntceBgnde,
      ntceEndde: detail.ntceEndde,
      stopvewSetupYn: detail.stopvewSetupYn ?? 'Y',
      ntceYn,
      version: detail.version,
    },
  });
}

export async function run({ apiUrl, webUrl, chromium, credentials, shotsDir }) {
  const api = await createApiClient(apiUrl);
  const adminToken = await api.login(credentials.admin.id, credentials.admin.password);
  const seeded = await seedPromotionData(api, adminToken);
  const manifestShots = [];
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  try {
    // 1. 홈 배너(팝업 비활성 상태)
    const userCtx1 = await browser.newContext(CONTEXT_OPTIONS);
    const userPage1 = await userCtx1.newPage();
    userPage1.setDefaultTimeout(20_000);
    await loginViaUi(userPage1, webUrl, credentials.user);
    await userPage1.goto(`${webUrl}/`, { waitUntil: 'load' });
    const bannerRegion = userPage1.getByRole('region', { name: '홍보 배너' });
    await bannerRegion.waitFor({ state: 'visible', timeout: 20_000 });
    await pause(500);
    await captureShot(userPage1, shotsDir, manifestShots, {
      id: 'promo-01-home-banner',
      file: 'promo-01-home-banner.png',
      caption: '업무 홈 — 홍보 배너 캐러셀',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/' },
      cropLocator: bannerRegion,
      badges: [
        { num: '①', locator: bannerRegion, offsetX: 12, offsetY: 12 },
        { num: '②', locator: bannerRegion.getByRole('link', { name: /자세히 보기/ }).first() },
        { num: '③', locator: bannerRegion.locator('button[aria-current="true"]') },
      ],
    });
    await userCtx1.close();

    // 팝업 2건 활성화 (admin UI 로그인 전이므로 adminToken 유효)
    await setPopupActive(api, adminToken, seeded.p1, 'Y');
    await setPopupActive(api, adminToken, seeded.p2, 'Y');

    // 2. 홈 공지 팝업(데스크톱)
    const userCtx2 = await browser.newContext(CONTEXT_OPTIONS);
    const userPage2 = await userCtx2.newPage();
    userPage2.setDefaultTimeout(20_000);
    await loginViaUi(userPage2, webUrl, credentials.user);
    await userPage2.goto(`${webUrl}/`, { waitUntil: 'load' });
    await userPage2.locator('[data-testid="notice-popup-dialog"]').first().waitFor({ state: 'visible', timeout: 20_000 });
    await pause(400);
    await captureShot(userPage2, shotsDir, manifestShots, {
      id: 'promo-02-home-popup-desktop',
      file: 'promo-02-home-popup-desktop.png',
      caption: '업무 홈 — 공지 팝업(데스크톱 순차 표시)',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/' },
      badges: [],
    });
    await userCtx2.close();

    // 3. 홈 공지 팝업(모바일 390×844)
    const userCtx3 = await browser.newContext({ ...CONTEXT_OPTIONS, viewport: { width: 390, height: 844 } });
    const userPage3 = await userCtx3.newPage();
    userPage3.setDefaultTimeout(20_000);
    await loginViaUi(userPage3, webUrl, credentials.user);
    await userPage3.goto(`${webUrl}/`, { waitUntil: 'load' });
    await userPage3.locator('[data-testid="notice-popup-dialog"]').first().waitFor({ state: 'visible', timeout: 20_000 });
    await pause(400);
    await captureShot(userPage3, shotsDir, manifestShots, {
      id: 'promo-03-home-popup-mobile',
      file: 'promo-03-home-popup-mobile.png',
      caption: '업무 홈 — 공지 팝업(휴대폰 하단 시트)',
      audience: 'user',
      route: '/',
      expectRoute: { pathname: '/' },
      badges: [],
    });
    await userCtx3.close();

    // 4~7. 관리자: 배너 목록/모달, 팝업 목록/모달 미리보기
    const adminCtx = await browser.newContext(CONTEXT_OPTIONS);
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(20_000);
    await loginViaUi(adminPage, webUrl, credentials.admin);

    await adminPage.goto(`${webUrl}/admin/system/banner?tab=banner`, { waitUntil: 'load' });
    await adminPage.getByRole('heading', { level: 1, name: '배너 및 팝업 관리', exact: true }).waitFor({ state: 'visible', timeout: 20_000 });
    const bannerTable = adminPage.getByRole('table', { name: '배너 목록' });
    await bannerTable.getByText('포털 통합 매뉴얼 오픈 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'promo-04-admin-banner-list',
      file: 'promo-04-admin-banner-list.png',
      caption: '배너 설정 탭 목록 화면',
      audience: 'admin',
      route: '/admin/system/banner',
      expectRoute: { pathname: '/admin/system/banner', tab: 'banner' },
      fullPage: true,
      badges: [
        { num: '①', locator: adminPage.getByRole('button', { name: '배너 설정', exact: true }) },
        { num: '②', locator: adminPage.getByRole('textbox', { name: '배너 명칭', exact: true }) },
        { num: '③', locator: adminPage.getByRole('button', { name: '신규 배너 등록', exact: true }), anchor: 'top-right' },
        { num: '④', locator: bannerTable },
      ],
    });

    await adminPage.getByRole('button', { name: '신규 배너 등록', exact: true }).click();
    const bannerDlg = adminPage.getByRole('dialog').last();
    await bannerDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'promo-05-admin-banner-modal',
      file: 'promo-05-admin-banner-modal.png',
      caption: '신규 비주얼 자산 등록 모달',
      audience: 'admin',
      route: '/admin/system/banner',
      expectRoute: { pathname: '/admin/system/banner', dialog: true },
      badges: [],
    });
    await bannerDlg.getByRole('button', { name: '취소', exact: true }).click();

    await adminPage.goto(`${webUrl}/admin/system/banner?tab=popup`, { waitUntil: 'load' });
    const popupTable = adminPage.getByRole('table', { name: '팝업 목록' });
    await popupTable.getByText('시스템 정기 점검 안내').first().waitFor({ state: 'visible', timeout: 20_000 });
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'promo-06-admin-popup-list',
      file: 'promo-06-admin-popup-list.png',
      caption: '팝업 설정 탭 목록 화면',
      audience: 'admin',
      route: '/admin/system/banner',
      expectRoute: { pathname: '/admin/system/banner', tab: 'popup' },
      fullPage: true,
      badges: [],
    });

    await adminPage.getByRole('button', { name: '신규 팝업 등록', exact: true }).click();
    const popupDlg = adminPage.getByRole('dialog').last();
    await popupDlg.waitFor({ state: 'visible', timeout: 10_000 });
    await pause(200);
    await captureShot(adminPage, shotsDir, manifestShots, {
      id: 'promo-07-admin-popup-modal-preview',
      file: 'promo-07-admin-popup-modal-preview.png',
      caption: '팝업 등록·수정 모달 및 사용자 화면 미리보기',
      audience: 'admin',
      route: '/admin/system/banner',
      expectRoute: { pathname: '/admin/system/banner', dialog: true },
      badges: [],
    });
    await adminCtx.close();
  } finally {
    await browser.close();
    // 후속 모듈의 '/' 캡처를 가리지 않도록 browser.close() 후 새 API 토큰으로 활성 팝업을 반드시 비활성화한다.
    try {
      const cleanupToken = await api.login(credentials.admin.id, credentials.admin.password);
      await setPopupActive(api, cleanupToken, seeded.p1, 'N');
      await setPopupActive(api, cleanupToken, seeded.p2, 'N');
    } catch {
      // 격리 스택 종료 전 최선 노력 정리
    }
  }
  return { manifestShots, browserVersion };
}
