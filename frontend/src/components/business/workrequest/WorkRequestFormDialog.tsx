'use client';

import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useAttachmentSelection } from '@/lib/attachments/use-attachment-selection';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { failureMessage } from '@/lib/safe-error-log';
import { refreshWorkRequest, workRequestKeys, workRequestService, type WorkRequest } from '@/services/business/workrequest/workRequestService';
import { fileService } from '@/services/foundation/file/FileService';
import { WorkRequestCreateRequestSchema } from '@/types/generated-zod';
import { inputToYmd, ymdToInput } from './work-request-status';

const LABELS = { dmndCnterSn: '창구', dmndTtl: '제목', dmndCn: '내용', hopeYmd: '희망일' };

export const workRequestFormSchema = WorkRequestCreateRequestSchema.omit({ atchFileSn: true }).extend({
  dmndCnterSn: WorkRequestCreateRequestSchema.shape.dmndCnterSn.positive('요청할 창구를 선택하세요.'),
  dmndTtl: WorkRequestCreateRequestSchema.shape.dmndTtl.trim().min(1, '제목을 입력하세요.').max(256, '제목은 256자까지 입력할 수 있습니다.'),
  dmndCn: WorkRequestCreateRequestSchema.shape.dmndCn.trim().min(1, '내용을 입력하세요.').max(4000, '내용은 4,000자까지 입력할 수 있습니다.'),
});
type WorkRequestFormValues = z.infer<typeof workRequestFormSchema>;

interface WorkRequestFormDialogProps {
  /** 고칠 요청. 없으면 새 요청이다. */
  request?: WorkRequest;
  onClose: () => void;
  /** 새로 만든 요청의 번호. */
  onCreated?: (taskDmndSn: number) => void;
}

