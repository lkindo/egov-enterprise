'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, UserPlus, X } from 'lucide-react';
import { z } from 'zod';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { ErrorStateDisplay } from '@/app/components/ui/status-displays';
import { useToast } from '@/app/components/ui/toast';
import { UserPicker } from '@/app/components/ui/user-picker';
import { personName } from '@/components/business/workrequest/work-request-status';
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
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { failureMessage } from '@/lib/safe-error-log';
import { workRequestKeys, workRequestService, type RequestDesk, type RequestDeskDetail } from '@/services/business/workrequest/workRequestService';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import { RequestDeskRequestSchema } from '@/types/generated-zod';

const LABELS = { dmndCnterNm: '창구 이름', dmndCnterExpln: '안내글', handlerIds: '담당자', useYn: '사용 여부' };
const HANDLER_LIMIT = 20;

export const deskFormSchema = RequestDeskRequestSchema.omit({ version: true }).extend({
  dmndCnterNm: RequestDeskRequestSchema.shape.dmndCnterNm.trim().min(1, '창구 이름을 입력하세요.').max(100, '창구 이름은 100자까지 입력할 수 있습니다.'),
  dmndCnterExpln: z.string().trim().max(4000, '안내글은 4,000자까지 입력할 수 있습니다.'),
  handlerIds: z.array(RequestDeskRequestSchema.shape.handlerIds.element).min(1, '담당자를 한 명 이상 정하세요.').max(HANDLER_LIMIT, `담당자는 ${HANDLER_LIMIT}명까지 정할 수 있습니다.`),
  useYn: z.enum(['Y', 'N']),
});
type DeskFormValues = z.infer<typeof deskFormSchema>;

