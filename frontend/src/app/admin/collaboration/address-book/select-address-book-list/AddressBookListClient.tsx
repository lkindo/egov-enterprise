'use client';

import React, { use, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AddressBookCreateDialog } from '../AddressBookCreateDialog';
import { isAddressBookConflict } from '../AddressBookConflictNotice';
import { addressbookUserService, AddressBook } from '@/services/business/user/addressbook/AddressbookUserService';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertCircle, Loader2, Plus, Trash2, RefreshCcw } from "lucide-react";
import { InlineSearchField } from "@/app/components/patterns/inline-search-field";
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { DataExportExcel } from '@/app/components/ui/data-export-excel';
import type { AddressBookInitialData } from './AddressBookListServer';
import { logErrorSafely } from '@/lib/safe-error-log';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { clampPage, usePageClamp } from '@/lib/hooks/use-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';

const DEFAULT_PAGE_UNIT = 10;
const ADDRESS_BOOK_SESSION_DEFAULTS = { pageUnit: DEFAULT_PAGE_UNIT };

interface AddressBookListClientProps {
  dataPromise: Promise<AddressBookInitialData>;
  initialParams: {
    pageNo: number;
    searchWrd: string;
  };
}

/**
 * A1(조회형 목록) archetype 이행 — docs/02-architecture/work-screen-grammar-catalog.md §5 A1.
 *
 * 종전에는 PageHeader + 영문 Hub 히어로 + 지표 카드 2장 + 유리질 섹션 카드가 표 위에 쌓여
 * 첫 데이터 행이 화면 한참 아래에 있었고, 총 건수는 지표 카드와 표 하단에 두 번 나왔다.
 * 셸로 옮기면서 장식 계층을 걷어내고, 총 건수는 툴바 한 곳으로, 내보내기는 결과 툴바(G3)로 모았다.
 * e2e 결속(heading '통합 주소록 관리' · textbox '주소록 검색' · button '검색')은 그대로 보존한다.
 */
