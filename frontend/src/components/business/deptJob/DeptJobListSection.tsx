'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { FolderCog, Plus } from 'lucide-react';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { Button } from '@/components/ui/button';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { deptJobKeys } from '@/queries/dept-job-keys';
import { deptJobUserService } from '@/services/business/user/deptJob/DeptJobUserService';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { DeptJobForm, PRIORITY_LABEL, type DeptJobFormValues } from '@/components/business/deptJob/DeptJobForm';
// sonner 직접 호출은 문자열 정규화 페일세이프가 없어 객체가 들어오면 '[object Object]' 가 노출된다.
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { DeptJobBoxManageDialog } from '@/components/business/deptJob/DeptJobBoxManageDialog';
import { useWorkHubTabStrip } from '@/components/business/work-hub/work-hub-tabs';
import { DeptJobDeadline, DeptJobStatusBadge } from '@/components/business/deptJob/dept-job-status';
import { type DeptJobListStatus, type DeptJobStatusCode, type DeptJobVO } from '@/types/business/deptJob';
import { failureMessage } from '@/lib/safe-error-log';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';

/**
 * A1 — 부서 업무 목록 섹션(조회·등록·완료·삭제).
 *
 * [왜 core 컴포넌트인가] 부서 업무 테이블(tb_dept_task_info·tb_dept_job_bx)은 **core 소유**인데
 * 이 목록 UI 는 `src/app/admin/work-hub/WorkHubClient.tsx`(demo pack 소유) 안에 있었다. 재사용
 * base 생성기의 frontend projection 은 removePaths 를 전이적으로 cascade 제거하므로,
 * `/smart-toolkit/dept-job` 목록 라우트가 그 파일을 import 한다는 이유만으로 core·collaboration
 * 프로필에서 함께 빠졌다 — 기능(테이블·API)은 있는데 목록 화면이 없는 불일치였다.
 * 일정·보고는 테이블도 demo 소유라 일관되며, 어긋난 것은 부서 업무 하나뿐이었다.
 *
 * 이 디렉터리(`src/components/business/deptJob`)는 어느 pack 의 removePaths 에도 없으므로
 * 이 파일은 모든 프로필에 남는다. 그래서 여기에는 **기능 소유 모듈을 import 하지 않는다** —
 * 보고(`components/business/report`)·일정(`components/business/schedule`) 어느 쪽도 참조하지 않는다.
 * [업무 허브 분해 W1] 나의 업무 탭 줄은 core 도우미(useWorkHubTabStrip)가 그린다 — 업무 보고·일정 탭은 그 기능의 링크 기여라
 * 기능이 빠진 구성에서는 탭만 사라지고, 기여 탭이 하나도 없으면 탭 줄도 tabpanel 도 그리지 않는다.
 */
export interface DeptJobListSectionProps {
  breadcrumbItems?: { label: string }[];
  /** 조회조건 접힘 상태 저장 키(A1 G2). 화면마다 달라야 하므로 소비자가 명시한다. */
  filterStateKey?: string;
}

const DEFAULT_BREADCRUMB_ITEMS = [{ label: '나의 업무' }, { label: '업무 관리' }];

const LIST_STATE_DEFAULTS = { searchKeyword: '', jobPage: 1, jobScope: 'mine', jobStatus: 'open', pageUnit: 10 };

const LIST_STATUS_OPTIONS: ReadonlyArray<{ value: DeptJobListStatus; label: string }> = [
  { value: 'open', label: '미완료' },
  { value: 'done', label: '완료' },
  { value: 'all', label: '전체' },
];

