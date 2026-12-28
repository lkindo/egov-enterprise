'use client';

import { useMemo, useState } from 'react';
import { useFieldArray, useWatch } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { z } from 'zod';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { useToast } from '@/app/components/ui/toast';
import { UserPicker } from '@/app/components/ui/user-picker';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useAttachmentSelection } from '@/lib/attachments/use-attachment-selection';
import { canPermission } from '@/lib/auth/permissions';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { fromDateInputValue, toDateInputValue } from '@/lib/format-date';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import { meetingService, refreshMeetings, type Meeting } from '@/services/business/meeting/meetingService';
import { fileService } from '@/services/foundation/file/FileService';
import { MeetingAgendaInputSchema, MeetingAttendeeDtoSchema, MeetingSaveRequestSchema, MeetingTodoInputSchema } from '@/types/generated-zod';
import { BASIC_LABELS, basicShape, END_PROBLEM, endsAfterStart, MeetingBasicsFields } from './MeetingBasicsFields';
import { personName, todoProgress } from './meeting-text';

const LIMITS = { attendees: 50, agendas: 20, todos: 30 };
export const meetingEditorSchema = MeetingSaveRequestSchema.pick({ mtgNm: true, mtgYmd: true, mtgBgngHm: true, mtgEndHm: true }).extend({
  ...basicShape,
  mtgPlcNm: z.string().max(100),
  attendees: z.array(MeetingAttendeeDtoSchema.pick({ esntlId: true, userNm: true, ognzNm: true }).required()).max(LIMITS.attendees),
  agendas: z.array(MeetingAgendaInputSchema.extend({
    agndNm: MeetingAgendaInputSchema.shape.agndNm.trim().min(1, '안건 제목을 입력하세요.').max(200, '안건 제목은 200자까지 입력할 수 있습니다.'),
    agndCn: z.string().max(4000, '안건 내용은 4,000자까지 입력할 수 있습니다.'),
  })).max(LIMITS.agendas),
  todos: z.array(MeetingTodoInputSchema.extend({
    mtgTodoSn: z.number().nullable(),
    todoNm: MeetingTodoInputSchema.shape.todoNm.trim().min(1, '할 일을 입력하세요.').max(100, '할 일은 100자까지 입력할 수 있습니다.'),
    picId: z.string(),
    ddlnYmd: z.string(),
    /** 업무로 만들어 고칠 수 없는 할 일. */
    fixed: z.boolean(),
  })).max(LIMITS.todos),
}).refine(endsAfterStart, END_PROBLEM).superRefine(({ todos }, context) => {
  todos.forEach((todo, index) => {
    if (!todo.picId && !todo.fixed) context.addIssue({ code: 'custom', path: ['todos', index, 'picId'], message: '할 일의 담당자를 고르세요.' });
  });
});
type EditorValues = z.infer<typeof meetingEditorSchema>;

const valuesOf = (meeting: Meeting): EditorValues => ({
  mtgNm: meeting.mtgNm, mtgYmd: meeting.mtgYmd, mtgBgngHm: meeting.mtgBgngHm, mtgEndHm: meeting.mtgEndHm, mtgPlcNm: meeting.mtgPlcNm ?? '',
  attendees: meeting.attendees.map((attendee) => ({ esntlId: attendee.esntlId, userNm: attendee.userNm ?? '', ognzNm: attendee.ognzNm ?? '' })),
  agendas: meeting.agendas.map((agenda) => ({ agndNm: agenda.agndNm, agndCn: agenda.agndCn ?? '' })),
  todos: meeting.todos.map((todo) => ({
    mtgTodoSn: todo.mtgTodoSn, todoNm: todo.todoNm, picId: todo.picId ?? '', ddlnYmd: todo.ddlnYmd ?? '', fixed: todo.job?.present === true,
  })),
});

/** 이름이 같은 사람을 가르도록 부서를 붙인다. */
const whoIs = ({ userNm, ognzNm }: { userNm: string; ognzNm: string }) => (ognzNm ? `${personName(userNm)}(${ognzNm})` : personName(userNm));

/** 서버는 `todos[0].picId` 로, 폼은 `todos.0.picId` 로 칸을 가리킨다. */
const withFormPaths = (error: unknown): unknown => {
  const errors = (error as { response?: { data?: { errors?: { field?: string; message?: string }[] } } } | null)?.response?.data?.errors;
  if (!Array.isArray(errors)) return error;
  return { response: { data: { errors: errors.map((item) => ({ ...item, field: item.field?.replace(/\[(\d+)\]/g, '.$1') })) } } };
};

