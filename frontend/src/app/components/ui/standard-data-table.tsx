import React, { useState, useMemo, memo, useCallback, useEffect } from 'react';
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Search, X, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorStateDisplay, EmptyStateDisplay } from './status-displays';
import { StandardDataTablePagination, pagerHasBusyLabelSlot, type StandardDataTablePaginationOptions } from './standard-data-table-pagination';
import { useStandardTableSelection } from './standard-data-table-selection';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useOverflowRegion } from '@/components/ui/table';
import { usePageClamp } from '@/lib/hooks/use-page-clamp';
import { WORK_FILL_REGION_CLASS, WORK_FILL_SCROLL_CLASS } from '@/app/components/patterns/work-fill';

export interface Column<T> {
  header: string;
  accessor: keyof T | ((item: T, index?: number) => React.ReactNode);
  className?: string;
  /**
   * 지정한 열만 클릭 정렬이 켜진다(opt-in). 미지정 열은 종전과 완전히 동일하다.
   * 정렬 값은 표시 accessor 가 아니라 이 키의 원시 값이며, **현재 페이지 데이터에 한한**
   * 클라이언트 정렬이다 — 서버 페이지네이션·서버 정렬 계약은 바꾸지 않는다.
   */
  sortKey?: keyof T;
  /**
   * [Wave 4 GAP-UI-001] 서버 정렬 키(opt-in). 표에 {@link StandardDataTableBaseProps.serverSort} 가 있을 때만 쓰인다 — 이 열의 머리글을
   * 누르면 서버에 정렬을 요청해 **목록 전체**를 정렬한다(현재 페이지 고지를 하지 않는다). 키는 서버의 허용 목록(인덱스가 받치는 열)과
   * 같아야 한다. 같은 열에 sortKey 를 함께 두면 serverSort 를 주는 표에서는 서버 정렬이, 주지 않는 표에서는 현재 페이지 정렬이 된다.
   */
  serverSortKey?: string;
  /**
   * [2026-11-14] 머리 글자를 화면에서만 숨긴다(아이콘 단추 열 등). 화면 낭독기에는 `header` 가 머리칸 이름으로 읽힌다 — 빈 머리칸은
   * axe `empty-table-header` 에 걸리고 어느 열인지 알 수 없다. 좁은 화면 카드에서는 열 이름 칸을 두지 않아 값이 카드 폭을 다 쓴다.
   */
  hideHeader?: boolean;
}

/** 서버 정렬 상태(Wave 4). sortBy 가 없으면 서버 기본 순서다. */
export interface ServerSortState {
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}

/** 머리글을 누를 때의 다음 서버 정렬 — 기본 → 오름차순 → 내림차순 → 기본(클라이언트 정렬과 같은 순환). */
export function nextServerSort(current: ServerSortState, key: string): ServerSortState {
  if (current.sortBy !== key) return { sortBy: key, sortDir: 'asc' };
  if (current.sortDir !== 'desc') return { sortBy: key, sortDir: 'desc' };
  return {};
}

const SORT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareSortValues(a: unknown, b: unknown): number {
  const aEmpty = a === null || a === undefined;
  const bEmpty = b === null || b === undefined;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  if (typeof a === 'number' && typeof b === 'number') {
    const aNaN = Number.isNaN(a);
    const bNaN = Number.isNaN(b);
    if (aNaN && bNaN) return 0;
    if (aNaN) return 1;
    if (bNaN) return -1;
    return a - b;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return Number(a) - Number(b);
  }
  return SORT_COLLATOR.compare(String(a), String(b));
}

interface BulkAction<T> {
  label: string;
  icon?: React.ReactNode;
  variant?: 'default' | 'destructive' | 'outline';
  disabled?: boolean;
  ariaBusy?: boolean;
  pendingLabel?: string;
  onClick: (selectedItems: T[]) => void;
}

