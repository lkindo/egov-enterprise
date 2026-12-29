'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Form, FormControl, FormDescription, FormErrorSummary, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/AuthContext';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { toDisplayYmd, toSeoulDisplayDateTime } from '@/lib/format-date';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { reportKindLabel } from '@/services/business/report/report-reference';
import { reportBoxKeys, reportBoxService, type ReportBoxDetail, type ReportReference } from '@/services/business/report/reportBoxService';
import { ReportOpinionRequestSchema } from '@/types/generated-zod';

/** 메모 보고는 받은 사람이 남기는 것을 지시라고 부른다. */
export const opinionLabel = (kind: string) => (kind === 'MEMO' ? '지시' : '의견');

/** 받침이 있는 '의견'과 없는 '지시'의 조사를 맞춘다. */
const withObject = (kind: string) => (kind === 'MEMO' ? '지시를' : '의견을');

export const opinionFormSchema = (kind: string) => ReportOpinionRequestSchema.pick({ opinion: true }).extend({
  opinion: z.string().trim().min(1, `${withObject(kind)} 입력하세요.`).max(4000, `${withObject(kind)} 4,000자까지 입력할 수 있습니다.`),
});

function ReceiverList({ report }: { report: ReportBoxDetail }) {
  return (
    <section aria-label="받는 사람" className="space-y-2 border-t border-border pt-4">
      <h4 className="text-sm font-semibold text-foreground">{`받는 사람 (${report.receiverCount}명)`}</h4>
      <ul className="space-y-3">
        {report.receivers.map((receiver, index) => (
          <li key={index} className="space-y-1">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-foreground">{receiver.userNm || '삭제된 사용자'}</span>
              <span className="text-xs text-muted-foreground">{receiver.readAt ? `${toSeoulDisplayDateTime(receiver.readAt)} 읽음` : '아직 읽지 않음'}</span>
            </p>
            {receiver.opinion && <p className="wrap-anywhere whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-foreground">{receiver.opinion}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 창이 들고 있는 쓰던 글. 다시 읽기가 실패해 입력란이 사라져도 남는다. */
interface OpinionDraft {
  text?: string;
  /** 쓰는 사이 보고가 바뀌어 저장이 거절됐다. */
  outdated: boolean;
}

interface OpinionFormProps {
  report: ReportBoxDetail;
  draft: OpinionDraft;
  /** 저장이 거절된 뒤 보고를 다시 읽는 중이다. 연결이 끊겨 멈춰 있는 동안도 여기에 든다. */
  reloading: boolean;
  onDraft: (change: Partial<OpinionDraft>) => void;
  onSaving: (saving: boolean) => void;
  onSaved: () => void;
}

function OpinionForm({ report, draft, reloading, onDraft, onSaving, onSaved }: OpinionFormProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const label = opinionLabel(report.kind);
  const mine = report.receivers.find((receiver) => receiver.me);
  const schema = useMemo(() => opinionFormSchema(report.kind), [report.kind]);
  const written = mine?.opinion ?? '';
  const form = useAppForm(schema, { defaultValues: { opinion: draft.text ?? written } }, { labels: { opinion: label } });
  const pending = form.formState.isSubmitting;
  const unchanged = form.watch('opinion').trim() === written.trim();

  const handleSubmit = async ({ opinion }: z.infer<typeof schema>) => {
    onSaving(true);
    try {
      await reportBoxService.saveOpinion(report, opinion, report.readToken ?? '');
      toast(`${withObject(report.kind)} 저장했습니다.`, 'success');
      onSaved();
    } catch (error) {
      if (form.applyServerErrors(error)) return;
      toast(failureMessage(error, '저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'), 'error');
      if (isConflictError(error)) {
        // 바뀐 내용을 위에 다시 그린다. 쓰던 글은 남기고, 새로 읽은 내용을 본 다음에 저장하게 한다. 저장은 이미 끝났으므로 다시 읽기를
        // 기다리지 않는다 — 연결이 끊겨 읽기가 멈추면 창을 닫지도 못한다.
        onDraft({ text: opinion, outdated: true });
        void queryClient.invalidateQueries({ queryKey: reportBoxKeys.detail(report) });
      }
    } finally {
      onSaving(false);
    }
  };

  return (
    <Form {...form}>
      <form noValidate className="space-y-3 border-t border-border pt-4" onSubmit={(event) => { void form.handleSubmit(handleSubmit)(event); }}
        onChange={() => {
          const next = form.getValues('opinion');
          onDraft({ text: !draft.outdated && next.trim() === written.trim() ? undefined : next });
        }}>
        <FormErrorSummary labels={{ opinion: label }} onNavigate={form.focusError} />
        {draft.outdated && (
          <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
            {reloading ? '보고의 내용이나 첨부가 바뀌었습니다. 다시 불러오는 중입니다.'
              : '보고의 내용이나 첨부가 바뀌어 다시 불러왔습니다. 위의 내용을 확인한 뒤 저장해 주세요.'}
          </p>
        )}
        <FormField control={form.control} name="opinion" required render={({ field }) => (
          <FormItem>
            <FormLabel>{label}</FormLabel>
            <FormControl><Textarea {...field} maxLength={4000} rows={4} readOnly={pending} /></FormControl>
            <FormDescription>
              {`작성자가 봅니다. ${withObject(report.kind)} 남기면 작성자가 이 보고를 고치거나 지울 수 없습니다.`}
            </FormDescription>
            <FormMessage />
          </FormItem>
        )} />
        <div className="flex justify-end">
          <Button type="submit" disabled={pending || reloading || unchanged || !report.readToken} aria-busy={pending || undefined}>
            {pending ? '저장 중…' : mine?.opinion ? `${label} 고치기` : `${label} 남기기`}
          </Button>
        </div>
      </form>
    </Form>
  );
}

/** 보고 하나를 읽는다. 받은 사람이면 의견을 남기고, 작성자면 누가 읽고 무엇을 남겼는지 본다. */
export function ReportBoxDetailDialog({ reference, onClose }: { reference: ReportReference; onClose: () => void }) {
  const { user } = useAuth();
  const [draft, setDraft] = useState<OpinionDraft>({ outdated: false });
  const [saving, setSaving] = useState(false);
  // 창을 열 때마다 따로 읽는다. 앞서 열었던 내용을 잠깐이라도 보이면 그것을 읽고 쓴 의견이 새 확인값으로 저장되고, 앞서 남긴 의견이
  // 고치기 전의 것으로 돌아간다.
  const [openedAt] = useState(() => Date.now());
  const detail = useQuery({
    queryKey: [...reportBoxKeys.detail(reference), openedAt],
    queryFn: () => reportBoxService.open(reference),
    staleTime: 0,
    gcTime: 0,
    // 읽고 있는 내용이 모르는 사이 바뀌지 않게, 창을 열 때와 저장이 거절됐을 때만 다시 읽는다.
    refetchOnReconnect: false,
    throwOnError: false,
  });
  // 다시 읽기가 실패하면 앞서 읽은 내용도 보이지 않는다. 지워졌거나 볼 수 없게 된 보고일 수 있다.
  const report = detail.isError ? undefined : detail.data;
  const mine = report?.receivers.find((receiver) => receiver.me);
  const hasUnsavedOpinion = draft.text !== undefined
    && (report ? draft.text.trim() !== (mine?.opinion ?? '').trim() : draft.text.trim().length > 0);
  const requestClose = useDirtyCloseGuard(hasUnsavedOpinion, onClose);
  // 확인값은 아래에 보이는 첨부 목록까지 읽고 만든 것이다. 목록이 오지 않았으면 다 읽은 것이 아니므로 쓰지 못한다.
  const canAnswer = report?.answerable === true && report.attachments != null && canPermission(user, 'WORK_RPT_UPDATE');

  return (
    <StandardModal
      isOpen
      onClose={requestClose}
      // 저장 중에 닫고 다른 보고를 열면 늦게 온 저장 결과가 새로 연 창을 닫는다.
      closeDisabled={saving}
      title={report?.title || '보고'}
      maxWidth="lg"
      footer={<Button type="button" variant="ghost" disabled={saving} onClick={requestClose}>닫기</Button>}
    >
      {detail.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">보고를 불러오는 중입니다.</p>
      ) : !report ? (
        <div role="alert" className="space-y-3 text-sm">
          <p>
            {getHttpStatus(detail.error) === 404 ? '지워졌거나 볼 수 없는 보고입니다.'
              : `보고를 불러오지 못했습니다.${draft.text?.trim() ? ' 쓰던 글은 남아 있습니다.' : ''}`}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => { void detail.refetch(); }}>다시 시도</Button>
        </div>
      ) : (
        <div className="space-y-4 text-left text-sm">
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
            {[['종류', reportKindLabel(report.kind)], ['작성자', report.authorNm || '알 수 없는 사용자'], ['보고 일자', toDisplayYmd(report.reportYmd)]].map(([term, value]) => (
              <div key={term}>
                <dt className="text-xs text-muted-foreground">{term}</dt>
                <dd className="text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="wrap-anywhere whitespace-pre-wrap leading-relaxed text-foreground">{report.content?.trim() || '내용이 없습니다.'}</p>
          <AttachmentFileList atchFileSn={report.atchFileSn} files={report.attachments ?? undefined} />
          {report.mine ? <ReceiverList report={report} /> : report.receiverCount > 1 && (
            <p className="text-xs text-muted-foreground">{`나를 포함해 ${report.receiverCount}명이 받았습니다.`}</p>
          )}
          {/* 메모 보고는 자기에게도 보낼 수 있다. 그때는 작성자이면서 지시를 남긴다. */}
          {canAnswer ? (
            <OpinionForm report={report} draft={draft} reloading={detail.fetchStatus !== 'idle'} onDraft={(change) => setDraft((current) => ({ ...current, ...change }))} onSaving={setSaving} onSaved={onClose} />
          ) : !report.mine && mine?.opinion && (
            <section aria-label={opinionLabel(report.kind)} className="space-y-1 border-t border-border pt-4">
              <h4 className="text-sm font-semibold text-foreground">{opinionLabel(report.kind)}</h4>
              <p className="wrap-anywhere whitespace-pre-wrap text-foreground">{mine.opinion}</p>
            </section>
          )}
        </div>
      )}
    </StandardModal>
  );
}
