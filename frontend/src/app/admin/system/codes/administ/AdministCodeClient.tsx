'use client';

import { useState, useCallback, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { codeAdminService, AdministCode } from '@/services/foundation/system/CodeAdminService';
import { PageResponse } from '@/types/foundation/system';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { Plus, MapPin, RefreshCcw, Pencil, Trash2 } from 'lucide-react';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { FilterSelect } from '@/app/components/patterns/filter-select';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { HubStatusBadge } from '@/components/ui/hub/HubStatusBadge';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { z } from 'zod';
import { useAppForm } from '@/hooks/useAppForm';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import {
  Form,
  FormControl,
  FormErrorSummary,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import dynamic from 'next/dynamic';

const StandardModal = dynamic(() => import('@/app/components/ui/standard-modal').then(mod => mod.StandardModal), { ssr: false });

import { AdministCodeDtoSchema } from '@/types/generated-zod';

/*
  [2026-09-08] `upAdmdstCd` 의 필수 제약을 푼다.

  서버 DTO(`AdministCodeDto`)에는 이 필드에 @NotBlank 가 없고 물리 컬럼도 NULL 을 받는다
  (V2_0: `up_admdst_cd character varying(12)`). 즉 필수는 **화면이 스스로 만든 규칙**이었고,
  그 때문에 **상위가 없는 최상위 행정구역(시·도)을 등록할 수 없었다** — 서울특별시를 넣으려면
  존재하지 않는 상위 코드를 지어내야 했다. 정정 경로를 열면서 같은 이유로 수정도 막혔다
  (기존 최상위 행 하나도 저장되지 않는다). 외부인사 수정 폼에서 확인한 것과 같은 유형이다.

  나머지 셋은 화면이 필수로 두는 것이 정당하다 — 식별 코드는 PK 이고, 명칭이 없으면 목록이
  빈칸이 되며, 구분은 select 라 언제나 값이 있다.
*/
export const administCodeSchema = AdministCodeDtoSchema.extend({
  admdstCd: AdministCodeDtoSchema.shape.admdstCd.unwrap().min(1).max(12),
  admdstZoneNm: AdministCodeDtoSchema.shape.admdstZoneNm.unwrap().min(1),
  admdstSeCd: AdministCodeDtoSchema.shape.admdstSeCd.unwrap().min(1),
  upAdmdstCd: AdministCodeDtoSchema.shape.upAdmdstCd.unwrap().max(12),
  useYn: AdministCodeDtoSchema.shape.useYn.min(1),
});

type AdministCodeFormValues = z.infer<typeof administCodeSchema>;

/** 서버 페이지 크기(백엔드 기본 size). PagePagination 계산과 동일해야 한다. */
/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
const DEFAULT_PAGE_SIZE = 10;

/*
 * [2026-10-20] 빈 상태는 어떻게 채우는지 말한다. 법정동 코드 파일을 한꺼번에 가져오는 기능은 없고(GAP-CODE-001 계열, PD-DIP-001 ④),
 * 이 화면의 등록(ADMCODE_CREATE)은 한 건씩이다. 종전 '등록된 행정 구역 코드가 없습니다' 는 가져오기가 있다고 기대하게 했다.
 */
export const ADMINIST_EMPTY_MESSAGE =
  '등록된 행정 구역 코드가 없습니다. 법정동 코드 파일을 한꺼번에 가져오는 기능은 없어, 코드 등록 권한으로 이 화면에서 한 건씩 등록하거나 데이터베이스에 직접 넣어야 합니다.';

const SECTION_FILTER_LABELS: Record<string, string> = {
  '1': '법정동',
  '2': '행정동',
};

const USE_YN_FILTER_LABELS: Record<string, string> = {
  Y: '활성',
  N: '중단',
};

export default function AdministCodeClient({
 initialData,
 embedded = false,
}: {
 initialData?: Partial<PageResponse<AdministCode>> | null;
 embedded?: boolean;
}) {
 const [isModalOpen, setIsModalOpen] = useState(false);
 const [registerLoading, setRegisterLoading] = useState(false);
 const registerSubmitLock = useRef(false);
 const searchInputRef = useRef<HTMLInputElement>(null);
 const [resetToken, setResetToken] = useState(0);
 /*
   정정 경로. 수정은 등록 모달을 재사용하되 식별 코드는 PK 라 잠근다.
 */
 const [editingCode, setEditingCode] = useState<AdministCode | null>(null);
 const [deletingCode, setDeletingCode] = useState<string | null>(null);
 const deletePendingRef = useRef(false);
 const { toast } = useToast();
 const confirm = useConfirm();
 const queryClient = useQueryClient();
 const { user } = useAuth();
 const canCreateCode = canPermission(user, 'ADMCODE_CREATE');
 const canReadCode = canPermission(user, 'ADMCODE_READ');
 const canUpdateCode = canPermission(user, 'ADMCODE_UPDATE');
 const canDeleteCode = canPermission(user, 'ADMCODE_DELETE');
 // 세션 저장소 키는 `size` 로 두어 표 pagination 의 `pageSize` 가 queryKey 와 올바르게 대조되도록 한다.
 const [listState, updateListState] = useSessionListState('system-codes-administ', {
   searchKeyword: '',
   admdstSeCd: '',
   useYn: '',
   page: 1,
   size: DEFAULT_PAGE_SIZE,
 });
 const appliedSearch = listState.searchKeyword;
 const admdstSeCd = listState.admdstSeCd === '1' || listState.admdstSeCd === '2' ? listState.admdstSeCd : '';
 const useYn = listState.useYn === 'Y' || listState.useYn === 'N' ? listState.useYn : '';
 const pageNumber = listState.page;
 const pageSize = listState.size;

 const form = useAppForm(administCodeSchema, {
   defaultValues: {
     admdstCd: '',
     admdstZoneNm: '',
     admdstSeCd: '1',
     upAdmdstCd: '',
     useYn: 'Y',
   }
 });

 const closeFormModal = (force = false) => {
 if (!force && registerSubmitLock.current) return;
 setIsModalOpen(false);
 setEditingCode(null);
 form.reset({ admdstCd: '', admdstZoneNm: '', admdstSeCd: '1', upAdmdstCd: '', useYn: 'Y' });
 };
 const closeRegisterModal = () => closeFormModal();

 /*
  * [P1-1] 종전에는 수동 fetch + catch→toast 였다.
  * 실패해도 목록 state 가 그대로 남아 "조회 성공"처럼 보였고, 재시도 수단도 없었다.
  * useQuery 로 옮겨 error/refetch 를 StandardDataTable 에 그대로 전달한다.
  */
 const seedList: AdministCode[] = initialData?.list ?? [];
 const listQuery = useQuery({
 queryKey: ['administ-codes', appliedSearch, admdstSeCd, useYn, pageNumber, pageSize],
 enabled: canReadCode,
 queryFn: () => codeAdminService.getAdministCodeList({
 searchKeyword: appliedSearch,
 ...(admdstSeCd ? { admdstSeCd } : {}),
 ...(useYn ? { useYn } : {}),
 page: pageNumber,
 size: pageSize,
 }),
 placeholderData: (prev) => prev ?? (
 // 서버가 받은 첫 페이지면 비어 있어도 쓴다(확인된 0건) — 선조회 실패는 null 이다.
 pageNumber === 1 && appliedSearch === '' && admdstSeCd === '' && useYn === '' && initialData != null
 ? { list: seedList, total: initialData?.total ?? seedList.length, page: 1, size: pageSize, totalPage: 1 }
 : undefined
 ),
 });
 const {
 data: pageData,
 isPending: isListPending,
 error,
 refetch,
 isPlaceholderData,
 isFetching,
 } = listQuery;

 const isClamping = useQueryPageClamp({
   query: listQuery,
   page: pageNumber,
   size: pageSize,
   keyForPage: (p) => ['administ-codes', appliedSearch, admdstSeCd, useYn, p, pageSize],
   onPageChange: (p) => updateListState({ page: p }),
   enabled: canReadCode,
 });

 const data: AdministCode[] = pageData?.list ?? [];
 const total = pageData?.total ?? 0;

 const handleSearchSubmit = useCallback((keyword: string) => {
   updateListState({ searchKeyword: keyword, page: 1 });
 }, [updateListState]);

 const handleResetAll = useCallback(() => {
   updateListState({ searchKeyword: '', admdstSeCd: '', useYn: '', page: 1 });
   setResetToken((token) => token + 1);
 }, [updateListState]);

 const hasActiveFilter = Boolean(appliedSearch.trim() || admdstSeCd || useYn);
 const activeFilters: ActiveFilterChip[] = [
   ...(appliedSearch.trim() ? [{ id: 'search', label: `검색어: ${appliedSearch.trim()}`, onClear: () => { updateListState({ searchKeyword: '', page: 1 }); setResetToken((t) => t + 1); } }] : []),
   ...(admdstSeCd ? [{ id: 'se', label: `구분: ${SECTION_FILTER_LABELS[admdstSeCd] ?? admdstSeCd}`, onClear: () => updateListState({ admdstSeCd: '', page: 1 }) }] : []),
   ...(useYn ? [{ id: 'useYn', label: `상태: ${USE_YN_FILTER_LABELS[useYn] ?? useYn}`, onClear: () => updateListState({ useYn: '', page: 1 }) }] : []),
 ];
 const recoveryActions: EmptyRecoveryAction[] = [
   ...(admdstSeCd ? [{ id: 'clear-se', label: '전체 구분으로 보기', onClick: () => updateListState({ admdstSeCd: '', page: 1 }) }] : []),
   ...(useYn ? [{ id: 'clear-use', label: '전체 상태로 보기', onClick: () => updateListState({ useYn: '', page: 1 }) }] : []),
 ];
 const emptyMessage = appliedSearch.trim()
   ? emptyResultMessage(appliedSearch, ADMINIST_EMPTY_MESSAGE)
   : hasActiveFilter
     ? '조건에 맞는 행정 구역 코드가 없습니다.'
     : ADMINIST_EMPTY_MESSAGE;

 const onRegisterSubmit = async (values: AdministCodeFormValues) => {
   if (registerSubmitLock.current) return;
   registerSubmitLock.current = true;
   const editing = editingCode;
   try {
     setRegisterLoading(true);
     if (editing) {
       // 서버 update 는 구분·명칭·상위·사용여부를 갱신한다(식별 코드는 PK 라 대상이 아니다).
       // [2026-11-25 V2_155] 연 코드의 버전을 함께 보낸다 — 그 사이 다른 관리자가 고쳤으면 서버가 409 로 거부한다.
       await codeAdminService.updateAdministCode(editing.admdstCd, {
         ...values,
         ...(editing.version !== undefined ? { version: editing.version } : {}),
       });
     } else {
       await codeAdminService.createAdministCode(values);
     }
     toast(editing ? '행정 구역 코드가 수정되었습니다.' : '행정 구역 코드가 등록되었습니다.', 'success');
     closeFormModal(true);
     if (!editing) updateListState({ page: 1 });
     if (canReadCode) void queryClient.invalidateQueries({ queryKey: ['administ-codes'] });
   } catch (error) {
     // 다른 관리자가 먼저 고쳤다(409). 목록을 다시 읽어, 창을 닫고 다시 열면 지금 버전으로 고칠 수 있게 한다. 입력은 창에 둔다.
     if (canReadCode && isConflictError(error)) void queryClient.invalidateQueries({ queryKey: ['administ-codes'] });
     if (!form.applyServerErrors(error)) {
       toast(extractErrorMessage(error, editing ? '코드 수정 중 오류가 발생했습니다.' : '코드 등록 중 오류가 발생했습니다.'), 'error');
     }
   } finally {
     registerSubmitLock.current = false;
     setRegisterLoading(false);
   }
 };

 const openEditModal = (item: AdministCode) => {
   if (registerSubmitLock.current || deletePendingRef.current) return;
   setEditingCode(item);
   form.reset({
     admdstCd: item.admdstCd,
     admdstSeCd: item.admdstSeCd ?? '1',
     admdstZoneNm: item.admdstZoneNm ?? '',
     upAdmdstCd: item.upAdmdstCd ?? '',
     // 사용 여부가 비어 있는 이관 행은 비운 채 연다 — '사용'으로 채워 두면 확인 없이 저장돼 뜻이 바뀐다.
     useYn: item.useYn,
   });
   setIsModalOpen(true);
 };

 /** 확인 본문에 대상 코드·명칭을 노출해 오삭제를 막는다. 하위 코드가 있으면 서버가 409 로 거부한다. */
 const handleDelete = async (item: AdministCode) => {
   if (deletePendingRef.current || registerSubmitLock.current || isModalOpen) return;
   const { version } = item;
   if (typeof version !== 'number') {
     toast('행정 구역 코드 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
     if (canReadCode) await refetch();
     return;
   }
   deletePendingRef.current = true;
   setDeletingCode(item.admdstCd);
   try {
     const ok = await confirm({
       title: '행정 구역 코드 삭제',
       message: `‘${item.admdstZoneNm}’(코드 ${item.admdstCd}) 를 영구히 삭제합니다. 되돌릴 수 없으며, 이 코드를 상위로 두는 하위 코드가 있으면 삭제되지 않습니다.`,
       variant: 'destructive',
       confirmText: '삭제',
     });
     if (!ok) return;

     await codeAdminService.deleteAdministCode(item.admdstCd, version);
     toast('행정 구역 코드가 삭제되었습니다.', 'success');
     if (canReadCode) void queryClient.invalidateQueries({ queryKey: ['administ-codes'] });
   } catch (error) {
     if (canReadCode && isConflictError(error)) void queryClient.invalidateQueries({ queryKey: ['administ-codes'] });
     toast(extractErrorMessage(error, '코드 삭제 중 오류가 발생했습니다.'), 'error');
   } finally {
     deletePendingRef.current = false;
     setDeletingCode(null);
   }
 };

 const columns: Column<AdministCode>[] = [
 { 
 header: '식별 코드',
 accessor: (item: AdministCode) => (
 <div className="flex items-center gap-2">
 <MapPin size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
 <span className="font-mono text-[length:var(--font-size-body)] text-foreground">{item.admdstCd}</span>
 </div>
 ),
 className: 'w-40' 
 },
 { 
 header: '구분',
 accessor: (item: AdministCode) => (
 <span className={cn(
 "inline-flex w-fit items-center rounded border px-1.5 py-0.5 text-xs",
 item.admdstSeCd === '1' ? 'border-border bg-muted text-foreground' : 'border-border bg-card text-muted-foreground'
 )}>
 {item.admdstSeCd === '1' ? '법정동' : item.admdstSeCd === '2' ? '행정동' : (item.admdstSeCd || '미지정')}
 </span>
 ),
 className: 'w-24'
 },
 { 
 header: '행정구역명',
 accessor: (item: AdministCode) => (
 <span className="text-[length:var(--font-size-body)] font-medium text-foreground">{item.admdstZoneNm}</span>
 ),
 className: ''
 },
 { 
 header: '상위 코드',
 accessor: (item: AdministCode) => (
 <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">
 {item.upAdmdstCd || '최상위'}
 </span>
 ),
 className: 'w-32' 
 },
 { 
 header: '상태', 
 accessor: (item: AdministCode) => (
 <HubStatusBadge
   status={item.useYn === 'Y' ? '활성' : item.useYn === 'N' ? '중단' : '미지정'}
   variant={item.useYn === 'Y' ? 'success' : item.useYn === 'N' ? 'secondary' : 'warning'}
 />
 ),
 className: 'w-24'
 },
 // 수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
 ...(canUpdateCode || canDeleteCode ? [{
 header: '관리',
 accessor: (item: AdministCode) => (
 <div className="flex items-center gap-1.5">
 {canUpdateCode && (
 <Button
 variant="ghost"
 size="sm"
 aria-label={`${item.admdstZoneNm} 수정`}
 className="gap-1.5"
 onClick={() => openEditModal(item)}
 disabled={deletingCode === item.admdstCd}
 >
 <Pencil size={14} aria-hidden="true" /> 수정
 </Button>
 )}
 {canDeleteCode && (
 <Button
 variant="ghost"
 size="sm"
 aria-label={`${item.admdstZoneNm} 삭제`}
 className="gap-1.5 text-destructive-emphasis hover:text-destructive-emphasis hover:bg-destructive/10"
 onClick={() => handleDelete(item)}
 disabled={deletingCode === item.admdstCd}
 aria-busy={deletingCode === item.admdstCd || undefined}
 >
 <Trash2 size={14} aria-hidden="true" /> {deletingCode === item.admdstCd ? '삭제 중…' : '삭제'}
 </Button>
 )}
 </div>
 ),
 className: 'w-40'
 }] : []),
 ];

 return (
 <WorkListPage
 title="행정 구역 코드 관리"
 headingLevel={embedded ? 2 : 1}
 showBreadcrumb={!embedded}
 description="법정동·행정동 코드 체계를 조회·등록하고 정정합니다."
 breadcrumbItems={[{ label: '시스템 관리' }, { label: '코드 관리' }, { label: '행정 구역' }]}
 filterStateKey="system-codes-administ"
 activeFilters={canReadCode ? activeFilters : undefined}
 // 받은 값(서버 첫 페이지 자리표시자 포함)이 없거나 조회가 실패하면 총 건수는 0 이 아니라 '알 수 없음'이다.
 totalCount={!canReadCode || error || pageData === undefined ? undefined : total}
 actions={
 <>
 {canReadCode && (
 <Button
 variant="outline"
 size="sm"
 aria-label="행정 구역 목록 새로고침"
 onClick={() => refetch()}
 className="gap-2"
 >
 <RefreshCcw size={16} aria-hidden="true" />
 새로고침
 </Button>
 )}
 {canCreateCode && (
 <Button size="sm" onClick={() => setIsModalOpen(true)} className="gap-2">
 <Plus size={16} aria-hidden="true" /> 신규 등록
 </Button>
 )}
 </>
 }
 filter={canReadCode ? (
 <KeywordFilter
 label="행정구역명"
 placeholder="행정구역명 또는 코드를 입력하세요"
 value={appliedSearch}
 resetToken={resetToken}
 inputRef={searchInputRef}
 clearable
 resetOnEscape
 showDraftNotice
 onSearch={handleSearchSubmit}
 onReset={hasActiveFilter ? handleResetAll : undefined}
 >
 <FilterSelect
 label="구분"
 id="administ-se-filter"
 value={admdstSeCd}
 onChange={(event) => updateListState({ admdstSeCd: event.target.value, page: 1 })}
 className="w-full sm:w-36"
 >
 <option value="">전체 구분</option>
 <option value="1">법정동</option>
 <option value="2">행정동</option>
 </FilterSelect>
 <FilterSelect
 label="상태"
 id="administ-use-filter"
 value={useYn}
 onChange={(event) => updateListState({ useYn: event.target.value, page: 1 })}
 className="w-full sm:w-36"
 >
 <option value="">전체 상태</option>
 <option value="Y">활성</option>
 <option value="N">중단</option>
 </FilterSelect>
 </KeywordFilter>
 ) : undefined}
 >
 {canReadCode ? (
 <>
 <StandardDataTable<AdministCode>
 accessibleLabel="행정 구역 코드 목록"
 columns={columns}
 data={data}
 loading={isListPending}
 refreshing={isPlaceholderData && isFetching}
 error={error}
 onRetry={() => refetch()}
 keyField="admdstCd"
 emptyMessage={emptyMessage}
 pagination={{
 currentPage: pageNumber,
 totalPages: Math.max(Math.ceil(total / pageSize), 1),
 onPageChange: (next) => updateListState({ page: next }),
 pageSize,
 onPageSizeChange: (size) => updateListState({ size, page: 1 }),
 }}
 />
 {!isListPending && !error && !isClamping && data.length === 0 && hasActiveFilter && (
 <EmptyRecoveryBar
 actions={recoveryActions}
 onResetAll={handleResetAll}
 focusTargetRef={searchInputRef}
 className="mt-3"
 />
 )}
 </>
 ) : (
 <p role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
 {canCreateCode
 ? '행정 구역 코드 목록 조회 권한이 없어 목록은 표시하지 않습니다. 신규 등록 버튼으로 코드를 등록할 수 있습니다.'
 : '행정 구역 코드 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.'}
 </p>
 )}

 <StandardModal
   isOpen={isModalOpen}
   onClose={closeRegisterModal}
   closeDisabled={registerLoading || form.formState.isSubmitting}
   title={editingCode ? '행정 구역 코드 수정' : '행정 구역 코드 등록'}
   maxWidth="xl"
   footer={
     <div className="flex w-full gap-2">
       <Button
         type="button"
         variant="outline"
         onClick={closeRegisterModal}
         disabled={registerLoading || form.formState.isSubmitting}
         className="flex-1"
       >
         취소
       </Button>
       <Button
         type="submit"
         form="administ-code-register-form"
         disabled={registerLoading || form.formState.isSubmitting}
         className="flex-[2]"
       >
         {registerLoading ? (editingCode ? '저장 중…' : '등록 중…') : (editingCode ? '저장' : '등록')}
       </Button>
     </div>
   }
 >
   <Form {...form}>
      <form
        id="administ-code-register-form"
        noValidate
        onSubmit={(event) => { void form.handleSubmit(onRegisterSubmit)(event); }}
        className="space-y-[var(--form-gap)] pt-2 text-left"
      >
       <FormErrorSummary
         labels={{
           admdstCd: '행정 구역 식별 코드',
           admdstSeCd: '구분',
           admdstZoneNm: '행정 구역 명칭',
           upAdmdstCd: '상위 행정 구역 코드',
           useYn: '사용 여부',
         }}
         onNavigate={form.focusError}
       />
       <ShadcnFormField
         control={form.control}
         name="admdstCd"
         required
         render={({ field }) => (
           <FormItem>
             <FormLabel className="text-[length:var(--font-size-body)] font-medium">행정 구역 식별 코드</FormLabel>
             <FormControl>
               <Input
                 {...field}
                 maxLength={12}
                 inputMode="numeric"
                 placeholder="예: 1111051500"
                 readOnly={Boolean(editingCode)}
                 aria-readonly={editingCode ? true : undefined}
                 className="h-[var(--control-h)] read-only:bg-muted"
               />
             </FormControl>
             <FormMessage />
           </FormItem>
         )}
       />
       <ShadcnFormField
         control={form.control}
         name="admdstSeCd"
         required
         render={({ field }) => (
           <FormItem>
             <FormLabel className="text-[length:var(--font-size-body)] font-medium">구분</FormLabel>
             <FormControl>
               <NativeSelect {...field} className="w-full bg-transparent">
                 <option value="1">법정동</option>
                 <option value="2">행정동</option>
               </NativeSelect>
             </FormControl>
             <FormMessage />
           </FormItem>
         )}
       />
       <ShadcnFormField
         control={form.control}
         name="admdstZoneNm"
         required
         render={({ field }) => (
           <FormItem>
             <FormLabel className="text-[length:var(--font-size-body)] font-medium">행정 구역 명칭</FormLabel>
             <FormControl>
               <Input {...field} maxLength={100} placeholder="예: 서울특별시 종로구 청운효자동" className="h-[var(--control-h)]" />
             </FormControl>
             <FormMessage />
           </FormItem>
         )}
       />
       <ShadcnFormField
         control={form.control}
         name="upAdmdstCd"
         render={({ field }) => (
           <FormItem>
             <FormLabel className="text-[length:var(--font-size-body)] font-medium">상위 행정 구역 코드</FormLabel>
             <FormControl>
               <Input {...field} maxLength={12} inputMode="numeric" placeholder="예: 1111000000 (최상위면 비워 두세요)" className="h-[var(--control-h)]" />
             </FormControl>
             <p className="text-xs text-muted-foreground">시·도처럼 상위가 없는 최상위 구역은 비워 둡니다.</p>
             <FormMessage />
           </FormItem>
         )}
       />
       <ShadcnFormField
         control={form.control}
         name="useYn"
         required
         render={({ field }) => (
           <FormItem>
             <FormLabel className="text-[length:var(--font-size-body)] font-medium">사용 여부</FormLabel>
             <FormControl>
               <NativeSelect {...field} className="w-full bg-transparent">
                 <option value="" disabled>사용 여부를 고르세요</option>
                 <option value="Y">활성 (사용함)</option>
                 <option value="N">중단 (사용안함)</option>
               </NativeSelect>
             </FormControl>
             <FormMessage />
           </FormItem>
         )}
       />
     </form>
   </Form>
 </StandardModal>
 </WorkListPage>
 );
}