export default function AddressBookListClient({ dataPromise, initialParams }: AddressBookListClientProps) {
  const initialData = use(dataPromise);
  const { toast } = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const canReadAddressBook = canPermission(user, 'ADBK_READ');
  const canCreateAddressBook = canPermission(user, 'ADBK_CREATE');
  const canDeleteAddressBook = canPermission(user, 'ADBK_DELETE');
  const canReadAllAddressBooks = canReadAddressBook && canPermission(user, 'ADBK_READ_ALL');
  const canDeleteAllAddressBooks = canPermission(user, 'ADBK_DELETE_ALL');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const activeScope: 'mine' | 'all' = canReadAllAddressBooks ? scope : 'mine';
  const initialDataPrincipalMatches = (() => {
    if (!canReadAddressBook) return false;
    if (initialData.ownerUserId !== undefined) {
      return Boolean(user?.id) && initialData.ownerUserId === user?.id;
    }
    if (initialData.list.length > 0 && initialData.list.some((item) => Boolean(item.frstRgtrId) && item.frstRgtrId !== user?.id)) {
      return false;
    }
    return true;
  })();
  const [loadedScope, setLoadedScope] = useState<'mine' | 'all' | null>(
    initialDataPrincipalMatches && !initialData.fetchError ? 'mine' : null,
  );
  const authKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canReadAddressBook ? '1' : '0'}:${canReadAllAddressBooks ? '1' : '0'}`;
  const [prevAuthKey, setPrevAuthKey] = useState(authKey);

  const [list, setList] = useState<AddressBook[]>(initialDataPrincipalMatches ? initialData.list : []);
  const [totalCount, setTotalCount] = useState(initialDataPrincipalMatches ? initialData.total : 0);
  const [totalPages, setTotalPages] = useState(initialDataPrincipalMatches ? initialData.totalPage : 0);
  const [pageNo, setPageNo] = useState(initialParams.pageNo);
  // 주소록 명칭·범위는 개인정보 탐색 흔적이므로 세션에 남기지 않고 페이지당 건수만 유지한다.
  const [sessionState, updateSessionState] = useSessionListState('collaboration-address-book', ADDRESS_BOOK_SESSION_DEFAULTS);
  const pageUnit = Number.isInteger(sessionState.pageUnit) && sessionState.pageUnit > 0
    ? sessionState.pageUnit
    : DEFAULT_PAGE_UNIT;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchWrd, setSearchWrd] = useState(initialParams.searchWrd);
  // 입력만 하고 조회하지 않은 검색어가 쪽 이동·재조회·삭제 뒤 새로고침에 섞이지 않도록 적용된 검색어와 분리한다.
  const [appliedSearchWrd, setAppliedSearchWrd] = useState(initialParams.searchWrd);
  const isSearchDirty = searchWrd.trim() !== appliedSearchWrd.trim();
  const [loading, setLoading] = useState(false);
  // 삭제는 한 번에 한 주소록만 — 동기 잠금·행별 처리 중 표시·finally 해제는 공용 훅이 맡는다.
  const deleteFlight = useSingleFlight<number>();
  const deleteConfirmAbortRef = useRef<AbortController | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  // [P1-1] 조회 실패를 "데이터 없음"으로 위장하지 않는다. 서버 컴포넌트의 실패도 그대로 이어받는다.
  const [fetchError, setFetchError] = useState<Error | null>(
    initialDataPrincipalMatches && initialData.fetchError ? new Error(initialData.fetchError) : null,
  );

  // 사용자·권한 버전·조회 권한이 바뀌면 기존 행·총계·응답 확정 범위를 즉시 비워 이전 범위의 타인 행 노출을 막는다.
  if (prevAuthKey !== authKey) {
    setPrevAuthKey(authKey);
    setList([]);
    setTotalCount(0);
    setTotalPages(0);
    setFetchError(null);
    setLoadedScope(null);
    setLoading(false);
    if (!canReadAllAddressBooks && scope !== 'mine') {
      setScope('mine');
    }
  }

  // 조회의 요청 번호. 뒤 요청보다 늦게 온 앞 요청의 응답이 목록을 덮어쓰면 쪽 번호·검색어와 표의 내용이 어긋난다.
  const fetchSeqRef = useRef(0);
  const didMountAuthRef = useRef(false);
  // 지금 화면의 조회 조건. 조건을 바꾸는 세 처리기(검색·쪽 이동·쪽당 건수)만 상태와 함께 쓴다. 응답을 기다린 뒤 같은
  //   조건으로 다시 읽는 곳(삭제 뒤, 등록 창의 완료 콜백)은 기다리는 동안 조건이 바뀔 수 있으므로 시작할 때 쥔 값이 아니라
  //   이 값으로 읽는다 — 옛 조건으로 읽으면 그 요청이 마지막 요청이 되어 지금 쪽의 응답을 버린다.
  const shownRef = useRef({
    pageNo: initialParams.pageNo,
    searchWrd: initialParams.searchWrd,
    pageUnit: DEFAULT_PAGE_UNIT,
    scope: 'mine' as 'mine' | 'all',
  });

  // 응답 확정 범위·로딩·오류 상태를 모두 통과해야 현재 범위 데이터로 취급한다(CSV·삭제·총계 공통 가드).
  const scopeAligned = canReadAddressBook && loadedScope === activeScope && !loading && !fetchError;
  const visibleList = canReadAddressBook && loadedScope === activeScope ? list : [];
  // 백엔드 삭제 판정은 frstRgtrId(loginId) 축을 쓴다 — wrterId(esntlId)로 폴백해 다른 식별자 축을 섞지 않는다.
  const isOwnAddressBook = (item: AddressBook) =>
    Boolean(item.frstRgtrId && user?.id && item.frstRgtrId === user.id);
  const canDeleteRow = (item: AddressBook) =>
    scopeAligned && canDeleteAddressBook && (canDeleteAllAddressBooks || isOwnAddressBook(item));

  const authGuardRef = useRef({
    authKey,
    loadedScope,
    canRead: canReadAddressBook,
    canReadAll: canReadAllAddressBooks,
    canDeleteRow,
  });
  useLayoutEffect(() => {
    authGuardRef.current = {
      authKey,
      loadedScope,
      canRead: canReadAddressBook,
      canReadAll: canReadAllAddressBooks,
      canDeleteRow,
    };
  });

  const fetchList = async (
    targetPageNo: number,
    targetSearchWrd: string,
    targetPageUnit = pageUnit,
    targetScope: 'mine' | 'all' = activeScope,
  ) => {
    if (!authGuardRef.current.canRead) {
      fetchSeqRef.current += 1;
      setLoading(false);
      return;
    }
    const effectiveScope: 'mine' | 'all' = targetScope === 'all' && authGuardRef.current.canReadAll ? 'all' : 'mine';
    const requestSeq = ++fetchSeqRef.current;
    const requestAuthKey = authGuardRef.current.authKey;
    setLoading(true);
    try {
      // 백엔드는 1부터 세는 page·size 를 받는다(ADR-0036). 기본값(내 주소록)에서는 scope 를 생략한다.
      const response = await addressbookUserService.getAddressBooks({
        page: targetPageNo,
        size: targetPageUnit,
        searchWrd: targetSearchWrd,
        ...(effectiveScope === 'all' ? { scope: 'all' as const } : {}),
      });
      if (fetchSeqRef.current !== requestSeq || authGuardRef.current.authKey !== requestAuthKey) return;

      setList(response.list || []);
      setTotalCount(response.total || 0);
      setTotalPages(response.totalPage || 0);
      setLoadedScope(effectiveScope);
      setFetchError(null);
    } catch (error) {
      if (fetchSeqRef.current !== requestSeq || authGuardRef.current.authKey !== requestAuthKey) return;
      logErrorSafely('Failed to fetch address books', error);
      setList([]);
      setTotalCount(0);
      setTotalPages(0);
      setLoadedScope(null);
      setFetchError(error instanceof Error ? error : new Error('주소록 목록을 불러오지 못했습니다.'));
    } finally {
      if (fetchSeqRef.current === requestSeq) setLoading(false);
    }
  };

  useEffect(() => {
    if (!didMountAuthRef.current) {
      didMountAuthRef.current = true;
      const needsSessionPageUnitSync = pageUnit !== DEFAULT_PAGE_UNIT;
      if ((!initialDataPrincipalMatches || needsSessionPageUnitSync) && canReadAddressBook) {
        shownRef.current = { ...shownRef.current, pageUnit };
        const expectedSeq = ++fetchSeqRef.current;
        void Promise.resolve().then(() => {
          if (
            fetchSeqRef.current !== expectedSeq
            || !authGuardRef.current.canRead
            || authGuardRef.current.authKey !== authKey
          ) return;
          return fetchList(initialParams.pageNo, initialParams.searchWrd, pageUnit, 'mine');
        });
      }
      return;
    }
    deleteConfirmAbortRef.current?.abort();
    deleteConfirmAbortRef.current = null;
    const expectedSeq = ++fetchSeqRef.current;
    const nextScope: 'mine' | 'all' = canReadAllAddressBooks ? shownRef.current.scope : 'mine';
    shownRef.current = { ...shownRef.current, pageNo: 1, pageUnit, scope: nextScope };
    if (!canReadAddressBook) return;
    // 이전 권한의 응답이 이미 비워졌으므로 현재 허용된 범위로 다시 읽는다(effect 동기 setState 없이 비동기 호출).
    void Promise.resolve().then(() => {
      if (
        fetchSeqRef.current !== expectedSeq
        || !authGuardRef.current.canRead
        || authGuardRef.current.authKey !== authKey
      ) return;
      return fetchList(1, shownRef.current.searchWrd, shownRef.current.pageUnit, nextScope);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- authKey 변경 시에만 진행 중 요청 무효화 및 재조회한다.
  }, [authKey, canReadAddressBook, canReadAllAddressBooks]);

  // 하이드레이션 뒤 세션에 저장된 페이지당 건수가 기본값과 다르면 한 번 동기화해 다시 읽는다.
  useEffect(() => {
    if (!didMountAuthRef.current || !canReadAddressBook || pageUnit === shownRef.current.pageUnit) return;
    const expectedSeq = ++fetchSeqRef.current;
    shownRef.current = { ...shownRef.current, pageNo: 1, pageUnit };
    void Promise.resolve().then(() => {
      if (
        fetchSeqRef.current !== expectedSeq
        || !authGuardRef.current.canRead
        || authGuardRef.current.authKey !== authKey
      ) return;
      setPageNo(1);
      return fetchList(1, shownRef.current.searchWrd, pageUnit, shownRef.current.scope);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 세션에서 복원된 pageUnit 변화에만 동기화한다.
  }, [pageUnit]);

  useEffect(() => () => {
    deleteConfirmAbortRef.current?.abort();
    deleteConfirmAbortRef.current = null;
  }, []);

  /** 지금 화면의 조건 그대로 다시 읽는다. */
  const refetchShown = () => {
    if (!authGuardRef.current.canRead) return Promise.resolve();
    const shown = shownRef.current;
    const effectiveScope: 'mine' | 'all' = authGuardRef.current.canReadAll ? shown.scope : 'mine';
    shownRef.current = { ...shown, scope: effectiveScope };
    return fetchList(shown.pageNo, shown.searchWrd, shown.pageUnit, effectiveScope);
  };

  const handleScopeChange = (nextScope: 'mine' | 'all') => {
    if (nextScope === activeScope) return;
    if (nextScope === 'all' && !canReadAllAddressBooks) return;
    deleteConfirmAbortRef.current?.abort();
    deleteConfirmAbortRef.current = null;
    fetchSeqRef.current += 1;
    setList([]);
    setTotalCount(0);
    setTotalPages(0);
    setFetchError(null);
    setLoadedScope(null);
    setScope(nextScope);
    setPageNo(1);
    shownRef.current = { ...shownRef.current, pageNo: 1, pageUnit, scope: nextScope };
    void fetchList(1, appliedSearchWrd, pageUnit, nextScope);
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const applied = searchWrd.trim();
    setPageNo(1);
    setSearchWrd(applied);
    setAppliedSearchWrd(applied);
    shownRef.current = { ...shownRef.current, pageNo: 1, searchWrd: applied, scope: activeScope };
    void fetchList(1, applied, pageUnit, activeScope);
  };

  const handleReset = () => {
    setSearchWrd('');
    setAppliedSearchWrd('');
    setPageNo(1);
    if (activeScope !== 'mine') {
      deleteConfirmAbortRef.current?.abort();
      deleteConfirmAbortRef.current = null;
      fetchSeqRef.current += 1;
      setList([]);
      setTotalCount(0);
      setTotalPages(0);
      setFetchError(null);
      setLoadedScope(null);
      setScope('mine');
    }
    shownRef.current = { ...shownRef.current, pageNo: 1, searchWrd: '', scope: 'mine' };
    void fetchList(1, '', pageUnit, 'mine');
  };

  /** 페이지 이동은 반드시 재조회를 동반해야 한다(과거에는 상태만 바뀌고 목록이 그대로였다). */
  const handlePageChange = (target: number) => {
    setPageNo(target);
    shownRef.current = { ...shownRef.current, pageNo: target, scope: activeScope };
    void fetchList(target, appliedSearchWrd, pageUnit, activeScope);
  };
  const clampReady = !loading && !fetchError && loadedScope !== null;
  const recovering = clampReady && clampPage(pageNo, totalPages) !== null;
  usePageClamp({
    page: pageNo,
    totalPages,
    ready: clampReady,
    onPageChange: handlePageChange,
  });

  /** 페이지당 건수를 바꾸면 현재 페이지 번호는 의미가 달라지므로 1페이지부터 다시 조회한다. */
  const handlePageSizeChange = (size: number) => {
    setPageNo(1);
    shownRef.current = { ...shownRef.current, pageNo: 1, pageUnit: size, scope: activeScope };
    updateSessionState({ pageUnit: size });
    void fetchList(1, appliedSearchWrd, size, activeScope);
  };

  /** [P1-9] native confirm → useConfirm. 본문에 대상 주소록 명칭(전체 보기에서는 소유자 포함)을 노출한다. */
  const handleDelete = async (item: AddressBook) => {
    if (!canDeleteRow(item)) return;
    const originAuthKey = authKey;
    const originScope = loadedScope;
    const stillAllowed = () => authGuardRef.current.authKey === originAuthKey
      && authGuardRef.current.loadedScope === originScope
      && authGuardRef.current.canDeleteRow(item);
    await deleteFlight.runFor(item.adbkSn, async () => {
      const controller = new AbortController();
      deleteConfirmAbortRef.current?.abort();
      deleteConfirmAbortRef.current = controller;
      try {
        // 목록 응답에는 편집 토큰이 없다. 지울 주소록을 먼저 읽어 확인 창에 보이고, 그 뒤에 바뀌었으면 서버가 409 로 거절한다.
        const { adbkNm, editToken } = await addressbookUserService.getAddressBook(item.adbkSn);
        if (!stillAllowed()) return;
        if (!editToken) throw new Error('주소록 편집 토큰이 없습니다.');
        const message = originScope === 'all'
          ? `소유자 '${item.frstRgtrId || item.wrterId || '알 수 없음'}'의 '${adbkNm}' 주소록을 삭제합니다. 삭제 후에는 목록에서 조회할 수 없습니다.`
          : `'${adbkNm}' 주소록을 삭제합니다. 삭제 후에는 목록에서 조회할 수 없습니다.`;
        const ok = await confirm({
          title: '주소록 삭제',
          message,
          confirmText: '삭제',
          variant: 'destructive',
          signal: controller.signal,
        });
        if (!ok || !stillAllowed()) return;

        await addressbookUserService.deleteAddressBook(item.adbkSn, editToken);
        toast('주소록이 삭제되었습니다.', 'success');
        await refetchShown();
      } catch (error: unknown) {
        if (isAddressBookConflict(error)) void refetchShown();
        toast(extractErrorMessage(error, '삭제에 실패했습니다.'), 'error');
      } finally {
        if (deleteConfirmAbortRef.current === controller) {
          deleteConfirmAbortRef.current = null;
        }
      }
    });
  };

  const handleClearScope = () => {
    handleScopeChange('mine');
  };

  const handleClearKeyword = () => {
    setSearchWrd('');
    setAppliedSearchWrd('');
    setPageNo(1);
    shownRef.current = { ...shownRef.current, pageNo: 1, searchWrd: '', scope: activeScope };
    void fetchList(1, '', pageUnit, activeScope);
  };

  const activeFilters: ActiveFilterChip[] = [
    ...(activeScope === 'all' ? [{
      id: 'scope',
      label: '조회 범위: 전체 주소록',
      onClear: handleClearScope,
    }] : []),
    ...(appliedSearchWrd.trim() ? [{
      id: 'keyword',
      label: `주소록 명칭: "${appliedSearchWrd.trim()}"`,
      onClear: handleClearKeyword,
    }] : []),
  ];

  const recoveryActions: EmptyRecoveryAction[] = activeScope === 'all' ? [{
    id: 'clear-scope',
    label: '내 주소록 보기',
    onClick: handleClearScope,
  }] : [];

  const emptyMessage = activeScope === 'all'
    ? (appliedSearchWrd.trim()
      ? `"${appliedSearchWrd.trim()}"에 맞는 전체 주소록이 없습니다.`
      : '등록된 전체 주소록이 없습니다.')
    : emptyResultMessage(appliedSearchWrd, '등록된 주소록이 없습니다.');

  const columns: Column<AddressBook>[] = [
    {
      // G4 — 행을 식별하고 상세로 들어가는 진입점은 이 열이다.
      header: '주소록 명칭',
      accessor: (item) => (
        <Link href={`/admin/collaboration/address-book/select-address-book-detail/${item.adbkSn}`} className="group/item">
          <span className="text-sm font-bold text-foreground group-hover:text-primary transition-colors tracking-tight">
            {item.adbkNm}
          </span>
        </Link>
      ),
      sortKey: 'adbkNm'
    },
    ...(loadedScope === 'all' ? [{
      header: '소유자',
      accessor: (item: AddressBook) => (
        <span className="text-xs font-medium text-muted-foreground">
          {item.frstRgtrId || item.wrterId || '-'}
        </span>
      ),
      className: 'w-28 text-center whitespace-nowrap',
    }] : []),
    {
      header: '등록일자',
      accessor: (item) => (
        <span className="text-xs font-bold text-muted-foreground tabular-nums">
          {(item.crtDt || '').substring(0, 10).replace(/-/g, '.')}
        </span>
      ),
      sortKey: 'crtDt',
      className: 'w-32 text-center'
    },
    {
      header: '관리',
      accessor: (item) => {
        const isDeleting = deleteFlight.pendingKey === item.adbkSn;
        return (
          <div className="flex items-center justify-end pr-4">
            {canDeleteRow(item) && (
            <Button
              variant="ghost"
              size="icon"
              disabled={deleteFlight.pendingKey !== null}
              aria-busy={isDeleting}
              aria-label={isDeleting ? `${item.adbkNm} 주소록 삭제 중` : `${item.adbkNm} 주소록 삭제`}
              onClick={() => { void handleDelete(item); }}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive-emphasis transition-all"
            >
              {isDeleting
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : <Trash2 size={16} aria-hidden="true" />}
            </Button>
            )}
          </div>
        );
      },
      className: 'w-24 text-right'
    }
  ];

  return (
    <WorkListPage
      title="통합 주소록 관리"
      description={activeScope === 'all'
        ? '전체 활성 주소록을 조회합니다. 다른 사용자의 개인 주소록 포함 여부에 주의하세요.'
        : '내가 등록한 연락처 목록입니다. 다른 사용자에게는 공유되지 않습니다.'}
      breadcrumbItems={[{ label: '소통·지식' }, { label: '메시지·연락처' }, { label: '주소록' }]}
      filterStateKey="collaboration-address-book"
      activeFilters={activeFilters}
      // 조회 실패·권한 불일치·전환 중에는 총 건수를 '알 수 없음'으로 둔다.
      totalCount={scopeAligned ? totalCount : undefined}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            aria-label="주소록 목록 새로고침"
            onClick={() => { void fetchList(pageNo, appliedSearchWrd, pageUnit, activeScope); }}
            className="gap-2"
          >
            <RefreshCcw size={16} aria-hidden="true" />
            새로고침
          </Button>
          {canCreateAddressBook && <Button size="sm" className="gap-2" onClick={() => setCreateOpen(true)}>
            <Plus size={16} aria-hidden="true" /> 주소록 등록
          </Button>}
        </>
      }
      filter={
        <form role="search" onSubmit={handleSearch} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canReadAllAddressBooks && (
              <div role="group" aria-label="조회 범위" className={SEGMENT_LIST_CLASS}>
                <button
                  type="button"
                  aria-pressed={activeScope === 'mine'}
                  onClick={() => handleScopeChange('mine')}
                  className={segmentItemClass(activeScope === 'mine')}
                >
                  내 주소록
                </button>
                <button
                  type="button"
                  aria-pressed={activeScope === 'all'}
                  onClick={() => handleScopeChange('all')}
                  className={segmentItemClass(activeScope === 'all')}
                >
                  전체 주소록
                </button>
              </div>
            )}
            <InlineSearchField
              inputId="address-book-search"
              label="주소록 명칭"
              className="min-w-[min(15rem,100%)] flex-1"
              onClear={searchWrd ? () => {
                setSearchWrd('');
                searchInputRef.current?.focus();
              } : undefined}
            >
              <Input
                ref={searchInputRef}
                id="address-book-search"
                aria-label="주소록 검색"
                value={searchWrd}
                onChange={(e) => setSearchWrd(e.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Escape'
                    && !event.defaultPrevented
                    && !event.nativeEvent.isComposing
                    && event.nativeEvent.keyCode !== 229
                  ) {
                    event.preventDefault();
                    handleReset();
                  }
                }}
                placeholder="주소록 명칭으로 검색"
              />
            </InlineSearchField>
            <div className="flex items-end gap-2">
              <Button
                type="submit"
                aria-describedby={isSearchDirty ? 'address-book-draft-notice' : undefined}
                className={isSearchDirty ? 'gap-1.5' : undefined}
              >
                {isSearchDirty && (
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full bg-warning ring-1 ring-primary-foreground"
                  />
                )}
                검색
              </Button>
              <Button type="button" variant="outline" onClick={handleReset}>
                초기화
              </Button>
            </div>
          </div>
          <p
            id="address-book-draft-notice"
            role="status"
            className={
              isSearchDirty
                ? 'flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning/15 px-2.5 py-1.5 text-xs font-medium text-foreground'
                : 'sr-only'
            }
          >
            {isSearchDirty && (
              <>
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                아직 적용하지 않은 조건이 있습니다. 검색을 눌러 주세요.
              </>
            )}
          </p>
        </form>
      }
      toolbarActions={
        <>
          {totalPages > 1 && (
            <span className="text-xs text-muted-foreground">정렬은 현재 페이지에만 적용됩니다.</span>
          )}
          <DataExportExcel
            scope="page"
            data={scopeAligned ? visibleList : []}
            headers={[
              { label: '주소록 일련번호', key: 'adbkSn' },
              { label: '주소록 명칭', key: 'adbkNm' },
              ...(loadedScope === 'all' ? [{ label: '소유자', key: 'frstRgtrId' }] : []),
              { label: '등록일자', key: 'crtDt' },
            ]}
            filename="address_book"
            className="flex h-[var(--control-h-sm)] items-center gap-2 rounded-md border border-border px-3 text-xs font-bold text-muted-foreground transition-colors hover:text-primary"
          />
        </>
      }
    >
      <StandardDataTable<AddressBook>
        accessibleLabel="주소록 목록"
        columns={columns}
        data={visibleList}
        keyField="adbkSn"
        loading={loading || recovering}
        error={fetchError}
        onRetry={() => { void fetchList(pageNo, appliedSearchWrd, pageUnit, activeScope); }}
        emptyMessage={emptyMessage}
        pagination={{
          currentPage: pageNo,
          totalPages: totalPages,
          onPageChange: handlePageChange,
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize: pageUnit,
          onPageSizeChange: handlePageSizeChange
        }}
      />
      {scopeAligned && visibleList.length === 0 && totalCount === 0 && (Boolean(appliedSearchWrd.trim()) || activeScope === 'all') && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleReset}
          focusTargetRef={searchInputRef}
        />
      )}
      {createOpen ? (
        <AddressBookCreateDialog
          isOpen={createOpen}
          onClose={() => setCreateOpen(false)}
          // 등록 성공 후 현재 페이지·검색어 그대로 다시 읽는다 — 이 보존이 모달 이행의 실질이다. 저장을 기다리는 동안 표가
          //   쪽을 옮겼을 수 있어, 창이 저장을 시작할 때 받은 값이 아니라 지금 화면의 조건으로 읽는다.
          onCreated={() => { void refetchShown(); }}
        />
      ) : null}
    </WorkListPage>
  );
}