/**
 * 작성 중인 회의록의 편집기. 참석자·안건·할 일을 통째로 저장한다.
 *
 * @param meeting 편집을 연 때의 회의록. 이 버전으로 저장한다 — 그사이 다시 읽은 버전으로 저장하면 다른 화면에서 한 저장을 말없이 덮는다.
 * @param latest 지금 읽은 회의록. 버전이 다르면 저장을 막고 알린다.
 */
export function MeetingEditor({ meeting: opened, latest, onDone }: { meeting: Meeting; latest: Meeting; onDone: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canUpload = canPermission(user, 'FILE_UPLOAD');
  const [picking, setPicking] = useState(false);
  const defaultValues = useMemo(() => valuesOf(opened), [opened]);
  const labels = useMemo(() => {
    const names: Record<string, string> = { ...BASIC_LABELS, attendees: '참석자', agendas: '안건', todos: '할 일' };
    for (let index = 0; index < LIMITS.todos; index += 1) {
      names[`agendas.${index}.agndNm`] = `안건 ${index + 1} 제목`;
      names[`agendas.${index}.agndCn`] = `안건 ${index + 1} 내용`;
      names[`todos.${index}.todoNm`] = `할 일 ${index + 1}`;
      names[`todos.${index}.picId`] = `할 일 ${index + 1} 담당자`;
      names[`todos.${index}.ddlnYmd`] = `할 일 ${index + 1} 기한`;
    }
    return names;
  }, []);
  const form = useAppForm(meetingEditorSchema, { defaultValues }, { labels });
  const { control } = form;
  const attendees = useWatch({ control, name: 'attendees' });
  const agendas = useFieldArray({ control, name: 'agendas' });
  const todos = useFieldArray({ control, name: 'todos', keyName: 'rowKey' });
  const todoValues = useWatch({ control, name: 'todos' });
  const existingFile = opened.atchFileSn ?? undefined;
  const files = useAttachmentSelection(existingFile, true);
  const pending = form.formState.isSubmitting;
  const dirty = form.formState.isDirty || files.hasAttachmentChanges;
  const [saved, setSaved] = useState(false);
  const overtaken = latest.version !== opened.version && !saved && !pending;
  const navigate = useUnsavedChanges(() => ({ dirty: dirty && !saved, pending }));
  const assignees = [...(user?.esntlId ? [{ esntlId: user.esntlId, label: `${user.name}(나)` }] : []), ...attendees.map((attendee) => ({ esntlId: attendee.esntlId, label: whoIs(attendee) }))];

  const setAttendees = (next: EditorValues['attendees']) => form.setValue('attendees', next, { shouldDirty: true });
  const addAttendee = ({ esntlId, userNm, deptNm }: UserSearchResult) => {
    if (!esntlId || attendees.some((attendee) => attendee.esntlId === esntlId)) return;
    if (esntlId === user?.esntlId) {
      toast('회의록을 쓰는 사람은 참석자에 넣지 않아도 회의록을 봅니다.', 'info');
      return;
    }
    setAttendees([...attendees, { esntlId, userNm: userNm ?? '', ognzNm: deptNm ?? '' }]);
  };
  const removeAttendee = (esntlId: string) => {
    if (todoValues.some((todo) => todo.picId === esntlId)) {
      toast('할 일을 맡은 참석자입니다. 할 일의 담당자를 먼저 바꿔 주세요.', 'info');
      return;
    }
    setAttendees(attendees.filter((attendee) => attendee.esntlId !== esntlId));
  };

  const handleSubmit = async (values: EditorValues) => {
    let atchFileSn: number | undefined;
    try {
      atchFileSn = await files.resolveAtchFileSn(existingFile, canUpload, () => fileService.uploadFiles(files.pendingFiles));
    } catch (error) {
      toast(extractErrorMessage(error, '첨부파일을 올리지 못했습니다.'), 'error');
      return;
    }
    try {
      await meetingService.update(opened.mtgSn, {
        version: opened.version, mtgNm: values.mtgNm, mtgYmd: values.mtgYmd, mtgBgngHm: values.mtgBgngHm, mtgEndHm: values.mtgEndHm,
        mtgPlcNm: values.mtgPlcNm || null, atchFileSn: atchFileSn ?? null, attendeeIds: values.attendees.map((attendee) => attendee.esntlId),
        agendas: values.agendas.map(({ agndNm, agndCn }) => ({ agndNm, agndCn: agndCn || null })),
        todos: values.todos.map(({ mtgTodoSn, todoNm, picId, ddlnYmd }) => ({ mtgTodoSn, todoNm, picId: picId || null, ddlnYmd: ddlnYmd || null })),
      });
      setSaved(true);
      await refreshMeetings(queryClient);
      toast('회의록을 저장했습니다.', 'success');
      onDone();
    } catch (error) {
      if (form.applyServerErrors(withFormPaths(error))) return;
      toast(getHttpStatus(error) === 409
        ? '다른 화면에서 먼저 저장했거나 확정한 회의록입니다. 쓴 내용을 복사해 두고 회의록을 다시 열어 주세요.'
        : failureMessage(error, '회의록을 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
    }
  };

  return (
    <Form {...form}>
      <form noValidate aria-label="회의록 편집" className="space-y-8" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}>
        <FormErrorSummary labels={labels} onNavigate={form.focusError} />
        <fieldset disabled={pending} className="min-w-0 space-y-[var(--form-gap)]">
          <legend className="sr-only">회의 정보</legend>
          <MeetingBasicsFields />
        </fieldset>

        <fieldset disabled={pending} className="min-w-0 space-y-3 rounded-md border border-border px-4 pb-4 pt-2">
          <legend className="px-1 text-sm font-semibold">{`참석자 (${attendees.length}명)`}</legend>
          <p className="text-sm text-muted-foreground">참석자는 저장하면 바로 회의록을 볼 수 있고, 빼면 볼 수 없습니다. 확정하려면 한 명 이상 있어야 합니다.</p>
          {attendees.length > 0 && (
            <ul aria-label="참석자 목록" className="flex flex-wrap gap-2">
              {attendees.map((attendee) => (
                <li key={attendee.esntlId} className="flex items-center gap-1 rounded-md border border-border bg-muted/40 py-0.5 pl-2.5 pr-0.5 text-sm">
                  <span>{personName(attendee.userNm)}</span>
                  {attendee.ognzNm && <span className="text-muted-foreground">{attendee.ognzNm}</span>}
                  <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`${whoIs(attendee)} 참석자에서 빼기`} onClick={() => removeAttendee(attendee.esntlId)}><X size={14} aria-hidden="true" /></Button>
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="outline" size="sm" disabled={attendees.length >= LIMITS.attendees} onClick={() => setPicking(true)}><UserPlus size={14} aria-hidden="true" /> 참석자 추가</Button>
        </fieldset>

        <fieldset disabled={pending} className="min-w-0 space-y-4 rounded-md border border-border px-4 pb-4 pt-2">
          <legend className="px-1 text-sm font-semibold">{`안건 (${agendas.fields.length}개)`}</legend>
          <ol className="space-y-6">
            {agendas.fields.map((row, index) => (
              <li key={row.id} className="space-y-3 border-b border-border pb-4 last:border-b-0 last:pb-0">
                <FormField control={control} name={`agendas.${index}.agndNm`} required render={({ field }) => (
                  <FormItem>
                    <div className="flex items-end justify-between gap-2">
                      <FormLabel>{`안건 ${index + 1} 제목`}</FormLabel>
                      <span className="flex gap-1">
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`안건 ${index + 1} 위로`} disabled={index === 0} onClick={() => agendas.move(index, index - 1)}><ArrowUp size={14} aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`안건 ${index + 1} 아래로`} disabled={index === agendas.fields.length - 1} onClick={() => agendas.move(index, index + 1)}><ArrowDown size={14} aria-hidden="true" /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`안건 ${index + 1} 빼기`} onClick={() => agendas.remove(index)}><Trash2 size={14} aria-hidden="true" /></Button>
                      </span>
                    </div>
                    <FormControl><Input {...field} maxLength={200} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={control} name={`agendas.${index}.agndCn`} render={({ field }) => (
                  <FormItem>
                    <FormLabel>논의와 결정</FormLabel>
                    <FormControl><Textarea {...field} aria-label={`안건 ${index + 1} 논의와 결정`} maxLength={4000} className="min-h-28" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              </li>
            ))}
          </ol>
          <Button type="button" variant="outline" size="sm" disabled={agendas.fields.length >= LIMITS.agendas} onClick={() => agendas.append({ agndNm: '', agndCn: '' })}><Plus size={14} aria-hidden="true" /> 안건 추가</Button>
        </fieldset>

        <fieldset disabled={pending} className="min-w-0 space-y-4 rounded-md border border-border px-4 pb-4 pt-2">
          <legend className="px-1 text-sm font-semibold">{`할 일 (${todos.fields.length}개)`}</legend>
          <p className="text-sm text-muted-foreground">회의에서 누가 무엇을 하기로 했는지 적습니다. {hasDeliveryChannel('notification') && '확정하면 맡은 사람에게 알립니다. '}확정한 뒤 고른 할 일만 부서 업무로 만들 수 있습니다.</p>
          <ol className="space-y-4">
            {todos.fields.map((row, index) => {
              const current = opened.todos.find((todo) => todo.mtgTodoSn === row.mtgTodoSn);
              return (
                <li key={row.rowKey} className="grid gap-3 border-b border-border pb-4 last:border-b-0 last:pb-0 lg:grid-cols-[minmax(0,1fr)_14rem_11rem_auto] lg:items-start">
                  <FormField control={control} name={`todos.${index}.todoNm`} required render={({ field }) => (
                    <FormItem>
                      <FormLabel>{`할 일 ${index + 1}`}</FormLabel>
                      <FormControl><Input {...field} maxLength={100} readOnly={row.fixed} /></FormControl>
                      {row.fixed && current && <FormDescription>{`업무로 만들어 고칠 수 없습니다. ${todoProgress(current)}`}</FormDescription>}
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={control} name={`todos.${index}.picId`} required render={({ field }) => (
                    <FormItem>
                      <FormLabel>담당자</FormLabel>
                      <FormControl>
                        <NativeSelect {...field} aria-label={`할 일 ${index + 1} 담당자`} disabled={pending || row.fixed}>
                          <option value="">{row.fixed ? personName(null) : '선택하세요'}</option>
                          {field.value && !assignees.some((candidate) => candidate.esntlId === field.value) && <option value={field.value}>{personName(current?.picNm)}</option>}
                          {assignees.map((candidate) => <option key={candidate.esntlId} value={candidate.esntlId}>{candidate.label}</option>)}
                        </NativeSelect>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={control} name={`todos.${index}.ddlnYmd`} render={({ field }) => (
                    <FormItem>
                      <FormLabel>기한</FormLabel>
                      <FormControl><Input ref={field.ref} name={field.name} onBlur={field.onBlur} type="date" max="9999-12-31" aria-label={`할 일 ${index + 1} 기한`} readOnly={row.fixed} value={toDateInputValue(field.value)} onChange={(event) => field.onChange(fromDateInputValue(event.target.value))} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  {!row.fixed && <Button type="button" variant="ghost" size="icon-sm" className="lg:mt-6" aria-label={`할 일 ${index + 1} 빼기`} onClick={() => todos.remove(index)}><Trash2 size={14} aria-hidden="true" /></Button>}
                </li>
              );
            })}
          </ol>
          <Button type="button" variant="outline" size="sm" disabled={todos.fields.length >= LIMITS.todos} onClick={() => todos.append({ mtgTodoSn: null, todoNm: '', picId: '', ddlnYmd: '', fixed: false })}><Plus size={14} aria-hidden="true" /> 할 일 추가</Button>
        </fieldset>

        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <legend className="text-sm font-semibold">첨부파일</legend>
          {existingFile !== undefined && (
            <AttachmentFileList atchFileSn={existingFile} clearable cleared={files.clearedExisting} onToggleClear={files.toggleClearExisting} replacing={files.pendingFiles.length > 0} title="현재 첨부파일" />
          )}
          {canUpload && <StandardFileUploader key={existingFile ?? 'none'} onFilesChange={files.handleFilesChange} disabled={pending} />}
        </fieldset>

        {overtaken && (
          <p role="alert" className="rounded-md border border-border bg-muted px-4 py-3 text-sm">
            다른 화면에서 이 회의록을 저장했거나 확정했습니다. 여기서는 저장할 수 없습니다. 쓴 내용을 복사해 둔 뒤 편집을 끝내고 바뀐 회의록을 확인해 주세요.
          </p>
        )}
        <div className="flex flex-wrap gap-2 border-t border-border pt-4">
          <Button type="submit" disabled={pending || overtaken || !canPermission(user, 'MTG_UPDATE')} aria-busy={pending || undefined}>{pending ? '저장 중…' : '저장'}</Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => { void navigate(onDone); }}>편집 끝내기</Button>
        </div>
      </form>
      <UserPicker isOpen={picking} onClose={() => setPicking(false)} onSelect={addAttendee} title="참석자 검색" />
    </Form>
  );
}
