'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar } from '@/components/ui/calendar';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { ScheduleCreateForm, type ScheduleFormValues } from '@/components/business/schedule/ScheduleCreateForm';
import { useWorkHubTabStrip } from '@/components/business/work-hub/work-hub-tabs';
// sonner 직접 호출은 문자열 정규화 페일세이프가 없어 객체가 들어오면 '[object Object]' 가 노출된다.
import { useToast } from '@/app/components/ui/toast';
import { getDeptScheduleMonthList, createDeptSchedule, updateDeptSchedule, deleteDeptSchedule } from '@/services/business/schedule/deptScheduleService';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import type { DeptSchedule } from '@/types/business/schedule';
import {
  formatKoreanMonthDayWeekday,
  formatKoreanYearMonth,
  formatYmCompact,
  formatYmdCompact,
  formatYmdDashWeekday,
} from '@/lib/date-format';
import { scheduleSpanDates } from '@/lib/date/schedule-span';
import { failureMessage } from '@/lib/safe-error-log';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { SCHEDULE_LIST_ROOT, invalidateSchedules } from './schedule-query-keys';

function formatScheduleYmd(ymd?: string): string {
  const parsed = ymd ? parseYmd(ymd) : null;
  return parsed ? formatYmdDashWeekday(parsed) : '-';
}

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
const SCOPE_LABEL: Record<string, string> = { '1': '부서', '2': '개인', '3': '전사' };

