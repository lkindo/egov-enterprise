import { KNOWLEDGE_TAB_BOARD_IDS } from '@/config/board-ids';
import type { KnowledgeShellTab } from './knowledge-tabs';

export { knowledgeTabBoard } from '@/config/board-ids';

/**
 * 지식 허브 탭이 그리는 게시판(ADR-0040 결정 8). 허브 셸과 게시판 운영 화면(메뉴 연결 판정)이 같은 대응을 쓴다.
 *
 * 선택 기능에 의존하지 않는 공통 메뉴도 대응표를 읽으므로 이곳에서는 셸과 기여 탭으로 나누기만 한다.
 */
const { COMMUNITY, ...shellBoards } = KNOWLEDGE_TAB_BOARD_IDS;
export const KNOWLEDGE_SHELL_TAB_BOARDS: Readonly<Record<KnowledgeShellTab, string>> = shellBoards;

/**
 * 기여 탭이 그리는 게시판. 커뮤니티 탭의 게시판은 커뮤니티 기능 파일을 import 하지 않고 core 상수로 대응한다(knowledgeService
 * 선례) — 커뮤니티를 뺀 구성에서도 이 모듈이 남는다. 그 구성에서는 허브에 탭이 없으므로 판정이 연결을 찾지 못할 뿐이다.
 */
export const KNOWLEDGE_CONTRIBUTED_TAB_BOARDS: Readonly<Record<string, string>> = { COMMUNITY };

/** 이 게시판을 그리는 허브 탭(셸 탭 다음 기여 탭 순서). 없으면 빈 배열이다 — 사용 안 함으로 바꿀 때 사용처를 알리는 데 쓴다. */
export function knowledgeTabsForBoard(bbsId: string | null | undefined): string[] {
  if (!bbsId) return [];
  return [...Object.entries(KNOWLEDGE_SHELL_TAB_BOARDS), ...Object.entries(KNOWLEDGE_CONTRIBUTED_TAB_BOARDS)]
    .filter(([, board]) => board === bbsId)
    .map(([tab]) => tab);
}
