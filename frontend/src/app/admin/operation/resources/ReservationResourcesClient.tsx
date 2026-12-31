'use client';

import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { RESOURCE_TYPES, resourceTypeLabel } from '@/components/business/reservation/reservation-time';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { failureMessage } from '@/lib/safe-error-log';
import { reservationKeys, reservationService, type ReservationResource } from '@/services/business/reservation/reservationService';
import { ReservationResourceRequestSchema } from '@/types/generated-zod';
import { z } from 'zod';

const LABELS = { rsrcSeCd: '구분', rsrcNm: '이름', rsrcPstnNm: '위치', actcNope: '수용 인원', rsrcExpln: '설명', useYn: '사용 여부' };

export const resourceFormSchema = ReservationResourceRequestSchema.omit({ version: true }).extend({
  rsrcSeCd: z.enum(['ROOM', 'VHCL'], { error: '구분을 선택하세요.' }),
  rsrcNm: ReservationResourceRequestSchema.shape.rsrcNm.trim().min(1, '이름을 입력하세요.').max(300, '이름은 300자까지 입력할 수 있습니다.'),
  rsrcPstnNm: z.string().trim().max(300, '위치는 300자까지 입력할 수 있습니다.'),
  actcNope: z.number({ error: '수용 인원은 숫자로 입력하세요.' }).int('수용 인원은 자연수로 입력하세요.').min(1, '수용 인원은 1명 이상이어야 합니다.').max(9999, '수용 인원은 9,999명까지 입력할 수 있습니다.').optional(),
  rsrcExpln: z.string().trim().max(4000, '설명은 4,000자까지 입력할 수 있습니다.'),
  useYn: z.enum(['Y', 'N']),
});
type ResourceFormValues = z.infer<typeof resourceFormSchema>;

function ResourceFormDialog({ resource, onClose }: { resource?: ReservationResource; onClose: () => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canSave = canPermission(user, resource ? 'RSRC_UPDATE' : 'RSRC_CREATE');
  const defaultValues = useMemo<ResourceFormValues>(() => ({
    rsrcSeCd: resource?.rsrcSeCd === 'VHCL' ? 'VHCL' : 'ROOM',
    rsrcNm: resource?.rsrcNm ?? '',
    rsrcPstnNm: resource?.rsrcPstnNm ?? '',
    actcNope: resource?.actcNope ?? undefined,
    rsrcExpln: resource?.rsrcExpln ?? '',
    useYn: resource?.useYn === 'N' ? 'N' : 'Y',
  }), [resource]);
  const form = useAppForm(resourceFormSchema, { defaultValues }, { labels: LABELS });
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);

  const handleSubmit = async (values: ResourceFormValues) => {
    if (!canSave) return;
    try {
      if (resource) await reservationService.updateResource(resource.rsrcSn, { ...values, version: resource.version });
      else await reservationService.createResource(values);
      toast(resource ? '예약 자원을 수정했습니다.' : '예약 자원을 등록했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void queryClient.invalidateQueries({ queryKey: reservationKeys.root });
    }
  };

  return (
    <StandardModal
      isOpen
      onClose={requestClose}
      closeDisabled={pending}
      title={resource ? '예약 자원 수정' : '예약 자원 등록'}
      maxWidth="lg"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
          <Button type="submit" form="reservation-resource-form" disabled={pending || !canSave} aria-busy={pending || undefined}>
            {pending ? '저장 중…' : resource ? '수정 저장' : '등록'}
          </Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="reservation-resource-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="rsrcSeCd" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.rsrcSeCd}</FormLabel>
                <FormControl>
                  <NativeSelect {...field} disabled={resource !== undefined}>
                    {RESOURCE_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
                  </NativeSelect>
                </FormControl>
                {resource && <FormDescription>구분은 바꿀 수 없습니다. 다른 회의실이나 차량이면 새로 등록하세요.</FormDescription>}
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="rsrcNm" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.rsrcNm}</FormLabel>
                <FormControl><Input {...field} maxLength={300} /></FormControl>
                <FormDescription>
                  {resource ? '같은 자원의 표기를 고칠 때만 바꾸세요. 지난 예약에도 새 이름이 보입니다.' : '같은 구분에 같은 이름은 하나만 등록합니다. 차량은 번호판을 함께 적으세요.'}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField control={form.control} name="rsrcPstnNm" render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.rsrcPstnNm}</FormLabel>
                  <FormControl><Input {...field} maxLength={300} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="actcNope" render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.actcNope}</FormLabel>
                  <FormControl>
                    <Input ref={field.ref} name={field.name} onBlur={field.onBlur} type="number" inputMode="numeric" min={1} max={9999}
                      value={field.value === undefined || Number.isNaN(field.value) ? '' : field.value}
                      onChange={(event) => field.onChange(event.target.value === '' ? undefined : event.target.valueAsNumber)} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </div>
            <FormField control={form.control} name="rsrcExpln" render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.rsrcExpln}</FormLabel>
                <FormControl><Textarea {...field} maxLength={4000} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="useYn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.useYn}</FormLabel>
                <FormControl>
                  <NativeSelect {...field}>
                    <option value="Y">사용</option>
                    <option value="N">사용 안 함</option>
                  </NativeSelect>
                </FormControl>
                <FormDescription>사용 안 함이면 새 예약과 일시 변경을 막습니다. 이미 있는 예약은 남고 취소할 수 있습니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}

