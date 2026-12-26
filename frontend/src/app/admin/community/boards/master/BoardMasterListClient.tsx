'use client';

import { useMemo, useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Plus, ArrowRight, Zap, Lock, Loader2 } from 'lucide-react';
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import {
  boardAdminService,
  type BoardMasterSummary,
} from '@/services/foundation/system/BoardAdminService';
import { boardMasterKeys, boardMasterQueryOptions, invalidateBoardCaches } from '@/queries/board-master-query-options';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { canOpenPage } from '@/lib/auth/page-access';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { BOARD_TYPE_PAIR_MISMATCH, boardTypeDisplay } from '@/lib/board/board-types';
import {
  findBoardMenuLinks,
  summarizeBoardMenuLinks,
  type BoardMenuLink,
  type BoardMenuLinks,
  type BoardMenuSummary,
  type BoardMenuSummaryKind,
  type MenuExposure,
} from '@/lib/board/board-menu-links';
import { toDisplayDateTime } from '@/lib/format-date';
import { BOARD_OPERATIONS_TAB_LABELS, boardOperationsHref, type BoardOperationsTab } from './board-operations-tabs';
import {
  boardAudience,
  boardAudienceNote,
  boardCommunityOf,
  boardUsageNotes,
  DESIGNATION_LABELS,
  menuSummaryLabel,
} from './board-usage';
import { useBoardAccessSources } from './useBoardAccessSources';

type BulkPendingAction = 'activate' | 'deactivate';
type UseFilter = '' | 'Y' | 'N';
/** 메뉴 연결 조건 — 현재 페이지의 행에만 적용하는 화면 조건이다(서버 조건이 아니다 — 설계서 §5.2). */
type MenuFilter = '' | Exclude<BoardMenuSummaryKind, 'no-permission'>;

const USE_FILTER_OPTIONS: readonly { value: UseFilter; label: string }[] = [
  { value: '', label: '전체' },
  { value: 'Y', label: '사용' },
  { value: 'N', label: '사용 안 함' },
];

const MENU_FILTER_OPTIONS: readonly { value: MenuFilter; label: string }[] = [
  { value: '', label: '전체' },
  { value: 'general', label: '일반 그룹 표시' },
  { value: 'admin-only', label: '관리자 그룹만' },
  { value: 'hidden', label: '보이는 그룹 없음' },
  { value: 'inactive', label: '비활성' },
  { value: 'none', label: '연결 없음' },
  { value: 'unknown', label: '확인 불가' },
];

const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

// pageSize 식별자는 page-size-adoption-census 의 리터럴 정규식과 충돌하므로 pageUnit 으로 둔다.
const BOARD_MASTER_LIST_DEFAULTS = {
  page: 1,
  pageUnit: 10,
  searchWrd: '',
  useFilter: '',
  menuFilter: '',
};

const asUseFilter = (value: string): UseFilter => (value === 'Y' || value === 'N' ? value : '');
const asMenuFilter = (value: string): MenuFilter => (
  MENU_FILTER_OPTIONS.some((option) => option.value === value) ? value as MenuFilter : ''
);

function basisShort(link: BoardMenuLink): string {
  if (link.basis.kind === 'board-address') return '게시판 주소';
  if (link.basis.kind === 'hub-tab') return `허브 탭 ?tab=${link.basis.tab}`;
  return '허브 기본 탭(확인 불가)';
}

function exposureShort(exposure: MenuExposure): string {
  switch (exposure.kind) {
    case 'inactive': return '비활성';
    case 'hidden': return '보이는 그룹 없음';
    case 'admin-only': return '관리자 그룹만';
    case 'general': return '일반 그룹 표시';
    case 'no-permission': return '그룹 확인 권한 없음';
    case 'unknown': return '그룹 확인 불가';
  }
}

