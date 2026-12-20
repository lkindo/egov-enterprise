'use client';

import React, { use, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AddressBookCreateDialog } from '../AddressBookCreateDialog';
import { addressbookUserService, AddressBook } from '@/services/business/user/addressbook/AddressbookUserService';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Plus, Trash2, RefreshCcw } from "lucide-react";
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/standard-tabs';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { DataExportExcel } from '@/app/components/ui/data-export-excel';
import type { AddressBookInitialData } from './AddressBookListServer';
import { logErrorSafely } from '@/lib/safe-error-log';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useSingleFlight } from '@/hooks/use-single-flight';

const DEFAULT_PAGE_UNIT = 10;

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
  const canCreateAddressBook = canPermission(user, 'ADBK_CREATE');
  const canDeleteAddressBook = canPermission(user, 'ADBK_DELETE');
  const canReadAllAddressBooks = canPermission(user, 'ADBK_READ_ALL');
  const canDeleteAllAddressBooks = canPermission(user, 'ADBK_DELETE_ALL');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const activeScope: 'mine' | 'all' = canReadAllAddressBooks ? scope : 'mine';
  const canDeleteRow = (item: AddressBook, currentScope: 'mine' | 'all' = activeScope) =>
    canDeleteAddressBook
    && (canDeleteAllAddressBooks || currentScope === 'mine' || (item.frstRgtrId ?? item.wrterId) === user?.id);
  const deleteRowGuardRef = useRef(canDeleteRow);
  useLayoutEffect(() => { deleteRowGuardRef.current = canDeleteRow; });

  const [list, setList] = useState<AddressBook[]>(initialData.list);
  const [totalCount, setTotalCount] = useState(initialData.total);
  const [totalPages, setTotalPages] = useState(initialData.totalPage);
  const [pageNo, setPageNo] = useState(initialParams.pageNo);
  const [pageUnit, setPageUnit] = useState(DEFAULT_PAGE_UNIT);
  const [searchWrd, setSearchWrd] = useState(initialParams.searchWrd);
  // [2026-10-01] 조회에 쓴 검색어. 입력칸 값(searchWrd)과 나눈다 — 종전에는 입력만 하고 조회하지 않은 검색어가
  //   페이지 이동·재조회·삭제 뒤 새로고침에 조용히 적용돼, 화면의 결과와 조건이 어긋났다.
  const [appliedSearchWrd, setAppliedSearchWrd] = useState(initialParams.searchWrd);
  const [loading, setLoading] = useState(false);
  // 삭제는 한 번에 한 주소록만 — 동기 잠금·행별 처리 중 표시·finally 해제는 공용 훅이 맡는다.
  const deleteFlight = useSingleFlight<number>();
  const [createOpen, setCreateOpen] = useState(false);
  // [P1-1] 조회 실패를 "데이터 없음"으로 위장하지 않는다. 서버 컴포넌트의 실패도 그대로 이어받는다.
  const [fetchError, setFetchError] = useState<Error | null>(
    initialData.fetchError ? new Error(initialData.fetchError) : null
  );

  // 조회의 요청 번호. 뒤 요청보다 늦게 온 앞 요청의 응답이 목록을 덮어쓰면 쪽 번호·검색어와 표의 내용이 어긋난다.
  const fetchSeqRef = useRef(0);
  // 지금 화면의 조회 조건. 조건을 바꾸는 세 처리기(검색·쪽 이동·쪽당 건수)만 상태와 함께 쓴다. 응답을 기다린 뒤 같은
  //   조건으로 다시 읽는 곳(삭제 뒤, 등록 창의 완료 콜백)은 기다리는 동안 조건이 바뀔 수 있으므로 시작할 때 쥔 값이 아니라
  //   이 값으로 읽는다 — 옛 조건으로 읽으면 그 요청이 마지막 요청이 되어 지금 쪽의 응답을 버린다.
  const shownRef = useRef({
    pageNo: initialParams.pageNo,
    searchWrd: initialParams.searchWrd,
    pageUnit: DEFAULT_PAGE_UNIT,
    scope: 'mine' as 'mine' | 'all',
  });

  const fetchList = async (
    targetPageNo: number,
    targetSearchWrd: string,
    targetPageUnit = pageUnit,
    targetScope: 'mine' | 'all' = activeScope,
  ) => {
    const requestSeq = ++fetchSeqRef.current;
    setLoading(true);
    try {
      // 백엔드는 1부터 세는 page·size 를 받는다(ADR-0036). 기본값(내 주소록)에서는 scope 를 생략한다.
      const response = await addressbookUserService.getAddressBooks({
        page: targetPageNo,
        size: targetPageUnit,
        searchWrd: targetSearchWrd,
        ...(targetScope === 'all' && canReadAllAddressBooks ? { scope: 'all' as const } : {}),
      });
      if (fetchSeqRef.current !== requestSeq) return;

      setList(response.list || []);
      setTotalCount(response.total || 0);
      setTotalPages(response.totalPage || 0);
      setFetchError(null);
    } catch (error) {
      if (fetchSeqRef.current !== requestSeq) return;
      logErrorSafely('Failed to fetch address books', error);
      setFetchError(error instanceof Error ? error : new Error('주소록 목록을 불러오지 못했습니다.'));
    } finally {
      if (fetchSeqRef.current === requestSeq) setLoading(false);
    }
  };

  /** 지금 화면의 조건 그대로 다시 읽는다. */
  const refetchShown = () => {
    const shown = shownRef.current;
    return fetchList(shown.pageNo, shown.searchWrd, shown.pageUnit, shown.scope);
  };

  const handleScopeChange = (nextScope: 'mine' | 'all') => {
    if (nextScope === activeScope) return;
    setScope(nextScope);
    setPageNo(1);
    shownRef.current = { ...shownRef.current, pageNo: 1, scope: nextScope };
    void fetchList(1, appliedSearchWrd, pageUnit, nextScope);
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPageNo(1); // [P1-8] 3페이지에서 검색 시 빈 화면이 되는 결함 방지
    setAppliedSearchWrd(searchWrd);
    shownRef.current = { ...shownRef.current, pageNo: 1, searchWrd, scope: activeScope };
    void fetchList(1, searchWrd, pageUnit, activeScope);
  };

  /** 페이지 이동은 반드시 재조회를 동반해야 한다(과거에는 상태만 바뀌고 목록이 그대로였다). */
  const handlePageChange = (target: number) => {
    setPageNo(target);
    shownRef.current = { ...shownRef.current, pageNo: target, scope: activeScope };
    void fetchList(target, appliedSearchWrd, pageUnit, activeScope);
  };

  /** 페이지당 건수를 바꾸면 현재 페이지 번호는 의미가 달라지므로 1페이지부터 다시 조회한다. */
  const handlePageSizeChange = (size: number) => {
    setPageUnit(size);
    setPageNo(1);
    shownRef.current = { ...shownRef.current, pageNo: 1, pageUnit: size, scope: activeScope };
    void fetchList(1, appliedSearchWrd, size, activeScope);
  };

  /** [P1-9] native confirm → useConfirm. 본문에 대상 주소록 명칭(전체 보기에서는 소유자 포함)을 노출한다. */
  const handleDelete = async (item: AddressBook) => {
    if (!canDeleteRow(item)) return;
    await deleteFlight.runFor(item.adbkSn, async () => {
      try {
        const message = activeScope === 'all'
          ? `소유자 '${item.wrterId || '알 수 없음'}'의 '${item.adbkNm}' 주소록을 삭제합니다. 삭제 후에는 목록에서 조회할 수 없습니다.`
          : `'${item.adbkNm}' 주소록을 삭제합니다. 삭제 후에는 목록에서 조회할 수 없습니다.`;
        const ok = await confirm({
          title: '주소록 삭제',
          message,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!ok || !deleteRowGuardRef.current(item, shownRef.current.scope)) return;

        await addressbookUserService.deleteAddressBook(item.adbkSn);
        toast('주소록이 삭제되었습니다.', 'success');
        await refetchShown();
      } catch {
        toast('삭제에 실패했습니다.', 'error');
      }
    });
  };

  const columns: Column<AddressBook>[] = [
    {
      header: '번호',
      accessor: (_, index) => (
        <span className="font-mono text-xs font-bold text-muted-foreground">
          {index !== undefined ? (index + 1 + (pageNo - 1) * pageUnit).toString().padStart(2, '0') : '-'}
        </span>
      ),
      className: 'w-20 text-center'
    },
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
    ...(activeScope === 'all' ? [{
      header: '소유자',
      accessor: (item: AddressBook) => (
        <span className="text-xs font-medium text-muted-foreground">
          {item.wrterId || '-'}
        </span>
      ),
      className: 'w-28 text-center whitespace-nowrap',
    }] : []),
    {
      // 목록 응답(AddressBookDto)에는 연락처·이메일이 없다(구성원은 상세 조회에서만 내려온다). 공개 범위도 열로 두지 않는다 —
      //   서버가 저장만 하고 목록(소유자 스코프)·상세(assertOwnerOrPermission) 어느 판정에도 쓰지 않아, 보이면 조직에 공유된다고 읽힌다.
      header: '등록일자',
      accessor: (item) => (
        <span className="text-xs font-bold text-muted-foreground tabular-nums tracking-widest">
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
      breadcrumbItems={[{ label: '협업관리' }, { label: '주소록' }]}
      filterStateKey="collaboration-address-book"
      // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다 — 숫자를 찍으면 빈 결과와 구분되지 않는다.
      totalCount={fetchError ? undefined : totalCount}
      actions={
        <>
          {canReadAllAddressBooks && (
            <div className={SEGMENT_LIST_CLASS}>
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
          {/* [2026-09-12 §A3-1] 종전에는 전용 등록 페이지로 보내는 링크였다. 그 이동에서 목록의
 pageNo·searchWrd·pageUnit(전부 useState, URL 미탑재)이 전손돼 1페이지·빈 검색어로
 돌아왔다. 모달은 맥락을 잃지 않으므로 버튼이 옳은 역할이다. */}
          {canCreateAddressBook && <Button size="sm" className="gap-2" onClick={() => setCreateOpen(true)}>
            <Plus size={16} aria-hidden="true" /> 주소록 등록
          </Button>}
        </>
      }
      filter={
        <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-[var(--form-gap)]">
          <div className="min-w-[min(15rem,100%)] flex-1 space-y-1">
            <label htmlFor="address-book-search" className="text-[length:var(--font-size-body)] font-medium">
              주소록 명칭
            </label>
            <Input
              id="address-book-search"
              aria-label="주소록 검색"
              value={searchWrd}
              onChange={(e) => setSearchWrd(e.target.value)}
              placeholder="주소록 명칭으로 검색"
            />
          </div>
          <Button type="submit">검색</Button>
        </form>
      }
      toolbarActions={
        /* [P1-6] 동작하는 CSV 내보내기 컴포넌트를 재사용한다(현재 페이지 기준). */
        <DataExportExcel
          scope="page"
          data={list}
          headers={[
            { label: '주소록 일련번호', key: 'adbkSn' },
            { label: '주소록 명칭', key: 'adbkNm' },
            ...(activeScope === 'all' ? [{ label: '소유자', key: 'wrterId' }] : []),
            { label: '등록일자', key: 'crtDt' },
          ]}
          filename="address_book"
          className="flex h-[var(--control-h-sm)] items-center gap-2 rounded-md border border-border px-3 text-xs font-bold text-muted-foreground transition-colors hover:text-primary"
        />
      }
    >
      <StandardDataTable<AddressBook>
        accessibleLabel="주소록 목록"
        columns={columns}
        data={list}
        keyField="adbkSn"
        loading={loading}
        error={fetchError}
        onRetry={() => { void fetchList(pageNo, appliedSearchWrd, pageUnit, activeScope); }}
        emptyMessage={emptyResultMessage(appliedSearchWrd, '등록된 주소록이 없습니다.')}
        pagination={{
          currentPage: pageNo,
          totalPages: totalPages,
          onPageChange: handlePageChange,
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize: pageUnit,
          onPageSizeChange: handlePageSizeChange
        }}
      />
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
