import { cache } from 'react';
import { menuService } from '@/services/business/user/MenuService';

/**
 * 머리 메뉴 응답 하나로 메뉴 트리를 채운다. 그 응답이 하위 계층까지 싣고, 영역별 하위 조회(`/menus/left`)는 서버가 같은 계층을
 * 다시 만들어 그 영역의 children 을 돌려주므로 문서마다 영역 수만큼 다시 부르지 않는다.
 */
export const getInitialMenus = cache(async (accessToken?: string) => {
  if (!accessToken) return [];

  try {
    const headList = await menuService.getHeadMenus({ headers: { Authorization: `Bearer ${accessToken}` } });
    return headList.map((menu) => ({ ...menu, children: menu.children ?? [] }));
  } catch {
    return [];
  }
});
