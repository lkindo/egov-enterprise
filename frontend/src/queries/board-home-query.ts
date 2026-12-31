import { queryOptions } from '@tanstack/react-query';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import type { DashboardTask } from '@/types/foundation/dashboard';
import type { components } from '@/types/generated-api';
import { getDashboardDataOperation } from '@/types/generated-operations';
import { homeKeys } from '@/queries/home-keys';

/**
 * 업무 홈의 게시판 조회(게시판 기능 소유). 'use client' 가 없어 서버·브라우저가 같은 쿼리 키를 쓴다.
 * - 권한 판정 403 만 null(비노출)이며, 그 밖의 실패는 던진다(0건 위장 금지).
 * - 전체 글 수 null 은 조회 실패이며, 미운영(사용 안 함·없음)은 *ListUnavailable 로 구분한다(ADR-0043 SET-07).
 * - 결재 대기 수는 결재 기능 API(approval-home-query.ts)가 따로 센다.
 */
type DashboardItem = components['schemas']['BoardDto'] & {
  id?: unknown;
  title?: unknown;
  isNew?: unknown;
};

export interface BoardHomeData {
  initialNotiList: DashboardTask[];
  initialTaskList: DashboardTask[];
  notiListTotal: number | null;
  taskListTotal: number | null;
  /**
   * [ADR-0043 SET-07] 지정 게시판 미운영 여부(서버 판정). true 면 빈 목록·null 은 실패가 아니다.
   */
  notiListUnavailable: boolean;
  taskListUnavailable: boolean;
}

/** 날짜는 서버 BoardDto 의 `crtDt`(작성 일시)에서 날짜 부분만 취한다. */
function postDate(crtDt: string | undefined | null): string {
  return typeof crtDt === 'string' && crtDt.length >= 10 ? crtDt.slice(0, 10) : '';
}

function toDashboardTask(item: DashboardItem): DashboardTask {
  return {
    id: String(item.id || item.pstSn || ''),
    title: String(item.title || item.pstTtl || ''),
    date: postDate(item.crtDt),
    isNew: Boolean(item.isNew || false),
    ...(typeof item.bbsId === 'string' && item.bbsId.length > 0 && item.bbsId.length <= 20
      && typeof item.pstSn === 'number' && Number.isSafeInteger(item.pstSn) && item.pstSn > 0
      ? { bbsId: item.bbsId, pstSn: item.pstSn } : {}),
    // [ADR-0040 결정 3] 서버 판정 게시 상태를 그대로 옮긴다 — 예약 글은 작성자에게만 오고 홈이 그 사실을 표지로 말한다.
    ...(item.postingStatus ? { postingStatus: item.postingStatus } : {}),
    ...(item.postingStatus === 'SCHEDULED' && item.pstBgngYmd ? { postingStartYmd: item.pstBgngYmd } : {}),
  };
}

/** Only an authoritative 403 becomes null. Other failures throw; none become an all-zero home. */
export async function loadBoardHome(): Promise<BoardHomeData | null> {
  const dashboardResponse = await executeGeneratedOperation(getDashboardDataOperation, {}).catch((error: unknown) => {
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
    if (status === 403) return null;
    throw error;
  });
  if (dashboardResponse === null) return null;

  return {
    initialNotiList: dashboardResponse.notiList.slice(0, 6).map(toDashboardTask),
    initialTaskList: dashboardResponse.taskList.slice(0, 6).map(toDashboardTask),
    // 게시판 전체 글 수. null 은 조회 실패 또는 운영하지 않는 게시판이며 0 으로 바꾸지 않는다.
    notiListTotal: dashboardResponse.notiListTotal ?? null,
    taskListTotal: dashboardResponse.taskListTotal ?? null,
    // 운영하지 않는 게시판은 서버가 따로 알린다 — 화면은 이것을 '조회 실패' 와 다르게 말한다(SET-07).
    notiListUnavailable: dashboardResponse.notiListUnavailable === true,
    taskListUnavailable: dashboardResponse.taskListUnavailable === true,
  };
}

export const boardHomeQuery = queryOptions({
  queryKey: [...homeKeys.all, 'board'] as const,
  queryFn: loadBoardHome,
});
