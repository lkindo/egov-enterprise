'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { Inbox, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { reportService, type WorkReport } from '@/services/business/user/ReportService';
import { workReportKeys } from '@/queries/work-report-keys';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { ReportCreateForm, type ReportFormValues } from '@/components/business/report/ReportCreateForm';
import { useWorkHubTabStrip, useWorkReportLinks } from '@/components/business/work-hub/work-hub-tabs';
// sonner 직접 호출은 문자열 정규화 페일세이프가 없어 객체가 들어오면 '[object Object]' 가 노출된다.
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { toDisplayYmd } from '@/lib/format-date';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { failureMessage } from '@/lib/safe-error-log';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

/**
 * 업무 보고 화면(/smart-toolkit/work-report, 업무 허브 분해 W1).
 *
 * 종전에는 업무 관리·업무 보고·일정 세 라우트가 업무 허브 클라이언트 하나를 탭 상태로 공유했다. 그 허브가 보고·일정 모듈을 함께
 * import 해 두 기능이 서로를 요구했고, 기능 하나만 고른 생성물에 없는 화면이 남았다. 이제 이 화면은 업무 보고 기능 경로에만 있고,
 * 탭 줄은 core 도우미(useWorkHubTabStrip)가, 머리의 '메모보고 관리' 링크와 안내 문장은 메모 보고 기능의 링크 기여가 준다.
 * 목록·검색·페이지·보고 모달·삭제·미저장 가드는 분해 전 업무 허브의 보고 부분을 줄 단위로 옮겼다.
 */
interface WorkReportClientProps {
  /** 서버가 Asia/Seoul 기준으로 계산한 yyyyMMdd. SSR과 첫 클라이언트 렌더가 같은 날짜를 쓴다. */
  initialYmd: string;
}

const ROUTE = '/smart-toolkit/work-report';

type WorkReportSearchCondition = '0' | '1' | '2';

const WORK_REPORT_LIST_DEFAULTS = {
  searchKeyword: '',
  searchCondition: '0',
  reportPage: 1,
  pageUnit: 10,
  reportScope: 'all',
};

const WORK_REPORT_SEARCH_CONDITIONS: ReadonlyArray<{ value: WorkReportSearchCondition; label: string }> = [
  { value: '0', label: '보고 제목' },
  { value: '1', label: '보고 내용' },
  { value: '2', label: '제목+내용' },
];

function normalizeSearchCondition(value: string): WorkReportSearchCondition {
  return value === '1' || value === '2' ? value : '0';
}

function searchConditionLabel(condition: WorkReportSearchCondition): string {
  return WORK_REPORT_SEARCH_CONDITIONS.find((option) => option.value === condition)?.label ?? '보고 제목';
}