export function DeptJobListSection({
  breadcrumbItems = DEFAULT_BREADCRUMB_ITEMS,
  filterStateKey = 'dept-job',
}: DeptJobListSectionProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  // 업무 관리는 나의 업무의 core 탭이다 — 지금 화면의 경로가 core 탭 경로다.
  const tabs = useWorkHubTabStrip('/smart-toolkit/dept-job');

  // 조회어. KeywordFilter 는 '조회' 버튼·Enter 로만 제출하는 명시 제출 컴포넌트이므로
  // 이 값은 타이핑이 아니라 onSearch 에서만 갱신된다 — 디바운스가 필요 없고 실제로도 없다.
  // (이 화면에서 디바운스가 실재하는 곳은 DeptJobForm 의 담당자 검색 피커뿐이다.)
  /*
    조회 조건(검색어·페이지·조회 범위·상태·페이지당 건수)을 이 탭이 살아 있는 동안 화면 키로 기억한다 — 상세의
    '목록으로' 가 뒤로 가도 목록은 새로 마운트되므로 컴포넌트 상태만으로는 조건이 사라진다. URL 에는 싣지 않는다(PD-UX-002).
  */
  const [listState, updateListState] = useSessionListState(`dept-job-list:${filterStateKey}`, LIST_STATE_DEFAULTS);
  const searchKeyword = listState.searchKeyword;
  const setSearchKeyword = (keyword: string) => updateListState({ searchKeyword: keyword });
  // 목록 페이지(1-based). 종전에는 페이저가 없어 상위 N건만 보이고 나머지는 도달할 수 없었다.
  const jobPage = listState.jobPage;
  const setJobPage = (page: number) => updateListState({ jobPage: page });
  // 업무 목록의 소유 스코프. 기본은 '내 업무'(내가 담당자인 업무)이고, 토글로 부서 전체를 볼 수 있다.
  // 서버도 scope 미지정을 'mine' 으로 해석하므로 기본값이 양쪽에서 일치한다.
  const jobScope: 'mine' | 'dept' = listState.jobScope === 'dept' ? 'dept' : 'mine';
  const setJobScope = (scope: 'mine' | 'dept') => updateListState({ jobScope: scope });
  // 끝나지 않은 업무를 먼저 보인다. 순서는 상태 구분마다 서버가 정한다.
  const storedStatus = listState.jobStatus;
  const jobStatus: DeptJobListStatus = storedStatus === 'done' || storedStatus === 'all' ? storedStatus : 'open';
  const setJobStatus = (status: DeptJobListStatus) => updateListState({ jobStatus: status });
  /** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
  const pageUnit = listState.pageUnit;
  const setPageUnit = (size: number) => updateListState({ pageUnit: size });
  /*
    업무 등록 다이얼로그.

    [왜 모달인가] 카탈로그 A3-1 의 기본 규칙이다 — 부서 업무 폼은 첨부·리치에디터도,
    다단계 마법사도, 공유 대상 URL 도 아니다. 반면 이 화면의 조회 상태(검색어·페이지·
    조회범위·페이지당 건수)는 전부 이 컴포넌트의 useState 라 라우트를 떠나면 전손된다.
    '부서 전체 · 3페이지 · 키워드' 로 좁혀 둔 사용자가 업무 하나를 등록하면 그 조건이
    통째로 사라지던 것이 종전 동작이다.

    [`/create` 페이지는 그대로 둔다] 같은 DeptJobForm 을 쓰는 서로 다른 컨테이너이며
    전용 등록 화면은 독립 URL 이 필요한 진입(북마크·딥링크)을 계속 받는다.
  */
  const [isJobModalOpen, setJobModalOpen] = useState(false);
  const [jobDirty, setJobDirty] = useState(false);
  const [jobFormPending, setJobFormPending] = useState(false);
  // 진행 중인 동작의 종류와 대상 행을 함께 들고 행별 aria-busy 를 정확히 찍는다.
  const [jobAction, setJobAction] = useState<{ type: 'save' | 'delete' | 'status'; id?: number } | null>(null);
  const jobActionPendingRef = React.useRef(false);
  const isJobSavePending = jobAction?.type === 'save' || jobFormPending;
  const confirm = useConfirm();
  const { user } = useAuth();
  const canCreateJob = canPermission(user, 'DEPT_JOB_CREATE');
  // 완료 단추의 기능 권한. 어느 업무를 바꿀 수 있는지는 서버 힌트(editable)가 정한다.
  const canUpdateJob = canPermission(user, 'DEPT_JOB_UPDATE');
  // '업무함 관리' 버튼은 업무함 조회 권한(DEPT_BOX_READ) 보유자에게 보인다 — 기본 배정상
  //   ROLE_USER 도 이 권한을 가지므로 일반 사용자에게도 보인다. 다이얼로그 안의 등록·수정·삭제 버튼은 각 쓰기
  //   권한(DEPT_BOX_CREATE·UPDATE·DELETE)으로 가리고, 서버도 같은 권한을 집행한다. 표시 판정일 뿐 인가가 아니다(H3).
  const canManageBoxes = canPermission(user, 'DEPT_BOX_READ');
  const [boxManageOpen, setBoxManageOpen] = useState(false);
  const { toast } = useToast();

  // 모달 닫기. 성공 저장은 이 함수를 직접 부르고(이미 저장했으므로 물어볼 것이 없다),
  // 사용자의 닫기 요청은 아래 가드를 거친다.
  const closeJobModal = React.useCallback(() => {
    setJobModalOpen(false);
    setJobDirty(false);
    setJobFormPending(false);
  }, []);
  // 권한이 다시 생겨도 닫힌 폼과 저장 대기 상태를 되살리지 않는다.
  if (!canCreateJob && isJobModalOpen) closeJobModal();
  // 미저장 입력을 들고 닫으려 하면 확인을 받는다 — 전용 페이지(DeptJobCreateClient)가 라우터
  // 가드로 받는 것과 같은 보호를, 같은 문구로 모달에도 준다.
  const confirmCloseJob = useDirtyCloseGuard(jobDirty, closeJobModal);
  const requestCloseJob = React.useCallback(() => {
    if (isJobSavePending) return;
    confirmCloseJob();
  }, [isJobSavePending, confirmCloseJob]);
  const handleJobEditState = React.useCallback((s: { dirty: boolean; pending: boolean }) => {
    setJobDirty(s.dirty);
    setJobFormPending(s.pending);
  }, []);

  // ⚠ 종전에는 getDeptJobBoxes(업무'함')를 조회했다. 그런데 이 화면의 '업무 등록' 버튼은
  //   부서 업무(DeptJob)를 만든다 — 서로 다른 엔티티라, 등록한 업무가 목록에 영원히 나타나지 않았다.
  //   업무함은 부서 단위 구조물이고 '업무함 관리' 다이얼로그가 따로 다루므로(쓰기는 DEPT_BOX_CREATE·UPDATE·DELETE
  //   권한) 이 목록의 대상이 아니다.
  const {
    data: jobData,
    isPending: isJobLoading,
    isError: isJobError,
    error: jobError,
    refetch: refetchJobs,
    isPlaceholderData,
    isFetching,
  } = useQuery({
    // jobScope·jobStatus 를 queryKey 에 포함해야 토글 시 재조회된다. 빠뜨리면 캐시된 이전 결과가
    // 그대로 남아 "토글이 먹지 않는" 것처럼 보인다.
    queryKey: deptJobKeys.jobs(searchKeyword, jobPage, jobScope, pageUnit, jobStatus),
    // [2026-08-29] searchCondition 을 함께 보낸다. 서버(DeptJobService)는 조건이
    //   '0'(부서업무명)·'1'(내용)·'2'(담당자ID) 일 때만 술어를 붙이고, 그 밖에는 **아무것도
    //   거르지 않는다**. 종전에는 조건 없이 키워드만 보내 무엇을 입력해도 전체 목록이 그대로
    //   나왔고, 화면은 그것을 검색 결과처럼 보여 줬다.
    queryFn: () => deptJobUserService.getDeptJobList({ searchCondition: '0', searchWrd: searchKeyword, page: jobPage, size: pageUnit, scope: jobScope, status: jobStatus }),
  });
  const jobs = jobData?.list || [];
  const jobTotalPages = jobData?.totalPage ?? 1;
  // 번호는 목록에 놓인 차례를 전체 건수에서 거꾸로 센다. 기준은 표가 그리는 행과 **같은 응답**의
  // total·page·size 다 — 요청 값(jobPage·pageUnit)으로 세면 쪽을 옮기는 사이 이전 쪽 행에 새 쪽 번호가 섞여 0·음수가 나온다.
  const jobRowNumberBase = jobData ? jobData.total - (jobData.page - 1) * jobData.size : 0;

  /**
   * 부서 업무 등록. 저장 후 목록에 그대로 머물러 조회 조건(검색어·페이지·조회범위)을 보존한다.
   * 담당자·업무함·PK 는 서버가 판정하거나 채번하므로 폼 값만 그대로 보낸다.
   */
  const handleSubmitJob = async (values: DeptJobFormValues) => {
    // [상호 잠금] 이 섹션의 write 는 셋(업무 등록·상태 변경·업무 삭제)이며 같은 `['work-jobs']` 를
    //   무효화하므로 서로 막는다 — handleChangeStatus·handleDeleteJob 도 대칭으로 같은 ref 를 본다
    //   (폼 검증 census 의 상호 잠금 계약).
    if (jobActionPendingRef.current) return;
    jobActionPendingRef.current = true;
    setJobAction({ type: 'save' });
    try {
      await deptJobUserService.createDeptJob(values);
      toast('업무가 등록되었습니다.', 'success');
      // 저장에 성공했으므로 가드를 거치지 않고 곧장 닫는다.
      closeJobModal();
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      /*
        [조회범위 안내] 서버의 'mine' 술어는 `picId = 나 OR (담당자 없음 AND 내가 등록)` 이다
        (DeptJobService#searchDeptJobs). 담당자를 **타인으로 지정**하면 방금 만든 업무가
        이 목록에 나타나지 않는다. 종전에는 등록 후 상세 화면으로 떠났기 때문에 이 사실이
        가려져 있었지만, 목록에 머무는 지금은 사용자에게 '등록이 실패했다'로 읽힌다.
        화면이 사실을 말하고 어디서 볼 수 있는지 알려 준다(G10 죽은 어포던스 금지의 반대 방향 —
        일어난 일을 숨기지 않는다).
      */
      const assignee = values.picId?.trim();
      if (jobScope === 'mine' && assignee && assignee !== user?.esntlId) {
        toast('담당자를 다른 사람으로 지정해 「내 업무」 목록에는 보이지 않습니다. 「부서 전체」로 바꾸면 확인할 수 있습니다.', 'info');
      }
    } catch (error) {
      // 필드 오류는 공용 폼이 귀속·focus 하도록 되돌린다.
      if (extractFieldErrors(error)) throw error;
      toast(failureMessage(error, '업무 등록에 실패했습니다.'), 'error');
    } finally {
      jobActionPendingRef.current = false;
      setJobAction(null);
    }
  };

  /** 완료·완료 취소(행 액션). 할 일과 진행 중 사이의 변경은 상세에서 한다. */
  const handleChangeStatus = async (item: DeptJobVO, next: DeptJobStatusCode) => {
    if (jobActionPendingRef.current) return;
    jobActionPendingRef.current = true;
    setJobAction({ type: 'status', id: item.deptTaskSn });
    try {
      if (item.version == null) throw new Error('업무 정보를 다시 불러옵니다. 최신 내용을 확인한 뒤 다시 시도해 주세요.');
      await deptJobUserService.changeDeptJobStatus(item.deptTaskSn, next, item.version);
      toast(
        next === 'DONE'
          ? `'${item.deptTaskNm || '제목 없음'}' 업무를 완료했습니다. 완료 목록에서 되돌릴 수 있습니다.`
          : `'${item.deptTaskNm || '제목 없음'}' 업무의 완료를 취소했습니다. 진행 중으로 바뀌었습니다.`,
        'success',
      );
      // 상태로 좁힌 목록에서는 이 행이 빠진다. 마지막 쪽의 마지막 행이었으면 앞 쪽으로 옮긴다.
      if (jobStatus !== 'all' && jobs.length <= 1 && jobPage > 1) setJobPage(jobPage - 1);
    } catch (error) {
      toast(extractErrorMessage(error, '상태를 바꾸지 못했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.'), 'error');
    } finally {
      // 실패해도 다시 읽는다 — 다른 사람이 먼저 고쳤으면(409) 지금 행의 버전으로는 다시 눌러도 거부된다.
      void queryClient.invalidateQueries({ queryKey: deptJobKeys.detail(item.deptTaskSn) });
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
      jobActionPendingRef.current = false;
      setJobAction(null);
    }
  };

  /**
   * 부서 업무 삭제(행 액션).
   *
   * 종전에는 업무 행에 '상세' 버튼 하나뿐이라, 업무 하나를 지우려면 상세로 들어갔다가
   * 삭제 후 목록으로 튕겨 나와야 했다 — 그 왕복에서 조회 상태(검색어·페이지·조회범위·
   * 페이지당 건수)가 통째로 초기화된다.
   *
   * [수정은 여기 두지 않는다] 수정의 정본은 상세 화면의 인라인 편집이고 그 화면은 모든
   * 프로필에서 도달 가능하다(상세 버튼). 행 수정 모달을 더하면 진짜 중복 경로가 된다.
   */
  const handleDeleteJob = async (item: { deptTaskSn: number; deptTaskNm?: string | null }) => {
    if (jobActionPendingRef.current) return;
    jobActionPendingRef.current = true;
    setJobAction({ type: 'delete', id: item.deptTaskSn });
    try {
      const ok = await confirm({
        title: '업무 삭제',
        message: `'${item.deptTaskNm || '제목 없음'}' 업무를 삭제하시겠습니까? 댓글도 함께 지워지며, 삭제한 업무는 되돌릴 수 없습니다.`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;
      await deptJobUserService.deleteDeptJob(item.deptTaskSn);
      toast('업무가 삭제되었습니다.', 'success');
      await queryClient.invalidateQueries({ queryKey: deptJobKeys.jobsRoot });
    } catch {
      toast('삭제에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.', 'error');
    } finally {
      jobActionPendingRef.current = false;
      setJobAction(null);
    }
  };

  const jobColumns: Column<DeptJobVO>[] = [
    {
      header: '번호',
      accessor: (_, index) => <span className="font-mono text-xs font-bold text-muted-foreground">{jobRowNumberBase - (index ?? 0)}</span>,
      className: 'w-16 text-center'
    },
    {
      header: '업무명',
      accessor: (item) => (
        <Link href={`/smart-toolkit/dept-job/${item.deptTaskSn}`} className="flex flex-col gap-1 py-1">
          <span className="text-sm font-bold text-foreground group-hover:text-primary transition-colors tracking-tight">{item.deptTaskNm}</span>
          <span className="flex flex-wrap gap-x-2 text-xs font-bold text-muted-foreground tracking-tight">
            <span>{item.deptTaskBoxNm || '업무함 미지정'}</span>
            <span>우선순위 {PRIORITY_LABEL[item.prrtyRnk ?? ''] ?? '미지정'}</span>
          </span>
        </Link>
      ),
      className: 'min-w-40'
    },
    {
      header: '담당자',
      accessor: (item) => <span className="text-xs font-bold text-muted-foreground tracking-tight">{item.picNm || '미지정'}</span>,
      className: 'w-28'
    },
    {
      header: '상태',
      accessor: (item) => <DeptJobStatusBadge code={item.deptTaskSttsCd} />,
      className: 'w-24'
    },
    {
      header: '마감일',
      accessor: (item) => <DeptJobDeadline job={item} />,
      className: 'w-44'
    },
    {
      // 상세는 열람·수정의 정본 경로(공유 가능한 URL)이고, 삭제는 목록을 떠나지 않고 끝낸다.
      header: '관리',
      accessor: (item) => (
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="font-bold h-[var(--control-h)]"
            aria-label={`${item.deptTaskNm || '업무'} 상세 보기`}
            disabled={jobAction !== null}
            onClick={() => router.push(`/smart-toolkit/dept-job/${item.deptTaskSn}`)}
          >
            상세
          </Button>
          {canUpdateJob && item.editable ? (
          <Button
            variant="ghost"
            size="sm"
            className="font-bold h-[var(--control-h)]"
            aria-label={`${item.deptTaskNm || '업무'} ${item.deptTaskSttsCd === 'DONE' ? '완료 취소' : '완료'}`}
            aria-busy={jobAction?.type === 'status' && jobAction.id === item.deptTaskSn || undefined}
            disabled={jobAction !== null}
            onClick={() => handleChangeStatus(item, item.deptTaskSttsCd === 'DONE' ? 'DOING' : 'DONE')}
          >
            {item.deptTaskSttsCd === 'DONE' ? '완료 취소' : '완료'}
          </Button>
          ) : null}
          {/* 삭제는 서버가 이 행을 지울 수 있다고 판정한 사람에게만 보인다(담당자, 공석이면 등록자, 또는 관리 권한) —
              누구에게나 보이면 남의 업무에서 확인까지 거친 뒤에야 거절을 만난다. */}
          {item.deletable ? (
          <Button
            variant="ghost"
            size="sm"
            data-testid="job-delete"
            aria-label={`${item.deptTaskNm || '업무'} ${jobAction?.type === 'delete' && jobAction.id === item.deptTaskSn ? '삭제 중' : '삭제'}`}
            aria-busy={jobAction?.type === 'delete' && jobAction.id === item.deptTaskSn || undefined}
            disabled={jobAction !== null}
            /* 상태색은 하드코딩 팔레트(rose)가 아니라 시맨틱 토큰을 쓴다 — design-tokens.md 의
               치환 지침 `red·rose → destructive(강조는 -emphasis)`. */
            className="px-3 font-bold text-destructive-emphasis hover:bg-destructive hover:text-destructive-foreground h-[var(--control-h)]"
            onClick={() => handleDeleteJob(item)}
          >
            삭제
          </Button>
          ) : null}
        </div>
      ),
      className: 'w-52 text-right'
    }
  ];

  const statusWord = jobStatus === 'open' ? '미완료 ' : jobStatus === 'done' ? '완료한 ' : '';
  const jobTable = (
    <StandardDataTable
      columns={jobColumns}
      data={jobs}
      accessibleLabel="부서 업무 목록"
      loading={isJobLoading}
      refreshing={isPlaceholderData && isFetching}
      // 목록이 '내 업무'나 상태로 좁혀진 상태의 빈 화면은 데이터 유실처럼 보이기 쉽다.
      // 왜 비었는지와 다음 행동을 문구로 알려 준다.
      emptyMessage={
        jobScope === 'mine'
          ? `내가 담당자인 ${statusWord}업무가 없습니다. 부서 전체를 보려면 조회 범위에서 '부서 전체'를 선택해 주세요.`
          : emptyResultMessage(searchKeyword, statusWord ? `${statusWord}업무가 없습니다.` : '등록된 업무가 없습니다.')
      }
      error={isJobError ? (jobError instanceof Error ? jobError : new Error('업무 목록을 불러오지 못했습니다.')) : null}
      onRetry={() => void refetchJobs()}
      pagination={{
        currentPage: jobPage,
        totalPages: Math.max(1, jobTotalPages),
        onPageChange: setJobPage,
        // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
        pageSize: pageUnit,
        onPageSizeChange: (size) => { setPageUnit(size); setJobPage(1); },
      }}
    />
  );

  return (
    <>
      <WorkListPage
        title="업무 관리"
        description="부서 업무의 상태·마감일·담당자를 조회합니다."
        breadcrumbItems={breadcrumbItems}
        filterStateKey={filterStateKey}
        totalCount={isJobError ? undefined : jobData?.total}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {tabs.strip}
            {canManageBoxes && (
              <Button size="sm" variant="outline" onClick={() => setBoxManageOpen(true)}>
                <FolderCog size={16} aria-hidden="true" /> 업무함 관리
              </Button>
            )}
            {canCreateJob && (
              <Button
                size="sm"
                disabled={jobAction !== null}
                onClick={() => setJobModalOpen(true)}
              >
                <Plus size={16} aria-hidden="true" /> 업무 등록
              </Button>
            )}
          </div>
        }
        filter={
          <KeywordFilter
            /*
              [2026-08-29] 라벨은 실제 검색 축이다. 서버가 붙일 수 있는 축은 업무명·내용·
              담당자ID 셋인데 담당자 축은 이름이 아니라 picId(계정 식별자)다. 이름으로 찾으리라
              기대하면 계속 0건이 나오므로 약속하지 않는다. 지금 보내는 축은 업무명이다.
            */
            label="업무명"
            placeholder="검색어를 입력해 주세요"
            value={searchKeyword}
            onSearch={(keyword) => { setSearchKeyword(keyword); setJobPage(1); }}
          >
            <div className="space-y-1">
              <span id="job-scope-label" className="block text-[length:var(--font-size-body)] font-medium">조회 범위</span>
              <div role="group" aria-labelledby="job-scope-label" className={SEGMENT_LIST_CLASS}>
                {(['mine', 'dept'] as const).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    aria-pressed={jobScope === scope}
                    onClick={() => { setJobScope(scope); setJobPage(1); }}
                    className={segmentItemClass(jobScope === scope)}
                  >
                    {scope === 'mine' ? '내 업무' : '부서 전체'}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <span id="job-status-label" className="block text-[length:var(--font-size-body)] font-medium">상태</span>
              <div role="group" aria-labelledby="job-status-label" className={SEGMENT_LIST_CLASS}>
                {LIST_STATUS_OPTIONS.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={jobStatus === value}
                    onClick={() => { setJobStatus(value); setJobPage(1); }}
                    className={segmentItemClass(jobStatus === value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </KeywordFilter>
        }
        toolbarActions={
          /* 지표 카드 3장을 한 줄 요약으로 수렴한다. */
          <span className="text-[length:var(--font-size-body)] text-muted-foreground">
            {jobScope === 'mine' ? `내가 담당인 ${statusWord}업무` : `부서 전체 ${statusWord}업무`}
          </span>
        }
      >
        {/*
          탭 패널은 **탭 줄이 실재할 때만** 그린다. 탭 버튼들이 aria-controls="work-hub-tabpanel" 로 이 영역을 가리키지만,
          기여 탭이 없는 구성에는 탭 줄 자체가 없으므로 가리키는 탭이 없는 tabpanel 을 남기지 않는다(도우미가 판정한다).
        */}
        {tabs.panel(jobTable)}
      </WorkListPage>

      {/* 업무 등록 다이얼로그 — 열릴 때만 마운트해 담당자 피커의 조회 훅이 목록 렌더에 끼지 않게 한다. */}
      {canCreateJob && isJobModalOpen && (
        <StandardModal
          isOpen
          onClose={requestCloseJob}
          closeDisabled={isJobSavePending}
          title="부서 업무 등록"
          maxWidth="2xl"
        >
          <DeptJobForm
            mode="create"
            onSubmit={handleSubmitJob}
            onCancel={requestCloseJob}
            onEditStateChange={handleJobEditState}
            isPending={jobAction?.type === 'save'}
          />
        </StandardModal>
      )}

      {/* 열릴 때만 마운트한다 — 닫으면 폼·선택 상태가 함께 버려지고, 다이얼로그의 조회 훅이 목록 렌더에 끼지 않는다. */}
      {canManageBoxes && boxManageOpen && (
        <DeptJobBoxManageDialog isOpen onClose={() => setBoxManageOpen(false)} />
      )}
    </>
  );
}
