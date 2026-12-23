'use client';

import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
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
import { failureMessage } from '@/lib/safe-error-log';
import { reservationKeys, reservationService, type ReservationResource } from '@/services/business/reservation/reservationService';
import { ReservationResourceRequestSchema } from '@/types/generated-zod';
import { z } from 'zod';

const PAGE_SIZE = 10;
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
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const submitLock = useRef(false);
  const [pending, setPending] = useState(false);
  const defaultValues = useMemo<ResourceFormValues>(() => ({
    rsrcSeCd: resource?.rsrcSeCd === 'VHCL' ? 'VHCL' : 'ROOM',
    rsrcNm: resource?.rsrcNm ?? '',
    rsrcPstnNm: resource?.rsrcPstnNm ?? '',
    actcNope: resource?.actcNope ?? undefined,
    rsrcExpln: resource?.rsrcExpln ?? '',
    useYn: resource?.useYn === 'N' ? 'N' : 'Y',
  }), [resource]);
  const form = useAppForm(resourceFormSchema, { defaultValues }, { labels: LABELS });
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);

  const handleSubmit = async (values: ResourceFormValues) => {
    if (submitLock.current) return;
    submitLock.current = true;
    setPending(true);
    try {
      if (resource) await reservationService.updateResource(resource.rsrcSn, { ...values, version: resource.version });
      else await reservationService.createResource(values);
      toast(resource ? '예약 자원을 수정했습니다.' : '예약 자원을 등록했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void queryClient.invalidateQueries({ queryKey: reservationKeys.root });
      submitLock.current = false;
      setPending(false);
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
          <Button type="submit" form="reservation-resource-form" disabled={pending} aria-busy={pending || undefined}>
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
                <FormDescription>사용 안 함이면 새 예약만 막습니다. 이미 있는 예약은 남습니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}

/** 예약해서 쓰는 회의실과 차량의 목록. 지난 예약이 가리키므로 지우는 기능은 없다. */
export default function ReservationResourcesClient() {
  const { user } = useAuth();
  const canCreate = canPermission(user, 'RSRC_CREATE');
  const canUpdate = canPermission(user, 'RSRC_UPDATE');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ReservationResource | 'new' | null>(null);
  const keyForPage = (next: number) => [...reservationKeys.resources, keyword, next] as const;
  const resources = useQuery({
    queryKey: keyForPage(page),
    queryFn: () => reservationService.getResources({ rsrcNm: keyword || undefined, page, size: PAGE_SIZE }),
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({ query: resources, page, size: PAGE_SIZE, keyForPage, onPageChange: setPage });
  const total = resources.data?.total ?? 0;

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
      totalCount={resources.data === undefined ? undefined : total}
      actions={canCreate && <Button type="button" size="sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> 예약 자원 등록</Button>}
      filter={<KeywordFilter label="이름" placeholder="이름으로 검색" value={keyword} onSearch={(next) => { setPage(1); setKeyword(next); }} />}
    >
      <StandardDataTable
        accessibleLabel="예약 자원 목록"
        columns={columns}
        data={resources.data?.list ?? []}
        keyField="rsrcSn"
        loading={resources.isPending || recovering}
        error={resources.isError ? resources.error : null}
        onRetry={() => { void resources.refetch(); }}
        emptyMessage={emptyResultMessage(keyword, '등록된 회의실이나 차량이 없습니다.')}
        pagination={{ currentPage: page, totalPages: Math.ceil(total / PAGE_SIZE), onPageChange: setPage }}
      />
      {editing && <ResourceFormDialog key={editing === 'new' ? 'new' : editing.rsrcSn} resource={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </WorkListPage>
  );
}
