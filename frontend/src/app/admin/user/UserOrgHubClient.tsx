'use client';

import { use, useCallback, useEffect, useId, useMemo, useRef, useState, useTransition, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Network, UserMinus } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { FilterToggle } from '@/app/components/patterns/filter-toggle';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { MasterDetailLayout } from '@/app/components/patterns/master-detail-page';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { Column, StandardDataTable, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { AdminPasswordResetForm } from '@/components/admin/user/AdminPasswordResetForm';
import { DeptBulkRegisterDialog } from '@/components/admin/user/DeptBulkRegisterDialog';
import { UserBulkRegisterDialog } from '@/components/admin/user/UserBulkRegisterDialog';
import { DepartmentForm, type DeptFormValues } from '@/components/admin/user/DepartmentForm';
import { UserManageForm, type UserFormValues } from '@/components/admin/user/UserManageForm';
import { useAuth } from '@/contexts/AuthContext';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { requestAccountMfa } from '@/lib/navigation/command-center-bridge';
import { handOffTarget } from '@/lib/navigation/target-handoff';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { cn } from '@/lib/utils';
import { userOrgKeys } from '@/queries/user-org-keys';
import { deptAdminService, type Department } from '@/services/foundation/system/DeptAdminService';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import type { UserManage } from '@/types/foundation/user';
import { AbsenceActionCell, absenceStaticColumns, approvalDelegationAvailable, UserOrgAbsenceBanner } from './UserOrgAbsenceColumns';
import { UserOrgBulkMoveDialog, UserOrgBulkStatusDialog } from './UserOrgBulkDialogs';
import { UserOrgDeptMaster } from './UserOrgDeptMaster';
import {
  DeptDetailActions,
  UserDeleteAction,
  UserEditAction,
  UserSecurityActions,
  UserUnlockAction,
} from './UserOrgDetailActions';
import {
  buildStandardUserColumns, COMMON_USER_COLUMNS, EMPTY_USER_FILTERS, OrgPolicyPanel,
  USER_LOCK_FILTER_OPTIONS, USER_STATUS_LABELS, UserListFilterFields, UserOrgDetailPanel, type UserListFilters,
} from './UserOrgHubParts';
import { USER_FILTER_LAYOUT, UserOrgFilterBar, UserOrgTabNav } from './UserOrgListControls';
import { UserOrgHeaderAction, UserOrgToolbarActions } from './UserOrgToolbarActions';
import { useDeptTree } from './useDeptTree';
import { useUserOrgAbsences } from './useUserOrgAbsences';
import { useUserOrgDialogs } from './useUserOrgDialogs';
import { useUserOrgSelection } from './useUserOrgSelection';
import { useUserOrgWriteActions } from './useUserOrgWriteActions';
import { TAB_META, TAB_ROUTE_MAP } from './user-org-hub-config';
import { USER_PAGE_SIZE_OPTIONS, userOrgToolbarCounts, type UserOrgWriteOperation } from './user-org-hub-model';
import type { UserOrgPrefetch, UserOrgTab } from './user-org-prefetch';

function userAccessControlLinks({ displayedUser, router, canAssignAuthority, canAuditAuthority, canOpenLoginLog, canRecoverMfa }: {
  displayedUser: UserManage | undefined; router: Pick<ReturnType<typeof useRouter>, 'push'>;
  canAssignAuthority: boolean; canAuditAuthority: boolean; canOpenLoginLog: boolean; canRecoverMfa: boolean;
}) {
  const handOffUser = displayedUser?.esntlId
    ? { id: displayedUser.esntlId, loginId: displayedUser.userId ?? '', name: displayedUser.userNm ?? displayedUser.userId ?? '' }
    : null;
  if (!handOffUser || (!canAssignAuthority && !canAuditAuthority && !canOpenLoginLog && !(canRecoverMfa && displayedUser?.mfaEnabled))) return null;
  return {
    onOpen: canAssignAuthority ? () => { handOffTarget('authority-user', handOffUser); router.push('/admin/security/authority'); } : undefined,
    onOpenHistory: canAuditAuthority && handOffUser.loginId ? () => { handOffTarget('authority-history-user', handOffUser); router.push('/admin/security/authority'); } : undefined,
    onOpenLoginLog: canOpenLoginLog && handOffUser.loginId ? () => { handOffTarget('login-log-user', handOffUser); router.push('/admin/system/logs/login'); } : undefined,
    onRecoverMfa: canRecoverMfa && displayedUser?.mfaEnabled ? () => { handOffTarget('mfa-recover-user', handOffUser); requestAccountMfa(); } : undefined,
  };
}

/** 이 라우트가 URL 에 싣는 쿼리 키 전수 — 새 파라미터를 도입하면 여기에 추가해 이동 시 보존한다. */
const LIST_PARAM_KEYS = ['page'] as const;

/** operation 소비 census 축 3(쓰기 권한 표시)을 이 허브 화면 파일에서 직접 판정하도록 유지한다(표시 판정용, 서버 인가 별도). */
function useUserOrgPermissions() {
  const { user: currentUser } = useAuth();
  const canOpenAuthority = canOpenPage(currentUser, '/admin/security/authority');
  return {
    canOpenLoginLog: canOpenPage(currentUser, '/admin/system/logs/login'),
    canAssignAuthority: canOpenAuthority && canPermission(currentUser, 'AUTHRT_READ'),
    canAuditAuthority: canOpenAuthority && canPermission(currentUser, 'AUTHRT_AUDIT'),
    canRecoverMfa: canPermission(currentUser, 'MFA_RECOVER'),
    canCreateUser: canPermission(currentUser, 'USER_CREATE'),
    canUpdateUser: canPermission(currentUser, 'USER_UPDATE'),
    canResetPassword: canPermission(currentUser, 'USER_PASSWORD'),
    canChangeUserStatus: canPermission(currentUser, 'USER_STATUS'),
    canMoveUserDept: canPermission(currentUser, 'USER_DEPT'),
    canDeleteUser: canPermission(currentUser, 'USER_DELETE'),
    canCreateDept: canPermission(currentUser, 'DEPT_CREATE'),
    canUpdateDept: canPermission(currentUser, 'DEPT_UPDATE'),
    canDeleteDept: canPermission(currentUser, 'DEPT_DELETE'),
    canReadAbsence: canPermission(currentUser, 'ABSENCE_READ'),
    canUpdateAbsence: canPermission(currentUser, 'ABSENCE_UPDATE'),
  };
}

/** 페이지당 건수 census 와 queryKey 결속을 위해 표가 있는 이 파일에서 사용자 조회 훅을 유지한다. */
function useUserOrgUsers({ activeTab, searchKeyword, userPage, userPageSize, initialUsers, absentOnly }: {
  absentOnly: boolean;
  activeTab: UserOrgTab; searchKeyword: string; userPage: number; userPageSize: number;
  initialUsers: Awaited<UserOrgPrefetch['usersPromise']>;
}) {
  const [userFilters, setUserFilters] = useState<UserListFilters>(EMPTY_USER_FILTERS);
  const [userSort, setUserSort] = useState<ServerSortState>({});
  const appliedUserFilters = activeTab === 'USERS' ? userFilters : EMPTY_USER_FILTERS;
  const appliedUserSort: ServerSortState = activeTab === 'USERS'
    ? userSort
    : activeTab === 'ABSENCES' && (userSort.sortBy === 'userId' || userSort.sortBy === 'userNm')
      ? userSort
      : {};
  const hasUserFilter = Boolean(absentOnly || appliedUserFilters.userSttsCd || appliedUserFilters.ognzId || appliedUserFilters.lckYn);
  const usersEnabled = activeTab === 'USERS' || activeTab === 'ABSENCES';
  const isDefaultUserQuery = userPage === 1 && userPageSize === 10 && !searchKeyword && !hasUserFilter && !appliedUserSort.sortBy;
  const [hadUserQueryChange, setHadUserQueryChange] = useState(false);
  if (!isDefaultUserQuery && !hadUserQueryChange) setHadUserQueryChange(true);
  const userQueryKeyForPage = (targetPage: number) =>
    [...userOrgKeys.users.all, searchKeyword, targetPage, userPageSize, appliedUserFilters, appliedUserSort, absentOnly] as const;
  const { data: usersData, isPending: usersPending, isSuccess: isUsersSuccess, isError: isUsersError, error: usersError, refetch: refetchUsers, isPlaceholderData: isUsersPlaceholderData, isFetching: isUsersFetching } = useQuery({
    queryKey: [...userOrgKeys.users.all, searchKeyword, userPage, userPageSize, appliedUserFilters, appliedUserSort, absentOnly] as const,
    queryFn: () => userAdminService.getUserList({
      page: userPage, size: userPageSize, searchKeyword,
      ...(absentOnly ? { absentOnly } : {}),
      ...(appliedUserFilters.userSttsCd ? { userSttsCd: appliedUserFilters.userSttsCd } : {}),
      ...(appliedUserFilters.ognzId ? { ognzId: appliedUserFilters.ognzId } : {}),
      ...(appliedUserFilters.lckYn ? { lckYn: appliedUserFilters.lckYn } : {}),
      ...(appliedUserSort.sortBy ? { sortBy: appliedUserSort.sortBy, sortDir: appliedUserSort.sortDir ?? 'asc' } : {}),
    }),
    enabled: usersEnabled,
    // 필터·정렬·쪽을 바꾼 뒤에는 오래된 SSR 첫 목록이 새 응답처럼 재사용되지 않게 한다.
    initialData: (isDefaultUserQuery && !hadUserQueryChange) ? (initialUsers ?? undefined) : undefined,
  });
  const users = useMemo(() => (Array.isArray(usersData?.list) ? usersData.list.filter(Boolean) : []) as UserManage[], [usersData]);

  const isUsersLoading = usersEnabled && usersPending;
  return { userFilters, setUserFilters, userSort, setUserSort, appliedUserSort, hasUserFilter, userQueryKeyForPage, usersData, isUsersLoading, isUsersSuccess, isUsersPlaceholderData, isUsersFetching, isUsersError, usersError, refetchUsers, users };
}

/** URL 상태 census 는 파일 단위로 세므로 페이지·탭 이동 코드를 이 파일에 둔다. */
function useUserOrgNavigation({ defaultTab, setSelectedItemId }: {
  defaultTab: UserOrgTab; setSelectedItemId: (value: string | number | null) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<UserOrgTab>(defaultTab);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlPage = parsePositivePage(searchParams.get('page'));
  const [userPage, setUserPage] = useState(urlPage);
  const [prevUrlPage, setPrevUrlPage] = useState(urlPage);
  if (urlPage !== prevUrlPage) {
    setPrevUrlPage(urlPage);
    setUserPage(urlPage);
  }
  const [userPageSize, setUserPageSize] = useState(10);
  const [prevDefaultTab, setPrevDefaultTab] = useState(defaultTab);
  if (defaultTab !== prevDefaultTab) { setPrevDefaultTab(defaultTab); setActiveTab(defaultTab); }

  const goToPage = useCallback((page: number) => {
    setUserPage(page);
    const next = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (page <= 1) next.delete('page');
    else next.set('page', String(page));
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const handleTabChange = useCallback((tab: UserOrgTab) => {
    startTransition(() => { setActiveTab(tab); setSelectedItemId(null); });
    if (tab !== defaultTab) router.push(TAB_ROUTE_MAP[tab]);
  }, [defaultTab, router, startTransition, setSelectedItemId]);

  const handlePageSizeChange = useCallback((size: number) => { setUserPageSize(size); goToPage(1); }, [goToPage]);
  return { isPending, activeTab, router, userPage, userPageSize, goToPage, handleTabChange, handlePageSizeChange };
}

export default function UserOrgHubClient({
  defaultTab = 'USERS', usersPromise, deptsPromise,
}: UserOrgPrefetch & { defaultTab?: UserOrgTab }) {
  const initialUsers = use(usersPromise);
  const initialDepts = use(deptsPromise);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const {
    canOpenLoginLog, canAssignAuthority, canAuditAuthority, canRecoverMfa,
    canCreateUser, canUpdateUser, canResetPassword, canChangeUserStatus, canMoveUserDept, canDeleteUser,
    canCreateDept, canUpdateDept, canDeleteDept, canReadAbsence, canUpdateAbsence,
  } = useUserOrgPermissions();
  const [activeWriteOperation, setActiveWriteOperation] = useState<UserOrgWriteOperation | null>(null);
  const actionRequestRef = useRef<UserOrgWriteOperation | null>(null);
  const isSaving = activeWriteOperation !== null;
  const beginNonFormAction = (operation: UserOrgWriteOperation) => {
    if (actionRequestRef.current) return false;
    actionRequestRef.current = operation;
    setActiveWriteOperation(operation);
    return true;
  };
  const finishNonFormAction = (operation: UserOrgWriteOperation) => {
    if (actionRequestRef.current !== operation) return;
    actionRequestRef.current = null;
    setActiveWriteOperation(null);
  };

  const [filterAbsent, setFilterAbsent] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | number | null>(null);
  const { isPending, activeTab, router, userPage, userPageSize, goToPage, handleTabChange, handlePageSizeChange } = useUserOrgNavigation({ defaultTab, setSelectedItemId });
  const dialogs = useUserOrgDialogs(actionRequestRef, selectedItemId);
  const { isUserModalOpen, setIsUserModalOpen, isPasswordModalOpen, setIsPasswordModalOpen, isDeptModalOpen, setIsDeptModalOpen, formMode } = dialogs;
  // 사용자 창의 Esc·배경·X 와 '취소'는 같은 확인을 거친다 — 바뀐 입력이 있는지는 폼만 알아 폼이 알려 준다. 저장에 성공해 닫을 때는 묻지 않는다.
  const [isUserFormDirty, setIsUserFormDirty] = useState(false);
  const requestCloseUserModal = useDirtyCloseGuard(isUserFormDirty, dialogs.handleCloseUserModal);

  const canFilterAbsent = activeTab === 'ABSENCES' && canReadAbsence;
  const absentOnly = canFilterAbsent && filterAbsent;
  const applyAbsenceFilter = (checked: boolean) => {
    setFilterAbsent(checked);
    setSelectedItemId(null);
    if (userPage !== 1) goToPage(1);
  };
  const { userFilters, setUserFilters, userSort, setUserSort, appliedUserSort, hasUserFilter, userQueryKeyForPage, usersData, isUsersLoading, isUsersSuccess, isUsersPlaceholderData, isUsersFetching, isUsersError, usersError, refetchUsers, users } = useUserOrgUsers({
    activeTab, searchKeyword, userPage, userPageSize, initialUsers, absentOnly,
  });
  const isUsersClamping = useQueryPageClamp({
    query: { data: usersData, isSuccess: isUsersSuccess, isFetching: isUsersFetching, isPlaceholderData: isUsersPlaceholderData },
    page: userPage,
    size: userPageSize,
    keyForPage: userQueryKeyForPage,
    onPageChange: goToPage,
    enabled: activeTab === 'USERS' || activeTab === 'ABSENCES',
  });
  const userFilterId = useId();
  const applyUserFilter = (patch: Partial<UserListFilters>) => { setUserFilters((prev) => ({ ...prev, ...patch })); if (userPage !== 1) goToPage(1); };

  const { isAbsencesLoading, isAbsencesError, absencesError, refetchAbsences, absenceOf, delegationOf, onPeriodToday, isAbsentNow, periodsSeenYmd } = useUserOrgAbsences(activeTab === 'ABSENCES', users, approvalDelegationAvailable);
  const [delegationTarget, setDelegationTarget] = useState<UserManage | null>(null);
  const deptKeyword = activeTab === 'DEPTS' ? searchKeyword : '';
  const deptTree = useDeptTree({
    deptKeyword, initialDepts, onDragSelect: setSelectedItemId,
    enabled: activeTab === 'DEPTS' || activeTab === 'USERS' || dialogs.isBulkMoveModalOpen || isUserModalOpen,
  });
  const { isDeptsLoading, isDeptsError, refetchDepts, departments, deptTotal, flattenedDepts, hasDeptChanges } = deptTree;
  // 삭제된 부서가 필터에 남아 0건에 갇히지 않도록 부서 목록이 정상 조회된 뒤 없는 ID는 자동 해제한다.
  const [pendingStaleDeptReset, setPendingStaleDeptReset] = useState(false);
  if (userPage === 1 && pendingStaleDeptReset) setPendingStaleDeptReset(false);
  if (
    activeTab === 'USERS'
    && userFilters.ognzId
    && !isDeptsLoading
    && !isDeptsError
    && deptTotal !== undefined
    && departments.length > 0
    && !departments.some((dept) => dept.ognzId === userFilters.ognzId)
  ) {
    setUserFilters((prev) => ({ ...prev, ognzId: '' }));
    if (userPage !== 1) setPendingStaleDeptReset(true);
  }
  useEffect(() => {
    if (pendingStaleDeptReset && userPage !== 1) goToPage(1);
  }, [pendingStaleDeptReset, userPage, goToPage]);

  const { deptMembersLabel, selectedDept, selectedFlatDept, selectedDeptParentId, selectedItem, selectedUserDetail, displayedUser, isSelectedUserDetailFetching } = useUserOrgSelection({
    activeTab, selectedItemId, users, departments, flattenedDepts,
  });

  const openedUserVersionRef = useRef<number | undefined>(undefined);
  const openedDeptVersionRef = useRef<number | undefined>(undefined);
  const layoutContainerRef = useRef<HTMLDivElement>(null);
  const masterPaneRef = useRef<HTMLDivElement>(null);
  const detailPaneRef = useRef<HTMLDivElement>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const openedTriggerRef = useRef<HTMLButtonElement | null>(null);
  const openedUserIdRef = useRef<string | null>(null);
  const openedRowLabelRef = useRef<string | null>(null);
  const handledOpenSeqRef = useRef(0);
  const [detailOpenSeq, setDetailOpenSeq] = useState(0);

  const onPasswordResetSubmit = async (newPassword: string) => {
    const operation = 'password-reset' as const;
    if (!selectedItemId || !beginNonFormAction(operation)) return;
    try {
      await userAdminService.updatePassword(selectedItemId as string, { newPassword });
      const targetName = (selectedItem as UserManage)?.userNm ?? String(selectedItemId);
      toast(`'${targetName}' 사용자의 비밀번호를 초기화했습니다. 새 비밀번호를 사용자에게 직접 전달해 주세요.`, 'success');
      // 초기화는 서버에서 로그인 잠금도 푼다 — 목록의 잠금 열과 열어 둔 상세의 잠금 상태를 다시 읽는다. 편집 버전(User.editVersion)은
      //   보안 상태 쓰기라 오르지 않으므로 열어 둔 수정 창은 그대로 저장된다.
      refetchUsers(); void queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.detail(selectedItemId) });
      setIsPasswordModalOpen(false);
    } finally { finishNonFormAction(operation); }
  };

  const onUserSubmit = async (values: UserFormValues) => {
    const operation = 'user-form' as const;
    if (!beginNonFormAction(operation)) return;
    try {
      if (formMode === 'create') {
        await userAdminService.createUser(values as UserManage);
        toast('사용자가 성공적으로 등록되었습니다.', 'success');
      } else {
        const openedVersion = openedUserVersionRef.current;
        if (openedVersion === undefined) { toast('사용자 정보를 다시 불러온 뒤 수정해 주세요.', 'error'); return; }
        await userAdminService.updateUser(selectedItemId as string, { ...(values as UserManage), version: openedVersion });
        toast('사용자 정보가 수정되었습니다.', 'success');
      }
      refetchUsers(); queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.all }); setIsUserModalOpen(false);
      // 등록·소속 변경은 부서 상세의 소속 인원도 바꾼다.
      void queryClient.invalidateQueries({ queryKey: userOrgKeys.deptMembers.all });
    } catch (error) {
      if (extractFieldErrors(error)) throw error;
      toast(failureMessage(error, '사용자 저장 중 오류가 발생했습니다.'), 'error');
      if (formMode !== 'create' && isConflictError(error)) {
        refetchUsers();
        void queryClient.invalidateQueries({ queryKey: userOrgKeys.userDetail.all });
        setIsUserModalOpen(false);
      }
    } finally { finishNonFormAction(operation); }
  };

  const onDeptSubmit = async (values: DeptFormValues) => {
    const operation = 'dept-form' as const;
    if (!beginNonFormAction(operation)) return;
    try {
      if (formMode === 'create') {
        await deptAdminService.createDept(values as Department);
        toast('부서가 성공적으로 등록되었습니다.', 'success');
      } else {
        const openedVersion = openedDeptVersionRef.current;
        await deptAdminService.updateDept(selectedItemId as string, { ...(values as Department), ...(openedVersion !== undefined ? { version: openedVersion } : {}) });
        toast('부서 정보가 수정되었습니다.', 'success');
      }
      refetchDepts(); setIsDeptModalOpen(false);
    } catch (error) {
      if (extractFieldErrors(error)) throw error;
      toast(failureMessage(error, '부서 저장 중 오류가 발생했습니다.'), 'error');
      // 409 는 그사이 다른 관리자가 고친 것이다 — 덮어쓰지 않았다. 조직도를 다시 읽고 창을 닫아, 최신 값으로 다시 열어 고치게 한다.
      //   창의 옛 값 전체를 새 버전으로 다시 보내면 상대가 고친, 이쪽이 손대지 않은 칸까지 되돌린다(조용한 덮어쓰기). 다시 읽기가
      //   끝날 때까지 잠금을 쥔다 — 먼저 풀면 그 사이 다시 연 창이 옛 버전을 잡는다.
      if (formMode !== 'create' && isConflictError(error)) {
        await refetchDepts();
        setIsDeptModalOpen(false);
      }
    } finally { finishNonFormAction(operation); }
  };

  const {
    absencePending, handleToggleAbsence, handleEndAbsencePeriod, handleUnlockUser, handleForceLogout, handleDeleteUser, handleDeleteDept,
    handleBulkDelete, handleBulkStatusUpdate, handleBulkDeptMove, handleSaveDeptHierarchy,
  } = useUserOrgWriteActions({
    actionRequestRef, setActiveWriteOperation, selectedItemId, setSelectedItemId,
    selectedItem, selectedDept, absenceOf, periodsSeenYmd, refetchUsers, refetchDepts, dialogs, dept: deptTree,
  });

  const userBulkActions = [
    ...(canChangeUserStatus ? [{ label: '상태 변경', icon: <Activity size={16} />, disabled: isSaving, onClick: (items: (UserManage | Department)[]) => dialogs.openBulkStatus(items as UserManage[]) }] : []),
    ...(canMoveUserDept ? [{ label: '부서 이동', icon: <Network size={16} />, disabled: isSaving, onClick: (items: (UserManage | Department)[]) => dialogs.openBulkMove(items as UserManage[]) }] : []),
    ...(canDeleteUser ? [{ label: '일괄 삭제', icon: <UserMinus size={16} />, variant: 'destructive' as const, disabled: isSaving, ariaBusy: activeWriteOperation === 'bulk-delete', pendingLabel: '일괄 삭제 처리 중…', onClick: handleBulkDelete }] : []),
  ];

  const [isWideSplit, setIsWideSplit] = useState(true);
  useEffect(() => {
    const container = layoutContainerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const sync = () => {
      const width = container.getBoundingClientRect().width;
      const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      if (width > 0) setIsWideSplit(width >= 60 * rootFontSize);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeTab]);

  const userColumns: Column<UserManage>[] = [
    ...COMMON_USER_COLUMNS,
    ...(activeTab === 'ABSENCES'
      ? [
          ...absenceStaticColumns({ isAbsentNow, delegationOf, nameOf: (esntlId: string) => users.find(candidate => candidate.esntlId === esntlId)?.userNm ?? esntlId }),
          ...(canUpdateAbsence ? [{
            header: '조치', className: 'text-right w-56',
            accessor: (user: UserManage) => <AbsenceActionCell user={user} absenceState={absenceOf(user)} absencePending={absencePending} onEditDelegation={approvalDelegationAvailable ? setDelegationTarget : undefined} handleToggleAbsence={handleToggleAbsence} onPeriodToday={onPeriodToday(user) === true} handleEndAbsencePeriod={handleEndAbsencePeriod} />,
          }] : []),
        ] satisfies Column<UserManage>[]
      : buildStandardUserColumns(departments, {
          compact: Boolean(selectedItem) && isWideSplit,
          preserveSortKey: userSort.sortBy,
        })),
  ];

  const meta = TAB_META[activeTab];
  const isPolicies = activeTab === 'POLICIES';
  const isDeptTab = activeTab === 'DEPTS';

  useEffect(() => {
    if (detailOpenSeq === 0 || detailOpenSeq === handledOpenSeqRef.current || isDeptTab || !selectedItem) return undefined;
    const frame = requestAnimationFrame(() => {
      const masterEl = masterPaneRef.current;
      const detailEl = detailPaneRef.current;
      if (!masterEl || !detailEl) return;
      handledOpenSeqRef.current = detailOpenSeq;
      const masterRect = masterEl.getBoundingClientRect();
      const detailRect = detailEl.getBoundingClientRect();
      if (masterRect.height > 0 && detailRect.height > 0 && detailRect.top >= masterRect.bottom - 1) {
        detailEl.scrollIntoView?.({ block: 'start' });
        detailHeadingRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [detailOpenSeq, isDeptTab, selectedItem]);

  // 열린 사용자 상세는 Escape 로도 닫는다. 초점이 상세 안에 있거나, 넓은 화면에서 초점이 남는 그 상세를 연 행 단추에 있을 때만이다.
  //   포털로 뜬 메뉴·대화상자의 Escape 는 React 트리로는 여기까지 올라오지만 DOM 으로는 상세 밖이라 닫지 않는다.
  const handleDetailEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !selectedItem || isSaving) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (!detailPaneRef.current?.contains(target) && target !== openedTriggerRef.current) return;
    event.preventDefault();
    handleCloseUserDetail();
  };

  const handleCloseUserDetail = () => {
    if (isSaving) return;
    const trigger = openedTriggerRef.current;
    const openedUserId = openedUserIdRef.current;
    const label = openedRowLabelRef.current;
    openedTriggerRef.current = null;
    openedUserIdRef.current = null;
    openedRowLabelRef.current = null;
    setSelectedItemId(null);
    requestAnimationFrame(() => {
      if (trigger?.isConnected) {
        trigger.focus();
        return;
      }
      const matchedRow = openedUserId
        ? Array.from(masterPaneRef.current?.querySelectorAll('tr') ?? []).find((row) =>
            Array.from(row.querySelectorAll('td')).some((cell) => cell.textContent?.trim() === openedUserId),
          )
        : undefined;
      const rowButton = matchedRow && label
        ? Array.from(matchedRow.querySelectorAll<HTMLButtonElement>('button[aria-label]')).find(
            (button) => button.getAttribute('aria-label') === label,
          )
        : undefined;
      const matched = rowButton ?? (
        !openedUserId && label
          ? Array.from(masterPaneRef.current?.querySelectorAll<HTMLButtonElement>('button[aria-label]') ?? [])
              .find((button) => button.getAttribute('aria-label') === label)
          : undefined
      );
      (matched ?? masterPaneRef.current)?.focus();
    });
  };
  const { toolbarTotalCount, userRowRange } = userOrgToolbarCounts({ activeTab, isDeptsError, deptTotal, isUsersError, usersTotal: usersData?.total, userPage, userPageSize });

  const detailLoaded = Boolean(selectedUserDetail) && !isSelectedUserDetailFetching;
  const canUnlockUser = displayedUser?.lckYn === 'Y' && canChangeUserStatus;
  const deptDetailActions = isDeptTab ? (
    // 조직도를 다시 읽지 못했으면 상세는 옛 버전을 들고 있다 — 다시 읽을 때까지 수정·삭제를 잠근다(409 뒤 재조회 실패 포함).
    <DeptDetailActions
      canUpdateDept={canUpdateDept} canDeleteDept={canDeleteDept} locked={isSaving || isDeptsError} deleteBusy={activeWriteOperation === 'delete-dept'}
      onOpenEdit={() => { openedDeptVersionRef.current = (selectedItem as Department | null)?.version; dialogs.handleOpenDeptEdit(); }}
      handleDeleteDept={handleDeleteDept}
    />
  ) : null;
  const userDetailActions = !isDeptTab ? {
    edit: canUpdateUser ? (
      <UserEditAction
        locked={isSaving}
        detailLoaded={detailLoaded}
        onOpenEdit={() => { openedUserVersionRef.current = (selectedUserDetail as UserManage | undefined)?.version; dialogs.handleOpenUserEdit(); }}
      />
    ) : null,
    unlock: canUnlockUser ? (
      <UserUnlockAction
        locked={isSaving}
        unlockBusy={activeWriteOperation === 'unlock-user'}
        handleUnlockUser={() => void handleUnlockUser()}
      />
    ) : null,
    security: (canResetPassword || canChangeUserStatus) ? (
      <UserSecurityActions
        canResetPassword={canResetPassword}
        canForceLogout={canChangeUserStatus}
        locked={isSaving}
        forceLogoutBusy={activeWriteOperation === 'force-logout'}
        onOpenPasswordReset={dialogs.handleOpenPasswordReset}
        handleForceLogout={() => void handleForceLogout()}
      />
    ) : null,
    danger: canDeleteUser ? (
      <UserDeleteAction
        locked={isSaving}
        deleteBusy={activeWriteOperation === 'delete-user'}
        handleDeleteUser={handleDeleteUser}
      />
    ) : null,
  } : null;

  const delegation = delegationTarget ? delegationOf(delegationTarget) : null;
  const delegationId = delegation?.sbtAprvrId;

  const activeFilterChips: ActiveFilterChip[] = [];
  if (!isPolicies) {
    if (absentOnly) activeFilterChips.push({ id: 'absent', label: '부재자만 보기', onClear: () => applyAbsenceFilter(false) });
    const trimmedKeyword = searchKeyword.trim();
    if (trimmedKeyword) {
      activeFilterChips.push({
        id: 'keyword',
        label: `검색: ${trimmedKeyword}`,
        onClear: () => {
          setSearchKeyword('');
          if (isDeptTab) setSelectedItemId(null);
          if (userPage !== 1) goToPage(1);
        },
      });
    }
    if (activeTab === 'USERS') {
      if (userFilters.userSttsCd) {
        activeFilterChips.push({
          id: 'status',
          label: `계정 상태: ${USER_STATUS_LABELS[userFilters.userSttsCd]?.label ?? userFilters.userSttsCd}`,
          onClear: () => applyUserFilter({ userSttsCd: '' }),
        });
      }
      if (userFilters.ognzId) {
        const deptName = departments.find((dept) => dept.ognzId === userFilters.ognzId)?.ognzNm || userFilters.ognzId;
        activeFilterChips.push({
          id: 'dept',
          label: `소속 부서: ${deptName}`,
          onClear: () => applyUserFilter({ ognzId: '' }),
        });
      }
      if (userFilters.lckYn) {
        const lockLabel = USER_LOCK_FILTER_OPTIONS.find((opt) => opt.value === userFilters.lckYn)?.label ?? userFilters.lckYn;
        activeFilterChips.push({
          id: 'lock',
          label: `로그인 잠금: ${lockLabel}`,
          onClear: () => applyUserFilter({ lckYn: '' }),
        });
      }
    }
  }

  const resetAllConditions = () => {
    setSearchKeyword('');
    setResetToken((prev) => prev + 1);
    if (activeTab === 'ABSENCES') setFilterAbsent(false);
    if (isDeptTab) setSelectedItemId(null);
    else setUserFilters(EMPTY_USER_FILTERS);
    if (userPage !== 1) goToPage(1);
  };

  const userSelectionScope = `${activeTab}|${searchKeyword}|${userFilters.userSttsCd}|${userFilters.ognzId}|${userFilters.lckYn}|${absentOnly}|${appliedUserSort.sortBy ?? ''}|${appliedUserSort.sortDir ?? ''}|${userPageSize}`;
  const showUserEmptyRecovery = !isDeptTab && !isPolicies && !isUsersLoading && !isUsersError && !isUsersClamping
    && users.length === 0 && (hasUserFilter || Boolean(searchKeyword.trim()));
  const userRecoveryActions: EmptyRecoveryAction[] = [];
  if (showUserEmptyRecovery) {
    if (activeTab === 'ABSENCES' && absentOnly) {
      userRecoveryActions.push({ id: 'all-users', label: '전체 사용자에서 찾기', onClick: () => applyAbsenceFilter(false) });
    }
    if (activeTab === 'USERS' && Boolean(searchKeyword.trim()) && hasUserFilter) {
      userRecoveryActions.push({
        id: 'clear-keyword',
        label: '검색어만 해제',
        onClick: () => { setSearchKeyword(''); setResetToken((prev) => prev + 1); if (userPage !== 1) goToPage(1); },
      });
      userRecoveryActions.push({
        id: 'clear-filters',
        label: '필터 조건만 해제',
        onClick: () => { setUserFilters(EMPTY_USER_FILTERS); if (userPage !== 1) goToPage(1); },
      });
    }
  }

  return (
    <WorkListPage
      title={meta.title} description={meta.description}
      breadcrumbItems={isDeptTab ? [{ label: '사용자 관리' }, { label: '부서 관리' }] : [{ label: '사용자 관리' }, { label: meta.title }]}
      filterStateKey="user-org-hub" totalCount={toolbarTotalCount}
      activeFilters={isPolicies ? undefined : activeFilterChips}
      actions={<UserOrgHeaderAction isDeptTab={isDeptTab} activeTab={activeTab} canCreateDept={canCreateDept} canCreateUser={canCreateUser} isSaving={isSaving} onCreateDept={dialogs.handleOpenDeptCreate} onCreateUser={dialogs.handleOpenUserCreate} onBulkRegister={dialogs.openBulkRegister} />}
      navigation={<UserOrgTabNav activeTab={activeTab} onTabChange={(tab) => { openedTriggerRef.current = null; openedUserIdRef.current = null; openedRowLabelRef.current = null; handleTabChange(tab); }} />}
      filter={isPolicies ? undefined : (
        <UserOrgFilterBar isDeptTab={isDeptTab}>
          <KeywordFilter
            label={isDeptTab ? '부서 검색' : '사용자 검색'}
            searchHint={isDeptTab ? '부서명' : '사용자 이름·로그인 ID'}
            placeholder={activeTab === 'USERS' ? '이름·로그인 ID' : undefined}
            className={activeTab === 'USERS' ? USER_FILTER_LAYOUT : undefined}
            value={searchKeyword}
            resetToken={resetToken}
            inputRef={searchInputRef}
            clearable
            resetOnEscape
            showDraftNotice
            onSearch={(next) => { setSearchKeyword(next); if (isDeptTab) setSelectedItemId(null); if (userPage !== 1) goToPage(1); }}
            onReset={resetAllConditions}
          >
            {canFilterAbsent && (
              <FilterToggle label="부재자만 보기" checked={absentOnly} onCheckedChange={applyAbsenceFilter} />
            )}
            {activeTab === 'USERS' && (
              <UserListFilterFields
                userFilterId={userFilterId}
                userFilters={userFilters}
                departments={departments}
                onChangeFilter={applyUserFilter}
              />
            )}
          </KeywordFilter>
        </UserOrgFilterBar>
      )}
      toolbarActions={isPolicies ? undefined : <UserOrgToolbarActions rowRange={userRowRange} refreshing={isUsersLoading || isDeptsLoading} />}
    >
      {isPolicies ? (
        <OrgPolicyPanel onNavigate={(href) => router.push(href)} />
      ) : (
        <div ref={layoutContainerRef} className={cn(!isDeptTab && '@container')} onKeyDown={isDeptTab ? undefined : handleDetailEscape}>
          <MasterDetailLayout
            active={activeTab === 'DEPTS'} onSaveShortcut={handleSaveDeptHierarchy} saveShortcutDisabled={!hasDeptChanges || isSaving || isDeptModalOpen}
            className={cn(!isDeptTab && 'grid min-w-0 items-start gap-4', !isDeptTab && selectedItem && '@min-[60rem]:grid-cols-[minmax(0,1fr)_20rem]', isPending && 'opacity-60 pointer-events-none')}
          >
            <div ref={masterPaneRef} tabIndex={-1} className={cn('flex min-w-0 flex-col gap-3 focus-visible:outline-hidden', isDeptTab && 'h-full')}>
              <UserOrgAbsenceBanner
                absentOnly={absentOnly}
                activeTab={activeTab} delegationTarget={delegationTarget} delegation={delegation}
                delegateName={delegationId ? users.find(candidate => candidate.esntlId === delegationId)?.userNm ?? undefined : undefined}
                onCloseDelegation={() => setDelegationTarget(null)} isAbsencesError={isAbsencesError} absencesError={absencesError}
                isLoading={isUsersLoading || isAbsencesLoading} absentCount={users.filter((user) => isAbsentNow(user)).length}
                onRetry={() => { void refetchAbsences(); }}
              />
              {isDeptTab ? (
                <UserOrgDeptMaster
                  canCreateDept={canCreateDept} canUpdateDept={canUpdateDept} locked={isSaving}
                  saveBusy={activeWriteOperation === 'dept-hierarchy'} hasSelectedDept={Boolean(selectedDept)}
                  isDeptModalOpen={isDeptModalOpen} handleSaveDeptHierarchy={handleSaveDeptHierarchy}
                  deptTree={deptTree} deptKeyword={deptKeyword} selectedItemId={selectedItemId} onSelectDept={setSelectedItemId}
                />
              ) : (
                <>
                <StandardDataTable<UserManage>
                  accessibleLabel="사용자 목록"
                  columns={userColumns as Column<UserManage>[]} data={users} loading={isUsersLoading}
                  refreshing={isUsersPlaceholderData && isUsersFetching}
                  error={isUsersError ? (usersError as Error) : null} onRetry={() => refetchUsers()}
                  onRowClick={(item) => {
                    if (!item.userId) return;
                    openedTriggerRef.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
                    openedUserIdRef.current = item.userId;
                    openedRowLabelRef.current = `${item.userNm || item.userId || '사용자'} 상세 열기`;
                    setSelectedItemId(item.userId);
                    setDetailOpenSeq((seq) => seq + 1);
                  }}
                  rowActionLabel={(item) => `${item.userNm || item.userId || '사용자'} 상세 열기`} rowActionText="상세 열기" keyField="userId"
                  emptyMessage={hasUserFilter && !searchKeyword.trim() ? '조건에 맞는 사용자가 없습니다.' : emptyResultMessage(searchKeyword, '데이터가 존재하지 않습니다.')}
                  enableSelection={canChangeUserStatus || canMoveUserDept || canDeleteUser}
                  selectionScope={userSelectionScope}
                  bulkActions={userBulkActions} className="border-none shadow-none bg-transparent"
                  serverSort={activeTab === 'USERS' || activeTab === 'ABSENCES' ? { ...appliedUserSort, onSortChange: (next) => { setUserSort(next); if (userPage !== 1) goToPage(1); } } : undefined}
                  pagination={{ currentPage: userPage, totalPages: usersData?.totalPage || 1, pageSize: userPageSize, onPageSizeChange: handlePageSizeChange, pageSizeOptions: USER_PAGE_SIZE_OPTIONS, onPageChange: goToPage }}
                />
                {showUserEmptyRecovery && (
                  <EmptyRecoveryBar
                    actions={userRecoveryActions}
                    onResetAll={resetAllConditions}
                    focusTargetRef={searchInputRef}
                  />
                )}
                </>
              )}
            </div>
            <div ref={detailPaneRef} data-a2-detail={activeTab === 'DEPTS' ? '' : undefined} tabIndex={isDeptTab ? -1 : undefined} className={cn('min-w-0', isDeptTab ? 'h-full' : !selectedItem && 'hidden')}>
              <UserOrgDetailPanel
                isDeptTab={isDeptTab} selectedItem={selectedItem} displayedUser={displayedUser}
                detailActions={deptDetailActions} userActions={userDetailActions}
                onClose={isDeptTab ? undefined : handleCloseUserDetail} closeDisabled={isSaving} headingRef={detailHeadingRef}
                selectedDeptParentId={selectedDeptParentId} departments={departments} deptMembersLabel={deptMembersLabel}
                canUpdateDept={canUpdateDept} selectedFlatDept={selectedFlatDept} flattenedDepts={flattenedDepts}
                isSaving={isSaving} isDeptModalOpen={isDeptModalOpen} onMoveDeptToParent={deptTree.moveDeptToParent} onShiftDept={deptTree.shiftDept}
                accessControlLinks={isDeptTab ? null : userAccessControlLinks({ displayedUser, router, canAssignAuthority, canAuditAuthority, canOpenLoginLog, canRecoverMfa })}
              />
            </div>
          </MasterDetailLayout>
        </div>
      )}
      {/* 닫기 처리기는 쓰기가 하나라도 진행 중이면 아무것도 하지 않는다 — 그동안 Esc·배경·X 도 같은 잠금(isSaving)으로 막는다. */}
      <StandardModal isOpen={isUserModalOpen} onClose={requestCloseUserModal} closeDisabled={isSaving} title={formMode === 'create' ? '신규 사용자 등록' : '사용자 정보 수정'} maxWidth="2xl">
        <UserManageForm
          key={formMode === 'edit' ? `edit-${selectedUserDetail?.userId ?? ''}-detail` : 'create'}
          mode={formMode} initialData={formMode === 'edit' ? (selectedUserDetail as UserManage | undefined) : undefined}
          departments={departments} onSubmit={onUserSubmit} onCancel={requestCloseUserModal} onDirtyChange={setIsUserFormDirty}
          onCheckLoginId={canCreateUser ? (userId) => userAdminService.isLoginIdRegistered(userId) : undefined}
          isPending={activeWriteOperation === 'user-form'} externalBusy={activeWriteOperation !== null && activeWriteOperation !== 'user-form'} canChangeDepartment={canMoveUserDept}
        />
      </StandardModal>
      <StandardModal isOpen={isPasswordModalOpen} onClose={dialogs.handleClosePasswordModal} closeDisabled={isSaving} title="비밀번호 초기화" maxWidth="md">
        <AdminPasswordResetForm
          key={`password-reset-${String(selectedItemId ?? '')}`}
          targetLabel={`${(selectedItem as UserManage)?.userNm ?? ''}${selectedItemId ? `(${String(selectedItemId)})` : ''}`.trim() || String(selectedItemId ?? '')}
          onSubmit={onPasswordResetSubmit} onCancel={dialogs.handleClosePasswordModal}
          isPending={activeWriteOperation === 'password-reset'} externalBusy={activeWriteOperation !== null && activeWriteOperation !== 'password-reset'}
        />
      </StandardModal>
      <StandardModal isOpen={isDeptModalOpen} onClose={dialogs.handleCloseDeptModal} closeDisabled={isSaving} title={formMode === 'create' ? '신규 부서 등록' : '부서 정보 수정'} maxWidth="lg">
        <DepartmentForm
          mode={formMode} initialData={formMode === 'edit' ? (selectedItem as Department) : undefined}
          parentOptions={flattenedDepts.filter((dept) => dept.ognzId).map((dept) => ({ ognzId: dept.ognzId as string, label: `${'　'.repeat(dept.depth)}${dept.ognzNm ?? dept.ognzId}` }))}
          onSubmit={onDeptSubmit} onCancel={dialogs.handleCloseDeptModal}
          isPending={activeWriteOperation === 'dept-form'} externalBusy={activeWriteOperation !== null && activeWriteOperation !== 'dept-form'}
        />
      </StandardModal>
      <UserBulkRegisterDialog isOpen={dialogs.bulkRegister === 'user'} onClose={dialogs.closeBulkRegister} onRegistered={() => { void queryClient.invalidateQueries({ queryKey: userOrgKeys.users.all }); void queryClient.invalidateQueries({ queryKey: userOrgKeys.deptMembers.all }); }} />
      <DeptBulkRegisterDialog isOpen={dialogs.bulkRegister === 'dept'} onClose={dialogs.closeBulkRegister} onRegistered={() => { void queryClient.invalidateQueries({ queryKey: userOrgKeys.depts.all }); }} />
      <UserOrgBulkStatusDialog
        isOpen={dialogs.isBulkStatusModalOpen} users={dialogs.selectedBulkItems} locked={isSaving}
        applyBusy={activeWriteOperation === 'bulk-status'} onClose={dialogs.handleCloseBulkStatusModal}
        status={dialogs.targetStatus} onStatusChange={dialogs.setTargetStatus} handleBulkStatusUpdate={handleBulkStatusUpdate}
      />
      <UserOrgBulkMoveDialog
        isOpen={dialogs.isBulkMoveModalOpen} users={dialogs.selectedBulkItems} locked={isSaving}
        moveBusy={activeWriteOperation === 'bulk-move'} onClose={dialogs.handleCloseBulkMoveModal}
        departments={flattenedDepts} isLoading={isDeptsLoading} isError={isDeptsError}
        onRetry={() => { void refetchDepts(); }} departmentId={dialogs.targetDeptId}
        onDepartmentChange={dialogs.setTargetDeptId} handleBulkDeptMove={handleBulkDeptMove}
      />
    </WorkListPage>
  );
}