interface StandardDataTableBaseProps<T> {
  columns: Column<T>[];
  data: T[];
  /** 스크린리더가 같은 화면의 여러 표를 구분할 수 있는 이름. */
  accessibleLabel?: string;
  loading?: boolean;
  emptyMessage?: string;
  enableSelection?: boolean;
  /**
   * [2026-10-01] 행 선택 체크박스의 이름. 종전에는 모든 행이 '항목 선택' 이라 스크린리더로는 일괄 삭제할 대상을
   * 구분할 수 없었다. 주지 않으면 첫 열의 값(문자열·숫자)으로, 그것도 없으면 행 순번으로 이름을 짓는다.
   */
  selectionLabel?: (item: T, index: number) => string;
  /**
   * [2026-10-23 ADR-0040 §5.4] 선택이 속한 범위(opt-in). 표는 선택을 페이지·적용 검색어에 묶는데, 표 밖의 조회 조건(상태 select 등)이나
   * 일괄 처리 성공은 그 범위에 없다 — 조건이 바뀌어도 남은 행과 겹치는 선택이 살아남았다. 이 값이 바뀐 첫 렌더부터 선택이 빈다(페이지
   * 범위와 같은 방식). 주지 않으면 동작이 종전과 같다.
   */
  selectionScope?: string;
  /**
   * 선택 수가 바뀔 때 부르는 알림(opt-in). 조건이 바뀌어 선택이 풀렸다고 화면이 알리려면 직전 선택 수를 알아야 한다 — 렌더 중에 부모
   * 상태를 바꾸지 않도록 effect 에서 부른다. 주지 않으면 아무것도 부르지 않는다.
   */
  onSelectionCountChange?: (count: number) => void;
  bulkActions?: BulkAction<T>[];
  keyField?: keyof T;
  className?: string;
  /** ErrorStateDisplay와 동일하게 문자열·axios 오류·Error를 모두 전달할 수 있다. */
  error?: unknown;
  onRetry?: () => void;
  pagination?: StandardDataTablePaginationOptions;
  search?: {
    placeholder?: string;
    onSearch: (keyword: string) => void;
    /**
     * 외부에서 검색어를 주입/초기화할 때 사용(URL 쿼리·필터 리셋 등).
     * 값이 바뀌면 내부 입력값이 동기화된다. 미지정 시 컴포넌트 내부 상태로 동작(기존 계약).
     */
    value?: string;
    /** 지우기 버튼 동작. 미지정 시 onSearch('') 로 대체된다. */
    onClear?: () => void;
  };
  stickyHeader?: boolean;
  rowTestId?: string;
  /**
   * [2026-10-05] 남은 높이 채움(opt-in, 카탈로그 §4 'fill 셸'). true 이면 업무면 fill 조건(globals.css `work-fill` — 폭 lg
   * 이상 · 높이 600px 이상 · screen)에서 표 스크롤 상자가 `max-h-[700px]` 대신 부모가 준 남은 높이를 채운다. 부모는 세로
   * flex 여야 한다(WorkListPage `fill` 의 콘텐츠 영역, MasterDetailPage `fill` 의 칸 등). 고정 머리글(stickyHeader)과
   * 넘칠 때만 붙는 이름 있는 스크롤 영역은 그대로다. 조건 안의 상한은 셸 높이(--work-fill-height)라 부모 사슬이 끊겨도 상자
   * 안에서 스크롤한다. 조건 밖에서는 기본과 같고(stickyHeader 면 700px 상자, 아니면 높이 제한 없음), 인쇄에서는 높이 제한 없이
   * 펼친다. 기본값 false 는 DOM·클래스가 한 글자도 달라지지 않는다.
   */
  fillHeight?: boolean;
  /**
   * [2026-10-05] 행 밀도(opt-in). 'work' 는 업무 표 행 토큰(--work-cell-px/py, 한 줄 행 ≈ 33px · compact ≈ 29px)을 써서
   * 권한 매트릭스·화면 목록처럼 조밀한 업무 그리드를 만든다. 표 아래 페이저 여백도 줄인다. 기본 'default' 는 --cell-px/py
   * 그대로다. ⚠ 이 prop 은 호출부가 고르므로 화면별 밀도 선택 경로가 될 수 있다 — 'work' 를 쓰는 곳은 업무 그리드 허용 목록
   * (work-screen-grammar-contract, 사유 필수)에 등재돼야 하며 목록 밖의 소비는 red 다(카탈로그 §4 '업무 표 행 토큰').
   */
  rowDensity?: 'default' | 'work';
  /**
   * [Wave 4 GAP-UI-001] 서버 정렬(opt-in). serverSortKey 를 단 열의 정렬을 서버에 맡긴다 — 표는 상태를 그리기만 하고, 바뀐 정렬을
   * onSortChange 로 알린다(조회 조건으로 다시 읽는 일은 화면이 한다). 주지 않으면 serverSortKey 는 무시되고 DOM 이 종전과 같다.
   */
  serverSort?: ServerSortState & { onSortChange: (next: ServerSortState) => void };
}

/** 행 밀도별 셀 패딩. 완전한 리터럴로 둔다(Tailwind 소스 스캔). */
const CELL_PAD_CLASS = {
  default: 'px-[var(--cell-px)] py-[var(--cell-py)]',
  work: 'px-[var(--work-cell-px)] py-[var(--work-cell-py)]',
} as const;

export type RowActionLabel<T> = string | ((item: T, index: number) => string);

/**
 * 행 작업이 있으면 호출부가 실제 intent를 명시해야 한다. 선택·토글을 "상세 보기"로
 * 오표기하지 않도록 onRowClick과 rowActionLabel을 타입 단계에서 함께 묶는다.
 */
type StandardDataTableRowActionProps<T> =
  | {
      onRowClick: (item: T) => void;
      /** 단추의 접근 이름. 어느 행인지까지 말한다(예: '홍길동 상세 열기'). */
      rowActionLabel: RowActionLabel<T>;
      /**
       * 단추에 보이는 글자. 접근 이름은 행 이름을 담아 길어서, 그대로 그리면 동작 칸이 다른 열을 밀어낸다.
       * 이름 안에 든 짧은 동사구만 넘긴다(예: '상세 열기'). 생략하면 접근 이름을 그대로 그린다.
       */
      rowActionText?: RowActionLabel<T>;
    }
  | {
      onRowClick?: undefined;
      rowActionLabel?: never;
      rowActionText?: never;
    };

