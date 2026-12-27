import type { MenuInfo } from '@/types/foundation/menu';
import { resolveMenuInternalRoute } from './internal-route';
/* reusable-base:board:start */
import { knowledgeTabBoard } from '@/config/board-ids';
/* reusable-base:board:end */

/** ReadonlyURLSearchParams와 URLSearchParams가 공유하는 읽기 계약. */
export type QueryParams = { get(name: string): string | null; toString(): string };

export interface ActiveMenuMatch {
  menuNo: number;
  topMenuNo: number;
  ancestorMenuNos: readonly number[];
  path: readonly MenuInfo[];
}

interface MenuTreeEntry {
  item: MenuInfo;
  ancestors: readonly MenuInfo[];
  topMenuNo: number;
}

/** 서버가 허용한 메뉴 트리를 순서대로 읽는다. 중지 분류와 순환·중복 객체는 다시 방문하지 않는다. */
export function* walkMenuTree(menus: readonly MenuInfo[]): Generator<MenuTreeEntry> {
  const pending = menus.map((item) => ({ item, ancestors: [] as MenuInfo[], topMenuNo: item.menuNo })).reverse();
  const visited = new Set<MenuInfo>();
  while (pending.length > 0) {
    const entry = pending.pop()!;
    const { item, ancestors, topMenuNo } = entry;
    if (visited.has(item) || item.useYn === 'N') continue;
    visited.add(item);
    yield entry;
    // 자식을 뒤에서부터 쌓아 앞의 자식부터 꺼낸다(종전 역순 색인 반복과 같은 순서).
    for (const child of [...(item.children ?? [])].reverse()) {
      pending.push({ item: child, ancestors: [...ancestors, item], topMenuNo });
    }
  }
}

function routePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

/**
 * 실제 URL과 현재 서버 메뉴 트리에서 정본 한 개를 고른다. 별칭은 브라우저의 redirect가
 * 끝난 URL로 판단하며, 메뉴 ID·영역·별칭 목적지를 프론트에 별도로 복제하지 않는다.
 * 게시판 ID는 목록/상세 경로가 달라도 정확히 일치해야 한다. 그 다음은 정확 경로,
 * 가장 구체적인 부모 경로, 메뉴가 명시한 쿼리, 계층 깊이 순이다. 동률은 서버 메뉴 순서를 따른다.
 */
export function findActiveMenu(menus: readonly MenuInfo[], pathname: string, searchParams: QueryParams): ActiveMenuMatch | null {
  const currentPath = routePath(pathname);
  const currentBoard = searchParams.get('bbsId');
  let best: { match: ActiveMenuMatch; score: number[] } | null = null;

  for (const { item, ancestors, topMenuNo } of walkMenuTree(menus)) {
    const href = resolveMenuInternalRoute(item);
    if (href) {
      const url = new URL(href, 'https://egov.invalid');
      const path = routePath(url.pathname);
      const expectedBoard = url.searchParams.get('bbsId');
      // 게시판 번호가 명시된 메뉴가 같은 게시판의 허브 탭보다 우선한다.
      const boardPriority = currentBoard && expectedBoard === currentBoard ? 2
        /* reusable-base:board:start */
        : currentBoard && !expectedBoard && ['/admin/help', '/admin/help/faq', '/admin/help/qna'].includes(path)
          && ['/admin/community/boards/detail', '/admin/community/boards/insert-board-article', '/admin/community/boards/select-board-list'].includes(currentPath)
          && knowledgeTabBoard(url.searchParams.get('tab')) === currentBoard ? 1
        /* reusable-base:board:end */
        : 0;
      const boardMatch = boardPriority > 0;
      const exactPath = path === currentPath;
      const pathMatch = exactPath || (path !== '/' && currentPath.startsWith(`${path}/`));
      const queryMatches = [...url.searchParams].every(([key, value]) =>
        // 게시판 문맥을 명시한 URL은 bbsId를 우선한다. 다른 화면 상태는 선택을 바꾸지 않는다.
        (boardMatch && key === 'tab') || searchParams.get(key) === value);

      if ((boardMatch || pathMatch) && queryMatches) {
        const score = [boardPriority, Number(exactPath), path.length, url.searchParams.size, ancestors.length];
        const firstDifference = best ? score.findIndex((value, index) => value !== best!.score[index]) : -1;
        // 처음 다른 항목에서 큰 쪽이 앞선다. 다른 항목이 없으면(-1) 두 값이 모두 없어 바꾸지 않는다 — 종전 `>= 0` 검사와 같다.
        const ours = score[firstDifference];
        const theirs = best?.score[firstDifference];
        if (!best || (ours !== undefined && theirs !== undefined && ours > theirs)) {
          best = { match: { menuNo: item.menuNo, topMenuNo, ancestorMenuNos: ancestors.map((ancestor) => ancestor.menuNo), path: [...ancestors, item] }, score };
        }
      }
    }
  }
  return best?.match ?? null;
}

/** 메뉴 자체를 연 경우와 그 아래의 작성·상세 화면을 구분한다. 하위 화면만 마지막 단계를 덧붙인다. */
export function activeMenuTrail(menus: readonly MenuInfo[], pathname: string, search: string) {
  const match = findActiveMenu(menus, pathname, new URLSearchParams(search));
  const items = (match?.path ?? []).map((menu) => ({
    name: menu.menuNm,
    href: resolveMenuInternalRoute(menu) ?? undefined,
  }));
  const href = items.at(-1)?.href;
  const exactMatch = !!href && routePath(new URL(href, 'https://egov.invalid').pathname) === routePath(pathname || '/');
  return { items, exactMatch };
}
