'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import type { MenuInfo } from '@/types/foundation/menu';
import { findActiveMenu } from '@/lib/navigation/active-menu';

interface HeaderSearchParamSyncProps {
  menus: MenuInfo[];
  activeMenuNo: number | null;
  setActiveMenuNo: (no: number) => void;
  /** 지금 주소가 메뉴 트리 안인지 알린다(홈 '/' 은 첫 영역의 홈이라 안으로 본다). 머리글은 밖이면 현재 위치 표지를 끈다. */
  setLocationInMenu?: (inMenu: boolean) => void;
}

export function HeaderSearchParamSync({ menus, activeMenuNo, setActiveMenuNo, setLocationInMenu }: HeaderSearchParamSyncProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const previousLocation = useRef<{ pathname: string; query: string; menus: MenuInfo[] } | null>(null);

  useEffect(() => {
    const previous = previousLocation.current;
    const selectionExists = menus.some((menu) => menu.menuNo === activeMenuNo);
    // 사용자가 다른 영역의 메뉴를 펼쳐 보는 선택은 같은 URL에서 즉시 되돌리지 않는다.
    if (selectionExists && previous?.pathname === pathname && previous.query === query && previous.menus === menus) return;
    previousLocation.current = { pathname, query, menus };
    const matchedNo = findActiveMenu(menus, pathname, new URLSearchParams(query))?.topMenuNo;
    // 트리 밖 주소에서도 펼칠 영역(앞 선택, 없으면 첫 영역)은 고른다 — 현재 위치가 아니라는 사실만 따로 알린다.
    setLocationInMenu?.(matchedNo !== undefined || pathname === '/');
    const nextMenuNo = matchedNo ?? (selectionExists ? activeMenuNo : menus[0]?.menuNo) ?? 0;
    if (nextMenuNo !== activeMenuNo) setActiveMenuNo(nextMenuNo);
  }, [pathname, query, menus, activeMenuNo, setActiveMenuNo, setLocationInMenu]);

  return null;
}