export type StandardDataTableProps<T> = StandardDataTableBaseProps<T> & StandardDataTableRowActionProps<T>;

interface DataRowProps<T extends object> {
  item: T;
  columns: Column<T>[];
  isSelected: boolean;
  index: number;
  enableSelection: boolean;
  onToggle: () => void;
  onRowClick?: (item: T) => void;
  rowActionLabel?: string;
  rowActionText?: string;
  rowTestId?: string;
  selectionLabel: string;
  cellPadClass: string;
}

function renderCell<T extends object>(column: Column<T>, item: T, index: number): React.ReactNode {
  return typeof column.accessor === 'function'
    ? column.accessor(item, index)
    : item[column.accessor] as React.ReactNode;
}

/** 행 체크박스의 기본 이름 — 첫 열 값이 문자열·숫자면 그것으로, 아니면 행 순번으로 짓는다. */
function defaultSelectionLabel<T extends object>(columns: Column<T>[], item: T, index: number): string {
  for (const column of columns) {
    if (typeof column.accessor === 'function') continue;
    const value = item?.[column.accessor];
    if ((typeof value === 'string' && value.trim()) || typeof value === 'number') return `${String(value).trim()} 선택`;
  }
  return `${index + 1}번째 항목 선택`;
}

function resolveRowActionLabel<T extends object>(
  label: RowActionLabel<T> | undefined,
  item: T,
  index: number,
): string {
  const resolved = typeof label === 'function' ? label(item, index) : label;
  return resolved?.trim() || `${index + 1}번째 항목 작업`;
}

/**
 * 보이는 글자는 접근 이름 안에 그대로 들어 있어야 한다(WCAG 2.5.3 — 보이는 글자로 부르는 음성 명령이 이름과 맞아야 한다).
 * 호출부가 준 글자가 이름의 일부가 아니면 이름 전체를 그려 그 관계를 지킨다.
 */
function resolveRowActionText<T extends object>(
  text: RowActionLabel<T> | undefined,
  label: string,
  item: T,
  index: number,
): string {
  const resolved = (typeof text === 'function' ? text(item, index) : text)?.trim();
  return resolved && label.includes(resolved) ? resolved : label;
}

