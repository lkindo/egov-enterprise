'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * 펼친 채로 시작하는 메뉴 묶음 가운데 사용자가 접어 둔 것. 사이드바 접기(use-sidebar-collapsed.ts)와 같이 이 브라우저에만
 * 기억하는 개인 편의이고 탭끼리 맞추지 않는다. 서버 렌더와 하이드레이션은 모두 펼침으로 그리고 곧바로 기억한 상태로 다시 그린다.
 */
export const COLLAPSED_NAV_GROUPS_KEY = 'egov.nav-collapsed-groups.v1';

const listeners = new Set<() => void>();
let collapsedGroups: ReadonlySet<number> | undefined;

function readCollapsedGroups(): ReadonlySet<number> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_NAV_GROUPS_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is number => Number.isSafeInteger(value)) : []);
  } catch {
    return new Set();
  }
}

function current(): ReadonlySet<number> {
  collapsedGroups ??= readCollapsedGroups();
  return collapsedGroups;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setCollapsed(menuNo: number, collapsed: boolean): void {
  const next = new Set(current());
  if (collapsed) next.add(menuNo);
  else next.delete(menuNo);
  collapsedGroups = next;
  try {
    window.localStorage.setItem(COLLAPSED_NAV_GROUPS_KEY, JSON.stringify([...next]));
  } catch {
    // 기억하지 못해도 이번 화면의 접기·펼치기는 그대로 동작한다.
  }
  listeners.forEach((listener) => listener());
}

export function useNavGroupCollapsed(menuNo: number) {
  const collapsed = useSyncExternalStore(subscribe, () => current().has(menuNo), () => false);
  return [collapsed, useCallback((next: boolean) => setCollapsed(menuNo, next), [menuNo])] as const;
}
