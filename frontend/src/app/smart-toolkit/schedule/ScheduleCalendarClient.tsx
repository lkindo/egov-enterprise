'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar } from '@/components/ui/calendar';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { MyAttendanceBadge, ScheduleDetail, ScheduleWhen, useScheduleDetail } from '@/components/business/schedule/ScheduleDetail';
import { ScheduleCreateDialog } from '@/components/business/schedule/ScheduleCreateDialog';
import { ScheduleDeleteDialog, ScheduleEditDialog, useScheduleEditor } from '@/components/business/schedule/ScheduleEditor';
import { distinctOccurrences, isMySchedule } from '@/components/business/schedule/schedule-view';
import { SCHEDULE_SCOPE_LABEL, officialScheduleLabel } from '@/components/business/schedule/schedule-time';
import { useWorkHubTabStrip } from '@/components/business/work-hub/work-hub-tabs';
import { getDeptScheduleMonthList } from '@/services/business/schedule/deptScheduleService';
import type { DeptSchedule } from '@/types/business/schedule';
import {
  formatKoreanMonthDayWeekday,
  formatKoreanYearMonth,
  formatYmCompact,
  formatYmdCompact,
} from '@/lib/date-format';
import { scheduleSpanDates } from '@/lib/date/schedule-span';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { SCHEDULE_LIST_ROOT, invalidateSchedules } from './schedule-query-keys';

/**
 * 일정 화면(/smart-toolkit/schedule, 업무 허브 분해 W1).
 *
 * 종전에는 업무 관리·업무 보고·일정 세 라우트가 업무 허브 클라이언트 하나를 탭 상태로 공유했다. 이제 이 화면은 일정 기능 경로에만
 * 있고, 탭 줄은 core 도우미(useWorkHubTabStrip)가 준다. 달력·월 조회·일정 표·일정 모달·삭제·미저장 가드는 분해 전 업무 허브의 일정
 * 부분을 줄 단위로 옮겼다.
 */
interface ScheduleCalendarClientProps {
  /** 서버가 Asia/Seoul 기준으로 계산한 yyyyMMdd. SSR과 첫 클라이언트 렌더가 같은 날짜를 쓴다. */
  initialYmd: string;
}

const ROUTE = '/smart-toolkit/schedule';

type ScheduleScopeFilter = 'all' | '2' | '1' | '3' | 'attending' | 'created' | 'managing';

const SCHEDULE_CALENDAR_DEFAULTS = {
  scheduleScope: 'all',
  showDepartment: 'on',
  showCompany: 'on',
  searchKeyword: '',
};

const SCHEDULE_SCOPE_FILTER_OPTIONS: ReadonlyArray<{ value: ScheduleScopeFilter; label: string }> = [
  { value: 'all', label: '전체' },
  { value: '2', label: '개인 범위' },
  { value: '1', label: '부서' },
  { value: '3', label: '전사' },
  { value: 'created', label: '내가 등록' },
  { value: 'managing', label: '내가 담당' },
  { value: 'attending', label: '참석 요청' },
];

function normalizeScheduleScope(value: string): ScheduleScopeFilter {
  return value === '1' || value === '2' || value === '3' || value === 'created' || value === 'managing' || value === 'attending' ? value : 'all';
}

function scheduleScopeFilterLabel(value: ScheduleScopeFilter): string {
  return SCHEDULE_SCOPE_FILTER_OPTIONS.find((option) => option.value === value)?.label ?? '전체';
}

/** 일정 날짜 컬럼(schdlBgngYmd/schdlEndYmd)은 varchar(8) 'yyyyMMdd' 다. */
function parseYmd(ymd?: string | null): Date | null {
  if (!ymd || ymd.length < 8) return null;
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6));
  const d = Number(ymd.slice(6, 8));
  if (!y || !m || !d) return null;
  const parsed = new Date(y, m - 1, d);
  return parsed.getFullYear() === y && parsed.getMonth() === m - 1 && parsed.getDate() === d
    ? parsed
    : null;
}