/**
 * 게시판 관리 목록(ADR-0040 §5.2). 조회 조건은 게시판 이름과 게시판 사용이고 `조회`·Enter 로 적용한다. 메뉴 연결은 서버 조회
 * 조건이 아니라 현재 쪽의 행에 대해 화면이 계산해 보이는 칸이다(메뉴 원장을 볼 권한이 없으면 확인 권한 없음).
 *
 * 설정 편집·영구 삭제는 운영 화면의 설정 탭으로 옮겼다. 행의 단건 비활성화는 일괄 사용 상태 바꾸기로 흡수했다 — 사용 안 함으로
 * 바꾸는 대상에 앱이 ID 로 직접 쓰는 게시판이 있으면 같은 확인에서 사용처를 나열한다.
 *
 * [2026-10-26 ADR-0043, G4] 게시판 이름은 운영 화면 링크(게시물 탭 — 게시물 조회 대행 권한이 없으면 설정 탭)이고, 행마다 탭 바로가기를
 * 둔다. 메뉴 연결 칸 위에 상태 요약을, '이용 범위' 열에 커뮤니티 귀속을 보인다. '메뉴 연결' 조회 조건은 현재 페이지의 행만 거르고
 * 그 범위를 화면에 밝힌다 — 다른 페이지의 게시판을 '해당 없음'으로 말하지 않는다.
 */