const RESERVATION_RESOURCES_DEFAULTS = {
  keyword: '',
  rsrcSeCd: '',
  useYn: '',
  page: 1,
  pageUnit: 10,
};

/** 예약해서 쓰는 회의실과 차량의 목록. 지난 예약이 가리키므로 지우는 기능은 없다. */
export default function ReservationResourcesClient() {
  const { user } = useAuth();
  const canCreate = canPermission(user, 'RSRC_CREATE');
  const canUpdate = canPermission(user, 'RSRC_UPDATE');
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [listState, updateListState] = useSessionListState('reservation-resources', RESERVATION_RESOURCES_DEFAULTS);
  const keyword = listState.keyword;
  const rsrcSeCd: 'ROOM' | 'VHCL' | '' = listState.rsrcSeCd === 'ROOM' || listState.rsrcSeCd === 'VHCL' ? listState.rsrcSeCd : '';
  const useYn: 'Y' | 'N' | '' = listState.useYn === 'Y' || listState.useYn === 'N' ? listState.useYn : '';
  const page = listState.page;
  const pageUnit = listState.pageUnit;
  const [editing, setEditing] = useState<ReservationResource | 'new' | null>(null);
  const keyForPage = (next: number) => [...reservationKeys.resources, rsrcSeCd, useYn, keyword, next, pageUnit] as const;
  const resources = useQuery({
    queryKey: [...reservationKeys.resources, rsrcSeCd, useYn, keyword, page, pageUnit],
    queryFn: () => reservationService.getResources({
      ...(rsrcSeCd ? { rsrcSeCd } : {}),
      ...(useYn ? { useYn } : {}),
      rsrcNm: keyword || undefined,
      page,
      size: pageUnit,
    }),
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({ query: resources, page, size: pageUnit, keyForPage, onPageChange: (next) => updateListState({ page: next }) });
  const total = resources.data?.total ?? 0;
  const rows = resources.data?.list ?? [];
  const hasExtraFilter = Boolean(rsrcSeCd) || Boolean(useYn);
  const baseEmpty = '등록된 회의실이나 차량이 없습니다.';
  const emptyMessage = keyword.trim()
    ? (hasExtraFilter ? `"${keyword.trim()}" 및 선택한 조건에 맞는 예약 자원이 없습니다.` : emptyResultMessage(keyword, baseEmpty))
    : (hasExtraFilter ? '선택한 조건에 맞는 예약 자원이 없습니다.' : emptyResultMessage(keyword, baseEmpty));
  const isEmptyRefreshing = resources.isPlaceholderData && resources.isFetching && rows.length === 0;

  const handleReset = () => {
    updateListState({ keyword: '', rsrcSeCd: '', useYn: '', page: 1 });
    setResetToken((prev) => prev + 1);
  };

  const activeFilters: ActiveFilterChip[] = [];
  if (rsrcSeCd) {
    activeFilters.push({ id: 'rsrcSeCd', label: `구분: ${resourceTypeLabel(rsrcSeCd)}`, onClear: () => updateListState({ rsrcSeCd: '', page: 1 }) });
  }
  if (useYn) {
    activeFilters.push({ id: 'useYn', label: `사용 여부: ${useYn === 'Y' ? '사용' : '사용 안 함'}`, onClear: () => updateListState({ useYn: '', page: 1 }) });
  }
  if (keyword.trim()) {
    activeFilters.push({
      id: 'keyword',
      label: `이름: "${keyword.trim()}"`,
      onClear: () => {
        updateListState({ keyword: '', page: 1 });
        setResetToken((prev) => prev + 1);
      },
    });
  }

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (rsrcSeCd) {
    recoveryActions.push({ id: 'clear-type', label: '전체 구분에서 찾기', onClick: () => updateListState({ rsrcSeCd: '', page: 1 }) });
  }
  if (useYn) {
    recoveryActions.push({ id: 'clear-use-yn', label: '사용 여부 조건 해제', onClick: () => updateListState({ useYn: '', page: 1 }) });
  }

  const columns: Column<ReservationResource>[] = [
    { header: '구분', className: 'w-24', accessor: (item) => resourceTypeLabel(item.rsrcSeCd) },
    { header: '이름', accessor: (item) => <span className="font-medium text-foreground">{item.rsrcNm}</span> },
    { header: '위치', accessor: (item) => item.rsrcPstnNm || '-' },
    { header: '수용 인원', className: 'w-28', accessor: (item) => (item.actcNope ? `${item.actcNope}명` : '-') },
    { header: '사용 여부', className: 'w-28', accessor: (item) => (item.useYn === 'Y' ? '사용' : <Badge variant="outline">사용 안 함</Badge>) },
    ...(canUpdate ? [{
      header: '관리',
      className: 'w-24 text-right',
      accessor: (item: ReservationResource) => (
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(item)}><span className="sr-only">{item.rsrcNm}</span> 수정</Button>
      ),
    }] : []),
  ];

  return (
    <WorkListPage
      title="예약 자원 관리"
      description="예약해서 쓰는 회의실과 차량을 등록하고 고칩니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '업무 지원' }, { label: '예약 자원 관리' }]}
      filterStateKey="reservation-resources"
      activeFilters={activeFilters}
      totalCount={resources.data === undefined ? undefined : total}
      actions={canCreate && <Button type="button" size="sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> 예약 자원 등록</Button>}
      filter={(
        <KeywordFilter
          label="이름"
          placeholder="이름으로 검색"
          maxLength={300}
          value={keyword}
          resetToken={resetToken}
          inputRef={keywordInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => updateListState({ keyword: next, page: 1 })}
          onReset={handleReset}
          leading={(
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="자원 구분" className={SEGMENT_LIST_CLASS}>
                {[{ value: '', label: '전체 구분' }, ...RESOURCE_TYPES].map((option) => (
                  <button
                    key={option.value || 'all'}
                    type="button"
                    aria-pressed={rsrcSeCd === option.value}
                    className={segmentItemClass(rsrcSeCd === option.value)}
                    onClick={() => updateListState({ rsrcSeCd: option.value, page: 1 })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="사용 여부" className={SEGMENT_LIST_CLASS}>
                {([['', '전체 상태'], ['Y', '사용'], ['N', '사용 안 함']] as const).map(([value, label]) => (
                  <button
                    key={value || 'all'}
                    type="button"
                    aria-pressed={useYn === value}
                    className={segmentItemClass(useYn === value)}
                    onClick={() => updateListState({ useYn: value, page: 1 })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        />
      )}
    >
      <StandardDataTable
        accessibleLabel="예약 자원 목록"
        columns={columns}
        data={rows}
        keyField="rsrcSn"
        loading={resources.isPending || recovering}
        refreshing={resources.isPlaceholderData && resources.isFetching}
        error={resources.isError ? resources.error : null}
        onRetry={() => { void resources.refetch(); }}
        emptyMessage={emptyMessage}
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / pageUnit),
          onPageChange: (next) => updateListState({ page: next }),
          pageSize: pageUnit,
          onPageSizeChange: (size) => updateListState({ pageUnit: size, page: 1 }),
        }}
      />
      {!resources.isPending && !recovering && !resources.isError && !isEmptyRefreshing && rows.length === 0 && (Boolean(keyword.trim()) || hasExtraFilter) && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleReset}
          focusTargetRef={keywordInputRef}
        />
      )}
      {editing && <ResourceFormDialog key={editing === 'new' ? 'new' : editing.rsrcSn} resource={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </WorkListPage>
  );
}
