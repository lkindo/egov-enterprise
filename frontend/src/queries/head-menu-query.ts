import type { QueryClient } from '@tanstack/react-query';
import { menuService } from '@/services/business/user/MenuService';
import { menuKeys } from '@/queries/menu-keys';
import type { MenuInfo } from '@/types/foundation/menu';

const headQuery = {
  queryFn: () => menuService.getHeadMenus(),
  staleTime: 5 * 60 * 1000,
};

export function headMenuQuery(scope: Parameters<typeof menuKeys.head>[0]) {
  return { ...headQuery, queryKey: menuKeys.head(scope) };
}

/** 머리글에서 구독 중인 계정·권한 범위의 결과를 공유한다. 공급자가 없으면 직접 조회한다. */
export function observeHeadMenus(client: QueryClient | undefined, apply: (menus: MenuInfo[]) => void) {
  const cache = client?.getQueryCache();
  const prefix = menuKeys.headAll();
  let pending = true;
  const load = async () => {
    const shared = cache?.findAll({ queryKey: prefix, type: 'active' })
      .sort((left, right) => right.state.dataUpdatedAt - left.state.dataUpdatedAt)[0];
    return client && shared
      ? client.fetchQuery({ ...headQuery, queryKey: shared.queryKey })
      : headQuery.queryFn();
  };
  const accept = (menus: unknown) => apply(Array.isArray(menus) ? menus : []);
  void load().then(
    (menus) => { if (pending) accept(menus); },
    () => { if (pending) apply([]); },
  );
  const unsubscribe = cache?.subscribe((event) => {
    const key = event.query.queryKey;
    if (key[0] !== prefix[0] || key[1] !== prefix[1]) return;
    if (event.type === 'updated' && event.action.type === 'success' && event.query.isActive()) {
      // 계정 전환으로 갱신된 메뉴를 이미 받았다면 이전에 시작한 조회의 응답은 버린다.
      pending = false;
      accept(event.query.state.data);
    }
  });
  return () => {
    pending = false;
    unsubscribe?.();
  };
}