export function BoardMasterListClient() {
  const router = useRouter();
  const { user } = useAuth();
  const canUpdate = canPermission(user, 'BBS_MST_UPDATE');
  const confirm = useConfirm();
  const { toast } = useToast();
  const [listState, updateListState] = useSessionListState('community-board-master', BOARD_MASTER_LIST_DEFAULTS);
  const page = Number.isSafeInteger(listState.page) && listState.page > 0 ? listState.page : 1;
  const size = (PAGE_SIZE_OPTIONS as readonly number[]).includes(listState.pageUnit)
    ? listState.pageUnit
    : BOARD_MASTER_LIST_DEFAULTS.pageUnit;
  const searchWrd = listState.searchWrd;
  const useFilter = asUseFilter(listState.useFilter);
  const menuFilter = asMenuFilter(listState.menuFilter);
  const { draft, isDirty, updateDraft, resetDraft } = useFilterDraft({ useFilter, menuFilter });
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bulkFlight = useSingleFlight<BulkPendingAction>();

  const queryClient = useQueryClient();
  const canReadAllPosts = canPermission(user, 'BOARD_READ_ALL');
  const boardQuery = useQuery({
    ...boardMasterQueryOptions.list({ searchKeyword: searchWrd, searchUseYn: useFilter || undefined, page, size }),
  });
  const { data: boardData, isPending: isListPending, isError, error, refetch, dataUpdatedAt, isPlaceholderData, isFetching } = boardQuery;
  const isClamping = useQueryPageClamp({
    query: boardQuery,
    page,
    size,
    keyForPage: (targetPage) => boardMasterKeys.list({
      searchKeyword: searchWrd,
      searchUseYn: useFilter || undefined,
      page: targetPage,
      size,
    }),
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });
  const { menuSource, groupSource } = useBoardAccessSources();
  const boardList = useMemo(() => boardData?.list ?? [], [boardData]);
  const totalCount = boardData?.total ?? boardList.length;
  const totalPages = boardData?.totalPage ?? Math.max(1, Math.ceil(totalCount / size));
  const activeCount = boardList.filter((b) => b.useYn === 'Y').length;
  const standbyCount = boardList.filter((b) => b.useYn !== 'Y').length;
  // 받은 목록이 없으면(첫 조회 중·오프라인 멈춤·실패) 이 페이지의 수를 0 으로 말하지 않는다 — isLoading 은 오프라인 멈춤에서 false 다.
  const listUnknown = isError || boardData === undefined;

  // 두 원천이 모두 확정된 뒤에 판정한다 — 그룹을 불러오는 중에 '그룹 확인 불가'로 먼저 보이지 않는다.
  const menuSourcesPending = menuSource === null || groupSource === null;
  const menuLinksByBoard = useMemo(() => {
    const map = new Map<string, { links: BoardMenuLinks; summary: BoardMenuSummary }>();
    if (menuSource === null || groupSource === null) return map;
    for (const board of boardList) {
      const links = findBoardMenuLinks(board.bbsId, menuSource, groupSource, board.bbsTtl);
      map.set(board.bbsId, { links, summary: summarizeBoardMenuLinks(links) });
    }
    return map;
  }, [boardList, menuSource, groupSource]);
  const menuFilterUnavailable = menuSource?.status === 'no-permission';
  // 메뉴 연결 조건은 현재 페이지의 행에만 적용한다. 원천을 확인하는 중이면 아직 거르지 않는다(아래 고지가 그 사실을 말한다).
  const menuFilterActive = menuFilter !== '' && !menuFilterUnavailable && !menuSourcesPending;
  const rows = menuFilterActive
    ? boardList.filter((board) => menuLinksByBoard.get(board.bbsId)?.summary.kind === menuFilter)
    : boardList;

  const handleResetAll = () => {
    resetDraft({ useFilter: '', menuFilter: '' });
    setResetToken((token) => token + 1);
    updateListState({ page: 1, searchWrd: '', useFilter: '', menuFilter: '' });
  };

  const activeFilters: ActiveFilterChip[] = [
    ...(searchWrd
      ? [{
          id: 'keyword',
          label: `게시판명: ${searchWrd}`,
          onClear: () => {
            updateListState({ page: 1, searchWrd: '' });
            setResetToken((token) => token + 1);
          },
        }]
      : []),
    ...(useFilter
      ? [{
          id: 'useFilter',
          label: `게시판 사용: ${USE_FILTER_OPTIONS.find((option) => option.value === useFilter)?.label ?? useFilter}`,
          onClear: () => updateListState({ page: 1, useFilter: '' }),
        }]
      : []),
    ...(menuFilter !== '' && !menuFilterUnavailable
      ? [{
          id: 'menuFilter',
          label: `메뉴 연결(현재 쪽): ${MENU_FILTER_OPTIONS.find((option) => option.value === menuFilter)?.label ?? menuFilter}`,
          onClear: () => updateListState({ page: 1, menuFilter: '' }),
        }]
      : []),
  ];

  const hasAppliedFilter = searchWrd !== '' || useFilter !== '' || menuFilterActive;
  const showRecovery = !isListPending && !isClamping && !isError && boardData !== undefined && rows.length === 0 && hasAppliedFilter;

  const handleBulkStatusChange = async (items: BoardMasterSummary[], status: 'Y' | 'N', action: BulkPendingAction) => {
    if (!canUpdate) return;
    const targets = items.filter((item) => item.bbsId);
    if (targets.length === 0) return;
    await bulkFlight.runFor(action, async () => {
      try {
        const usage = status === 'N'
          ? targets.map((item) => ({ item, notes: boardUsageNotes(item.bbsId, item.designations) })).filter(({ notes }) => notes.length > 0)
          : [];
        // [2026-10-26 ADR-0043 1차 SET-03] 닫는 게시판을 가리키며 일반 그룹에 보이는 메뉴 — 게시판을 닫아도 메뉴는 남으므로 함께 알린다.
        //   메뉴 원천을 판정할 수 없는 게시판과, 연결은 찾았지만 보이는 그룹을 판정하지 못한 메뉴(그룹 확인 권한 없음·조회 실패)는
        //   '없음'으로 추정하지 않고 확인하라고 말한다 — 설정 탭 검토(activeLinkedMenus)와 같은 판정이다.
        const exposedMenus = status === 'N'
          ? targets.flatMap((item) => {
            const links = menuLinksByBoard.get(item.bbsId)?.links;
            if (!links || links.status !== 'ready') return [];
            return links.links.filter((link) => link.exposure.kind === 'general')
              .map((link) => ({ key: `${item.bbsId}:${link.menuNo}`, text: `[${item.bbsTtl}] ${link.path.join(' › ')}` }));
          })
          : [];
        const menuUnknown = status === 'N' && targets.some((item) => {
          const links = menuLinksByBoard.get(item.bbsId)?.links;
          if (!links || links.status !== 'ready') return true;
          return links.links.some((link) => link.exposure.kind === 'no-permission' || link.exposure.kind === 'unknown');
        });
        const confirmed = await confirm({
          title: status === 'Y' ? '게시판 사용으로 바꾸기' : '게시판 사용 안 함으로 바꾸기',
          message: status === 'Y'
            ? `${targets.length.toLocaleString()}개 게시판을 사용으로 바꿉니다. 메뉴가 비활성이거나 관리자 그룹에만 보여도 게시글 권한이 있는 로그인 사용자는 주소·통합 검색·게시판 선택지로 엽니다(커뮤니티 귀속 게시판은 그 회원과 관리자만).`
            : `${targets.length.toLocaleString()}개 게시판을 사용 안 함으로 바꿉니다. 이용자에게 읽기·쓰기 모두 닫힙니다. 연결된 메뉴는 남으므로 메뉴 관리에서 따로 정리합니다.`,
          confirmText: status === 'Y' ? '사용으로 바꾸기' : '사용 안 함으로 바꾸기',
          variant: status === 'Y' ? 'default' : 'destructive',
          details: (
            <div className="space-y-2 text-[length:var(--font-size-body)]">
              <p className="font-medium">대상: {targets.map((item) => item.bbsTtl).join(', ')}</p>
              {usage.length > 0 && (
                <div>
                  <p className="font-medium">앱이 직접 쓰는 게시판이 있습니다. 사용 안 함이면 아래에서 보이지 않습니다.</p>
                  <ul className="list-disc pl-5">
                    {usage.flatMap(({ item, notes }) => notes.map((note) => <li key={`${item.bbsId}:${note}`}>[{item.bbsTtl}] {note}</li>))}
                  </ul>
                </div>
              )}
              {exposedMenus.length > 0 && (
                <div>
                  <p className="font-medium">{"일반 그룹에 보이는 메뉴가 남습니다. 누르면 '게시판 없음'이 됩니다."}</p>
                  <ul className="list-disc pl-5">
                    {exposedMenus.map((menu) => <li key={menu.key}>{menu.text}</li>)}
                  </ul>
                </div>
              )}
              {menuUnknown && <p>메뉴 연결이나 그 메뉴가 보이는 그룹을 확인할 수 없는 게시판이 있습니다. 메뉴 관리에서 확인하세요.</p>}
            </div>
          ),
          detailsLabel: '대상과 사용처',
        });
        if (!confirmed) return;
        await boardAdminService.batchUpdateBoardMasterStatus(targets.map((item) => item.bbsId), status);
        toast(`${targets.length.toLocaleString()}개 게시판을 ${status === 'Y' ? '사용으로' : '사용 안 함으로'} 바꿨습니다.`, status === 'Y' ? 'success' : 'info');
        // 사용 여부는 목록만의 값이 아니다 — 운영 화면 상세(버전)·이용 화면 메타·선택지·변경 이력·커뮤니티 게시판 목록도 다시 읽는다.
        void invalidateBoardCaches(queryClient);
      } catch (err) {
        toast(extractErrorMessage(err, '게시판 사용 상태를 바꾸지 못했습니다.'), 'error');
      }
    });
  };

  const menuLinkCell = (board: BoardMasterSummary) => {
    if (menuSourcesPending) return <span className="text-muted-foreground">확인하는 중…</span>;
    const entry = menuLinksByBoard.get(board.bbsId);
    if (!entry) return <span className="text-muted-foreground">확인 불가</span>;
    const { links, summary } = entry;
    return (
      <div className="space-y-1 text-left">
        {/* [ADR-0043, G4] 상태 요약 — 상세 나열(위치·근거·노출)은 그 아래 그대로 둔다. */}
        <Badge variant="outline" className="px-1.5 py-0 text-xs font-normal">{menuSummaryLabel(summary)}</Badge>
        {links.status === 'ready' && links.links.length > 0 && (
          <ul className="space-y-0.5 text-xs">
            {links.links.map((link) => (
              <li key={link.menuNo}>
                <span className="font-medium text-foreground">{link.path.join(' › ')}</span>
                {' · '}{basisShort(link)}{' · '}{exposureShort(link.exposure)}
                {link.nameDiffers && <span className="text-muted-foreground"> · 메뉴 이름이 게시판 이름과 다름</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  /** 행의 운영 화면 탭 바로가기. 게시물 탭은 게시물 조회 대행 권한이 있을 때만 있다(운영 화면과 같은 판정). */
  const rowTabs: readonly BoardOperationsTab[] = canReadAllPosts ? ['posts', 'settings', 'access'] : ['settings', 'access'];

  const columns: Column<BoardMasterSummary>[] = [
    {
      header: '게시판',
      accessor: (board: BoardMasterSummary) => (
        <div className="min-w-0 space-y-0.5 overflow-hidden text-left">
          {/* [ADR-0043, G4] 이름은 운영 화면으로 가는 링크다 — 매일 글을 다루는 운영자는 게시물 탭으로 바로 간다. */}
          <Link
            href={boardOperationsHref(board.bbsId, canReadAllPosts ? 'posts' : 'settings')}
            className="block truncate text-[length:var(--font-size-body)] font-medium leading-tight text-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {board.bbsTtl}
          </Link>
          <p className="truncate font-mono text-xs leading-tight text-muted-foreground">{board.bbsId}</p>
          {board.designations.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {board.designations.map((designation) => (
                <Badge key={designation} variant="secondary" className="px-1.5 py-0 text-xs font-normal">{DESIGNATION_LABELS[designation] ?? designation}</Badge>
              ))}
            </div>
          )}
        </div>
      ),
      className: 'max-w-[320px]'
    },
    {
      header: '화면 유형',
      accessor: (board: BoardMasterSummary) => {
        // [2026-10-26 ADR-0043 결정 5] 이름은 실제 화면을 정하는 템플릿으로 정한다. 유형 코드 짝이 정본과 다르면 그 사실을 덧붙인다.
        const type = boardTypeDisplay(board.bbsTypeCd, board.tmpltId);
        return (
          <div className="min-w-0 text-left">
            <Badge variant="secondary" className="border border-border bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
              {type.name}
            </Badge>
            {type.pairMismatch && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {BOARD_TYPE_PAIR_MISMATCH}{type.storedCode ? `(저장된 코드 ${type.storedCode})` : ''}
              </p>
            )}
          </div>
        );
      }
    },
    {
      header: '게시판 사용',
      accessor: (board: BoardMasterSummary) => (
        <div className="flex md:justify-center">
          {/* 색만으로 구분하지 않는다(WCAG 1.4.1) — 점과 글자를 함께 둔다. 좁은 폭 카드에서는 다른 값처럼 왼쪽에 둔다. */}
          <Badge className={cn(
            "inline-flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-xs font-normal",
            board.useYn === 'Y'
              ? "border-success/40 bg-success/15 text-foreground"
              : "border-border bg-muted text-muted-foreground"
          )}>
            <span className={cn("size-1.5 rounded-full", board.useYn === 'Y' ? "bg-success" : "bg-muted-foreground")} aria-hidden="true" />
            {board.useYn === 'Y' ? '사용' : '사용 안 함'}
          </Badge>
        </div>
      ),
      className: 'text-center'
    },
    {
      header: '이용 범위',
      accessor: (board: BoardMasterSummary) => {
        // [ADR-0043, G4] 게시판별로 이용자를 나누는 수단은 커뮤니티 귀속 하나뿐이다. 커뮤니티 이름·사용 여부는 서버가 알려 준다.
        const audience = boardAudience(boardCommunityOf(board));
        const note = boardAudienceNote(audience);
        return (
          <div className="min-w-0 text-left text-xs">
            <p className="text-foreground">{audience.label}</p>
            {note && (
              <p className={cn('mt-0.5', audience.kind === 'community' && audience.state === 'stopped' ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                {note}
              </p>
            )}
          </div>
        );
      },
      className: 'max-w-[200px]'
    },
    {
      header: '메뉴 연결',
      accessor: (board: BoardMasterSummary) => menuLinkCell(board),
      className: 'max-w-[360px]'
    },
    {
      header: '작업',
      accessor: (board: BoardMasterSummary) => {
        // [2026-09-08] 사용 안 함 게시판은 이용 화면을 열 수 없다는 사실을 누르기 전에 밝힌다.
        // [2026-10-23 ADR-0040 결정 1] 조회 대행 권한자는 사용 안 함 게시판도 연다 — 운영 화면의 같은 단추와 같은 판정이다.
        const isOpenable = board.useYn === 'Y' || canReadAllPosts;
        const openLabel = isOpenable
          ? `${board.bbsTtl} 이용 화면 열기`
          : `${board.bbsTtl} 사용 안 함 게시판이라 이용 화면을 열 수 없습니다`;
        return (
          <div className="flex flex-wrap items-center gap-1 md:justify-end">
            {/* [ADR-0043, G4] 운영 화면 탭 바로가기 — 운영 화면에 들어가 탭을 다시 고르지 않는다. 좁은 폭 카드에서는 다른 값처럼 왼쪽에 둔다. */}
            {rowTabs.map((tab) => (
              <Button key={tab} asChild size="xs" variant="ghost" className="rounded-md">
                <Link href={boardOperationsHref(board.bbsId, tab)} aria-label={`${board.bbsTtl} ${BOARD_OPERATIONS_TAB_LABELS[tab]} 탭 열기`}>
                  {BOARD_OPERATIONS_TAB_LABELS[tab]}
                </Link>
              </Button>
            ))}
            <Button
              onClick={() => router.push(`/admin/community/boards/select-board-list?bbsId=${board.bbsId}`)}
              disabled={!isOpenable}
              size="icon"
              variant="ghost"
              title={openLabel}
              aria-label={openLabel}
              className="rounded-md text-muted-foreground"
            >
              <ArrowRight size={20} aria-hidden="true" />
            </Button>
          </div>
        );
      },
      className: 'text-right'
    }
  ];

  const filteredOutAll = menuFilterActive && rows.length === 0 && boardList.length > 0;

  return (
    <WorkListPage
      title="게시판 관리"
      description="게시판의 사용 여부와 메뉴 연결을 조회하고, 운영 화면에서 설정·메뉴·접근을 관리합니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '콘텐츠 운영' }, { label: '게시판 관리' }]}
      filterStateKey="community-board-master"
      activeFilters={activeFilters}
      totalCount={listUnknown ? undefined : totalCount}
      actions={
        // 생성 기능권한과 마법사 라우트 진입을 함께 본다(DIP B4 P1 — 라우트 게이트와 같은 판정).
        canPermission(user, 'BBS_MST_CREATE') && canOpenPage(user, '/admin/community/boards/maker') && (
          <Button size="sm" onClick={() => router.push('/admin/community/boards/maker')} className="gap-2">
            <Plus className="w-4 h-4" aria-hidden="true" />
            게시판 만들기
          </Button>
        )
      }
      filter={
        /*
          서버의 검색 축은 게시판명(bbsTtl) 하나다 — bbsId 축은 없다.
          게시판 사용 조건(전체·사용·사용 안 함)은 `조회`·Enter 로 서버에 함께 적용하고,
          메뉴 연결 조건은 현재 페이지의 행만 거른다. 안내 문구는 조회 바의 하단 기준선(items-end) 정렬을 유지하도록 폼 아래에 둔다.
        */
        <div className="space-y-2">
          <KeywordFilter
            label="게시판명"
            placeholder="게시판명 검색"
            value={searchWrd}
            resetToken={resetToken}
            inputRef={searchInputRef}
            clearable
            resetOnEscape
            showDraftNotice
            isDirty={isDirty}
            onSearch={(keyword) => updateListState({
              page: 1,
              searchWrd: keyword,
              useFilter: draft.useFilter,
              menuFilter: menuFilterUnavailable ? '' : draft.menuFilter,
            })}
            onReset={handleResetAll}
          >
            <div className="space-y-1">
              <label htmlFor="board-master-use-filter" className="block text-[length:var(--font-size-body)] font-medium">게시판 사용</label>
              <NativeSelect
                id="board-master-use-filter"
                value={draft.useFilter}
                onChange={(event) => updateDraft({ useFilter: asUseFilter(event.target.value) })}
                className="bg-card"
              >
                {USE_FILTER_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <label htmlFor="board-master-menu-filter" className="block text-[length:var(--font-size-body)] font-medium">메뉴 연결</label>
              <NativeSelect
                id="board-master-menu-filter"
                value={menuFilterUnavailable ? '' : draft.menuFilter}
                onChange={(event) => updateDraft({ menuFilter: asMenuFilter(event.target.value) })}
                disabled={menuFilterUnavailable}
                aria-describedby="board-master-menu-filter-help"
                className="bg-card disabled:opacity-60"
              >
                {MENU_FILTER_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </NativeSelect>
            </div>
          </KeywordFilter>
          <p id="board-master-menu-filter-help" className="text-xs text-muted-foreground">
            {menuFilterUnavailable ? '메뉴 원장을 볼 권한이 없어 거를 수 없습니다.' : '메뉴 연결 조건은 현재 페이지의 게시판만 거릅니다.'}
          </p>
        </div>
      }
      toolbarActions={
        /* 값은 모두 서버 응답에서 파생된다. 페이지로 나눠 받으므로 사용·사용 안 함 수는 이 페이지의 행만 센다. */
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">
          이 페이지: 사용 <span className="font-bold text-foreground">{listUnknown ? '—' : activeCount.toLocaleString()}</span>건 ·
          사용 안 함 <span className="font-bold text-foreground">{listUnknown ? '—' : standbyCount.toLocaleString()}</span>건
          {dataUpdatedAt > 0 && <> · 조회 시각 {toDisplayDateTime(dataUpdatedAt)}</>}
        </span>
      }
    >
        <p className="mb-3 text-[length:var(--font-size-body)] text-muted-foreground">
          메뉴가 보인다고 게시판을 쓸 수 있는 것은 아닙니다. 게시글 권한은 모든 게시판에 함께 적용됩니다.
        </p>
        {/* [ADR-0043, G4] 메뉴 연결 조건의 범위 고지 — 서버가 나눠 준 이 페이지 안에서만 거른다(다른 페이지의 게시판을 '없음'으로 말하지 않는다). */}
        {menuFilter !== '' && !menuFilterUnavailable && !listUnknown && (
          <p role="status" className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-[length:var(--font-size-body)] text-foreground">
            {menuSourcesPending
              ? '메뉴 연결을 확인하는 중이라 아직 거르지 않았습니다.'
              : <>
                  메뉴 연결 조건은 이 페이지 {boardList.length.toLocaleString()}건 가운데에서만 거릅니다 — {rows.length.toLocaleString()}건이 맞습니다.
                  {totalPages > 1 && ' 다른 페이지의 게시판은 페이지를 넘겨 확인하세요.'}
                </>}
          </p>
        )}
        <StandardDataTable<BoardMasterSummary>
          columns={columns}
          data={rows}
          loading={Boolean(isListPending) || isClamping}
          refreshing={isPlaceholderData && isFetching}
          error={isError ? error : null}
          onRetry={() => refetch()}
          enableSelection={canUpdate}
          keyField="bbsId"
          // 조회 조건(게시판 사용·메뉴 연결)이 바뀌면 선택을 비운다 — 남은 행과 겹치는 선택이 살아남지 않게.
          selectionScope={`${useFilter}|${menuFilter}`}
          pagination={{
            currentPage: page,
            totalPages,
            onPageChange: (nextPage) => updateListState({ page: nextPage }),
            // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
            pageSize: size,
            onPageSizeChange: (next) => updateListState({ pageUnit: next, page: 1 }),
            pageSizeOptions: [...PAGE_SIZE_OPTIONS],
          }}
          bulkActions={canUpdate ? [
            {
              label: '사용으로 바꾸기',
              icon: bulkFlight.pendingKey === 'activate'
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : <Zap size={16} aria-hidden="true" />,
              disabled: bulkFlight.pendingKey !== null,
              ariaBusy: bulkFlight.pendingKey === 'activate',
              pendingLabel: '사용으로 바꾸는 중...',
              onClick: (items: BoardMasterSummary[]) => { void handleBulkStatusChange(items, 'Y', 'activate'); }
            },
            {
              label: '사용 안 함으로 바꾸기',
              icon: bulkFlight.pendingKey === 'deactivate'
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : <Lock size={16} aria-hidden="true" />,
              disabled: bulkFlight.pendingKey !== null,
              ariaBusy: bulkFlight.pendingKey === 'deactivate',
              pendingLabel: '사용 안 함으로 바꾸는 중...',
              onClick: (items: BoardMasterSummary[]) => { void handleBulkStatusChange(items, 'N', 'deactivate'); }
            }] : []}
          accessibleLabel="게시판 관리 목록"
          // 게시판 사용 조건은 서버 조건이다 — 그 조건만 걸린 0건을 '등록된 게시판이 없다'로 말하지 않는다(G15).
          emptyMessage={filteredOutAll
            ? '이 페이지에는 메뉴 연결 조건에 맞는 게시판이 없습니다.'
            : emptyResultMessage(searchWrd, useFilter ? '조회 조건에 맞는 게시판이 없습니다.' : '등록된 게시판이 없습니다.')}
        />
        {showRecovery && (
          <EmptyRecoveryBar
            className="mt-3"
            focusTargetRef={searchInputRef}
            onResetAll={handleResetAll}
            actions={[
              ...(menuFilterActive
                ? [{ id: 'clear-menu', label: '메뉴 연결 조건 해제', onClick: () => updateListState({ page: 1, menuFilter: '' }) }]
                : []),
              ...(useFilter
                ? [{ id: 'all-use', label: '전체 사용 상태로 보기', onClick: () => updateListState({ page: 1, useFilter: '' }) }]
                : []),
              ...(searchWrd
                ? [{
                    id: 'clear-keyword',
                    label: '검색어 없이 찾기',
                    onClick: () => {
                      updateListState({ page: 1, searchWrd: '' });
                      setResetToken((token) => token + 1);
                    },
                  }]
                : []),
            ]}
          />
        )}
    </WorkListPage>
  );
}