/** 일정 날짜 컬럼(schdlBgngYmd/schdlEndYmd)은 varchar(8) 'yyyyMMdd' 다. 시각 정보는 스키마에 없다. */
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
  // [2026-11-24] 등록 단추는 등록 기능 권한으로 보인다. 수정·삭제는 서버 힌트(editable·deletable)가 기능 권한까지 본다.
  const canCreateSchedule = canPermission(user, 'SCHEDULE_CREATE');
  const authKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canReadSchedules ? '1' : '0'}`;
  const [prevAuthKey, setPrevAuthKey] = useState(authKey);

  // 표시 기준 월. 월 이동 시 해당 월의 일정을 다시 조회한다.
  const initialDate = parseYmd(initialYmd);
  if (!initialDate) {
    throw new Error(`ScheduleCalendarClient initialYmd는 yyyyMMdd 실재 날짜여야 합니다: ${initialYmd}`);
  }
  const [currentDate, setCurrentDate] = useState(initialDate);
  // 캘린더에서 선택한 날짜(미선택 시 그 달 전체 일정을 목록에 보여준다).
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(undefined);
  // 일정 등록/수정 다이얼로그. 종전에는 '새 업무 생성' 버튼에 onClick 이 없어 등록 경로가 아예 없었고,
  // 등록이 열린 뒤에도 수정·삭제 수단이 없어 한번 만든 일정을 고치거나 지울 수 없었다.
  const [isScheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<DeptSchedule | null>(null);
  // 폼의 미저장 여부. 닫기 가드가 이 값만 본다 — 저장 중 차단은 StandardModal 의
  // closeDisabled 가 따로 소유하므로 여기서 pending 을 다시 판정하지 않는다.
  const [scheduleDirty, setScheduleDirty] = useState(false);
  const [detailSchedule, setDetailSchedule] = useState<DeptSchedule | null>(null);
  if (prevAuthKey !== authKey) {
    setPrevAuthKey(authKey);
    // 조회 권한 회수·사용자/버전 변경 시 조회 기반 상세·수정 창을 즉시 닫고 독립적인 신규 등록 창은 유지한다.
    setDetailSchedule(null);
    if (editingSchedule !== null) {
      setEditingSchedule(null);
      setScheduleModalOpen(false);
      setScheduleDirty(false);
    }
  }
  // 진행 중인 동작의 종류와 대상 행을 함께 들고 행별 aria-busy 를 정확히 찍는다.
  const scheduleActionPendingRef = React.useRef(false);
  const [scheduleAction, setScheduleAction] = useState<{ type: 'save' | 'delete'; id?: number } | null>(null);
  const confirm = useConfirm();
  const { toast } = useToast();

  // 모달 닫기. 성공 저장은 이 함수를 직접 부르고(이미 저장했으므로 물어볼 것이 없다),
  // 사용자의 닫기 요청은 아래 가드를 거친다.
  const closeScheduleModal = React.useCallback(() => {
    setScheduleModalOpen(false);
    setEditingSchedule(null);
    setScheduleDirty(false);
  }, []);
  // 미저장 입력을 들고 닫으려 하면 확인을 받는다 — 전용 페이지(DeptJobCreateClient)가 라우터
  // 가드로 받는 것과 같은 보호를, 같은 문구로 모달에도 준다.
  const requestCloseSchedule = useDirtyCloseGuard(scheduleDirty, closeScheduleModal);
  const handleScheduleEditState = React.useCallback((s: { dirty: boolean }) => setScheduleDirty(s.dirty), []);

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
  const schedules: DeptSchedule[] = useMemo(() => (canReadSchedules ? scheduleData || [] : []), [canReadSchedules, scheduleData]);

  /** 일정이 하나라도 있는 날짜들 — 캘린더 셀에 마커를 찍는 데 쓴다. */
  const scheduleDates = useMemo(() => {
    // ko 달력은 일요일 시작·6주 고정이다. 선택 가능한 앞뒤 달 칸도 같은 일정 표시를 받는다.
    const start = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
    start.setDate(1 - start.getDay());
    const end = new Date(start);
    end.setDate(end.getDate() + 41);
    return schedules.flatMap((s) => scheduleSpanDates(s.schdlBgngYmd, s.schdlEndYmd, { start, end }));
  }, [schedules, currentDate]);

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

  /** 선택한 날짜의 일정(미선택이면 그 달 전체). 일정은 일 단위라 시작일 기준으로 매칭한다. */
  const visibleSchedules = useMemo(() => {
    if (!selectedDate) return schedules;
    const key = formatYmdCompact(selectedDate);
    return schedules.filter((s) => {
      const begin = s.schdlBgngYmd?.slice(0, 8);
      const end = (s.schdlEndYmd || s.schdlBgngYmd)?.slice(0, 8);
      return !!begin && !!end && begin <= key && key <= end;
    });
  }, [schedules, selectedDate]);

  /**
   * 일정 등록. 캘린더에서 날짜를 선택했으면 그 날짜가 기본값이 된다.
   * 담당자(schdlPicId)·부서(schdlDeptId)·PK 는 서버가 인증 주체 기준으로 채우므로 보내지 않는다.
   */
  const handleSubmitSchedule = async (values: ScheduleFormValues) => {
    if (scheduleActionPendingRef.current) return;
    scheduleActionPendingRef.current = true;
    setScheduleAction({ type: 'save', id: editingSchedule?.schdlSn });
    try {
      if (editingSchedule?.schdlSn) {
        // [2026-10-18] 창을 열 때 읽은 버전을 함께 보낸다 — 다른 사람이 먼저 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
        await updateDeptSchedule(editingSchedule.schdlSn,
          { ...values, version: editingSchedule.version } as Parameters<typeof updateDeptSchedule>[1]);
        toast('일정이 수정되었습니다.', 'success');
      } else {
        await createDeptSchedule(values as Parameters<typeof createDeptSchedule>[0]);
        toast('일정이 등록되었습니다.', 'success');
      }
      // 저장에 성공했으므로 가드를 거치지 않고 곧장 닫는다(물어볼 미저장 변경이 없다).
      closeScheduleModal();
      // 저장 오류는 ScheduleCreateForm이 필드 귀속/일반 안내를 단독 처리한다.
      // 성공한 경우에만 현재 보고 있는 달의 일정을 다시 불러온다.
      await invalidateSchedules(queryClient);
    } catch (error) {
      // 다른 사람이 먼저 고쳤다(409) — 달력을 다시 읽어 다음 수정이 최신 버전으로 열리게 한다. 안내는 폼이 서버 사유로 보인다.
      if (isConflictError(error)) void invalidateSchedules(queryClient);
      throw error;
    } finally {
      scheduleActionPendingRef.current = false;
      setScheduleAction(null);
    }
  };

  /** 일정 삭제. 서버는 소유자/관리자만 허용하므로 권한 오류 메시지를 그대로 노출한다. */
  const handleDeleteSchedule = async (item: DeptSchedule) => {
    if (!item.schdlSn || scheduleActionPendingRef.current) return;
    if (typeof item.version !== 'number') {
      toast('일정 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      await invalidateSchedules(queryClient);
      return;
    }
    scheduleActionPendingRef.current = true;
    setScheduleAction({ type: 'delete', id: item.schdlSn });
    try {
      const ok = await confirm({
        title: '일정 삭제',
        message: `'${item.schdlNm || '제목 없음'}' 일정을 삭제합니다. 삭제한 일정은 복구할 수 없으며, 부서 공유 일정은 부서원 달력에서도 사라집니다.`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;
      await deleteDeptSchedule(item.schdlSn, item.version);
      toast('일정이 삭제되었습니다.', 'success');
      await invalidateSchedules(queryClient);
    } catch (error) {
      if (isConflictError(error)) {
        await invalidateSchedules(queryClient);
      }
      toast(failureMessage(error, '일정 삭제 중 오류가 발생했습니다.'), 'error');
    } finally {
      scheduleActionPendingRef.current = false;
      setScheduleAction(null);
    }
  };

  const scheduleColumns: Column<DeptSchedule>[] = [
    {
      header: '일자',
      accessor: (item) => (
        <span className="whitespace-nowrap font-mono text-xs font-bold text-muted-foreground">
          {/* [2026-09-08] 'MM.dd (E)' → 'yyyy-MM-dd (E)'. 연도를 감추면 지난 해 일정이
              올해 것으로 읽힌다 — 표기 통일과 함께 그 모호함도 없앤다. */}
          {formatScheduleYmd(item.schdlBgngYmd)}
        </span>
      ),
      className: 'w-36 whitespace-nowrap',
    },
    {
      header: '일정명',
      accessor: (item) => (
        <div className="flex flex-wrap items-center gap-1.5">
          {item.schdlSeCd && SCOPE_LABEL[item.schdlSeCd] && (
            <Badge variant="outline" className="text-xs">{SCOPE_LABEL[item.schdlSeCd]}</Badge>
          )}
          <span className="break-keep font-bold tracking-tight">{item.schdlNm || '(제목 없음)'}</span>
        </div>
      ),
    },
    {
      header: '작성자',
      accessor: (item) => <span className="whitespace-nowrap text-xs text-muted-foreground">{item.authorNm || '-'}</span>,
      className: 'w-24',
    },
    {
      header: '장소',
      accessor: (item) => <span className="break-keep text-sm text-muted-foreground">{item.schdlPlcNm || '-'}</span>,
      className: 'w-32 break-keep',
    },
    {
      header: '관리',
      // [2026-09-26 DIP B4 P5] 부서 일정은 같은 부서 사람에게 보이지만 고칠 수 있는 사람은 등록자·관리자뿐이다 — 서버 힌트로만 그린다.
      accessor: (item) => (
        <div className="flex justify-end gap-1">
          {item.editable && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="schedule-edit"
            aria-label={`${item.schdlNm || '제목 없음'} 일정 수정`}
            disabled={scheduleAction !== null}
            className="px-3"
            onClick={(e) => {
              e.stopPropagation();
              setEditingSchedule(item);
              setScheduleModalOpen(true);
            }}
          >
            수정
          </Button>
          )}
          {item.deletable && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="schedule-delete"
            aria-label={`${item.schdlNm || '제목 없음'} 일정 ${scheduleAction?.type === 'delete' && scheduleAction.id === item.schdlSn ? '삭제 중' : '삭제'}`}
            aria-busy={scheduleAction?.type === 'delete' && scheduleAction.id === item.schdlSn || undefined}
            disabled={scheduleAction !== null}
            className="px-3 text-destructive-emphasis hover:bg-destructive hover:text-destructive-foreground"
            onClick={(e) => {
              e.stopPropagation();
              void handleDeleteSchedule(item);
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
      filterStateKey="work-hub"
      /* 일정은 월 단위 조회라 서버 총계가 없다 — 현재 월 건수임을 툴바 문구가 밝힌다. */
      totalCount={!canReadSchedules || isScheduleError || scheduleData === undefined ? undefined : schedules.length}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {tabs.strip}
          {canReadSchedules && (
            <Button asChild size="sm" variant="outline">
              <Link href="/smart-toolkit/schedule/dept">부서 일정 관리</Link>
            </Button>
          )}
          {canCreateSchedule && (
            <Button
              size="sm"
              disabled={scheduleAction !== null}
              onClick={() => setScheduleModalOpen(true)}
            >
              <Plus size={16} aria-hidden="true" /> 일정 등록
            </Button>
          )}
        </div>
      }
      /* 일정은 월 단위 조회라 키워드 검색 대상이 아니다 — 동작하지 않는 입력을 만들지 않는다. */
      toolbarActions={
        /* 지표 카드 3장을 한 줄 요약으로 수렴한다. 일정은 서버 총계가 없어 범위를 문구로 밝힌다. */
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">
          {`${formatKoreanYearMonth(currentDate)} 기준`}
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
            <StandardDataTable
              columns={scheduleColumns}
              data={visibleSchedules}
              accessibleLabel="일정 목록"
              loading={permissionPending || isScheduleLoading}
              keyField="schdlSn"
              onRowClick={(item) => setDetailSchedule(item)}
              rowActionLabel={(item) => `${item.schdlNm || '제목 없음'} 일정 상세 보기`}
              rowActionText="상세 보기"
              emptyMessage="등록된 일정이 없습니다."
              // 조회 실패를 '데이터 없음'으로 위장하지 않는다.
              error={isScheduleError ? (scheduleError instanceof Error ? scheduleError : new Error('일정을 불러오지 못했습니다.')) : null}
              onRetry={() => void refetchSchedules()}
            />
            )}
          </div>
        </div>,
      )}
    </WorkListPage>

      <StandardModal
        isOpen={canReadSchedules && detailSchedule !== null}
        onClose={() => setDetailSchedule(null)}
        title={detailSchedule?.schdlNm || '일정 상세 정보'}
        maxWidth="lg"
        footer={
          detailSchedule && (
            <>
              <Button type="button" variant="ghost" onClick={() => setDetailSchedule(null)}>
                닫기
              </Button>
              {detailSchedule.editable && (
                <Button
                  type="button"
                  onClick={() => {
                    const target = detailSchedule;
                    setDetailSchedule(null);
                    setEditingSchedule(target);
                    setScheduleModalOpen(true);
                  }}
                >
                  일정 수정
                </Button>
              )}
            </>
          )
        }
      >
        {detailSchedule && (
          <div className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2 border-b border-border pb-3">
              <div>
                <span className="text-xs font-bold text-muted-foreground">기간</span>
                <p className="mt-0.5 font-mono text-xs text-foreground">
                  {formatScheduleYmd(detailSchedule.schdlBgngYmd)}
                  {detailSchedule.schdlEndYmd && detailSchedule.schdlEndYmd !== detailSchedule.schdlBgngYmd
                    ? ` ~ ${formatScheduleYmd(detailSchedule.schdlEndYmd)}`
                    : ''}
                </p>
              </div>
              <div>
                <span className="text-xs font-bold text-muted-foreground">장소</span>
                <p className="mt-0.5 text-foreground">{detailSchedule.schdlPlcNm || '-'}</p>
              </div>
              <div>
                <span className="text-xs font-bold text-muted-foreground">공유 범위</span>
                <p className="mt-0.5 text-foreground">{(detailSchedule.schdlSeCd && SCOPE_LABEL[detailSchedule.schdlSeCd]) || '-'}</p>
              </div>
              <div>
                <span className="text-xs font-bold text-muted-foreground">작성자</span>
                <p className="mt-0.5 text-foreground">{detailSchedule.authorNm || '-'}</p>
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-muted-foreground">내용</span>
              <p className="mt-1 whitespace-pre-wrap leading-relaxed text-foreground">
                {detailSchedule.schdlCn?.trim() || '등록된 내용이 없습니다.'}
              </p>
            </div>
            <AttachmentFileList atchFileSn={detailSchedule.atchFileSn} />
          </div>
        )}
      </StandardModal>

      {/* 일정 등록 다이얼로그 — 캘린더에서 선택한 날짜가 기본값이 된다. */}
      <StandardModal
        isOpen={isScheduleModalOpen}
        onClose={requestCloseSchedule}
        closeDisabled={scheduleAction?.type === 'save'}
        title={editingSchedule ? '일정 수정' : '일정 등록'}
        maxWidth="lg"
      >
        <ScheduleCreateForm
          // key 로 모드 전환 시 폼을 새로 마운트해 기본값이 확실히 반영되게 한다.
          key={editingSchedule?.schdlSn ?? 'new'}
          mode={editingSchedule ? 'edit' : 'create'}
          initialData={editingSchedule ?? undefined}
          defaultYmd={formatYmdCompact(selectedDate ?? currentDate)}
          onSubmit={handleSubmitSchedule}
          onCancel={requestCloseSchedule}
          onEditStateChange={handleScheduleEditState}
          isPending={scheduleAction?.type === 'save'}
        />
      </StandardModal>
    </>
  );
}
