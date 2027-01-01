import { summarizeError } from '@/lib/safe-error-log';
import type { MenuStructureItem } from '@/services/foundation/system/MenuAdminService';

/**
 * 화면 관리가 읽는 메뉴 구조의 출처 상태(순수 계산). DB 를 직접 읽는 `getMenuStructure`(MENU_READ) 결과를 담으며,
 * MENU_READ 가 없으면 요청을 보내지 않고(403 거부 기록 방지) 거부·실패를 0건으로 위장하지 않는다.
 *
 * - checking: 권한 확인 또는 조회 중
 * - loaded: 메뉴 구조 전체(사용 안 함 메뉴 포함)
 * - forbidden: MENU_READ 없음 또는 403
 * - failed: 그 밖의 조회 실패
 */
export type MenuStructureSource =
  | { status: 'checking' }
  | { status: 'loaded'; menus: readonly MenuStructureItem[] }
  | { status: 'forbidden' }
  | { status: 'failed' };

/** 메뉴 조회 실패를 출처 상태로 바꾼다. 403 만 '권한 없음' 이고 나머지는 '불러오지 못함' 이다. */
export function menuStructureFailure(error: unknown): MenuStructureSource {
  return summarizeError(error).status === 403 ? { status: 'forbidden' } : { status: 'failed' };
}

/** 화면의 메뉴 조회 상태(권한 판정 + 조회 결과). */
export interface MenuStructureQueryState {
  /** MENU_READ 가 있어 메뉴 조회를 보냈는가. 없으면 조회하지 않는다. */
  canReadMenus: boolean;
  /** 로그인 정보(권한)를 아직 확인하는 중인가 */
  authorizationPending: boolean;
  status: 'pending' | 'error' | 'success';
  data?: { menus?: readonly MenuStructureItem[] | null } | null;
  error?: unknown;
  /**
   * 화면을 연 뒤 첫 조회가 끝나지 않았는가(지난 캐시가 있어도 낡은 값으로 '메뉴 없음' 을 보이지 않게 불러오는 중으로 둔다).
   */
  awaitingFreshResult?: boolean;
  /**
   * 실패 안내의 '다시 불러오기' 진행 중 여부 — TanStack Query 가 pending 으로 돌릴 때도 실패 안내와 단추를 유지해 포커스를 지킨다(WCAG 2.4.3).
   */
  retryingAfterFailure?: boolean;
}

/**
 * 조회 상태를 출처 상태로 바꾼다. 권한이 없으면 조회 결과를 보지 않고 '권한 없음' 이다 — 권한을 확인하는 중에는 아직
 * 모른다고 말한다(권한 없음으로 단정하지 않는다). 응답에 메뉴 배열이 없으면 빈 구조로 위장하지 않고 실패로 둔다.
 */
export function menuStructureSource(state: MenuStructureQueryState): MenuStructureSource {
  if (!state.canReadMenus) return state.authorizationPending ? { status: 'checking' } : { status: 'forbidden' };
  if (state.status === 'pending' && state.retryingAfterFailure) return { status: 'failed' };
  if (state.status === 'pending' || state.awaitingFreshResult) return { status: 'checking' };
  if (state.status === 'error') return menuStructureFailure(state.error);
  const menus = state.data?.menus;
  return Array.isArray(menus) ? { status: 'loaded', menus } : { status: 'failed' };
}
