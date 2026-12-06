import { statsAdminService } from '@/services/foundation/system/StatsAdminService';
import type { StatsDateRange } from '@/extensions/slots';

/**
 * 통계 셸의 게시물 탭이 쓰는 조회 키와 로더(허브 분해 H4). 게시판이 소유한다 — 게시판 기여(stats-panels)가 이름으로만
 * 가리키고, 셸은 이 값으로 조회를 만든다(셸이 집계 기간을 덧붙인다).
 *
 * 게시물 탭은 게시글을 실제로 센다(boardRepository.countPostsByDate — 쓰는 쪽이 있다).
 */
export const BOARD_POST_STATS_KEY = ['admin-stats-bbs'] as const;

export function loadBoardPostStats(range?: StatsDateRange) {
  return statsAdminService.getBbsStats(range);
}
