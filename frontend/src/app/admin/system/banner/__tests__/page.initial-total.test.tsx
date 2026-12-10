import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ComponentProps, type ReactElement } from 'react';
import type BannerAdminClient from '../BannerAdminClient';

/**
 * 배너/팝업 관리 라우트가 서버 렌더 응답을 셸에 넘기는 방식.
 *
 * 셸의 총계 속성은 선택 속성이라 빠뜨려도 타입이 맞고, 첫 쪽 목록의 길이를 넘겨도 숫자라 타입이 맞는다. 셸 시험은 총계를 직접 주므로
 * 라우트가 무엇을 넘기는지는 여기서 본다 — 응답의 전체 건수(total)를 넘기고, 서버 렌더가 실패하면 모름(null)을 넘긴다.
 */
const mocks = vi.hoisted(() => ({
  getBannerList: vi.fn(),
  getPopupList: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/services/foundation/system/BannerAdminService', () => ({
  bannerAdminService: { getBannerList: mocks.getBannerList },
}));
vi.mock('@/services/foundation/system/PopupAdminService', () => ({
  popupAdminService: { getPopupList: mocks.getPopupList },
}));
vi.mock('../BannerAdminClient', () => ({ default: () => null }));

const { default: BannerAdminPage } = await import('../page');

type Tree = ReactElement<{ children: ReactElement<ComponentProps<typeof BannerAdminClient>> }>;

/** Suspense → 셸 요소가 받은 속성. */
async function shellProps() {
  const element = await BannerAdminPage();
  expect(isValidElement(element)).toBe(true);
  return (element as Tree).props.children.props;
}

/** 첫 쪽 목록. 길이가 전체 건수와 달라야 쪽 길이를 총계로 넘기는 실수가 드러난다. */
const rows = <T,>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, index) => make(index));

describe('배너/팝업 관리 라우트 — 서버 렌더 총계', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('서버 렌더가 성공하면 첫 쪽 길이가 아니라 응답의 전체 건수를 배너·팝업 총계로 넘긴다', async () => {
    const banners = rows(20, (index) => ({ bnrSn: index + 1, bnrNm: `배너 ${index + 1}` }));
    const popups = rows(20, (index) => ({ popupSn: index + 1, popupTtlNm: `팝업 ${index + 1}` }));
    mocks.getBannerList.mockResolvedValue({ list: banners, total: 45, page: 1, size: 20, totalPage: 3 });
    mocks.getPopupList.mockResolvedValue({ list: popups, total: 32, page: 1, size: 20, totalPage: 2 });

    const props = await shellProps();

    expect(props.initialBanners).toBe(banners);
    expect(props.initialPopups).toBe(popups);
    expect(props.initialBannerTotal).toBe(45);
    expect(props.initialPopupTotal).toBe(32);
  });

  it('서버 렌더가 0건으로 성공하면 총계를 모름이 아니라 숫자 0 으로 넘긴다 — 확인된 0건을 숨기지 않는다', async () => {
    mocks.getBannerList.mockResolvedValue({ list: [], total: 0, page: 1, size: 20, totalPage: 0 });
    mocks.getPopupList.mockResolvedValue({ list: [], total: 0, page: 1, size: 20, totalPage: 0 });

    const props = await shellProps();

    expect(props.initialBannerTotal).toBe(0);
    expect(props.initialPopupTotal).toBe(0);
  });

  it('서버 렌더가 실패하면 총계를 0 이 아니라 모름(null)으로 넘긴다 — 실패를 확인된 0건과 섞지 않는다', async () => {
    mocks.getBannerList.mockRejectedValue(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));
    mocks.getPopupList.mockRejectedValue(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));

    const props = await shellProps();

    expect(props.initialBanners).toEqual([]);
    expect(props.initialPopups).toEqual([]);
    expect(props.initialBannerTotal).toBeNull();
    expect(props.initialPopupTotal).toBeNull();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
