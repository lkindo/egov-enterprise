import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getHeadMenus, getLeftMenus } = vi.hoisted(() => ({ getHeadMenus: vi.fn(), getLeftMenus: vi.fn() }));

vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus, getLeftMenus } }));

import { getInitialMenus } from '../menu-loader';

describe('getInitialMenus', () => {
  beforeEach(() => {
    getHeadMenus.mockReset();
    getLeftMenus.mockReset();
  });

  it('머리 메뉴 응답 하나로 하위까지 채우고 영역별 하위 조회를 부르지 않는다', async () => {
    const work = { menuNo: 1000000, menuNm: '업무', children: [{ menuNo: 1000001, menuNm: '통합검색' }] };
    const admin = { menuNo: 9000000, menuNm: '관리' };
    getHeadMenus.mockResolvedValue([work, admin]);

    const menus = await getInitialMenus('token-a');

    expect(getHeadMenus).toHaveBeenCalledTimes(1);
    expect(getHeadMenus).toHaveBeenCalledWith({ headers: { Authorization: 'Bearer token-a' } });
    expect(getLeftMenus).not.toHaveBeenCalled();
    expect(menus).toEqual([
      { menuNo: 1000000, menuNm: '업무', children: [{ menuNo: 1000001, menuNm: '통합검색' }] },
      { menuNo: 9000000, menuNm: '관리', children: [] },
    ]);
  });

  it('토큰이 없으면 조회하지 않고, 머리 메뉴 조회가 실패하면 빈 메뉴다', async () => {
    expect(await getInitialMenus(undefined)).toEqual([]);
    expect(getHeadMenus).not.toHaveBeenCalled();

    getHeadMenus.mockRejectedValue(new Error('backend down'));
    expect(await getInitialMenus('token-b')).toEqual([]);
  });
});