export default function WorkReportClient({ initialYmd }: WorkReportClientProps) {
  const queryClient = useQueryClient();
  const tabs = useWorkHubTabStrip(ROUTE);
  const links = useWorkReportLinks();
  const { user } = useAuth();
  // 쓰기 단추는 기능 권한으로 보이고, 수정·삭제는 작성자 본인 또는 전체 권한이 함께 필요해 서버 힌트로 그린다.
  const canCreateReport = canPermission(user, 'WORK_RPT_CREATE');
  const canReadAllReports = canPermission(user, 'WORK_RPT_READ_ALL');

  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [listState, updateListState] = useSessionListState('work-report-list', WORK_REPORT_LIST_DEFAULTS);
  const searchKeyword = listState.searchKeyword;
  const searchCondition = normalizeSearchCondition(listState.searchCondition);
  const reportPage = listState.reportPage;
  const pageUnit = listState.pageUnit;
  const effectiveScope: 'all' | 'mine' = canReadAllReports && listState.reportScope === 'mine' ? 'mine' : 'all';

  const { draft, isDirty: isDraftDirty, updateDraft, resetDraft } = useFilterDraft({
    searchCondition: searchCondition as WorkReportSearchCondition,
  });

  // 업무 보고 등록 다이얼로그.
  const [isReportModalOpen, setReportModalOpen] = useState(false);
  const [editingReport, setEditingReport] = useState<WorkReport | null>(null);
  const [conflictReportId, setConflictReportId] = useState<number | null>(null);
  // 폼의 미저장 여부는 닫기 가드가, 저장 중인지는 StandardModal 의 closeDisabled 가 본다. 첨부를 올리는 동안은 아직 이 화면의 저장이
  // 시작되지 않아 폼이 알려 준다 — 그때 닫으면 닫은 뒤에 보고가 보내진다.
  const [reportForm, setReportForm] = useState({ dirty: false, pending: false });
  const [detailReport, setDetailReport] = useState<WorkReport | null>(null);
  // 진행 중인 동작의 종류와 대상 행을 함께 들고 행별 aria-busy 를 정확히 찍는다.
  const reportActionPendingRef = React.useRef(false);
  const [reportAction, setReportAction] = useState<{ type: 'save' | 'delete' | 'open'; id?: number } | null>(null);
  const confirm = useConfirm();
  const { toast } = useToast();

  // 모달 닫기. 성공 저장은 이 함수를 직접 부르고(이미 저장했으므로 물어볼 것이 없다),
  // 사용자의 닫기 요청은 아래 가드를 거친다.
  const closeReportModal = React.useCallback(() => {
    setReportModalOpen(false);
    setEditingReport(null);
    setConflictReportId(null);
    setReportForm({ dirty: false, pending: false });
  }, [setReportModalOpen, setReportForm]);
  // 미저장 입력을 들고 닫으려 하면 확인을 받는다 — 전용 페이지(DeptJobCreateClient)가 라우터
  // 가드로 받는 것과 같은 보호를, 같은 문구로 모달에도 준다.
  const requestCloseReport = useDirtyCloseGuard(reportForm.dirty, closeReportModal);

  const reportQuery = useQuery({
    queryKey: [...workReportKeys.all, searchKeyword, searchCondition, effectiveScope, reportPage, pageUnit],
    queryFn: () => reportService.getReports({
      page: reportPage,
      size: pageUnit,
      searchCondition,
      searchWrd: searchKeyword,
      ...(canReadAllReports ? { scope: effectiveScope } : {}),
    }),
  });
  const {
    data: reportData,
    isPending: isReportLoading,
    isError: isReportError,
    error: reportError,
    refetch: refetchReports,
    isPlaceholderData,
    isFetching,
  } = reportQuery;
  const reports = reportData?.list || [];
  const reportTotalPages = reportData?.totalPage ?? 1;
  const recovering = useQueryPageClamp({
    query: reportQuery,
    page: reportPage,
    size: pageUnit,
    enabled: !isReportError,
    keyForPage: (nextPage) => [...workReportKeys.all, searchKeyword, searchCondition, effectiveScope, nextPage, pageUnit],
    onPageChange: (nextPage) => updateListState({ reportPage: nextPage }),
  });
  /*
    [2026-11-24] 상세 창은 연 시점의 행을 들고 있다. 수정 단추와 수정 창이 쓰는 힌트·버전은 지금 목록의 같은 행에서 읽는다 — 권한이
    바뀌면 인증 문맥이 조회를 다시 읽게 하므로, 연 시점의 값으로 그리면 회수된 권한의 단추가 남아 저장 때 403 이었다. 목록을 다시
    읽는 중이거나 목록에서 빠진 행이면 수정 단추를 그리지 않는다.
  */
  const liveDetailReport = detailReport ? reports.find((report) => report.rptpSn === detailReport.rptpSn) : undefined;

  /** 업무 보고 등록. 작성자(userId)는 서버가 인증 주체로 채우므로 보내지 않는다. */
  const handleSubmitReport = async (values: ReportFormValues) => {
    if (reportActionPendingRef.current) return;
    reportActionPendingRef.current = true;
    setReportAction({ type: 'save', id: editingReport?.rptpSn });
    try {
      if (editingReport?.rptpSn) {
        // [2026-10-18] 창을 열 때 읽은 버전을 함께 보낸다 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
        await reportService.updateReport(editingReport.rptpSn, { ...values, version: editingReport.version ?? undefined });
        toast('업무 보고가 수정되었습니다.', 'success');
      } else {
        await reportService.createReport(values);
        toast('업무 보고가 등록되었습니다.', 'success');
      }
      // 저장에 성공했으므로 가드를 거치지 않고 곧장 닫는다(물어볼 미저장 변경이 없다).
      closeReportModal();
      await queryClient.invalidateQueries({ queryKey: workReportKeys.all });
    } catch (error) {
      if (extractFieldErrors(error)) throw error;
      toast(failureMessage(error, '업무 보고 저장 중 오류가 발생했습니다.'), 'error');
      // 다른 사람이 먼저 고쳤다(409) — 목록을 다시 읽어 최신 버전을 반영할 수 있게 한다. 입력한 내용은 창에 남긴다.
      if (isConflictError(error)) {
        setConflictReportId(editingReport?.rptpSn ?? null);
        void queryClient.invalidateQueries({ queryKey: workReportKeys.all });
      }
    } finally {
      reportActionPendingRef.current = false;
      setReportAction(null);
    }
  };

  /**
   * 수정 창을 연다. 받는 사람이 있는 보고는 목록에 이름이 없으므로 최신 상세를 읽어 연다 — 화면이 본 받는 사람을 함께 보내야 저장된다.
   */
  const handleEditReport = async (item: WorkReport) => {
    if (reportActionPendingRef.current) return;
    let target = item;
    if ((item.receiverCount ?? 0) > 0) {
      reportActionPendingRef.current = true;
      setReportAction({ type: 'open', id: item.rptpSn });
      try {
        target = await reportService.getReport(item.rptpSn);
      } catch (error) {
        toast(failureMessage(error, '보고를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
        return;
      } finally {
        reportActionPendingRef.current = false;
        setReportAction(null);
      }
      if (!target.editable) {
        // 목록을 읽은 뒤 의견이 달렸거나 권한이 바뀌었다. 저장할 수 없는 글을 쓰게 하지 않는다.
        toast(target.answered ? '의견이 달린 보고는 고칠 수 없습니다. 새 보고로 올려 주세요.' : '지금은 이 보고를 고칠 수 없습니다.', 'error');
        void queryClient.invalidateQueries({ queryKey: workReportKeys.all });
        return;
      }
    }
    setEditingReport(target);
    setReportModalOpen(true);
  };

  /** 보고 삭제. 서버가 작성자 본인 또는 관리자만 허용하므로 실패는 그대로 알린다. */
  const handleDeleteReport = async (item: WorkReport) => {
    if (reportActionPendingRef.current) return;
    const { version } = item;
    if (typeof version !== 'number') {
      toast('업무 보고 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      await queryClient.invalidateQueries({ queryKey: workReportKeys.all });
      return;
    }
    reportActionPendingRef.current = true;
    setReportAction({ type: 'delete', id: item.rptpSn });
    try {
      const ok = await confirm({
        title: '업무 보고 삭제',
        message: `'${item.rptTtl || '제목 없음'}' 보고를 삭제하시겠습니까?`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;
      await reportService.deleteReport(item.rptpSn, version);
      toast('업무 보고가 삭제되었습니다.', 'success');
      await queryClient.invalidateQueries({ queryKey: workReportKeys.all });
    } catch (error) {
      if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: workReportKeys.all });
      toast(failureMessage(error, '업무 보고 삭제 중 오류가 발생했습니다.'), 'error');
    } finally {
      reportActionPendingRef.current = false;
      setReportAction(null);
    }
  };

  const handleSubmitFilters = (keyword: string) => {
    updateListState({
      searchKeyword: keyword,
      searchCondition: draft.searchCondition,
      reportPage: 1,
    });
  };

  const handleResetFilters = () => {
    updateListState({
      searchKeyword: '',
      searchCondition: '0',
      reportScope: 'all',
      reportPage: 1,
    });
    resetDraft({ searchCondition: '0' });
    setResetToken((prev) => prev + 1);
  };

  const activeFilterChips: ActiveFilterChip[] = [];
  if (canReadAllReports && effectiveScope === 'mine') {
    activeFilterChips.push({
      id: 'scope',
      label: '조회 범위: 내 보고',
      onClear: () => updateListState({ reportScope: 'all', reportPage: 1 }),
    });
  }
  if (searchKeyword.trim()) {
    activeFilterChips.push({
      id: 'keyword',
      label: `${searchConditionLabel(searchCondition)}: ${searchKeyword.trim()}`,
      onClear: () => updateListState({ searchKeyword: '', reportPage: 1 }),
    });
  }

  const reportColumns: Column<WorkReport>[] = [
    {
      header: '보고서 제목',
      accessor: (item) => (
        <div className="flex flex-col gap-1 py-1">
          <span className="text-sm font-bold text-foreground group-hover:text-primary transition-colors tracking-tight">{item.rptTtl}</span>
          <span className="text-xs font-bold text-muted-foreground uppercase tracking-widest">보고 일자: {toDisplayYmd(item.rptYmd)}</span>
          {(item.receiverCount ?? 0) > 0 && (
            <span className="text-xs text-muted-foreground">{`받는 사람 ${item.receiverCount}명${item.answered ? ' · 의견 있음' : ''}`}</span>
          )}
        </div>
      )
    },
    {
      header: '작성자',
      /*
        [2026-08-29] 이름을 보여 준다. 종전에는 userId 원문(로그인 ID)만 찍어, 사람 이름이
        아니라 계정 문자열이라 누가 쓴 보고인지 목록만으로는 알 수 없었다.

        이름을 못 찾으면 **로그인 ID 로 되돌아간다** — 서버가 사전에 없는 작성자(탈퇴 등)에
        대해 userNm 을 비워 보내므로, '알 수 없음' 같은 값을 여기서 지어내지 않는다.
      */
      accessor: (item) => (
        <span className="text-xs font-bold text-muted-foreground tracking-tight">
          {item.userNm || item.userId}
        </span>
      ),
      className: 'w-32'
    },
    {
      // 종전에는 onClick 이 없는 死버튼이었다. 백엔드는 수정·삭제를 모두 제공하는데 진입점이 없었다.
      header: '관리',
      accessor: (item) => (
        <div className="flex justify-end gap-1 pr-4">
          {item.editable && (
            <Button
              variant="ghost"
              size="sm"
              className="font-bold h-[var(--control-h)]"
              aria-label={`${item.rptTtl || '제목 없음'} 보고 수정`}
              disabled={reportAction !== null}
              onClick={(e) => {
                e.stopPropagation();
                void handleEditReport(item);
              }}
            >
              수정
            </Button>
          )}
          {item.deletable && (
            <Button
              variant="ghost"
              size="sm"
              className="h-[var(--control-h)] font-bold text-destructive-emphasis hover:bg-destructive hover:text-destructive-foreground"
              aria-label={`${item.rptTtl || '제목 없음'} 보고 ${reportAction?.type === 'delete' && reportAction.id === item.rptpSn ? '삭제 중' : '삭제'}`}
              aria-busy={reportAction?.type === 'delete' && reportAction.id === item.rptpSn || undefined}
              disabled={reportAction !== null}
              onClick={(e) => {
                e.stopPropagation();
                void handleDeleteReport(item);
              }}
            >
              삭제
            </Button>
          )}
        </div>
      ),
      className: 'w-32 text-right'
    }
  ];

  /*
    받는 사람을 정하지 않은 업무 보고는 업무 기록으로 남는다. 정하면 그 사람의 보고함으로 간다(ADR-0073).
    [업무 허브 분해 W1] 메모 보고를 안내하는 문장은 메모 보고 기여가 링크와 함께 준다 — 메모 보고 화면에 들어갈 수 없는 사람이나
    메모 보고가 없는 구성에서는 갈 수 없는 화면을 안내하지 않는다.
  */
  const description = [
    '받는 사람을 정하면 그 사람의 보고함으로 가고, 정하지 않으면 업무 기록으로 남습니다.',
    ...links.flatMap(link => (link.description ? [link.description] : [])),
    '관리자 권한이면 전체 보고가 조회됩니다.',
  ].join(' ');

  const hasKeyword = Boolean(searchKeyword.trim());
  const isMineScoped = canReadAllReports && effectiveScope === 'mine';
  const emptyMessage = hasKeyword
    ? emptyResultMessage(searchKeyword, '등록된 업무 보고가 없습니다.')
    : isMineScoped
      ? '내가 작성한 업무 보고가 없습니다.'
      : '등록된 업무 보고가 없습니다.';

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (isMineScoped) {
    recoveryActions.push({
      id: 'scope-all',
      label: '전체 보고에서 찾기',
      onClick: () => updateListState({ reportScope: 'all', reportPage: 1 }),
    });
  }
  if (hasKeyword && searchCondition !== '2') {
    recoveryActions.push({
      id: 'cond-both',
      label: '제목+내용으로 찾기',
      onClick: () => {
        updateDraft({ searchCondition: '2' });
        updateListState({ searchCondition: '2', reportPage: 1 });
      },
    });
  }
  if (hasKeyword && searchCondition !== '1') {
    recoveryActions.push({
      id: 'cond-body',
      label: '보고 내용으로 찾기',
      onClick: () => {
        updateDraft({ searchCondition: '1' });
        updateListState({ searchCondition: '1', reportPage: 1 });
      },
    });
  }
  const isEmptyRefreshing = isPlaceholderData && isFetching && reports.length === 0;
  const showEmptyRecovery = !isReportLoading && !isEmptyRefreshing && !recovering && !isReportError && reports.length === 0 && (hasKeyword || isMineScoped);

  return (
    <>
    <WorkListPage
      title="업무 보고"
      description={description}
      breadcrumbItems={[{ label: '나의 업무' }, { label: '업무 보고' }]}
      navigation={tabs.strip}
      filterStateKey="work-report"
      activeFilters={activeFilterChips}
      totalCount={isReportError ? undefined : reportData?.total}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {/* [게이트] 링크 기여는 라우트 게이트와 같은 판정(visibleWhen 의 page)으로만 보인다 — 라우트는 막는데 화면만 보이는
              비대칭은 조용히 죽는 결함이다. */}
          {links.map(({ id, href, label, icon: Icon }) => (
            <Button key={id} asChild size="sm" variant="outline">
              <Link href={href}>
                {Icon && <Icon size={16} aria-hidden="true" />} {label}
              </Link>
            </Button>
          ))}
          <Button asChild size="sm" variant="outline">
            <Link href="/reports"><Inbox size={16} aria-hidden="true" /> 보고함</Link>
          </Button>
          {canCreateReport && (
            <Button
              size="sm"
              disabled={reportAction !== null}
              onClick={() => setReportModalOpen(true)}
            >
              <Plus size={16} aria-hidden="true" /> 보고 등록
            </Button>
          )}
        </div>
      }
      filter={
        <KeywordFilter
          label={searchConditionLabel(draft.searchCondition)}
          landmarkLabel="업무 보고 조회 조건"
          placeholder="검색어를 입력해 주세요"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          onSearch={handleSubmitFilters}
          onReset={handleResetFilters}
          clearable
          resetOnEscape
          showDraftNotice
          isDirty={isDraftDirty}
          searchConditions={{
            value: draft.searchCondition,
            options: WORK_REPORT_SEARCH_CONDITIONS,
            onChange: (value) => updateDraft({ searchCondition: normalizeSearchCondition(value) }),
          }}
          leading={canReadAllReports ? (
            <div role="group" aria-label="조회 범위" className={SEGMENT_LIST_CLASS}>
              {(['all', 'mine'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  aria-pressed={effectiveScope === scope}
                  onClick={() => updateListState({ reportScope: scope, reportPage: 1 })}
                  className={segmentItemClass(effectiveScope === scope)}
                >
                  {scope === 'all' ? '전체 보고' : '내 보고'}
                </button>
              ))}
            </div>
          ) : undefined}
        />
      }
      toolbarActions={
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">
          {isMineScoped ? '내가 작성한 보고' : '내가 작성한 보고(관리자는 전체)'}
        </span>
      }
    >
      {tabs.panel(
        <div className="space-y-3">
          <StandardDataTable
            columns={reportColumns}
            data={reports}
            accessibleLabel="업무 보고 목록"
            keyField="rptpSn"
            loading={isReportLoading || isEmptyRefreshing || recovering}
            refreshing={isPlaceholderData && isFetching}
            onRowClick={(item) => setDetailReport(item)}
            rowActionLabel={(item) => `${item.rptTtl || '제목 없음'} 업무 보고 상세 보기`}
            rowActionText="상세 보기"
            emptyMessage={emptyMessage}
            error={isReportError ? (reportError instanceof Error ? reportError : new Error('업무 보고를 불러오지 못했습니다.')) : null}
            onRetry={() => void refetchReports()}
            pagination={{
              currentPage: reportPage,
              totalPages: Math.max(1, reportTotalPages),
              onPageChange: (nextPage) => updateListState({ reportPage: nextPage }),
              // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
              pageSize: pageUnit,
              onPageSizeChange: (size) => updateListState({ pageUnit: size, reportPage: 1 }),
            }}
          />
          {showEmptyRecovery && (
            <EmptyRecoveryBar
              actions={recoveryActions}
              onResetAll={handleResetFilters}
              focusTargetRef={keywordInputRef}
            />
          )}
        </div>,
      )}
    </WorkListPage>

      <StandardModal
        isOpen={detailReport !== null}
        onClose={() => setDetailReport(null)}
        title={(liveDetailReport ?? detailReport)?.rptTtl || '업무 보고 상세'}
        maxWidth="lg"
        footer={
          detailReport && (
            <>
              <Button type="button" variant="ghost" onClick={() => setDetailReport(null)}>
                닫기
              </Button>
              {liveDetailReport?.deletable && (
                <Button
                  type="button"
                  variant="outline"
                  className="text-destructive-emphasis"
                  disabled={reportAction !== null}
                  aria-busy={(reportAction?.type === 'delete' && reportAction.id === liveDetailReport.rptpSn) || undefined}
                  onClick={() => {
                    const target = liveDetailReport;
                    setDetailReport(null);
                    void handleDeleteReport(target);
                  }}
                >
                  삭제
                </Button>
              )}
              {liveDetailReport?.editable && (
                <Button
                  type="button"
                  onClick={() => {
                    setDetailReport(null);
                    void handleEditReport(liveDetailReport);
                  }}
                >
                  보고 수정
                </Button>
              )}
            </>
          )
        }
      >
        {(() => {
          const shown = liveDetailReport ?? detailReport;
          return shown && (
          <div className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2 border-b border-border pb-3">
              <div>
                <span className="text-xs font-bold text-muted-foreground">보고 일자</span>
                <p className="mt-0.5 font-mono text-xs text-foreground">{toDisplayYmd(shown.rptYmd)}</p>
              </div>
              <div>
                <span className="text-xs font-bold text-muted-foreground">작성자</span>
                <p className="mt-0.5 text-foreground">{shown.userNm || shown.userId || '-'}</p>
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-muted-foreground">보고 내용</span>
              <p className="mt-1 whitespace-pre-wrap leading-relaxed text-foreground">
                {shown.rptCn?.trim() || '등록된 내용이 없습니다.'}
              </p>
            </div>
            <AttachmentFileList atchFileSn={shown.atchFileSn} />
          </div>
          );
        })()}
      </StandardModal>

      {/* 업무 보고 등록 다이얼로그 */}
      <StandardModal
        isOpen={isReportModalOpen}
        onClose={requestCloseReport}
        closeDisabled={reportForm.pending || reportAction?.type === 'save'}
        title={editingReport ? '업무 보고 수정' : '업무 보고 등록'}
        maxWidth="lg"
      >
        {editingReport && conflictReportId === editingReport.rptpSn && (
          <div role="alert" className="mb-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
            다른 사용자가 먼저 수정했습니다. 작성 중인 내용을 복사한 뒤 창을 닫고 다시 열어 최신 내용을 확인해 주세요.
          </div>
        )}
        <ReportCreateForm
          // key 로 모드 전환 시 폼을 새로 마운트해 기본값이 확실히 반영되게 한다.
          key={editingReport?.rptpSn ?? 'new'}
          mode={editingReport ? 'edit' : 'create'}
          initialData={editingReport ?? undefined}
          /*
            보고의 기본 일자는 서버 렌더 시점의 '오늘'(initialYmd)이다. 종전에는 세 라우트가 한 컴포넌트의 상태를 공유해 캘린더에서
            다른 달로 넘긴 뒤 보고를 등록하면 기본 일자가 그 달 1일이 됐다 — 화면을 나눈 지금은 캘린더 상태가 여기 닿지 않는다.
          */
          defaultYmd={initialYmd}
          onSubmit={handleSubmitReport}
          onCancel={requestCloseReport}
          onEditStateChange={setReportForm}
          isPending={reportAction?.type === 'save'}
        />
      </StandardModal>
    </>
  );
}