export default function ScheduleCalendarClient({ initialYmd }: ScheduleCalendarClientProps) {
  const queryClient = useQueryClient();
  const tabs = useWorkHubTabStrip(ROUTE);
  const { user, loading: permissionPending } = useAuth();
  const canReadSchedules = canPermission(user, 'SCHEDULE_READ');
  // 등록 단추는 등록 기능 권한으로 보인다. 수정·삭제는 서버가 준 값(editable·deletable)과 기능 권한을 함께 본다(useScheduleEditor).
  const canCreateSchedule = canPermission(user, 'SCHEDULE_CREATE');
  const authKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canReadSchedules ? '1' : '0'}`;
  const [prevAuthKey, setPrevAuthKey] = useState(authKey);

  // 표시 기준 월·선택 날짜는 진입 시 항상 오늘 기준으로 시작하고, 구분·검색어만 탭 세션에 둔다.
  const initialDate = parseYmd(initialYmd);
  if (!initialDate) {
    throw new Error(`ScheduleCalendarClient initialYmd는 yyyyMMdd 실재 날짜여야 합니다: ${initialYmd}`);
  }
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [currentDate, setCurrentDate] = useState(initialDate);
  // 캘린더에서 선택한 날짜(미선택 시 그 달 전체 일정을 목록에 보여준다).
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(undefined);
  const [listState, updateListState] = useSessionListState('schedule-calendar-list', SCHEDULE_CALENDAR_DEFAULTS);
  const scheduleScope = normalizeScheduleScope(listState.scheduleScope);
  const { searchKeyword } = listState;
  const showDepartment = listState.showDepartment !== 'off';
  const showCompany = listState.showCompany !== 'off';
  const loginId = user?.id;
  const hiddenScope = scheduleScope === '1' && !showDepartment ? '부서'
    : scheduleScope === '3' && !showCompany ? '전사' : null;
  const mineOnly = !showDepartment && !showCompany;
  const limitedView = !showDepartment || !showCompany;
  const trimmedKeyword = searchKeyword.trim().toLowerCase();
  const [detailSchedule, setDetailSchedule] = useState<DeptSchedule | null>(null);
  if (prevAuthKey !== authKey) {
    setPrevAuthKey(authKey);
    // 조회 권한 회수·사용자/버전 변경 시 조회해서 연 상세 창을 즉시 닫는다. 수정 창은 useScheduleEditor 가 닫는다.
    setDetailSchedule(null);
  }
  // 전사 일정은 일정 수정 대행 권한 보유자만 만들고 고친다. 표시 판정일 뿐이고 서버가 막는다.
  const canShareCompanyWide = canPermission(user, 'SCHEDULE_UPDATE_ALL');
  // 상세 창의 제목과 수정 단추도 다시 읽은 상세를 따른다 — 볼 수 없게 된 일정의 이름을 목록 행으로 계속 보이지 않는다.
  const { schedule: shownDetail } = useScheduleDetail(detailSchedule?.schdlSn ?? null, detailSchedule);
  const refresh = () => invalidateSchedules(queryClient);
  const editor = useScheduleEditor({ onChanged: refresh });
  // 등록 창을 열 때의 시작일. 조회한 내용이 없는 창이라 권한이 바뀌어도 닫지 않는다.
  const [createYmd, setCreateYmd] = useState<string | null>(null);
  const isBusy = editor.pendingAction !== null || editor.editing !== null || editor.removing !== null || createYmd !== null;

  // 월별 조회는 하이픈 없는 yyyyMM만 받는다.
  const yearMonth = formatYmCompact(currentDate);
  const {
    data: scheduleData,
    isLoading: isScheduleLoading,
    isError: isScheduleError,
    error: scheduleError,
    refetch: refetchSchedules,
  } = useQuery({
    queryKey: [...SCHEDULE_LIST_ROOT, yearMonth],
    enabled: !permissionPending && canReadSchedules,
    queryFn: () => getDeptScheduleMonthList({ yearMonth }),
  });
  // /monthly 는 PageResponse 가 아니라 배열을 그대로 반환한다. 권한 회수 시 placeholderData/캐시를 즉시 차단한다.
  const schedules: DeptSchedule[] = useMemo(
    () => canReadSchedules ? distinctOccurrences(scheduleData ?? []) : [],
    [canReadSchedules, scheduleData],
  );

  /** 월별 응답 배열에 클라이언트 구분·검색어 필터를 적용한다(Tier A, 0-DB). */
  const filteredMonthSchedules = useMemo(() => {
    return schedules.filter((item) => {
      if (!isMySchedule(item, loginId)) {
        if (item.schdlSeCd === '1' && !showDepartment) return false;
        if (item.schdlSeCd === '3' && !showCompany) return false;
        if (limitedView && item.schdlSeCd !== '1' && item.schdlSeCd !== '3') return false;
      }
      if (scheduleScope === 'created') {
        if (!loginId || item.frstRgtrId !== loginId) return false;
      } else if (scheduleScope === 'managing') {
        if (!loginId || !officialScheduleLabel(item) || item.schdlPicId !== loginId) return false;
      } else if (scheduleScope === 'attending') {
        if (!item.myAtndRspnsCd) return false;
      } else if (scheduleScope !== 'all' && item.schdlSeCd !== scheduleScope) {
        return false;
      }
      if (!trimmedKeyword) return true;
      const name = item.schdlNm?.toLowerCase() ?? '';
      const place = item.schdlPlcNm?.toLowerCase() ?? '';
      const author = item.authorNm?.toLowerCase() ?? '';
      const manager = item.managerNm?.toLowerCase() ?? '';
      return [name, place, author, manager].some((field) => field.includes(trimmedKeyword));
    });
  }, [schedules, scheduleScope, trimmedKeyword, showDepartment, showCompany, limitedView, loginId]);

  /** 일정이 하나라도 있는 날짜들 — 캘린더 셀에 마커를 찍는 데 쓴다. */
  const scheduleDates = useMemo(() => {
    // ko 달력은 일요일 시작·6주 고정이다. 선택 가능한 앞뒤 달 칸도 같은 일정 표시를 받는다.
    const start = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
    start.setDate(1 - start.getDay());
    const end = new Date(start);
    end.setDate(end.getDate() + 41);
    return filteredMonthSchedules.flatMap((s) => scheduleSpanDates(s.schdlBgngYmd, s.schdlEndYmd, { start, end }));
  }, [filteredMonthSchedules, currentDate]);

  /**
   * 날짜 선택. 앞뒤 달(회색) 칸을 고르면 그 달로 넘어간다 — 일정은 보이는 달과 겹치는 것만 받으므로, 넘어가지 않으면 다음 달에만
   * 있는 일정이 그 칸에서 '없음'으로 보인다.
   */
  const selectDate = (date: Date | undefined) => {
    if (date && (date.getFullYear() !== currentDate.getFullYear() || date.getMonth() !== currentDate.getMonth())) {
      setCurrentDate(new Date(date.getFullYear(), date.getMonth(), 1));
    }
    setSelectedDate(date);
  };

  /** 선택한 날짜의 일정(미선택이면 그 달 전체). 여러 날 일정은 걸치는 날마다 나온다. */
  const visibleSchedules = useMemo(() => {
    if (!selectedDate) return filteredMonthSchedules;
    const key = formatYmdCompact(selectedDate);
    return filteredMonthSchedules.filter((s) => {
      const begin = s.schdlBgngYmd?.slice(0, 8);
      const end = (s.schdlEndYmd || s.schdlBgngYmd)?.slice(0, 8);
      return !!begin && !!end && begin <= key && key <= end;
    });
  }, [filteredMonthSchedules, selectedDate]);

  const handleResetFilters = () => {
    updateListState(SCHEDULE_CALENDAR_DEFAULTS);
    setSelectedDate(undefined);
    setResetToken((prev) => prev + 1);
  };

  const showAll = () => updateListState({ showDepartment: 'on', showCompany: 'on' });
  const activeFilterChips: ActiveFilterChip[] = [];
  if (limitedView) {
    activeFilterChips.push({
      id: 'view',
      label: mineOnly ? '내 일정만' : showDepartment ? '내 일정과 부서 일정' : '내 일정과 전사 일정',
      onClear: showAll,
    });
  }
  if (scheduleScope !== 'all') {
    activeFilterChips.push({
      id: 'scope',
      label: `구분: ${scheduleScopeFilterLabel(scheduleScope)}`,
      onClear: () => updateListState({ scheduleScope: 'all' }),
    });
  }
  if (searchKeyword.trim()) {
    activeFilterChips.push({
      id: 'keyword',
      label: `검색어: ${searchKeyword.trim()}`,
      onClear: () => updateListState({ searchKeyword: '' }),
    });
  }
  if (selectedDate) {
    activeFilterChips.push({
      id: 'date',
      label: `날짜: ${formatKoreanMonthDayWeekday(selectedDate)}`,
      onClear: () => setSelectedDate(undefined),
    });
  }

  const isMonthFiltered = limitedView || scheduleScope !== 'all' || Boolean(trimmedKeyword);
  const hasAnyFilter = Boolean(selectedDate) || isMonthFiltered;
  const fallbackEmptyMessage = selectedDate
    ? `${formatKoreanMonthDayWeekday(selectedDate)}에 ${isMonthFiltered ? '조건에 맞는' : '등록된'} 일정이 없습니다.`
    : isMonthFiltered
      ? `${formatKoreanYearMonth(currentDate)}에 조건에 맞는 일정이 없습니다.`
      : '등록된 일정이 없습니다.';
  const emptyMessage = emptyResultMessage(searchKeyword, fallbackEmptyMessage);

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (limitedView) {
    recoveryActions.push({ id: 'show-all', label: '모두 함께 보기', onClick: showAll });
  }
  if (selectedDate) {
    recoveryActions.push({
      id: 'clear-date',
      label: '월 전체 일정 보기',
      onClick: () => setSelectedDate(undefined),
    });
  }
  if (scheduleScope !== 'all') {
    recoveryActions.push({
      id: 'clear-scope',
      label: '전체 구분에서 찾기',
      onClick: () => updateListState({ scheduleScope: 'all' }),
    });
  }
  const showEmptyRecovery = !permissionPending && canReadSchedules && !isScheduleLoading && !isScheduleError
    && visibleSchedules.length === 0 && hasAnyFilter;

  const scheduleColumns: Column<DeptSchedule>[] = [
    {
      header: '일시',
      accessor: (item) => <span className="font-bold text-muted-foreground"><ScheduleWhen schedule={item} /></span>,
      className: 'w-44 whitespace-nowrap',
    },
    {
      header: '일정명',
      accessor: (item) => (
        <div className="flex flex-wrap items-center gap-1.5">
          {item.schdlSeCd && SCHEDULE_SCOPE_LABEL[item.schdlSeCd] && (
            <Badge variant="outline" className="text-xs">{officialScheduleLabel(item) ?? SCHEDULE_SCOPE_LABEL[item.schdlSeCd]}</Badge>
          )}
          <span className="break-keep font-bold tracking-tight">{item.schdlNm || '(제목 없음)'}</span>
          {item.repeated && <Badge variant="outline" className="text-xs">반복</Badge>}
          <MyAttendanceBadge schedule={item} />
          {!!item.attendeeCount && <span className="text-xs text-muted-foreground">참석자 {item.attendeeCount}명</span>}
        </div>
      ),
    },
    {
      header: '작성자',
      accessor: (item) => (
        <div className="break-keep text-xs text-muted-foreground">
          {item.authorNm || '-'}
          {officialScheduleLabel(item) && <div>담당 {item.managerNm || '미지정'}</div>}
        </div>
      ),
      className: 'w-24',
    },
    {
      header: '장소',
      accessor: (item) => <span className="break-keep text-sm text-muted-foreground">{item.schdlPlcNm || '-'}</span>,
      className: 'w-32 break-keep',
    },
    {
      header: '관리',
      // 부서 일정과 참석하는 일정은 볼 수 있어도 고칠 수 있는 사람은 등록자·관리자뿐이다.
      accessor: (item) => (
        <div className="flex justify-end gap-1">
          {editor.canEdit(item) && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="schedule-edit"
            aria-label={`${item.schdlNm || '제목 없음'} 일정 수정`}
            aria-busy={editor.pendingAction?.type === 'open' && editor.pendingAction.id === item.schdlSn || undefined}
            disabled={isBusy}
            className="px-3"
            onClick={(e) => {
              e.stopPropagation();
              void editor.openEdit(item);
            }}
          >
            수정
          </Button>
          )}
          {editor.canRemove(item) && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="schedule-delete"
            aria-label={`${item.schdlNm || '제목 없음'} 일정 ${editor.pendingAction?.type === 'delete' && editor.pendingAction.id === item.schdlSn ? '삭제 중' : '삭제'}`}
            aria-busy={editor.pendingAction?.type === 'delete' && editor.pendingAction.id === item.schdlSn || undefined}
            disabled={isBusy}
            className="px-3 text-destructive-emphasis hover:bg-destructive hover:text-destructive-foreground"
            onClick={(e) => {
              e.stopPropagation();
              void editor.handleRemove(item);
            }}
          >
            삭제
          </Button>
          )}
        </div>
      ),
      className: 'w-28 whitespace-nowrap text-right',
    },
  ];

  return (
    <>
    <WorkListPage
      title="일정"
      description="월간 일정을 조회합니다. 날짜를 선택하면 그 날짜의 일정만 표시합니다."
      breadcrumbItems={[{ label: '나의 업무' }, { label: '일정' }]}
      navigation={tabs.strip}
      filterStateKey="schedule"
      activeFilters={canReadSchedules ? activeFilterChips : undefined}
      /* 일정은 월 단위 조회라 서버 총계가 없다 — 현재 월 건수임을 툴바 문구가 밝힌다. */
      totalCount={!canReadSchedules || isScheduleError || scheduleData === undefined ? undefined : visibleSchedules.length}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {canReadSchedules && (
            <Button asChild size="sm" variant="outline">
              <Link href="/smart-toolkit/schedule/dept">부서 일정 관리</Link>
            </Button>
          )}
          {canCreateSchedule && (
            <Button
              size="sm"
              disabled={isBusy}
              onClick={() => setCreateYmd(formatYmdCompact(selectedDate ?? currentDate))}
            >
              <Plus size={16} aria-hidden="true" /> 일정 등록
            </Button>
          )}
        </div>
      }
      filter={canReadSchedules ? (
        <KeywordFilter
          label="일정명·장소·작성자·담당자"
          landmarkLabel="월간 일정 조회 조건"
          placeholder="일정명, 장소, 작성자 또는 담당자"
          searchHint="선택한 달의 일정명, 장소, 작성자와 공식 일정 담당자를 함께 검색합니다."
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          onSearch={(keyword) => updateListState({ searchKeyword: keyword })}
          onReset={handleResetFilters}
          clearable
          resetOnEscape
          showDraftNotice
          leading={
            <div className="flex flex-wrap gap-2">
              <div role="group" aria-label="내 일정과 함께 보기" className={SEGMENT_LIST_CLASS}>
                <button type="button" aria-pressed={mineOnly} className={segmentItemClass(mineOnly)}
                  onClick={() => mineOnly ? showAll() : updateListState({ showDepartment: 'off', showCompany: 'off', scheduleScope: 'all' })}>
                  내 일정만
                </button>
                <button type="button" aria-pressed={showDepartment} className={segmentItemClass(showDepartment)}
                  onClick={() => updateListState({ showDepartment: showDepartment ? 'off' : 'on' })}>
                  부서 함께 보기
                </button>
                <button type="button" aria-pressed={showCompany} className={segmentItemClass(showCompany)}
                  onClick={() => updateListState({ showCompany: showCompany ? 'off' : 'on' })}>
                  전사 함께 보기
                </button>
              </div>
              <div role="group" aria-label="일정 구분" className={SEGMENT_LIST_CLASS}>
                {SCHEDULE_SCOPE_FILTER_OPTIONS.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={scheduleScope === value}
                    onClick={() => updateListState(value === 'created' || value === 'managing'
                      ? { scheduleScope: value, showDepartment: 'on', showCompany: 'on' }
                      : { scheduleScope: value })}
                    className={segmentItemClass(scheduleScope === value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {hiddenScope && (
                <p className="w-full text-xs text-muted-foreground" role="status">
                  다른 사람의 {hiddenScope} 일정도 보려면 ‘{hiddenScope} 함께 보기’를 선택하세요.
                </p>
              )}
            </div>
          }
        />
      ) : undefined}
      toolbarActions={
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">
          {hasAnyFilter && scheduleData !== undefined && !isScheduleError
            ? `${formatKoreanYearMonth(currentDate)} 기준 (전체 ${schedules.length}건 중 ${visibleSchedules.length}건)`
            : `${formatKoreanYearMonth(currentDate)} 기준`}
        </span>
      }
    >
      {tabs.panel(
        <div className="grid items-start gap-6 grid-cols-[minmax(0,1fr)] 2xl:grid-cols-[auto_minmax(0,1fr)]">
          <div className="w-full sm:w-fit rounded-md border border-border bg-card p-2 sm:p-[var(--filter-pad)]">
            <Calendar
              className="p-0 sm:p-3"
              mode="single"
              selected={selectedDate}
              onSelect={selectDate}
              month={currentDate}
              onMonthChange={(month) => { setCurrentDate(month); setSelectedDate(undefined); }}
              fixedWeeks
              // 일정이 있는 날에 강조 표시. modifiersClassNames 는 클래스 1개만 붙일 수 있어
              // '건수' 같은 가변 정보는 표현할 수 없다(react-day-picker v9 제약).
              modifiers={{ hasSchedule: scheduleDates }}
              modifiersClassNames={{ hasSchedule: 'font-bold text-primary underline decoration-2 underline-offset-4' }}
              // 래퍼 기본 셀 크기는 Popover 선택기용(h-9 w-9)이라 sm 부터 월간 뷰에 맞게 키운다.
              // 칸은 줄지 않는 고정 폭이라, sm 미만은 36px 칸과 작은 여백으로 7칸을 320px 폭 안에 둔다.
              // calendar.tsx 가 호출자 classNames 를 뒤에 스프레드하므로 이 값이 이긴다.
              classNames={{
                months: 'relative flex flex-col',
                month_grid: 'w-full border-collapse',
                day: 'size-9 sm:size-12 text-center p-0',
                day_button: 'e2e-day-button size-9 sm:size-12 rounded-lg font-bold hover:bg-muted transition-colors',
                weekday: 'w-9 sm:w-12 text-xs font-medium text-muted-foreground',
                outside: 'day-outside text-muted-foreground',
              }}
            />
          </div>
          <div className="min-w-0 space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">
                {selectedDate
                  ? `${formatKoreanMonthDayWeekday(selectedDate)} 일정`
                  : `${formatKoreanYearMonth(currentDate)} 전체 일정`}
              </h2>
              {selectedDate && (
                <Button variant="outline" size="sm" onClick={() => setSelectedDate(undefined)}>
                  전체 보기
                </Button>
              )}
            </div>
            {!permissionPending && !canReadSchedules ? (
              <p role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
                일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
              </p>
            ) : (
            <div className="space-y-3">
              <StandardDataTable
                columns={scheduleColumns}
                data={visibleSchedules}
                accessibleLabel="일정 목록"
                loading={permissionPending || isScheduleLoading}
                keyField="schdlSn"
                onRowClick={(item) => setDetailSchedule(item)}
                rowActionLabel={(item) => `${item.schdlNm || '제목 없음'} 일정 상세 보기`}
                rowActionText="상세 보기"
                emptyMessage={emptyMessage}
                // 조회 실패를 '데이터 없음'으로 위장하지 않는다.
                error={isScheduleError ? (scheduleError instanceof Error ? scheduleError : new Error('일정을 불러오지 못했습니다.')) : null}
                onRetry={() => void refetchSchedules()}
              />
              {showEmptyRecovery && (
                <EmptyRecoveryBar
                  actions={recoveryActions}
                  onResetAll={handleResetFilters}
                  focusTargetRef={keywordInputRef}
                />
              )}
            </div>
            )}
          </div>
        </div>,
      )}
    </WorkListPage>

      <StandardModal
        isOpen={canReadSchedules && detailSchedule !== null}
        onClose={() => setDetailSchedule(null)}
        title={shownDetail?.schdlNm || '일정 상세 정보'}
        maxWidth="lg"
        footer={
          detailSchedule && (
            <>
              <Button type="button" variant="ghost" onClick={() => setDetailSchedule(null)}>
                닫기
              </Button>
              {shownDetail && editor.canEdit(shownDetail) && (
                <Button
                  type="button"
                  onClick={() => {
                    setDetailSchedule(null);
                    void editor.openEdit(shownDetail);
                  }}
                >
                  일정 수정
                </Button>
              )}
            </>
          )
        }
      >
        {detailSchedule && <ScheduleDetail schdlSn={detailSchedule.schdlSn} preview={detailSchedule} />}
      </StandardModal>

      <ScheduleEditDialog editor={editor} canShareCompanyWide={canShareCompanyWide} />
      <ScheduleDeleteDialog editor={editor} />
      <ScheduleCreateDialog
        defaultYmd={createYmd}
        canShareCompanyWide={canShareCompanyWide}
        onClose={() => setCreateYmd(null)}
        onCreated={refresh}
      />
    </>
  );
}
