'use client';

import React, { useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { failureMessage } from '@/lib/safe-error-log';
import Link from 'next/link';
import { useSearchParams, usePathname, useRouter } from 'next/navigation';
import { useBoardList, type BoardListParams } from '@/hooks/api/use-board-list';
import { boardPostKeys } from '@/queries/board-post-keys';
import { syncBoardPostLike } from '@/queries/board-post-like-sync';
import { getAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { MessageSquare, Plus, Settings2, X, AlertTriangle } from "lucide-react";
import { useAuth } from '@/contexts/AuthContext';
import { useServerInitialData } from '@/hooks/api/use-server-initial-data';
import type { InitialDataPrincipal } from '@/lib/auth/initial-data-principal';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { canEditConfiguredBoard } from '@/lib/auth/board-edit-permissions';
import { DynamicBreadcrumb } from '@/app/components/layout/DynamicBreadcrumb';
import { useBoardMenu } from '../use-board-menu';
import { BoardPost, type BoardPostingStatus } from '@/types/business/board';
import { QNA_STATUS_LABELS, type QnaStatusCode } from '@/lib/board/qna-status';
import { FilterToggle } from '@/app/components/patterns/filter-toggle';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { cn } from '@/lib/utils';
import { useToast } from '@/app/components/ui/toast';
import { NOTICE_BOARD_ID } from '@/config/board-ids';

// Import refactored components
import { BoardListFilters } from './components/BoardListFilters';
import { BoardListToolbar } from './components/BoardListToolbar';
import { BoardPagination } from './components/BoardPagination';
import { 
  HubTemplate, 
  GalleryTemplate, 
  QnaTemplate, 
  CalendarTemplate, 
  FaqTemplate, 
  WikiTemplate, 
  DefaultTemplate,
  BoardSkeleton
} from './components/BoardTemplates';

// 감사 P1-5: `BoardStats` 는 7일 트래픽·작성자 분포를 하드코딩 배열로 그리면서 '실시간' 배지까지 달고 있었다
// (백엔드에 대응 API 없음). 근거 없는 지표라 컴포넌트와 호출부를 함께 제거했다.

// [2026-09-20] framer-motion 을 걷었다 — 페이지 래퍼·헤더·목록 컨테이너의 진입 애니메이션이 첫 게시글
// 도달을 0.2초 늦추고, 템플릿이 바뀔 때마다 목록을 좌우로 밀었다(카탈로그 §3 금지 항목).

/**
 * 서버가 읽는 형식(yyyy-MM-dd)으로 **로컬 날짜**를 만든다.
 *
 * [2026-08-28] 종전에는 `Date.toISOString()` 을 그대로 실어 보냈다. 두 가지가 함께 틀렸다:
 *
 *  1. 서버는 `LocalDate.parse(startDate)` 로 읽는데 ISO 는 시각까지 붙어 있어 파싱이 실패했고,
 *     실패는 log.warn 한 줄로 삼켜져 **기간 조건이 조용히 사라졌다**. 사용자는 기간을 골라도
 *     목록이 그대로인 것을 본다.
 *  2. `toISOString()` 은 UTC 로 변환한다. KST(+9)에서 8월 28일 자정은 UTC 8월 27일 15시라,
 *     설령 서버가 ISO 를 받아들였더라도 **하루 밀린 날짜**로 조회됐을 것이다.
 *
 * 그래서 UTC 변환 없이 로컬 연·월·일을 그대로 조립한다.
 */
export const toQueryDate = (date: Date) => {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
};

/**
 * `toQueryDate` 의 역함수. URL 에서 읽은 날짜를 **검증해서** 받는다.
 *
 * ⚠ [2026-09-05] 종전에는 `new Date(searchParams.get('startDate')!)` 로 검증 없이 받았다.
 *   그런데 **`new Date('bogus')` 는 Invalid Date 를 돌려주고 그 값은 truthy 다.** 그래서
 *   `startDate ? format(startDate, 'yyyy.MM.dd') : …` 의 참 가지로 들어가 date-fns 가
 *   `RangeError: Invalid time value` 를 던졌다(설치본 4.4.0 실측).
 *
 *   이 저장소는 전 페이지가 force-dynamic SSR 이라 그 예외는 브라우저가 아니라
 *   **서버 렌더 단계에서 터진다.** 즉 `?startDate=bogus` 링크 하나로 화면이 통째로 죽었다.
 *
 * 형식이 어긋나면 **없는 것으로 취급한다.** 이 화면의 다른 URL 파라미터와 같은 규약이다
 * (`page` 는 하한 클램프, `orderBy` 는 기본값 폴백). 잘못된 값 때문에 화면이 죽는 것보다
 * 필터가 안 걸린 목록을 보여 주는 편이 낫고, 사용자는 기간을 다시 고르면 된다.
 *
 * 왕복 검증을 쓰는 이유 — `new Date('2026-02-30')` 은 3월 2일로 **조용히 굴러간다.**
 * 문자열을 다시 만들어 대조해야 그 굴림을 잡는다.
 */
export const fromQueryDate = (raw: string | null | undefined): Date | undefined => {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  // 위 정규식으로 세 조각이 늘 있다. 없는 조각은 NaN 으로 두어 아래 유효성 검사가 거른다(예전 undefined 산술과 같은 결과).
  const [year = NaN, month = NaN, day = NaN] = raw.split('-').map(Number);
  // 로컬 자정으로 만든다 — toQueryDate 가 로컬 연·월·일을 쓰므로 대칭을 맞춘다.
  const parsed = new Date(year, month - 1, day);
  return Number.isFinite(parsed.getTime()) && toQueryDate(parsed) === raw ? parsed : undefined;
};

import type { InitialBoardData } from './BoardListServer';
import { koreanToday } from '@/lib/date/today-ymd';

export interface BoardListClientProps {
  initialData: InitialBoardData;
  /** 서버가 첫 목록을 계산한 계정·권한. 지금 사용자와 다르면 첫 목록을 쓰지 않는다(useServerInitialData). */
  initialPrincipal?: InitialDataPrincipal | null;
  params: { bbsId?: string; [key: string]: unknown };
}

export const BoardListClient = ({ initialData, initialPrincipal, params: initialParams }: BoardListClientProps) => {
 const searchParams = useSearchParams();
 const pathname = usePathname();
 const { user } = useAuth();
 const queryClient = useQueryClient();
 // [2026-08-28] 판정 SSOT 사용. 리터럴 비교는 SYSTEM 관리자에게 '게시판 관리' 진입점을
 //   지워 버린다(게시판 마스터 생성 마법사 진입이 e2e 로 잡혔던 것과 같은 결함).
 // [2026-09-26 DIP B4 P1] 라우트 게이트와 같은 판정(canOpenPage)을 쓴다.
 const canReadBoardMasters = canOpenPage(user, '/admin/community/boards/master');
 const canReadAllBoards = canPermission(user, 'BOARD_READ_ALL');
 const bbsId = searchParams.get('bbsId') || (typeof initialParams.bbsId === 'string' ? initialParams.bbsId : undefined) || NOTICE_BOARD_ID;
 const menu = useBoardMenu(bbsId);
 const router = useRouter();
 const searchInputRef = useRef<HTMLInputElement>(null);
 const chipRegionRef = useRef<HTMLDivElement>(null);

 /**
  * 이 목록 라우트가 URL 에서 읽는 파라미터 **전수**(2026-09-04 실측).
  * 클라이언트와 서버 컴포넌트(`page.tsx`)가 읽는 집합이 정확히 일치한다.
  * `buildListParams` 가 이 목록만 다시 조립하므로, 여기 없는 파라미터는 조회·이동 시 버려진다.
  */
 /** 캘린더가 한 달에 한 번에 받는 일정 수 상한(DIP V6). 넘으면 화면이 일부만 보인다고 말한다. */
 const CALENDAR_MONTH_LIMIT = 100;
 /** 목록 한 쪽의 글 수. 서버 첫 목록(BoardListServer)도 같은 크기로 받는다. */
 const LIST_PAGE_SIZE = 10;

 const LIST_PARAM_KEYS = ['bbsId', 'searchWrd', 'searchCnd', 'orderBy', 'startDate', 'endDate', 'page'] as const;
 const { toast } = useToast();
 const likeFlight = useSingleFlight<number>();

 // 조회와 입력 복원 모두 검증을 통과한 URL 조건만 쓴다.
 const querySearchWrd = searchParams.get('searchWrd') || "";
 const querySearchCnd = searchParams.get('searchCnd') || "0";
 const rawOrderBy = searchParams.get('orderBy');
 const queryOrderBy = rawOrderBy === 'views' || rawOrderBy === 'comments' ? rawOrderBy : 'date';
 const queryPage = Number(searchParams.get('page')) || 1;
 const queryStartDateValue = fromQueryDate(searchParams.get('startDate'));
 const queryEndDateValue = fromQueryDate(searchParams.get('endDate'));
 const queryStartDate = queryStartDateValue ? toQueryDate(queryStartDateValue) : null;
 const queryEndDate = queryEndDateValue ? toQueryDate(queryEndDateValue) : null;
 const queryHasPeriod = Boolean(queryStartDate || queryEndDate);

 // 정렬이나 쪽만 바뀌면 아직 조회하지 않은 입력을 유지한다.
 const [searchWrd, setSearchWrd] = useState(querySearchWrd);
 const [searchCnd, setSearchCnd] = useState(querySearchCnd);
 const [startDate, setStartDate] = useState(queryStartDateValue);
 const [endDate, setEndDate] = useState(queryEndDateValue);
 // ADR-0009 URL 핀 보존을 위해 추가 즉시 필터(고정·Q&A·게시 상태)는 비-URL 상태로 유지하고 게시판 전환 시 초기화한다.
 const [pinnedOnly, setPinnedOnly] = useState(false);
 const [qnaStatus, setQnaStatus] = useState<'ALL' | QnaStatusCode>('ALL');
 const [postingStatus, setPostingStatus] = useState<'ALL' | BoardPostingStatus>('ALL');
 const [prevBbsId, setPrevBbsId] = useState(bbsId);
 if (bbsId !== prevBbsId) {
   setPrevBbsId(bbsId);
   setPinnedOnly(false);
   setQnaStatus('ALL');
   setPostingStatus('ALL');
 }
 const filterKey = JSON.stringify([bbsId, querySearchWrd, querySearchCnd, queryStartDate, queryEndDate]);
 const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
 if (filterKey !== prevFilterKey) {
   setPrevFilterKey(filterKey);
   setSearchWrd(querySearchWrd);
   setSearchCnd(querySearchCnd);
   setStartDate(queryStartDateValue);
   setEndDate(queryEndDateValue);
 }
 const draftStartDate = startDate ? toQueryDate(startDate) : null;
 const draftEndDate = endDate ? toQueryDate(endDate) : null;
 const hasPendingDraft =
   searchWrd !== querySearchWrd
   || searchCnd !== querySearchCnd
   || draftStartDate !== queryStartDate
   || draftEndDate !== queryEndDate;

 /*
   [2026-09-04] 목록 URL 조립을 이 헬퍼 하나로 모았다(ADR-0009).

   종전에는 네 곳(조회·페이지 이동·이전달·다음달)이 각자
   `new URLSearchParams(searchParams.toString())` 로 **들어온 쿼리를 이름을 묻지 않고 전부 복사**한
   뒤 자기 키만 덮어썼다. 그 관용구는 모르는 파라미터까지 이동마다 재발행하는 캐리어다.

   왜 지금 바꿨나 — Q1과 ADR-0009는 업무 검색어를 화면별 allowlist 아래 URL에 허용했다.
   이 화면의 `searchCnd=2`(작성자) + `searchWrd` 조합은 **URL 에 사람 이름을 싣는다**.
   copy-all 은 그 값의 증폭기였다.

   ⚠ `bbsId` 는 화면이 만든 값이 아니라 **DB 메뉴(`modern_route`)가 `?bbsId=` 로 지목하는
     라우팅 키**다. allowlist 에서 빠지면 목록이 기본 게시판으로 튀고 사이드바 활성 판정도
     흔들리는데(`lib/navigation/active-menu.ts`) **조회는 성공하므로 조용히 틀린다.**
     copy-all 은 이 값을 우연히 보존했을 뿐이라, 그 우연을 명시로 바꾼다.

   ⚠ 새 파라미터를 도입하면 `LIST_PARAM_KEYS` 에 함께 추가해야 한다 —
     그러지 않으면 조회·페이지 이동 시 조용히 사라진다. 이 목록이 이 라우트가 읽는 키 전수이며
     클라이언트와 서버 컴포넌트(`page.tsx`)가 읽는 집합이 정확히 일치함을 확인했다(2026-09-04).
 */
 const buildListParams = (
   overrides: Partial<Record<(typeof LIST_PARAM_KEYS)[number], string | undefined>>,
 ) => {
   const params = new URLSearchParams();
   for (const key of LIST_PARAM_KEYS) {
     const value = key in overrides ? overrides[key] : (searchParams.get(key) ?? undefined);
     if (value) params.set(key, value);
   }
   return params;
 };

 /*
  [2026-09-04] `router.push` → `router.replace`(조회·두 초기화·페이지·월 이동 전부).
   이것들은 새 화면이 아니라 같은 목록의 조건 변경이다. push 를 쓰면 조작할 때마다 히스토리
   항목이 쌓이고, 허용된 검색어의 사본마다 **사람 이름이 남는다**. 이 저장소의 다른 목록 화면은
   이미 replace 를 쓰며 사유를 적어 두었다(`admin/system/logs/use-log-url-state.ts:10`
   "히스토리를 오염시키지 않고"). 이 화면만 예외였다.
   대가: 뒤로가기가 이전 조건으로 돌아가지 않고 목록을 벗어난다 — 로그 화면과 같은 동작이다.
 */
 const handleSearch = (
   e?: React.FormEvent,
   overrides?: Partial<Record<(typeof LIST_PARAM_KEYS)[number], string | undefined>>,
 ) => {
   if (e) e.preventDefault();
   const params = buildListParams({
     bbsId,
     searchWrd,
     searchCnd: searchCnd !== '0' ? searchCnd : undefined,
     orderBy: queryOrderBy !== 'date' ? queryOrderBy : undefined,
     startDate: startDate ? toQueryDate(startDate) : undefined,
     endDate: endDate ? toQueryDate(endDate) : undefined,
     page: '1', // 검색 시 1페이지로 이동
     ...overrides,
   });
   router.replace(`${pathname}?${params.toString()}`);
 };

 const handleReset = () => {
   setSearchWrd("");
   setSearchCnd("0");
   setStartDate(undefined);
   setEndDate(undefined);
   setPinnedOnly(false);
   setQnaStatus('ALL');
   setPostingStatus('ALL');
   router.replace(`${pathname}?bbsId=${encodeURIComponent(bbsId)}`);
 };

 const handlePageChange = (page: number, orderBy = queryOrderBy) => {
   const params = buildListParams({ bbsId, page: page.toString(), orderBy: orderBy !== 'date' ? orderBy : undefined });
   router.replace(`${pathname}?${params.toString()}`);
 };


 // 마스터 정보 및 템플릿 확인

 const masterInfo = initialData.masterInfo || null;
 /*
  [2026-10-26 ADR-0043 NAV-03] 글쓰기는 사용 중인 게시판에서만 연다 — 서버가 사용 안 함 게시판의 새 글을 업로드 전에 거부한다(ADR-0040
  결정 1). 지식 허브의 글쓰기와 같은 판정이다. 메타를 모르면 canEditConfiguredBoard 가 이미 닫는다.
 */
 const canCreateArticle = canPermission(user, 'BOARD_CREATE') && canEditConfiguredBoard(user, masterInfo) && masterInfo?.inUse !== false;
 /*
  [2026-10-23 ADR-0040 결정 6] 목록의 추천 단추는 추천 권한(BOARD_LIKE)이 있고 게시판이 사용 중이며 추천을 받을 때만
  연다 — 그 밖에는 쌓인 수만 보인다. 서버가 사용 안 함 게시판과 추천을 받지 않는 게시판의 새 추천을 거부한다. 메타를 모르면 열린
  쪽으로 두고 판정은 서버가 한다. 추천 취소는 상세 화면에서 한다(목록은 토글하지 않는다).
 */
 const likesOpen = canPermission(user, 'BOARD_LIKE') && masterInfo?.inUse !== false && masterInfo?.rcmdtnUseYn !== 'N';
 const tmpltId = masterInfo?.tmpltId || 'TMPLT_LIST';

 // 필터가 적용된 상태인지 확인 (SSR 캐시 무효화 판단용)
 const isCalendar = tmpltId === 'TMPLT_CALENDAR';
 const effectiveQnaStatus = tmpltId === 'TMPLT_QNA' && qnaStatus !== 'ALL' ? qnaStatus : undefined;
 const effectivePostingStatus = canReadAllBoards && !isCalendar && postingStatus !== 'ALL' ? postingStatus : undefined;
 const effectivePinned = !isCalendar && pinnedOnly ? true : undefined;
 const hasExtraFilter = Boolean(effectivePinned || effectiveQnaStatus || effectivePostingStatus);
 const hasFilter = !!querySearchWrd || querySearchCnd !== '0' || queryOrderBy !== 'date' || queryHasPeriod || hasExtraFilter;
 // 필터를 한 번이라도 쓴 뒤에는 오래된 SSR 첫 목록이 새 응답 없이 60초간 재사용되지 않게 한다.
 const [hadFilter, setHadFilter] = useState(hasFilter);
 if (hasFilter && !hadFilter) setHadFilter(true);
 const calendarMonth = queryStartDateValue ?? koreanToday();
 const listParams: BoardListParams = isCalendar
  ? {
    bbsId,
    page: 1,
    size: CALENDAR_MONTH_LIMIT,
    searchWrd: querySearchWrd,
    searchCnd: querySearchCnd,
    orderBy: queryOrderBy,
    startDate: toQueryDate(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1)),
    endDate: toQueryDate(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0)),
    dateBasis: 'EVENT',
  }
  : {
    bbsId,
    page: queryPage,
    size: LIST_PAGE_SIZE,
    searchWrd: querySearchWrd,
    searchCnd: querySearchCnd,
    orderBy: queryOrderBy,
    startDate: queryStartDate || undefined,
    endDate: queryEndDate || undefined,
    ...(effectiveQnaStatus ? { qnaStatus: effectiveQnaStatus } : {}),
    ...(effectivePostingStatus ? { postingStatus: effectivePostingStatus } : {}),
    ...(effectivePinned ? { pinned: true } : {}),
  };
 const queryKey = boardPostKeys.list(bbsId, listParams);
 // 서버 첫 목록은 그것을 계산한 계정·권한의 것이다(서버가 사용자별 추천 여부와 볼 수 있는 글을 계산한다). 지금 사용자와 다르거나 화면이
 //   떠 있는 동안 계정·권한이 바뀌면 첫 목록과 그 실패 사유를 쓰지 않고 지금 인증으로 다시 읽는다(useServerInitialData).
 const serverInitial = useServerInitialData(initialPrincipal, user);

 // SSR 첫 목록은 달 단위 조회가 아니므로 캘린더에는 쓰지 않는다.
 // useQuery는 URL 파라미터가 변경될 때만 실행됨 (조회 버튼 클릭 시 router.replace 로 트리거)
 // 감사 P1-1: isError/error/refetch 를 구조분해해 조회 실패를 "게시글 0건"으로 위장하지 않는다.
 const boardList = useBoardList(
  listParams,
  hasFilter || hadFilter || isCalendar ? undefined : serverInitial.initialData(initialData),
 );

 const { data, isError, error, refetch } = boardList;

 // 낙관적 업데이트를 적용한 좋아요 뮤테이션
 const likeMutation = useMutation({
  // [2026-10-01] 상세와 같은 클라이언트 경로로 추천한다. 종전 서버 액션은 실패를 { success: false } 로 삼켜
  //   onError 가 돌지 않았다 — 숫자가 올랐다가 다시 읽을 때 조용히 되돌아갔고 사유(이미 추천함 등)는 보이지 않았다.
  mutationFn: (pstSn: number) => boardUserService.likePost(bbsId, pstSn),
  onMutate: async (pstSn: number) => {
  // 누른 순간의 인증 세대·게시판·목록 키를 잡아 둔다. 진행 중인 뮤테이션의 콜백은 다시 그린 화면의 옵션으로 바뀌어(응답 전에
  //   `?bbsId=` 로 옮긴 게시판, 계정이 바뀐 뒤의 화면) 그 화면의 값을 보므로, 되돌리기와 동기화는 이 값으로 한다.
  const origin = { epoch: getAuthorizationRequestEpoch(), bbsId, queryKey };
  
  // 진행 중인 쿼리 취소
  await queryClient.cancelQueries({ queryKey: origin.queryKey });
  
  // 이전 상태 저장 (롤백용)
  const previousData = queryClient.getQueryData(origin.queryKey);
  
  // 캐시 데이터 즉시 업데이트
    queryClient.setQueryData(origin.queryKey, (old: InitialBoardData | undefined) => {
      if (!old || !old.list) return old;
      return {
        ...old,
        list: old.list.map((item: BoardPost) => 
          item.pstSn === pstSn ? { ...item, likeCnt: (item.likeCnt || 0) + 1, recommended: true } : item
        )
      };
    });
  
  return { ...origin, previousData };
  },
  onError: (err, pstSn, context) => {
  // 누른 뒤 인증 세대가 바뀌었으면(로그아웃·계정 전환·권한 변경·재발급 거절) 되돌리지도 알리지도 않는다 — 사본은 이전 인증
  //   상태의 목록이라, 써 넣으면 다시 읽기가 끝날 때까지 다음 계정에게 보인다(계정·권한이 바뀌면 AuthContext 가 캐시도 비운다).
  //   이 실패는 대개 API 클라이언트가 이전 세대의 응답을 거부한 취소다.
  if (context && getAuthorizationRequestEpoch() !== context.epoch) return;
  // 실패 시 롤백 — 낙관 갱신을 쓴 목록(누른 게시판)에 되돌린다.
  if (context) queryClient.setQueryData(context.queryKey, context.previousData);
  toast(extractErrorMessage(err, '추천 처리 중 오류가 발생했습니다.'), 'error');
  },
  onSettled: (_data, _error, _pstSn, context) => {
  // 최종적으로 서버 데이터와 동기화 — 누른 게시판의 목록을 다시 읽는다.
  queryClient.invalidateQueries({ queryKey: boardPostKeys.lists(context?.bbsId ?? bbsId) });
  }
 });

 const handleLike = async (e: React.MouseEvent, pstSn: number) => {
  e.preventDefault();
  e.stopPropagation();
  // 추천이 닫혀 있으면 단추가 없다 — 남은 경로로 요청을 보내지 않는다(서버도 거부한다).
  if (!likesOpen) return;
  await likeFlight.runFor(pstSn, async () => {
    try {
     await likeMutation.mutateAsync(pstSn);
     // 이 글의 상세 캐시도 낡은 것으로 표시한다 — 상세를 열었던 글이면 다시 열 때 캐시가 신선한 동안 추천 전 상태가 보인다. 게시판은
     //   누를 때의 값이다: 뮤테이션 콜백은 진행 중에도 다시 그린 화면의 옵션으로 바뀌어, 응답 전에 `?bbsId=` 로 옮기면 옮긴 게시판을 본다.
     syncBoardPostLike(queryClient, bbsId, pstSn);
    } catch {
     // mutation onError가 롤백과 사용자 안내를 소유한다.
    }
  });
 };

 const list: BoardPost[] = data?.list || [];
 const totalCount = data?.total || 0;

 // URL 파라미터로 캘린더 상태 관리
 // 검증을 통과한 값만 쓴다 — 종전에는 여기서도 원문을 new Date 에 넣어, 잘못된 값이면
 // getFullYear()/getMonth() 가 NaN 이 되어 이전달·다음달 이동이 `NaN-NaN-NaN` 을 URL 에 실었다.
 const currentViewDate = calendarMonth;
 const handlePrevMonth = () => {
   const d = new Date(currentViewDate.getFullYear(), currentViewDate.getMonth() - 1, 1);
   const params = buildListParams({ startDate: toQueryDate(d) });
   router.replace(`${pathname}?${params.toString()}`);
 };
 const handleNextMonth = () => {
   const d = new Date(currentViewDate.getFullYear(), currentViewDate.getMonth() + 1, 1);
   const params = buildListParams({ startDate: toQueryDate(d) });
   router.replace(`${pathname}?${params.toString()}`);
 };

 // SSR 경로(BoardListServer)가 실패했을 때 전달하는 사유. 필터가 걸리지 않은 첫 렌더는 SSR 결과를
 // initialData 로 그대로 쓰므로, 이 값이 없으면 실패가 "0건"으로 위장된다(감사 P1-1).
 const ssrFetchError: string | null = hasFilter || !serverInitial.current ? null : (initialData?.fetchError ?? null);
 const listError: string | null = isError
   ? failureMessage(error, '게시글 목록을 불러오지 못했습니다.')
   : ssrFetchError;

 const recovering = useQueryPageClamp({
   query: boardList, page: queryPage, size: LIST_PAGE_SIZE, enabled: !isCalendar && !listError,
   keyForPage: (page) => boardPostKeys.list(bbsId, { ...listParams, page }),
   onPageChange: handlePageChange,
 });
 const loading = boardList.isPending || recovering;

 const clearSearchCondition = () => {
   setSearchWrd('');
   setSearchCnd('0');
   handleSearch(undefined, {
     searchWrd: undefined,
     searchCnd: undefined,
     startDate: queryStartDate ?? undefined,
     endDate: queryEndDate ?? undefined,
   });
 };
 const clearPeriodCondition = () => {
   setStartDate(undefined);
   setEndDate(undefined);
   handleSearch(undefined, {
     searchWrd: querySearchWrd || undefined,
     searchCnd: querySearchCnd !== '0' ? querySearchCnd : undefined,
     startDate: undefined,
     endDate: undefined,
   });
 };
 const clearExtraFilters = () => {
   setPinnedOnly(false);
   setQnaStatus('ALL');
   setPostingStatus('ALL');
   if (queryPage !== 1) handlePageChange(1);
 };
 const applyInstantFilter = (update: () => void) => {
   update();
   if (queryPage !== 1) handlePageChange(1);
 };
 const activeFilterChips: Array<{ id: string; label: string; ariaLabel: string; onClear: () => void }> = [
   ...(querySearchWrd ? [{
     id: 'keyword',
     label: `${querySearchCnd === '1' ? '내용' : querySearchCnd === '2' ? '작성자' : '제목'}: ${querySearchWrd}`,
     ariaLabel: '검색어 조건 해제',
     onClear: clearSearchCondition,
   }] : []),
   ...(queryHasPeriod && !isCalendar ? [{
     id: 'period',
     label: `기간: ${queryStartDate ?? '처음'} ~ ${queryEndDate ?? '오늘'}`,
     ariaLabel: '기간 조건 해제',
     onClear: clearPeriodCondition,
   }] : []),
   ...(effectivePinned ? [{
     id: 'pinned',
     label: '상단 고정만',
     ariaLabel: '상단 고정만 조건 해제',
     onClear: () => applyInstantFilter(() => setPinnedOnly(false)),
   }] : []),
   ...(effectiveQnaStatus ? [{
     id: 'qnaStatus',
     label: `질문 상태: ${QNA_STATUS_LABELS[effectiveQnaStatus]}`,
     ariaLabel: '질문 상태 조건 해제',
     onClear: () => applyInstantFilter(() => setQnaStatus('ALL')),
   }] : []),
   ...(effectivePostingStatus ? [{
     id: 'postingStatus',
     label: `게시 상태: ${effectivePostingStatus === 'SCHEDULED' ? '예약' : effectivePostingStatus === 'ENDED' ? '게시 종료' : '게시 중'}`,
     ariaLabel: '게시 상태 조건 해제',
     onClear: () => applyInstantFilter(() => setPostingStatus('ALL')),
   }] : []),
 ];
 const showAnyEmptyFilter = Boolean(querySearchWrd || queryHasPeriod || hasExtraFilter);
 const activeCategoryCount = (querySearchWrd ? 1 : 0) + (queryHasPeriod && !isCalendar ? 1 : 0) + (hasExtraFilter ? 1 : 0);

 const renderTemplate = () => {
   if (loading) {
     return (
       <div>
         <BoardSkeleton tmpltId={tmpltId} />
       </div>
     );
   }

   if (listError) {
     return (
       <div
         role="alert"
         className="overflow-hidden rounded-md border border-destructive/40 bg-card"
       >
         <div className="flex flex-col items-center justify-center gap-3 px-[var(--filter-pad)] py-10 text-center">
           <AlertTriangle size={24} className="text-destructive-emphasis" aria-hidden="true" />
           <div className="space-y-1">
             <p className="text-[length:var(--font-size-body)] font-semibold text-foreground">게시글을 불러오지 못했습니다.</p>
             <p className="max-w-md text-xs text-muted-foreground">{listError}</p>
           </div>
           <Button
             type="button"
             size="sm"
             onClick={() => { void refetch(); router.refresh(); }}
           >
             다시 시도
           </Button>
         </div>
       </div>
     );
   }

   // [2026-10-26 ADR-0043 UX-13] 캘린더는 빈 달에도 달력을 그린다 — 달 이동이 그 안에 있어, 빈 상태로 바꾸면 다른 달로 갈 길이 없다
   //   (기간 선택도 캘린더에서는 두지 않는다). 빈 달이라는 사실은 달력 위에서 말한다.
   if (list.length === 0 && !isCalendar) {
     return (
       <div className="overflow-hidden rounded-md border border-border bg-card">
         <div className="flex flex-col items-center justify-center gap-3 px-[var(--filter-pad)] py-10 text-muted-foreground">
           <MessageSquare size={24} aria-hidden="true" />
           {/* [2026-09-27 DIP B5 F9] 검색어·기간·추가 조건 어느 쪽이든 조건이 걸린 0건은 '조건에 맞는 글 없음' 이다(G15). 초기화는 하나다. */}
           {showAnyEmptyFilter ? (
             <div className="space-y-1 text-center">
               <p className="text-[length:var(--font-size-body)] font-semibold text-foreground">
                 {querySearchWrd
                   ? <>&ldquo;<span className="text-primary">{querySearchWrd}</span>&rdquo;에 대한 검색 결과가 없습니다.</>
                   : queryHasPeriod
                     ? '선택한 기간에 해당하는 게시글이 없습니다.'
                     : '선택한 조건에 해당하는 게시글이 없습니다.'}
               </p>
               <p className="text-xs text-muted-foreground">
                 {querySearchWrd ? '다른 검색어를 시도하거나, 필터 조건을 변경해 보세요.' : '필터 조건을 완화하거나 초기화해 보세요.'}
               </p>
               <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                 {activeCategoryCount >= 2 && querySearchWrd ? (
                   <button
                     type="button"
                     onClick={() => {
                       clearSearchCondition();
                       searchInputRef.current?.focus();
                     }}
                     className="inline-flex h-[var(--control-h-sm)] items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[length:var(--font-size-body)] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                   >
                     검색어 없이 찾기
                   </button>
                 ) : null}
                 {activeCategoryCount >= 2 && queryHasPeriod && !isCalendar ? (
                   <button
                     type="button"
                     onClick={clearPeriodCondition}
                     className="inline-flex h-[var(--control-h-sm)] items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[length:var(--font-size-body)] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                   >
                     기간 해제
                   </button>
                 ) : null}
                 {activeCategoryCount >= 2 && hasExtraFilter ? (
                   <button
                     type="button"
                     onClick={clearExtraFilters}
                     className="inline-flex h-[var(--control-h-sm)] items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[length:var(--font-size-body)] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                   >
                     추가 필터 해제
                   </button>
                 ) : null}
                 <button
                   type="button"
                   onClick={handleReset}
                   className="inline-flex h-[var(--control-h-sm)] items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[length:var(--font-size-body)] font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                   aria-label="필터 초기화"
                 >
                   <X size={14} aria-hidden="true" /> 필터 초기화
                 </button>
               </div>
             </div>
           ) : (
             <p className="text-[length:var(--font-size-body)] font-semibold text-foreground">게시글이 아직 없습니다.</p>
           )}
         </div>
       </div>
     );
   }

   return (
     <div>
       {tmpltId === 'TMPLT_HUB' ? (
         <HubTemplate list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen} page={queryPage} totalCount={totalCount} />
       ) : tmpltId === 'TMPLT_GALLERY' ? (
         <GalleryTemplate list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen} />
       ) : tmpltId === 'TMPLT_QNA' ? (
         <QnaTemplate list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen} />
       ) : tmpltId === 'TMPLT_CALENDAR' ? (
         <>
           {list.length === 0 && (
             <p role="status" className="mb-2 rounded-md border border-border bg-muted/40 px-[var(--filter-pad)] py-2 text-[length:var(--font-size-body)] text-muted-foreground">
               {querySearchWrd
                 ? <>&ldquo;{querySearchWrd}&rdquo;에 맞는 이 달의 일정이 없습니다. 이전 달·다음 달로 옮기거나 검색어를 바꿔 보세요.</>
                 : '이 달에 등록된 일정이 없습니다. 이전 달·다음 달로 옮겨 볼 수 있습니다.'}
             </p>
           )}
           <CalendarTemplate
             list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen}
             currentViewDate={currentViewDate} onPrevMonth={handlePrevMonth} onNextMonth={handleNextMonth}
             totalCount={totalCount}
           />
         </>
       ) : tmpltId === 'TMPLT_FAQ' ? (
         <FaqTemplate list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen} />
       ) : tmpltId === 'TMPLT_WIKI' ? (
         <WikiTemplate list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen} />
       ) : (
         <DefaultTemplate list={list} bbsId={bbsId} querySearchWrd={querySearchWrd} handleLike={handleLike} pendingLikePstSn={likeFlight.pendingKey} likesOpen={likesOpen} page={queryPage} totalCount={totalCount} />
       )}
     </div>
   );
 };

 return (
 <div className="mx-auto max-w-[var(--page-max-w)] space-y-4 pb-6">

 {/* Breadcrumb - 동적 메뉴 시스템 연동 */}
 <DynamicBreadcrumb 
 customItems={[
 { name: pathname?.includes('/admin/system') ? '시스템 관리' : '커뮤니티 및 콘텐츠' },
 { name: menu.name || masterInfo?.bbsTtl || (bbsId?.includes('NOTICE') ? '공지사항' : '게시판') }
 ]}
 />

 {/* 게시판 이름과 주요 동작은 머리에 한 번만 두고, 건수는 목록의 정렬 도구 옆에 둔다. */}
 <div className="flex flex-col gap-3 border-b border-border pb-4 md:flex-row md:items-start md:justify-between">
   <div className="min-w-0 space-y-1">
     <div className="flex flex-wrap items-center gap-2">
       <h1 className="text-xl font-bold tracking-tight text-foreground">
         {menu.name || masterInfo?.bbsTtl || (bbsId?.includes('NOTICE') ? '공지사항' : '게시판')}
       </h1>
       {tmpltId === 'TMPLT_HUB' && <Badge variant="secondary">지식 허브</Badge>}
     </div>
     <p className="text-[length:var(--font-size-body)] text-muted-foreground">
       {masterInfo?.bbsExpln || '이 게시판의 활동내역과 최신 소식을 확인하세요.'}
     </p>
     {/* [2026-10-23 ADR-0040 결정 1] 사용 안 함 게시판의 목록은 조회 대행 권한자에게만 열린다 — 이용자 화면과 구별되게 알린다(상세와 같은 문장). */}
     {masterInfo?.inUse === false && (
       <p role="note" className="text-[length:var(--font-size-body)] text-muted-foreground">
         사용 안 함 게시판입니다. 이용자에게 닫혀 있고, 운영자는 글을 정리할 수 있습니다.
       </p>
     )}
   </div>
   {/* [2026-10-26 ADR-0043 UX-15] 이동 동작은 링크 하나다 — 종전에는 링크 안에 단추를 넣어(Link > button) 키보드 초점이 두 번 걸리고
       보조기술이 같은 동작을 두 겹으로 읽었다. */}
   <div className="flex shrink-0 flex-wrap items-center gap-2">
     {canReadBoardMasters && (
       <Button asChild variant="outline" size="sm" className="gap-1.5">
         <Link href="/admin/community/boards/master">
           <Settings2 size={16} aria-hidden="true" /> 게시판 관리
         </Link>
       </Button>
     )}
     {canCreateArticle && (
       <Button asChild size="sm" className="gap-1.5">
         <Link href={`/admin/community/boards/insert-board-article?bbsId=${bbsId}`}>
           <Plus size={16} aria-hidden="true" /> 글쓰기
         </Link>
       </Button>
     )}
   </div>
 </div>
 {/* 분리된 필터 영역 */}
 <BoardListFilters
   searchWrd={searchWrd}
   setSearchWrd={setSearchWrd}
   searchCnd={searchCnd}
   setSearchCnd={setSearchCnd}
   startDate={startDate}
   setStartDate={setStartDate}
   endDate={endDate}
   setEndDate={setEndDate}
   onSearch={handleSearch}
   onReset={handleReset}
   searchInputRef={searchInputRef}
   hasPendingDraft={hasPendingDraft}
   leading={!isCalendar ? (
     <>
       {!isCalendar && (
         <FilterToggle
           label="상단 고정만"
           checked={pinnedOnly}
           ariaRole="button"
           onCheckedChange={(next) => applyInstantFilter(() => setPinnedOnly(next))}
         />
       )}
       {tmpltId === 'TMPLT_QNA' && (
         <div role="group" aria-label="질문 상태" className={SEGMENT_LIST_CLASS}>
           {([
             { value: 'ALL', label: '전체' },
             { value: 'OPEN', label: QNA_STATUS_LABELS.OPEN },
             { value: 'SOLVED', label: QNA_STATUS_LABELS.SOLVED },
           ] as const).map((option) => (
             <button
               key={option.value}
               type="button"
               aria-pressed={qnaStatus === option.value}
               onClick={() => {
                 if (qnaStatus !== option.value) applyInstantFilter(() => setQnaStatus(option.value));
               }}
               className={cn(
                 segmentItemClass(qnaStatus === option.value),
                 'h-[calc(var(--control-h-sm)-6px)] min-h-[26px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
               )}
             >
               {option.label}
             </button>
           ))}
         </div>
       )}
       {canReadAllBoards && !isCalendar && (
         <div role="group" aria-label="게시 상태" className={SEGMENT_LIST_CLASS}>
           {([
             { value: 'ALL', label: '전체' },
             { value: 'POSTING', label: '게시 중' },
             { value: 'SCHEDULED', label: '예약' },
             { value: 'ENDED', label: '게시 종료' },
           ] as const).map((option) => (
             <button
               key={option.value}
               type="button"
               aria-pressed={postingStatus === option.value}
               onClick={() => {
                 if (postingStatus !== option.value) applyInstantFilter(() => setPostingStatus(option.value));
               }}
               className={cn(
                 segmentItemClass(postingStatus === option.value),
                 'h-[calc(var(--control-h-sm)-6px)] min-h-[26px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
               )}
             >
               {option.label}
             </button>
           ))}
         </div>
       )}
     </>
   ) : undefined}
   // [2026-10-26 ADR-0043 UX-13] 캘린더는 달 이동이 기간이다 — 목록용 기간 선택을 함께 두면 고른 시작일이 보이는 달을 바꿔 버린다.
   showPeriod={!isCalendar}
 />
 {activeFilterChips.length > 0 && (
   <div ref={chipRegionRef} role="region" aria-label="적용된 조회 조건" className="flex flex-wrap items-center gap-1.5">
     {activeFilterChips.map((chip) => (
       <span
         key={chip.id}
         className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 pl-2.5 pr-1 py-0.5 text-xs text-foreground"
       >
         <span className="max-w-60 truncate">{chip.label}</span>
         <button
           type="button"
           onClick={() => {
             chip.onClear();
             requestAnimationFrame(() => {
               const nextBtn = chipRegionRef.current?.querySelector<HTMLButtonElement>('button');
               if (nextBtn) nextBtn.focus();
               else searchInputRef.current?.focus();
             });
           }}
           aria-label={chip.ariaLabel}
           className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
         >
           <X size={12} aria-hidden="true" />
         </button>
       </span>
     ))}
   </div>
 )}
 <BoardListToolbar
   orderBy={queryOrderBy}
   onChange={(orderBy) => handlePageChange(1, orderBy)}
   total={loading || data === undefined ? undefined : totalCount}
   hasError={Boolean(listError)}
   isCalendar={isCalendar}
   hasSearch={Boolean(querySearchWrd || queryHasPeriod || hasExtraFilter)}
 />

 {/* 템플릿 렌더링 영역 */}
 {renderTemplate()}

 {/* 분리된 페이지네이션 영역. 캘린더는 한 달을 한 번에 받으므로 쪽이 없다 — 달 이동만 둔다(UX-13). */}
 {!isCalendar && (
   <BoardPagination totalCount={totalCount} pageSize={LIST_PAGE_SIZE} currentPage={queryPage} onPageChange={handlePageChange} />
 )}
 </div>
 );
};
