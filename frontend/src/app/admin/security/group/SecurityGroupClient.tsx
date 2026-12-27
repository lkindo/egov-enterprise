'use client';

import { useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Trash2,
  Plus,
  Loader2,
  Users,
  RefreshCcw,
  Fingerprint,
  Binary,
  Settings
} from "lucide-react";
import { groupAdminService } from '@/services/foundation/system/GroupAdminService';
import { GroupManage } from '@/types/foundation/security';
import { SearchParams } from '@/types/foundation/system';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { FormField } from '@/app/components/ui/standard-form';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { GroupManageDtoSchema } from '@/types/generated-zod';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { FormErrorSummary } from '@/components/ui/form';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

/** 이 화면이 소유한 쿼리 키. 새로고침/무효화는 반드시 이 범위로만 좁힌다. */
const GROUPS_QUERY_KEY = ['admin-groups'] as const;

/** 미저장 판정에 쓰는 입력 칸. version·groupCrtDt 는 사용자가 고치는 값이 아니라 비교하지 않는다. */
const GROUP_FORM_KEYS = ['groupId', 'groupNm', 'groupDc'] as const;
const EMPTY_GROUP_FORM: Pick<GroupManage, (typeof GROUP_FORM_KEYS)[number]> = { groupId: '', groupNm: '', groupDc: '' };

export const securityGroupFormSchema = GroupManageDtoSchema.extend({
  groupId: GroupManageDtoSchema.shape.groupId.unwrap().trim()
    .min(1, '그룹 ID를 입력해 주세요.'),
  groupNm: GroupManageDtoSchema.shape.groupNm.unwrap().trim()
    .min(1, '그룹 명칭을 입력해 주세요.'),
  groupDc: GroupManageDtoSchema.shape.groupDc.unwrap().trim(),
});