function DataRowComponent<T extends object>({
  item,
  columns,
  isSelected,
  index,
  enableSelection,
  onToggle,
  onRowClick,
  rowActionLabel,
  rowActionText,
  rowTestId,
  selectionLabel,
  cellPadClass,
}: DataRowProps<T>) {
  if (!item) return null;

  return (
    <tr
      role="row"
      data-testid={rowTestId}
      className={cn(
        "group transition-all duration-300 focus-visible:outline-hidden focus-within:bg-muted/30 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset",
        isSelected ? "bg-primary/5" : "hover:bg-muted/40"
      )}
    >
      {enableSelection && (
        <td role="cell" className={`${cellPadClass} text-center`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Checkbox
            checked={isSelected}
            onCheckedChange={onToggle}
            aria-label={selectionLabel}
          />
        </td>
      )}
      {columns.map((column, colIdx) => (
        <td
          role="cell"
          key={`row-cell-${colIdx}`}
          // md 미만에서 thead 가 시각적으로 숨겨지므로 각 셀이 자기 열 이름을 스스로 보여줘야 한다.
          // 문자열 header 만 라벨로 쓴다(ReactNode header 는 CSS content 로 표현할 수 없다). 머리 글자를 숨긴 열은
          // 라벨을 내지 않는다 — 빈 라벨은 globals.css 의 :not([data-label]) 에 걸리지 않아 카드에 빈 라벨 칸이 남는다.
          data-label={typeof column.header === 'string' && !column.hideHeader ? column.header : undefined}
          className={cn(
            `${cellPadClass} text-[length:var(--font-size-body)] leading-5 font-normal text-foreground/80 tracking-tight transition-colors group-hover:text-foreground`,
            column.className
          )}
        >
          <div className="outline-none">
            {renderCell(column, item, index)}
          </div>
        </td>
      ))}
      {onRowClick && (
        <td role="cell" className={`${cellPadClass} text-right`}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={rowActionLabel}
            onClick={() => onRowClick(item)}
          >
            {rowActionText ?? rowActionLabel}
          </Button>
        </td>
      )}
    </tr>
  );
}

// React.memo 의 기본 선언은 제네릭 함수의 T 를 unknown 으로 지운다. 구현 시그니처를
// 다시 노출해 columns/data/onRowClick 이 같은 행 타입으로 끝까지 결속되게 한다.
const DataRow = memo(DataRowComponent) as typeof DataRowComponent;

export function StandardDataTable<T extends object>({
  columns,
  data,
  accessibleLabel = "데이터 목록",
  loading,
  onRowClick,
  rowActionLabel,
  rowActionText,
  emptyMessage = "데이터가 없습니다.",
  enableSelection = false,
  selectionLabel,
  selectionScope,
  onSelectionCountChange,
  bulkActions = [],
  keyField: keyFieldProp,
  className,
  error = null,
  onRetry,
  pagination,
  search,
  stickyHeader = true,
  rowTestId,
  fillHeight = false,
  rowDensity = 'default',
  serverSort,
}: StandardDataTableProps<T>) {

  const cellPadClass = CELL_PAD_CLASS[rowDensity];
  const keyField = (keyFieldProp ?? ('id' as keyof T)) as keyof T;

  const [searchKeyword, setSearchKeyword] = useState(search?.value ?? "");
  /** 실제로 서버/상위에 제출된 검색어 (빈 결과 문구·선택 초기화 기준) */
  const [appliedKeyword, setAppliedKeyword] = useState(search?.value ?? "");

  // 외부 주입값(search.value) 변화를 내부 입력값에 동기화 — 렌더 중 조정 패턴(effect 불필요)
  const externalKeyword = search?.value;
  const [syncedKeyword, setSyncedKeyword] = useState(externalKeyword);
  if (externalKeyword !== syncedKeyword) {
    setSyncedKeyword(externalKeyword);
    setSearchKeyword(externalKeyword ?? "");
    setAppliedKeyword(externalKeyword ?? "");
  }

  const currentPage = pagination?.currentPage;

  // 받은 행이 어느 쪽의 것인지 기억한다 — 행 배열(참조)이 바뀐 렌더의 쪽 서명(쪽 번호·쪽 크기)이 그 행의 쪽이다. 쪽을 옮기는 동안
  //   목록 조회는 직전 쪽 응답을 같은 참조로 자리표시하므로(keepPreviousPageData), 서명이 다르면 직전 쪽 행을 보이는 중이다.
  //   서버 정렬은 서명에 넣지 않는다. 렌더 중 조정이라 서명과 행이 함께 바뀐 렌더(캐시에 있는 쪽)에 한 박자도 켜지지 않는다.
  const pageSignature = pagination ? `${pagination.currentPage}:${pagination.pageSize ?? ''}` : undefined;
  const [rowsPage, setRowsPage] = useState({ data, signature: pageSignature });
  if (rowsPage.data !== data) {
    setRowsPage({ data, signature: pageSignature });
  }

  // keyField 미전달 경고 (개발 모드 전용, 1회만)
  const keyFieldWarnedRef = React.useRef(false);
  useEffect(() => {
    if (process.env.NODE_ENV === 'production' || keyFieldProp !== undefined || keyFieldWarnedRef.current) return;
    const rows = data || [];
    if (rows.length > 0) keyFieldWarnedRef.current = true;
    if (rows.length > 0 && rows.some(item => item && Reflect.get(item, 'id') === undefined)) {
      console.warn(
        '[StandardDataTable] keyField 가 지정되지 않아 기본값 "id" 를 사용하는데 데이터에 id 가 없습니다. ' +
        '행 key 와 선택 상태가 인덱스로 대체되어 정렬/페이지 이동 시 오작동할 수 있습니다. keyField 를 명시하세요.'
      );
    } else if (enableSelection && rows.length > 0) {
      console.warn('[StandardDataTable] enableSelection 사용 시 keyField 를 명시하는 것을 권장합니다(현재 기본값 "id").');
    }
  }, [keyFieldProp, data, enableSelection]);

  const { selectedIds, selectedItems, headerChecked, toggleAll, toggleOne, clearSelection } = useStandardTableSelection({
    data,
    keyField,
    currentPage,
    appliedKeyword,
    selectionScope,
    onSelectionCountChange,
  });

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedKeyword(searchKeyword);
    search?.onSearch(searchKeyword);
  };

  const handleSearchClear = () => {
    setSearchKeyword("");
    setAppliedKeyword("");
    if (search?.onClear) search.onClear();
    else search?.onSearch("");
  };

  // G15 문구는 공용 관문(emptyResultMessage) 하나가 만든다. 검색 조건 안내는 이 표가 소유한
  //   검색어가 실제로 적용됐을 때만 붙인다 — 검색이 없는 표의 빈 목록을 검색 결과 없음으로 읽히게 하지 않는다.
  const appliedSearchKeyword = search ? appliedKeyword : '';
  const resolvedEmptyMessage = emptyResultMessage(appliedSearchKeyword, emptyMessage);
  const emptyDescription = appliedSearchKeyword.trim()
    ? '검색 조건을 변경하거나 초기화한 뒤 다시 확인해 주세요.'
    : undefined;

  const totalPages = Math.max(pagination?.totalPages ?? 0, 0);

  // [2026-09-26 DIP C4] 마지막 페이지의 항목을 지워 그 페이지가 비면 마지막 페이지로 되돌린다.
  //   조회 중·오류일 때의 총 페이지는 초기값이라 되돌리지 않는다.
  usePageClamp({
    page: pagination?.currentPage,
    totalPages,
    ready: Boolean(pagination) && !loading && !error,
    onPageChange: pagination?.onPageChange,
  });
  /*
   * 정렬 단추의 title. [2026-10-05] 쪽이 하나뿐이라고 알면(pagination.totalPages ≤ 1) 정렬은 목록 전체에 걸리므로 '현재 페이지의
   * 행만 정렬합니다' 라고 말하지 않는다 — 종전에는 쪽 수와 무관하게 늘 그렇게 말해 페이저 고지(sortScopeIsPageOnly)와 반대 사실을
   * 말했다. 쪽 수를 모르는 표(pagination 미지정 — 바깥 페이저가 서버 쪽을 넘기는 소비자가 있다)는 종전대로 둔다.
   */
  const sortButtonTitle = pagination !== undefined && pagination.totalPages <= 1
    ? undefined
    : '현재 페이지의 행만 정렬합니다';

  /** 서버 정렬을 받는 열 — serverSort 가 있을 때만. */
  const serverSortColumns = serverSort ? columns.filter((column) => column.serverSortKey !== undefined) : [];

  const desktopScrollRegionProps = useOverflowRegion<HTMLDivElement>(`${accessibleLabel} 스크롤 영역`);

  const [clientSort, setClientSort] = useState<{ colIdx: number; dir: 'asc' | 'desc' } | null>(null);
  const hasAnyClientSort = columns.some((column) => column.sortKey !== undefined);
  /**
   * 정렬이 **현재 페이지 안에서만** 동작하는 상태인지.
   *
   * 정렬은 클라이언트 정렬이라 서버가 내려준 이 페이지의 행만 재배열한다. 그런데 화면에는
   * 정렬 화살표와 `aria-sort` 만 보이므로, 여러 페이지짜리 결과에서 사용자는 **전체가 정렬됐다**고
   * 읽는다. 로그 조사처럼 "가장 최근 것부터" 를 전제로 판단하는 화면에서 이 오해는 결론을 바꾼다.
   * 서버 정렬 열로 목록 전체를 정렬하는 동안에는 말하지 않는다 — 머리글 title('목록 전체를 정렬합니다')과 맞춘다.
   */
  const sortScopeIsPageOnly = columns.some((column) => column.sortKey !== undefined && !(serverSort && column.serverSortKey))
    && (clientSort !== null || !serverSortColumns.some((column) => column.serverSortKey === serverSort?.sortBy))
    && pagination !== undefined
    && pagination.totalPages > 1;

  const tableData = useMemo(() => data ?? [], [data]);
  const getRowId = useCallback(
    (item: T, index: number) => String(item?.[keyField] ?? index),
    [keyField],
  );
  const tableRows = useMemo(() => {
    const mapped = tableData.map((original, idx) => ({
      id: getRowId(original, idx),
      original,
      idx,
    }));
    const activeKey = clientSort ? columns[clientSort.colIdx]?.sortKey : undefined;
    if (!clientSort || activeKey === undefined) {
      return mapped;
    }
    const factor = clientSort.dir === 'desc' ? -1 : 1;
    return [...mapped].sort((left, right) => {
      const cmp = compareSortValues(left.original?.[activeKey], right.original?.[activeKey]);
      return cmp !== 0 ? cmp * factor : left.idx - right.idx;
    });
  }, [tableData, columns, clientSort, getRowId]);

  const toggleClientSort = (colIdx: number) => {
    // 현재 페이지 정렬로 바꾸면 서버 정렬을 푼다 — 두 정렬 표시가 함께 남지 않게(좁은 화면 선택기와 같다).
    if (serverSort?.sortBy) serverSort.onSortChange({});
    setClientSort((prev) => {
      if (!prev || prev.colIdx !== colIdx) return { colIdx, dir: 'asc' };
      if (prev.dir === 'asc') return { colIdx, dir: 'desc' };
      return null;
    });
  };
  /*
    [2026-10-01] 스켈레톤은 보일 행이 없을 때만 그린다(카탈로그 G15 직전 결과 유지). 종전에는 페이지를 넘길 때마다
    이미 보이던 행을 스켈레톤으로 바꿔 표가 깜빡이고 읽던 자리를 잃었다. 다시 불러오는 동안은 표의 aria-busy 와
    '불러오는 중' 상태 문장이 알린다.
  */
  const showSkeleton = Boolean(loading) && tableRows.length === 0;
  const rowsShown = tableRows.length > 0 && !error;
  const showingPreviousPageRows = pagination !== undefined && rowsPage.signature !== pageSignature && rowsShown;
  const refreshing = Boolean(loading) || showingPreviousPageRows;
  // 갱신 중 문장은 하나만 둔다 — 행이 보이고 페이저에 자리가 있으면 페이저에 보이게, 아니면(스켈레톤 등) 표 안에 sr-only 로.
  //   accessibleLabel 은 받침 유무가 섞인 동적 이름이라 조사를 붙이지 않는다.
  const busyLabel = `${accessibleLabel} 불러오는 중…`;
  const busyInPager = refreshing && rowsShown && pagination !== undefined
    && pagerHasBusyLabelSlot(pagination, rowDensity === 'work');

  return (
    <div className={cn(
      rowDensity === 'work' ? "space-y-3" : "space-y-6",
      // 남은 높이 채움: 이 루트가 부모의 남은 높이를 받고(세로 flex), 아래 스크롤 상자가 다시 그 남은 높이를 받는다.
      fillHeight && WORK_FILL_REGION_CLASS,
      className,
    )}>
      {/* Search Bar integration if provided */}
      {search && (
        <form onSubmit={handleSearchSubmit} role="search" className="relative group max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground/50 group-focus-within:text-primary transition-colors" aria-hidden="true" />
          <Input
            placeholder={search.placeholder || "검색어 입력..."}
            className="pl-12 pr-28 rounded-lg border-2 bg-card ring-offset-0 focus:ring-4 focus:ring-primary/5 transition-all font-bold text-sm h-[var(--filter-control-h)]"
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            aria-label="데이터 검색"
          />
          <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {searchKeyword.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="rounded-lg text-muted-foreground hover:text-foreground"
                onClick={handleSearchClear}
                aria-label="검색어 지우기"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </Button>
            )}
            <Button type="submit" size="sm" className="px-3 rounded-lg text-xs font-bold tracking-wider">
              검색
            </Button>
          </div>
        </form>
      )}

      {/* Inline Bulk Action Bar — WorkListPage §A1 업무 화면 밀도 규범에 맞춘 인라인 일괄 작업 툴바 */}
      {enableSelection && selectedIds.size > 0 && (
        <div
          className="flex flex-col sm:flex-row items-center justify-between gap-3 p-2.5 sm:px-4 sm:py-2 rounded-lg border border-primary/20 bg-primary/5 text-card-foreground"
          role="toolbar"
          aria-label="선택 항목 일괄 작업"
        >
          <div className="flex flex-wrap items-center gap-3 sm:gap-4 w-full sm:w-auto">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground shrink-0">
              <span>선택 항목</span>
              <span className="text-sm font-bold text-foreground">{selectedIds.size}</span>
              <span>개</span>
            </div>

            <div className="hidden sm:block h-4 w-px bg-border" aria-hidden="true" />

            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              {bulkActions.map((action, idx) => (
                <Button
                  key={`bulk-action-${idx}`}
                  variant={action.variant ?? 'default'}
                  size="sm"
                  className="px-3 rounded-md text-xs font-medium gap-1.5 whitespace-nowrap"
                  onClick={() => action.onClick(selectedItems)}
                  disabled={action.disabled}
                  aria-busy={action.ariaBusy || undefined}
                >
                  {action.icon && <span className="shrink-0">{action.icon}</span>}
                  {action.ariaBusy && action.pendingLabel ? action.pendingLabel : action.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="shrink-0 w-full sm:w-auto text-right">
            <Button
              variant="ghost"
              size="sm"
              onClick={clearSelection}
              aria-label={`선택한 ${selectedIds.size}개 항목 전체 해제`}
              className="px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              전체 해제
            </Button>
          </div>
        </div>
      )}

      {/* 단일 표 트리 — 뷰포트 전환은 CSS 만 담당한다(ADR-0006).
          종전에는 이 블록(hidden md:block)과 모바일 카드 블록(md:hidden)이 **형제로 항상 함께 렌더**돼
          accessor 가 행×열마다 2회 실행되고 accessor 가 만든 testid·aria-label 이 2벌씩 생겼다.
          md 미만 카드 표현은 globals.css 의 `.standard-data-table-responsive` 규칙이 담당한다. */}
      <div className={cn(
        "block w-full rounded-md border border-border bg-card relative focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        stickyHeader ? "max-h-[700px] overflow-auto" : "overflow-x-auto overflow-y-hidden",
        // 남은 높이 채움은 조건(work-fill) 안에서만 바뀐다 — 조건 밖은 기본과 같다(stickyHeader 를 끈 표는 지금처럼 높이 제한
        //   없이 페이지가 스크롤한다). 조건 안에서는 남은 높이를 채우려 세로 스크롤을 켜고, 상한은 셸 높이다(WORK_FILL_SCROLL_CLASS).
        fillHeight && !stickyHeader && 'work-fill:overflow-y-auto',
        fillHeight && WORK_FILL_SCROLL_CLASS,
        // 고정 머리글 밑으로 포커스한 행이 숨지 않게 상자 안 스크롤 여백을 머리글 높이만큼 둔다(WCAG 2.2 2.4.11).
        //   fill 셸에서는 페이지가 스크롤하지 않아 주 스크롤이 이 상자 하나다. 조건 밖의 동작은 기본과 같게 둔다.
        fillHeight && stickyHeader && (rowDensity === 'work' ? 'work-fill:scroll-pt-10' : 'work-fill:scroll-pt-16'),
      )}
        data-slot="standard-data-table-scroll-region"
        {...desktopScrollRegionProps}
      >
        <div className="w-full">
          {/* 로딩 스켈레톤은 aria-hidden 이라 보조기술에는 빈 표로 읽혔다 — 진행 상태를 말한다. */}
          {refreshing && !busyInPager ? <p role="status" className="sr-only">{busyLabel}</p> : null}
          {/* [2026-10-01] 좁은 화면(md 미만)에서는 머리글 행을 숨기고 그 안의 컨트롤을 탭 순서에서 뺀다(globals.css) —
              보이지 않는 포커스 정지점이었다. 대신 카드 위에 보이는 전체 선택·정렬을 한 번 둔다. 데이터가 아니라 컨트롤이라
              단일 DOM 원칙(ADR-0006)과 부딪히지 않는다. */}
          {(enableSelection || hasAnyClientSort || serverSortColumns.length > 0) && tableRows.length > 0 ? (
            <div className="standard-data-table-narrow-controls flex-wrap items-center gap-3 border-b border-border px-3 py-2">
              {enableSelection ? (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={headerChecked} onCheckedChange={toggleAll} />
                  전체 선택
                </label>
              ) : null}
              {hasAnyClientSort || serverSortColumns.length > 0 ? (
                <label className="flex items-center gap-2 text-sm">
                  정렬 기준
                  <NativeSelect
                    className="h-[var(--control-h-sm)] px-2 text-sm"
                    value={(() => {
                      if (serverSort?.sortBy && serverSortColumns.some((c) => c.serverSortKey === serverSort.sortBy)) {
                        return `server:${serverSort.sortBy}:${serverSort.sortDir ?? 'asc'}`;
                      }
                      if (clientSort && columns[clientSort.colIdx]?.sortKey !== undefined) {
                        return `col-${clientSort.colIdx}:${clientSort.dir}`;
                      }
                      return '';
                    })()}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value.startsWith('server:')) {
                        const [, key, direction] = value.split(':');
                        setClientSort(null);
                        serverSort?.onSortChange({ sortBy: key, sortDir: direction === 'desc' ? 'desc' : 'asc' });
                        return;
                      }
                      const [id, direction] = value.split(':');
                      if (serverSort?.sortBy) serverSort.onSortChange({});
                      if (!id || !id.startsWith('col-')) { setClientSort(null); return; }
                      const colIdx = Number(id.slice(4));
                      setClientSort(Number.isInteger(colIdx) ? { colIdx, dir: direction === 'desc' ? 'desc' : 'asc' } : null);
                    }}
                  >
                    <option value="">정렬 안 함</option>
                    {columns.map((column, idx) => {
                      if (typeof column.header !== 'string') return null;
                      if (serverSort && column.serverSortKey) {
                        return [
                          <option key={`server:${column.serverSortKey}:asc`} value={`server:${column.serverSortKey}:asc`}>{`${column.header} 오름차순`}</option>,
                          <option key={`server:${column.serverSortKey}:desc`} value={`server:${column.serverSortKey}:desc`}>{`${column.header} 내림차순`}</option>,
                        ];
                      }
                      if (column.sortKey === undefined) return null;
                      return [
                        <option key={`col-${idx}:asc`} value={`col-${idx}:asc`}>{`${column.header} 오름차순`}</option>,
                        <option key={`col-${idx}:desc`} value={`col-${idx}:desc`}>{`${column.header} 내림차순`}</option>,
                      ];
                    })}
                  </NativeSelect>
                </label>
              ) : null}
            </div>
          ) : null}
          <table
            role="table"
            aria-busy={refreshing || undefined}
            className={cn(
              "w-full text-sm text-left border-collapse standard-data-table-responsive",
              stickyHeader && "table-sticky-header"
            )}
          >
            <caption className="sr-only">{accessibleLabel}</caption>
            <thead role="rowgroup" className="relative z-20">
              <tr role="row" className="bg-muted/80 backdrop-blur-xl border-b-2 border-border/80">
                {enableSelection && (
                  <th className={`${cellPadClass} w-16 text-center`} scope="col" aria-label="전체 항목 선택">
                    <Checkbox
                      checked={headerChecked}
                      onCheckedChange={toggleAll}
                      aria-label="전체 항목 선택"
                    />
                  </th>
                )}
                {columns.map((column, idx) => {
                  const serverKey = serverSort ? column.serverSortKey : undefined;
                  const hasClientSort = column.sortKey !== undefined;
                  const canSort = serverKey !== undefined || hasClientSort;
                  const sortDirection = serverKey !== undefined
                    ? (serverSort?.sortBy === serverKey ? (serverSort.sortDir ?? 'asc') : false)
                    : hasClientSort && clientSort?.colIdx === idx ? clientSort.dir : false;
                  return (
                    <th
                      key={`header-${idx}`}
                      className={cn(
                        `${cellPadClass} font-semibold text-foreground text-xs whitespace-nowrap`,
                        column.className
                      )}
                      scope="col"
                      aria-label={typeof column.header === 'string' && column.header ? column.header : '열'}
                      // aria-sort 는 정렬 가능한 th 에만 둔다(none|ascending|descending).
                      aria-sort={canSort
                        ? (sortDirection === 'asc' ? 'ascending' : sortDirection === 'desc' ? 'descending' : 'none')
                        : undefined}
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={serverKey !== undefined
                            ? () => {
                                if (!serverSort) return;
                                setClientSort(null);
                                serverSort.onSortChange(nextServerSort(serverSort, serverKey));
                              }
                            : () => toggleClientSort(idx)}
                          // 서버 페이지네이션은 그대로다 — 정렬 범위를 정직하게 문서화한다(쪽이 하나면 말하지 않는다).
                          // 서버 정렬 열은 목록 전체를 정렬하므로 현재 페이지 고지를 하지 않는다.
                          title={serverKey !== undefined ? '목록 전체를 정렬합니다' : sortButtonTitle}
                          className="inline-flex items-center gap-2 font-semibold text-foreground transition-colors hover:text-primary focus-visible:outline-hidden rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {column.hideHeader ? <span className="sr-only">{column.header}</span> : column.header}
                          {sortDirection === 'asc' ? (
                            <ArrowUp className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                          ) : sortDirection === 'desc' ? (
                            <ArrowDown className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                          ) : (
                            <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground/70" aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-2">
                          {column.hideHeader ? <span className="sr-only">{column.header}</span> : column.header}
                        </div>
                      )}
                    </th>
                  );
                })}
                {onRowClick && (
                  <th className={`${cellPadClass} text-right`} scope="col">
                    <span className="sr-only">행 작업</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody role="rowgroup" className="divide-y divide-border/40">
              {showSkeleton ? (
                Array.from({ length: pagination?.pageSize ?? 5 }).map((_, i) => (
                  // 로딩 스켈레톤은 순수 장식이므로 접근성 트리에서 제외한다(중복 낭독 방지).
                  <tr key={`loading-row-${i}`} className="animate-pulse" aria-hidden="true">
                    {/* control-has-associated-label 은 빈 td 를 컨트롤로 오판한다. 이 행은 aria-hidden 장식이라 라벨 대상이 아니다. */}
                    {/* eslint-disable-next-line jsx-a11y/control-has-associated-label */}
                    {enableSelection ? <td role="presentation" className={`${cellPadClass} text-center`}><div className="w-5 h-5 bg-muted rounded m-auto opacity-50" /></td> : null}
                    {columns.map((_, j) => (
                      // eslint-disable-next-line jsx-a11y/control-has-associated-label
                      <td key={`loading-cell-${j}`} role="presentation" className={cellPadClass}>
                        <div className="h-4 bg-muted/40 rounded-lg w-3/4" />
                      </td>
                    ))}
                    {onRowClick ? (
                      // eslint-disable-next-line jsx-a11y/control-has-associated-label
                      <td role="presentation" className={cellPadClass}><div className="h-8 w-20 bg-muted/40 rounded-lg ml-auto" /></td>
                    ) : null}
                  </tr>
                ))
              ) : error ? (
                <tr>
                  <td colSpan={columns.length + (enableSelection ? 1 : 0) + (onRowClick ? 1 : 0)} className="px-[var(--cell-px)] py-10 text-center">
                    <ErrorStateDisplay error={error} onRetry={onRetry} />
                  </td>
                </tr>
              ) : (data || []).length === 0 ? (
                <tr>
                  <td colSpan={columns.length + (enableSelection ? 1 : 0) + (onRowClick ? 1 : 0)} className="px-[var(--cell-px)] py-10 text-center" data-testid="empty-table-msg">
                    <EmptyStateDisplay message={resolvedEmptyMessage} description={emptyDescription} />
                  </td>
                </tr>
              ) : (
                // TanStack row model 이 표시 순서(정렬 반영)와 row id(keyField→getRowId)를 소유한다.
                // index 는 표시 위치다 — 정렬이 없으면 종전 data 인덱스와 동일하다.
                tableRows.map((row, displayIdx) => {
                  const item = row.original;
                  if (!item) return null;
                  const actionLabel = resolveRowActionLabel(rowActionLabel, item, displayIdx);
                  return (
                    <DataRow
                      key={`row-${row.id}`}
                      item={item}
                      columns={columns}
                      index={displayIdx}
                      isSelected={selectedIds.has(item?.[keyField])}
                      enableSelection={enableSelection}
                      onToggle={() => toggleOne(item?.[keyField])}
                      onRowClick={onRowClick}
                      rowActionLabel={actionLabel}
                      rowActionText={resolveRowActionText(rowActionText, actionLabel, item, displayIdx)}
                      rowTestId={rowTestId}
                      selectionLabel={selectionLabel ? selectionLabel(item, displayIdx) : defaultSelectionLabel(columns, item, displayIdx)}
                      cellPadClass={cellPadClass}
                    />
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {pagination ? (
        <StandardDataTablePagination
          pagination={pagination}
          compact={rowDensity === 'work'}
          sortScopeIsPageOnly={sortScopeIsPageOnly}
          busyLabel={busyInPager ? busyLabel : undefined}
        />
      ) : null}
    </div>
  );
}