function DeskChanges({ desk }: { desk?: RequestDeskDetail }) {
  if (!desk?.changes?.length) return null;
  return (
    <details className="rounded-md border border-border px-4 py-2 text-sm">
      <summary className="cursor-pointer font-medium">담당자 변경 기록</summary>
      <ul aria-label="담당자 변경 기록" className="mt-2 space-y-1">
        {desk.changes.map((change, index) => (
          <li key={`${change.crtDt}-${index}`} className="flex flex-wrap gap-x-2">
            <span className="tabular-nums text-muted-foreground">{toSeoulDisplayDateTime(change.crtDt).slice(0, 16)}</span>
            <span>{`${personName(change.changedByNm)}님이 ${personName(change.picNm)}님을 ${change.chgTypeCd === 'ADD' ? '넣었습니다.' : '뺐습니다.'}`}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 수정 권한이 없는 사람이 읽기만 하는 창구 정보. */
function DeskInfo({ desk, onClose }: { desk: RequestDeskDetail; onClose: () => void }) {
  return (
    <StandardModal isOpen onClose={onClose} title="요청 창구 정보" maxWidth="lg" footer={<Button type="button" variant="ghost" onClick={onClose}>닫기</Button>}>
      <div className="space-y-4 text-left text-sm">
        <dl className="space-y-3">
          <div><dt className="text-muted-foreground">{LABELS.dmndCnterNm}</dt><dd className="font-medium wrap-anywhere">{desk.dmndCnterNm}</dd></div>
          <div><dt className="text-muted-foreground">{LABELS.dmndCnterExpln}</dt><dd className="whitespace-pre-wrap wrap-anywhere">{desk.dmndCnterExpln || '없음'}</dd></div>
          <div>
            <dt className="text-muted-foreground">{`${LABELS.handlerIds} (${desk.handlers?.length ?? 0}명)`}</dt>
            <dd>
              <ul aria-label="담당자 목록" className="mt-1 flex flex-wrap gap-2">
                {desk.handlers?.map((handler) => (
                  <li key={handler.picId} className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1">
                    {personName(handler.picNm)}
                    {!handler.ready && <Badge variant="warning-soft" size="sm">처리할 수 없음</Badge>}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
          <div><dt className="text-muted-foreground">{LABELS.useYn}</dt><dd>{desk.useYn === 'Y' ? '사용' : '사용 안 함'}</dd></div>
        </dl>
        <DeskChanges desk={desk} />
      </div>
    </StandardModal>
  );
}

function DeskForm({ desk, onClose }: { desk?: RequestDeskDetail; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canSave = canPermission(user, desk ? 'DMND_CNTER_UPDATE' : 'DMND_CNTER_CREATE');
  const defaultValues = useMemo<DeskFormValues>(() => ({
    dmndCnterNm: desk?.dmndCnterNm ?? '',
    dmndCnterExpln: desk?.dmndCnterExpln ?? '',
    handlerIds: (desk?.handlers ?? []).flatMap((handler) => handler.picId ?? []),
    useYn: desk?.useYn === 'N' ? 'N' : 'Y',
  }), [desk]);
  const form = useAppForm(deskFormSchema, { defaultValues }, { labels: LABELS });
  const [picking, setPicking] = useState(false);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map((desk?.handlers ?? []).flatMap((handler) => (handler.picId ? [[handler.picId, personName(handler.picNm)] as const] : []))));
  const waiting = new Set((desk?.handlers ?? []).filter((handler) => !handler.ready).map((handler) => handler.picId));
  const handlerIds = form.watch('handlerIds');
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty, onClose);

  const addHandler = ({ esntlId, userNm }: UserSearchResult) => {
    if (!esntlId || handlerIds.includes(esntlId)) return;
    // 담당자가 되면 그 창구의 지난 요청까지 보므로 서버가 본인을 받지 않는다. 고르자마자 알려 준다.
    if (esntlId === user?.esntlId) {
      toast('자기 자신은 담당자로 넣을 수 없습니다. 창구를 관리하는 다른 사람에게 부탁하세요.', 'info');
      return;
    }
    setNames((current) => new Map(current).set(esntlId, personName(userNm)));
    form.setValue('handlerIds', [...handlerIds, esntlId], { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
  };

  const handleSubmit = async (values: DeskFormValues) => {
    try {
      if (desk) await workRequestService.updateDesk(desk.dmndCnterSn, { ...values, version: desk.version });
      else await workRequestService.createDesk(values);
      toast(desk ? '요청 창구를 수정했습니다.' : '요청 창구를 등록했습니다.', 'success');
      onClose();
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      void queryClient.invalidateQueries({ queryKey: workRequestKeys.root });
    }
  };

  return (
    <StandardModal
      isOpen
      onClose={requestClose}
      closeDisabled={pending}
      title={desk ? '요청 창구 수정' : '요청 창구 등록'}
      maxWidth="lg"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
          <Button type="submit" form="request-desk-form" disabled={pending || !canSave} aria-busy={pending || undefined}>{pending ? '저장 중…' : desk ? '수정 저장' : '등록'}</Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="request-desk-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            <FormField control={form.control} name="dmndCnterNm" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.dmndCnterNm}</FormLabel>
                <FormControl><Input {...field} maxLength={100} /></FormControl>
                <FormDescription>
                  {desk ? '같은 창구의 표기를 고칠 때만 바꾸세요. 다른 일을 받을 창구는 새로 등록하세요. 있던 창구를 돌려쓰면 지난 요청이 새 담당자에게 보입니다.'
                    : '전산 지원, 시설 관리처럼 받는 일을 알 수 있게 적으세요.'}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="dmndCnterExpln" render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.dmndCnterExpln}</FormLabel>
                <FormControl><Textarea {...field} maxLength={4000} /></FormControl>
                <FormDescription>요청하는 사람이 창구를 고르면 보입니다. 받는 일과 적을 내용(자산 번호, 위치 등)을 알려 주세요.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="handlerIds" required render={() => (
              <FormItem>
                <fieldset className="space-y-2 rounded-md border border-border px-4 pb-4 pt-2">
                  <legend className="px-1 text-sm font-medium">
                    {`담당자 (${handlerIds.length}명)`}
                    <span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span>
                    <span className="sr-only">필수</span>
                  </legend>
                  {handlerIds.length > 0 && (
                    <ul aria-label="담당자 목록" className="flex flex-wrap gap-2">
                      {handlerIds.map((id) => {
                        const name = names.get(id) ?? '이름 없는 사용자';
                        return (
                          <li key={id} className="flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-1 text-sm">
                            {name}
                            {waiting.has(id) && <Badge variant="warning-soft" size="sm">처리할 수 없음</Badge>}
                            <Button type="button" variant="ghost" size="icon" className="size-6" aria-label={`${name} 빼기`} disabled={pending}
                              onClick={() => form.setValue('handlerIds', handlerIds.filter((other) => other !== id), { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}>
                              <X size={14} aria-hidden="true" />
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <FormControl>
                    <Button type="button" variant="outline" size="sm" disabled={pending || handlerIds.length >= HANDLER_LIMIT} onClick={() => setPicking(true)}>
                      <UserPlus size={14} aria-hidden="true" /> 담당자 추가
                    </Button>
                  </FormControl>
                  <FormDescription>담당자는 이 창구의 지난 요청까지 모두 봅니다. 자기 자신은 넣을 수 없고, 진행 중인 요청을 맡은 담당자는 뺄 수 없습니다.</FormDescription>
                  <FormMessage />
                </fieldset>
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
                <FormDescription>사용 안 함이면 새 요청과 넘기기를 막습니다. 이미 받은 요청은 끝까지 처리할 수 있습니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <DeskChanges desk={desk} />
          </fieldset>
        </form>
      </Form>
      <UserPicker isOpen={picking} onClose={() => setPicking(false)} onSelect={addHandler} title="담당자 검색" />
    </StandardModal>
  );
}

/**
 * 고른 창구를 지금 상태로 읽어, 수정 권한이 있으면 고치는 창으로 없으면 읽는 창으로 연다. 연 뒤에는 다시 읽혀도 폼을 바꾸지 않는다 — 거절된 저장이 목록을 다시 읽을 때 고치던 내용이
 * 사라지지 않고, 그 사이 바뀐 명단은 처음 읽은 버전이 409 로 막는다.
 */
function DeskOpening({ dmndCnterSn, editable, onClose }: { dmndCnterSn: number; editable: boolean; onClose: () => void }) {
  const detail = useQuery({
    queryKey: workRequestKeys.managedDetail(dmndCnterSn),
    queryFn: () => workRequestService.getManagedDesk(dmndCnterSn),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    throwOnError: false,
  });
  const [opened, setOpened] = useState<RequestDeskDetail | null>(null);
  if (!opened && detail.data && !detail.isFetching) setOpened(detail.data);
  if (opened) return editable ? <DeskForm desk={opened} onClose={onClose} /> : <DeskInfo desk={opened} onClose={onClose} />;
  return (
    <StandardModal isOpen onClose={onClose} title={editable ? '요청 창구 수정' : '요청 창구 정보'} maxWidth="lg">
      {detail.isError ? <ErrorStateDisplay error={detail.error} onRetry={() => { void detail.refetch(); }} />
        : <p role="status" className="py-8 text-center text-sm text-muted-foreground">창구를 불러오는 중입니다…</p>}
    </StandardModal>
  );
}

/** 업무 요청을 받는 창구의 목록. 지난 요청이 가리키므로 지우는 기능은 없다. */
export default function RequestDesksClient() {
  const { user } = useAuth();
  const canCreate = canPermission(user, 'DMND_CNTER_CREATE');
  const canUpdate = canPermission(user, 'DMND_CNTER_UPDATE');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [opening, setOpening] = useState<number | 'new' | null>(null);
  const desks = useQuery({
    queryKey: [...workRequestKeys.managed, page, pageSize],
    queryFn: () => workRequestService.getManagedDesks({ page, size: pageSize }),
    throwOnError: false,
  });
  const recovering = useQueryPageClamp({
    query: desks, page, size: pageSize, keyForPage: (next) => [...workRequestKeys.managed, next, pageSize] as const, onPageChange: setPage,
  });
  const total = desks.data?.total ?? 0;

  const columns: Column<RequestDesk>[] = [
    { header: '창구 이름', className: 'min-w-[10rem]', accessor: (item) => <span className="font-medium text-foreground wrap-anywhere">{item.dmndCnterNm}</span> },
    { header: '담당자', className: 'lg:w-56', accessor: (item) => (
      <span className="flex flex-wrap items-center gap-2">
        {`${item.handlerCount ?? 0}명`}
        {(item.readyCount ?? 0) === 0 && <Badge variant="warning-soft">처리할 담당자 없음</Badge>}
      </span>
    ) },
    { header: '끝나지 않은 요청', className: 'w-36', accessor: (item) => `${item.openCount ?? 0}건` },
    { header: '사용 여부', className: 'w-28', accessor: (item) => (item.useYn === 'Y' ? '사용' : <Badge variant="outline">사용 안 함</Badge>) },
    { header: canUpdate ? '관리' : '상세', className: 'w-24 text-right', accessor: (item) => (
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpening(item.dmndCnterSn)}><span className="sr-only">{item.dmndCnterNm}</span> {canUpdate ? '수정' : '보기'}</Button>
    ) },
  ];

  return (
    <WorkListPage
      title="요청 창구 관리"
      description="업무 요청을 받는 창구와 담당자를 정합니다. 요청의 내용은 보이지 않습니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '업무 지원' }, { label: '요청 창구 관리' }]}
      totalCount={desks.data === undefined ? undefined : total}
      actions={canCreate && <Button type="button" size="sm" onClick={() => setOpening('new')}><Plus size={16} aria-hidden="true" /> 요청 창구 등록</Button>}
    >
      <StandardDataTable
        accessibleLabel="요청 창구 목록"
        columns={columns}
        data={desks.data?.list ?? []}
        keyField="dmndCnterSn"
        loading={desks.isPending || recovering}
        error={desks.isError ? desks.error : null}
        onRetry={() => { void desks.refetch(); }}
        emptyMessage="등록된 요청 창구가 없습니다."
        pagination={{
          currentPage: page,
          totalPages: Math.ceil(total / pageSize),
          onPageChange: setPage,
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
        }}
      />
      {opening === 'new' && <DeskForm onClose={() => setOpening(null)} />}
      {typeof opening === 'number' && <DeskOpening key={opening} dmndCnterSn={opening} editable={canUpdate} onClose={() => setOpening(null)} />}
    </WorkListPage>
  );
}