export default function SecurityGroupClient() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다. 이 화면은 조회 권한(CLASS_GRP_READ)만으로 들어올 수 있어,
  //   종전에는 등록·수정·삭제·일괄 삭제가 모두 보였고 폼을 다 채운 뒤에야 403 을 만났다.
  //   표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canCreateGroup = canPermission(user, 'CLASS_GRP_CREATE');
  const canUpdateGroup = canPermission(user, 'CLASS_GRP_UPDATE');
  const canDeleteGroup = canPermission(user, 'CLASS_GRP_DELETE');
  const submitPendingRef = useRef(false);
  const deletePendingRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  // 비-PII 분류 코드 화면이라 이 탭 안에서 검색어·쪽·건수를 기억한다(로그아웃/계정 전환 시 자동 정리).
  const [listState, updateListState] = useSessionListState('security-group', {
    searchKeyword: '',
    page: 1,
    size: 10,
  });
  const { page, searchKeyword, size: pageSize } = listState;
  const params: SearchParams = { page, size: pageSize, searchKeyword };
  const handleReset = () => {
    setResetToken((prev) => prev + 1);
    updateListState({ searchKeyword: '', page: 1 });
  };
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<GroupManage | null>(null);
  const [deletingGroupId, setDeletingGroupId] = useState<string | null>(null);
  const [formData, setFormData] = useState<GroupManage>({
    groupId: '',
    groupNm: '',
    groupDc: '',
  });
  const validationLabels = { groupId: '그룹 ID', groupNm: '그룹 명칭', groupDc: '그룹 설명' };
  const validation = useManualFormValidation(securityGroupFormSchema, { labels: validationLabels });

  // 조회 실패를 '데이터 없음'으로 위장하지 않는다 — error/onRetry 를 테이블까지 내려보낸다.
  const { data, isPending: isListPending, isSuccess, error, refetch, isPlaceholderData, isFetching } = useQuery({
    queryKey: [...GROUPS_QUERY_KEY, page, searchKeyword, pageSize],
    queryFn: () => groupAdminService.getGroupList(params),
  });
  const isClamping = useQueryPageClamp({
    query: { data, isSuccess, isFetching, isPlaceholderData },
    page,
    size: pageSize,
    keyForPage: (nextPage) => [...GROUPS_QUERY_KEY, nextPage, searchKeyword, pageSize],
    onPageChange: (nextPage) => updateListState({ page: nextPage }),
  });

  const groups: GroupManage[] = data?.list || [];

  const createMutation = useMutation({
    mutationFn: (data: GroupManage) => groupAdminService.createGroup(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
      setIsDialogOpen(false);
      toast('분류 그룹을 등록했습니다.', 'success');
    },
    onError: (error) => {
      const fieldErrors = extractFieldErrors(error);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else toast(extractErrorMessage(error, '그룹 생성 중 시스템 예외가 발생했습니다.'), 'error');
    },
    onSettled: () => { submitPendingRef.current = false; },
  });

  const updateMutation = useMutation({
    mutationFn: (data: GroupManage) => groupAdminService.updateGroup(data.groupId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
      setIsDialogOpen(false);
      toast('분류 그룹을 수정했습니다.', 'success');
    },
    onError: (error) => {
      // 다른 관리자가 먼저 고쳤다(409). 목록을 다시 읽어, 창을 닫고 다시 열면 지금 버전으로 고칠 수 있게 한다. 입력은 창에 둔다.
      if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
      const fieldErrors = extractFieldErrors(error);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      // [2026-11-25 V2_155] 동시 수정(409)처럼 칸에 붙지 않는 거절은 서버가 준 안내를 그대로 보인다.
      else toast(extractErrorMessage(error, '정보 수정 중 시스템 예외가 발생했습니다.'), 'error');
    },
    onSettled: () => { submitPendingRef.current = false; },
  });

  /*
    [2026-09-08] 일괄 삭제 배선.

    서버 deleteGroups 는 사용자의 그룹 지정을 먼저 해제한 뒤(clearGroupIdByGroupIdIn) 한
    트랜잭션에서 지운다 — 단수 삭제 N번 반복과 다르다(중간 실패 시 일부 사용자만 그룹이
    풀린 채 남지 않는다). API 는 있었는데 화면에 다중 선택이 없어 소비자가 0 이었다.
  */
  const bulkDeleteFlight = useSingleFlight();

  const handleBulkDelete = async (targets: GroupManage[]) => {
    if (deletePendingRef.current || submitPendingRef.current) return;
    if (targets.length === 0) return;
    await bulkDeleteFlight.run(async () => {
      try {
        const ok = await confirm({
          title: '분류 그룹 일괄 삭제',
          message: `선택한 ${targets.length}개 그룹을 삭제합니다. 이 그룹들에 배정된 사용자의 그룹 지정이 해제되며 되돌릴 수 없습니다.`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!ok) return;

        await groupAdminService.deleteGroups(targets.map((group) => group.groupId));
        queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
        toast(`${targets.length}개 그룹을 삭제했습니다.`, 'success');
      } catch (bulkError: unknown) {
        toast(extractErrorMessage(bulkError, '일괄 삭제 중 시스템 예외가 발생했습니다.'), 'error');
      }
    });
  };

  const deleteMutation = useMutation({
    mutationFn: ({ groupId, version }: { groupId: string; version: number }) => groupAdminService.deleteGroup(groupId, version),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
      toast('분류 그룹을 삭제했습니다.', 'success');
    },
    onError: (deleteError: unknown) => {
      queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
      toast(extractErrorMessage(deleteError, '삭제 처리 중 시스템 예외가 발생했습니다.'), 'error');
    },
    onSettled: () => {
      deletePendingRef.current = false;
      setDeletingGroupId(null);
    },
  });

  const isSubmitPending = createMutation.isPending || updateMutation.isPending;
  const isDeletePending = deletingGroupId !== null;

  const handleCloseDialog = () => {
    if (submitPendingRef.current || deletePendingRef.current) return;
    setIsDialogOpen(false);
  };
  // 창을 연 때 채운 값(수정이면 그 그룹, 등록이면 빈 값)과 다를 때만 미저장으로 본다 — 수정 창을 열자마자 묻지 않는다.
  //   내용이 form 이 아닌 div 라 모달의 자동 입력 감지가 세지 않으므로, Esc·배경·X·취소 모두 이 함수로 닫는다.
  const dialogBaseline = editingGroup ?? EMPTY_GROUP_FORM;
  const isDialogDirty = GROUP_FORM_KEYS.some((key) => (formData[key] ?? '') !== (dialogBaseline[key] ?? ''));
  const handleRequestCloseDialog = useDirtyCloseGuard(isDialogDirty, handleCloseDialog);

  const handleCreate = () => {
    if (submitPendingRef.current || deletePendingRef.current) return;
    setEditingGroup(null);
    setFormData({ groupId: '', groupNm: '', groupDc: '' });
    validation.setFormErrors({}, false);
    setIsDialogOpen(true);
  };

  const handleEdit = (group: GroupManage) => {
    if (submitPendingRef.current || deletePendingRef.current) return;
    setEditingGroup(group);
    setFormData(group);
    validation.setFormErrors({}, false);
    setIsDialogOpen(true);
  };

  /** 파괴적 액션은 native confirm 대신 useConfirm — 본문에 대상 그룹 명칭을 노출한다. */
  const handleDelete = async (group: GroupManage) => {
    if (deletePendingRef.current || submitPendingRef.current) return;
    if (typeof group.version !== 'number') {
      void queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
      toast('그룹 버전 정보를 확인하지 못했습니다. 목록을 다시 불러온 뒤 시도해 주세요.', 'error');
      return;
    }
    const version = group.version;
    deletePendingRef.current = true;
    setDeletingGroupId(group.groupId);
    try {
      const ok = await confirm({
        title: '분류 그룹 삭제',
        message: `'${group.groupNm || group.groupId}'(${group.groupId}) 그룹을 삭제하시겠습니까? 이 그룹에 배정된 사용자의 그룹 지정이 해제됩니다.`,
        confirmText: '삭제',
        variant: 'destructive',
      });
      if (!ok) {
        deletePendingRef.current = false;
        setDeletingGroupId(null);
        return;
      }
      deleteMutation.mutate({ groupId: group.groupId, version });
    } catch {
      deletePendingRef.current = false;
      setDeletingGroupId(null);
      toast('삭제 확인을 시작하지 못했습니다.', 'error');
    }
  };

  const handleSubmit = () => {
    if (submitPendingRef.current || deletePendingRef.current) return;
    const validated = validation.validate(formData);
    if (!validated) return;
    submitPendingRef.current = true;
    if (editingGroup) {
      // [2026-11-25 V2_155] 연 그룹의 버전을 함께 보낸다 — 그 사이 다른 관리자가 고쳤으면 서버가 409 로 거부한다.
      updateMutation.mutate({
        ...validated,
        ...(editingGroup.version !== undefined ? { version: editingGroup.version } : {}),
      });
    } else {
      createMutation.mutate(validated);
    }
  };

  const columns: Column<GroupManage>[] = [
    {
      header: '도메인 그룹 ID',
      accessor: (item: GroupManage) => (
        <span className="font-mono text-xs font-semibold text-foreground">{item.groupId}</span>
      ),
      className: 'w-52'
    },
    {
      header: '그룹 이름',
      accessor: (item: GroupManage) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-[length:var(--font-size-body)] font-semibold text-foreground">{item.groupNm}</span>
          <span className="block max-w-[300px] truncate text-xs text-muted-foreground">{item.groupDc || '설명 없음'}</span>
        </div>
      )
    },
    {
      header: '등록일',
      accessor: (item: GroupManage) => (
        <span className="text-xs tabular-nums text-muted-foreground">{item.groupCrtDt || '-'}</span>
      ),
      className: 'w-44'
    },
    // 수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
    ...(canUpdateGroup || canDeleteGroup ? [{
      header: '관리',
      className: 'text-right w-28',
      accessor: (item: GroupManage) => (
        <div className="flex justify-end gap-1">
          {canUpdateGroup && (
            <Button variant="ghost" size="icon-sm" disabled={isDeletePending || isSubmitPending} onClick={() => handleEdit(item)} aria-label={`${item.groupNm || item.groupId} 그룹 수정`}>
              <Settings size={16} aria-hidden="true" />
            </Button>
          )}
          {canDeleteGroup && (
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={isDeletePending || isSubmitPending}
              aria-busy={deletingGroupId === item.groupId || undefined}
              onClick={() => { void handleDelete(item); }}
              aria-label={`${item.groupNm || item.groupId} 그룹 ${deletingGroupId === item.groupId ? '삭제 중' : '삭제'}`}
              className="text-destructive-emphasis hover:bg-destructive/10"
            >
              {deletingGroupId === item.groupId
                ? <Loader2 size={16} aria-hidden="true" className="animate-spin" />
                : <Trash2 size={16} aria-hidden="true" />}
            </Button>
          )}
        </div>
      )
    }] : []),
  ];

  const trimmedKeyword = searchKeyword.trim();
  const activeFilters: ActiveFilterChip[] = trimmedKeyword
    ? [{ id: 'keyword', label: `검색: ${trimmedKeyword}`, onClear: handleReset }]
    : [];
  const showEmptyRecovery = !isListPending && !error && !isClamping && groups.length === 0 && Boolean(trimmedKeyword);

  return (
    <WorkListPage
      title="사용자 분류 그룹"
      description="사용자를 분류하는 그룹을 조회·등록·수정·삭제합니다. 권한 그룹과 달리 기능권한이나 메뉴 접근을 부여하지 않습니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '사용자 분류 그룹' }]}
      filterStateKey="security-group"
      totalCount={error ? undefined : data?.total}
      activeFilters={activeFilters}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            aria-label="사용자 분류 그룹 목록 새로고침"
            className="gap-2"
          >
            <RefreshCcw size={16} aria-hidden="true" />
            새로고침
          </Button>
          {canCreateGroup && (
            <Button size="sm" onClick={handleCreate} disabled={isDeletePending || isSubmitPending} className="gap-2">
              <Plus size={16} aria-hidden="true" /> 분류 그룹 등록
            </Button>
          )}
        </>
      }
      filter={
        // 서버는 분류 그룹 이름의 앞부분 일치로만 찾는다(그룹 ID 는 보지 않는다) — 라벨이 그 밖의 검색을 약속하지 않게 한다.
        <KeywordFilter
          label="분류 그룹 이름"
          placeholder="이름 앞부분으로 검색"
          searchHint="분류 그룹 이름의 앞부분을 검색합니다."
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => updateListState({ searchKeyword: next, page: 1 })}
          onReset={handleReset}
        />
      }
    >
      <StandardDataTable
        accessibleLabel="사용자 분류 그룹 목록"
        // 일괄 삭제 권한이 없으면 일괄 작업도 선택 체크박스도 두지 않는다.
        enableSelection={canDeleteGroup}
        // 검색어·쪽 크기가 바뀌면 선택을 비운다 — 캐시된 결과에 같은 행이 남아도 이전 조건의 선택이 일괄 삭제 대상으로 살아남지 않게.
        selectionScope={`${searchKeyword}|${pageSize}`}
        bulkActions={canDeleteGroup ? [{
          label: '선택 그룹 삭제',
          variant: 'destructive',
          disabled: bulkDeleteFlight.pending || isDeletePending || isSubmitPending,
          ariaBusy: bulkDeleteFlight.pending,
          pendingLabel: '삭제 처리 중…',
          onClick: (items) => { void handleBulkDelete(items); },
        }] : []}
        keyField="groupId"
        columns={columns}
        data={groups}
        loading={isListPending}
        refreshing={isPlaceholderData && isFetching}
        error={error as Error | null}
        onRetry={() => refetch()}
        emptyMessage={emptyResultMessage(searchKeyword, '등록된 사용자 분류 그룹이 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage ?? 1,
          onPageChange: (p) => updateListState({ page: p }),
          pageSize: data?.size ?? pageSize,
          onPageSizeChange: (size: number) => updateListState({ size, page: 1 }),
        }}
      />
      {showEmptyRecovery && (
        <EmptyRecoveryBar
          onResetAll={handleReset}
          focusTargetRef={searchInputRef}
        />
      )}

      {/* Group Configuration Modal */}
      <StandardModal
        isOpen={isDialogOpen}
        onClose={handleRequestCloseDialog}
        title={editingGroup ? '분류 그룹 수정' : '분류 그룹 등록'}
        maxWidth="xl"
        closeDisabled={isSubmitPending || isDeletePending}
      >
        <div className="space-y-4 p-4">
          <FormErrorSummary
            errors={validation.errors}
            labels={validationLabels}
            onNavigate={(name) => { validation.focusError(name); }}
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField htmlFor="groupId" label="분류 그룹 ID" required error={validation.errors.groupId} description="다른 분류 그룹과 겹치지 않는 식별자입니다. 등록 뒤에는 바꿀 수 없습니다.">
              <div className="relative">
                <Fingerprint size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="groupId"
                  {...validation.fieldProps('groupId')}
                  value={formData.groupId || ''}
                  onChange={(e) => {
                    validation.clearError('groupId');
                    setFormData(prev => ({ ...prev, groupId: e.target.value }));
                  }}
                  disabled={!!editingGroup}
                  readOnly={isSubmitPending}
                  required
                  maxLength={20}
                  className="pl-9 font-mono"
                  placeholder="그룹 식별자"
                />
              </div>
            </FormField>
            <FormField htmlFor="groupNm" label="분류 그룹 이름" required error={validation.errors.groupNm} description="목록과 사용자 등록 화면의 선택지에 보이는 이름입니다.">
              <div className="relative">
                <Users size={16} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="groupNm"
                  {...validation.fieldProps('groupNm')}
                  value={formData.groupNm || ''}
                  onChange={(e) => {
                    validation.clearError('groupNm');
                    setFormData(prev => ({ ...prev, groupNm: e.target.value }));
                  }}
                  // 저장 중에는 disabled 가 아니라 readOnly 로 잠근다 — 서버 칸 오류의 초점 이동은 잠금이 풀리기 전에 돌 수 있고,
                  //   disabled 칸은 초점을 받지 못해 오류 칸을 건너뛴다. readOnly 는 타이핑만 막고 초점은 받는다.
                  readOnly={isSubmitPending}
                  required
                  maxLength={100}
                  className="pl-9"
                  placeholder="그룹 명칭 입력"
                />
              </div>
            </FormField>
          </div>

          <FormField htmlFor="groupDc" label="분류 기준 설명" error={validation.errors.groupDc} description="사용자를 분류하는 목적과 기준을 입력하세요. 접근권한은 별도로 설정합니다.">
            {/* 아이콘 자리를 비우는 pl 은 p 뒤에 둔다 — cn(twMerge)은 뒤의 p 가 앞의 pl 을 지워 아이콘이 글자와 겹친다. */}
            <div className="relative">
              <Binary size={16} aria-hidden="true" className="absolute left-3 top-3 text-muted-foreground" />
              <Textarea
                id="groupDc"
                {...validation.fieldProps('groupDc')}
                value={formData.groupDc || ''}
                onChange={(e) => {
                  validation.clearError('groupDc');
                  setFormData(prev => ({ ...prev, groupDc: e.target.value }));
                }}
                readOnly={isSubmitPending}
                maxLength={4000}
                className="min-h-[140px] resize-none p-3 pl-9"
                placeholder="상세 설명 입력..."
              />
            </div>
          </FormField>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={handleRequestCloseDialog}
              disabled={isSubmitPending || isDeletePending}
              className="flex-1 h-[var(--control-h)] rounded-md font-medium text-sm border border-border text-muted-foreground bg-card hover:bg-muted hover:text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring cursor-pointer flex items-center justify-center"
            >
              취소
            </button>
            <Button onClick={handleSubmit} aria-busy={isSubmitPending || undefined} disabled={isSubmitPending || isDeletePending} className="flex-[2]">
              {isSubmitPending ? <Loader2 size={16} aria-hidden="true" className="animate-spin" /> : null}
              <span>{editingGroup ? '그룹 수정' : '그룹 등록'}</span>
            </Button>
          </div>
        </div>
      </StandardModal>
    </WorkListPage>
  );
}
