'use client';

import { useQuery } from '@tanstack/react-query';
import { useMenuAuthorizationScope } from '@/hooks/api/use-menu-authorization-scope';
import { findActiveMenu } from '@/lib/navigation/active-menu';
import { resolveMenuInternalRoute } from '@/lib/navigation/internal-route';
import { menuKeys } from '@/queries/menu-keys';
import { menuService } from '@/services/business/user/MenuService';
import { TAB_HUB } from '@/app/admin/help/knowledge-tabs';

/** 운영 게시물 탭·댓글 관리·문의 내역에서 온 경우에도 목록 조건과 스크롤을 복원한다. */
export const BOARD_LIST_ORIGINS = [
  '/admin/community/boards/select-board-list',
  ...TAB_HUB.routes,
  '/cop/cmy/selectCommunityDetail/*',
  '/search',
  '/admin/community/board',
  '/admin/community/boards/master/*',
  '/admin/system/comments',
  '/help',
] as const;

/** 헤더가 불러온 현재 계정의 메뉴만 구독한다. 메뉴가 없으면 해당 게시판의 일반 목록을 쓴다. */
export function useBoardMenu(bbsId: string | null | undefined) {
  const { scope } = useMenuAuthorizationScope();
  const { data: menus } = useQuery({
    queryKey: menuKeys.head(scope),
    queryFn: () => menuService.getHeadMenus(),
    enabled: false,
    placeholderData: undefined,
  });
  const fallback = bbsId ? `/admin/community/boards/select-board-list?bbsId=${encodeURIComponent(bbsId)}` : '/admin/help';
  const match = bbsId && menus && findActiveMenu(menus, '/admin/community/boards/select-board-list', new URLSearchParams({ bbsId }));
  const menu = match ? match.path.at(-1) : undefined;
  const href = menu && resolveMenuInternalRoute(menu);
  if (!href || !menu) return { name: null, list: fallback };
  const url = new URL(href, 'https://egov.invalid');
  const linked = (url.pathname === '/admin/community/boards/select-board-list' && url.searchParams.get('bbsId') === bbsId)
    || (TAB_HUB.routes as readonly string[]).includes(url.pathname);
  return linked ? { name: menu.menuNm, list: href } : { name: null, list: fallback };
}