/** 요청과 요청 수정. 창구는 요청할 때만 고른다 — 잘못 고른 창구는 담당자가 넘기거나 취소하고 다시 요청한다. */
export function WorkRequestFormDialog({ request, onClose, onCreated }: WorkRequestFormDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canSave = canPermission(user, request ? 'TASK_DMND_UPDATE' : 'TASK_DMND_CREATE');
  const canUpload = canPermission(user, 'FILE_UPLOAD');
  const desks = useQuery({ queryKey: workRequestKeys.desks, queryFn: () => workRequestService.getDesks(), enabled: !request, throwOnError: false });
  const accepting = (desks.data ?? []).filter((desk) => desk.accepting);
  const defaultValues = useMemo<WorkRequestFormValues>(() => ({
    dmndCnterSn: request?.dmndCnterSn ?? 0,
    dmndTtl: request?.dmndTtl ?? '',
    dmndCn: request?.dmndCn ?? '',
    hopeYmd: request?.hopeYmd ?? '',
  }), [request]);
  const form = useAppForm(workRequestFormSchema, { defaultValues }, { labels: LABELS });
  const chosen = accepting.find((desk) => desk.dmndCnterSn === form.watch('dmndCnterSn'));
  const existingFile = request?.atchFileSn ?? undefined;
  const attachments = useAttachmentSelection(existingFile, request !== undefined);
  const pending = form.formState.isSubmitting;
  const requestClose = useDirtyCloseGuard(form.formState.isDirty || attachments.hasAttachmentChanges, onClose);

  const handleSubmit = async (values: WorkRequestFormValues) => {
    let atchFileSn: number | undefined;
    try {
      atchFileSn = await attachments.resolveAtchFileSn(existingFile, canUpload, () => fileService.uploadFiles(attachments.pendingFiles));
    } catch (error) {
      toast(extractErrorMessage(error, '첨부파일을 올리지 못했습니다.'), 'error');
      return;
    }
    const { dmndCnterSn, dmndTtl, dmndCn } = values;
    const body = { dmndTtl, dmndCn, hopeYmd: values.hopeYmd || undefined, atchFileSn };
    try {
      if (request) {
        await workRequestService.update(request.taskDmndSn, { ...body, version: request.version });
        toast('요청을 수정했습니다.', 'success');
        onClose();
      } else {
        const created = await workRequestService.create({ ...body, dmndCnterSn });
        toast(hasDeliveryChannel('notification') ? '요청했습니다. 담당자가 정해지면 알림으로 알려 드립니다.' : '요청했습니다. 처리 상태는 내 요청에서 확인하세요.', 'success');
        onClose();
        onCreated?.(created);
      }
    } catch (error) {
      if (!form.applyServerErrors(error)) toast(failureMessage(error, '요청을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    } finally {
      // 거절됐을 때도 다시 읽어, 그 사이 요청을 받지 않게 된 창구나 이미 담당자가 맡은 사실이 보이게 한다.
      if (request) void refreshWorkRequest(queryClient, request.taskDmndSn);
      else void queryClient.invalidateQueries({ queryKey: workRequestKeys.root });
    }
  };

  return (
    <StandardModal
      isOpen
      onClose={requestClose}
      closeDisabled={pending}
      title={request ? '요청 수정' : '업무 요청'}
      maxWidth="lg"
      footer={(
        <>
          <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>취소</Button>
          <Button type="submit" form="work-request-form" disabled={pending || !canSave} aria-busy={pending || undefined}>
            {pending ? '저장 중…' : request ? '수정 저장' : '요청하기'}
          </Button>
        </>
      )}
    >
      <Form {...form}>
        <form id="work-request-form" noValidate onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
          <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)] text-left">
            <FormErrorSummary labels={LABELS} onNavigate={form.focusError} />
            {request ? (
              <p className="text-sm text-muted-foreground">{`「${request.dmndCnterNm}」 창구에 보낸 요청입니다. 창구는 바꿀 수 없습니다.`}</p>
            ) : (
              <FormField control={form.control} name="dmndCnterSn" required render={({ field }) => (
                <FormItem>
                  <FormLabel>{LABELS.dmndCnterSn}</FormLabel>
                  <FormControl>
                    <NativeSelect ref={field.ref} name={field.name} onBlur={field.onBlur} value={String(field.value)} onChange={(event) => field.onChange(Number(event.target.value))}>
                      <option value="0">{desks.isPending ? '창구를 불러오는 중입니다' : '선택하세요'}</option>
                      {accepting.map((desk) => <option key={desk.dmndCnterSn} value={desk.dmndCnterSn}>{desk.dmndCnterNm}</option>)}
                    </NativeSelect>
                  </FormControl>
                  {desks.isError && (
                    <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive-emphasis">
                      창구를 불러오지 못했습니다.
                      <Button type="button" variant="outline" size="sm" onClick={() => { void desks.refetch(); }}>다시 불러오기</Button>
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )} />
            )}
            {chosen?.dmndCnterExpln && (
              <p aria-live="polite" className="whitespace-pre-wrap rounded-md border border-border bg-muted px-3 py-2 text-sm wrap-anywhere">{chosen.dmndCnterExpln}</p>
            )}
            <FormField control={form.control} name="dmndTtl" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.dmndTtl}</FormLabel>
                <FormControl><Input {...field} maxLength={256} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="dmndCn" required render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.dmndCn}</FormLabel>
                <FormControl><Textarea {...field} maxLength={4000} className="min-h-32" /></FormControl>
                <FormDescription>요청한 사람과 창구 담당자가 봅니다. 다른 창구로 넘어가면 그 창구의 담당자도 봅니다. 비밀번호나 주민등록번호는 적지 마세요.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="hopeYmd" render={({ field }) => (
              <FormItem>
                <FormLabel>{LABELS.hopeYmd}</FormLabel>
                <FormControl>
                  <Input ref={field.ref} name={field.name} onBlur={field.onBlur} type="date" value={ymdToInput(field.value)} onChange={(event) => field.onChange(inputToYmd(event.target.value))} />
                </FormControl>
                <FormDescription>언제까지 처리되면 좋은지 알립니다. 정해진 기한은 아닙니다.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            {existingFile !== undefined && (
              <AttachmentFileList
                atchFileSn={existingFile}
                clearable
                cleared={attachments.clearedExisting}
                onToggleClear={attachments.toggleClearExisting}
                replacing={attachments.pendingFiles.length > 0}
                title="현재 첨부파일"
              />
            )}
            {canUpload && (
              <div className="space-y-1.5">
                <span className="text-sm font-medium">{attachments.replacesExistingAttachment ? '새 첨부파일로 교체' : '첨부파일'}</span>
                <StandardFileUploader key={existingFile ?? 'none'} onFilesChange={attachments.handleFilesChange} disabled={pending} />
              </div>
            )}
          </fieldset>
        </form>
      </Form>
    </StandardModal>
  );
}
