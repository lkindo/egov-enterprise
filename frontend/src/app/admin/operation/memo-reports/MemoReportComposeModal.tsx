'use client';

import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useTranslations } from 'use-intl';
import { memoReportService } from '@/services/business/memoreport/memoReportService';
import { fileService } from '@/services/foundation/file/FileService';
import { getTodayYmd } from '@/lib/date/today-ymd';
import { useAppForm } from '@/hooks/useAppForm';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { UserPicker } from '@/app/components/ui/user-picker';
import {
  Form,
  FormControl,
  FormDescription,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormErrorSummary,
} from '@/components/ui/form';
import { COMPOSE_LABELS, memoComposeSchema } from './memo-report-model';

export interface MemoReportComposeModalHandle {
  openCompose: () => void;
}

export function MemoReportComposeModal({
  ref,
  canUploadAttachments,
  onCreated,
}: {
  ref: Ref<MemoReportComposeModalHandle>;
  canUploadAttachments: boolean;
  onCreated: () => Promise<void> | void;
}) {
  const { toast } = useToast();
  const [isComposeOpen, setComposeOpen] = useState(false);
  const [isPickerOpen, setPickerOpen] = useState(false);
  const [recipientName, setRecipientName] = useState<string | null>(null);
  const recipientRequiredId = useId();
  const tForm = useTranslations('form');
  const composeFilesRef = useRef<File[]>([]);
  const [hasComposeFiles, setHasComposeFiles] = useState(false);
  const composeFilesGenerationRef = useRef(0);
  const [composeUploaderKey, setComposeUploaderKey] = useState(0);
  const uploadedComposeBundleRef = useRef<{ files: File[]; atchFileSn: number } | null>(null);
  const [isComposing, setComposing] = useState(false);
  const composingRef = useRef(false);

  const composeForm = useAppForm(memoComposeSchema, {
    defaultValues: { rptTtl: '', rptCn: '', rptrId: '' },
  });

  useImperativeHandle(ref, () => ({
    openCompose: () => {
      composeForm.reset({ rptTtl: '', rptCn: '', rptrId: '' });
      setRecipientName(null);
      composeFilesGenerationRef.current += 1;
      composeFilesRef.current = [];
      setHasComposeFiles(false);
      uploadedComposeBundleRef.current = null;
      setComposeUploaderKey((prev) => prev + 1);
      setComposeOpen(true);
    },
  }));

  const handleComposeFilesChange = (files: File[]) => {
    composeFilesGenerationRef.current += 1;
    composeFilesRef.current = files;
    setHasComposeFiles(files.length > 0);
    uploadedComposeBundleRef.current = null;
  };

  const closeCompose = () => {
    if (!composingRef.current) setComposeOpen(false);
  };
  const requestCloseCompose = useDirtyCloseGuard(
    composeForm.formState.isDirty || hasComposeFiles,
    closeCompose,
  );

  const submitCompose = (event: React.FormEvent<HTMLFormElement>) => {
    void composeForm.handleSubmit(async (values) => {
      // 동기 lock — 제출 중 재클릭이 두 번째 보고를 만들지 못하게 한다.
      if (composingRef.current) return;
      composingRef.current = true;
      setComposing(true);
      const submitFiles = composeFilesRef.current;
      const submitFilesGeneration = composeFilesGenerationRef.current;
      try {
        let atchFileSn: number | undefined;
        if (canUploadAttachments && submitFiles.length > 0) {
          if (uploadedComposeBundleRef.current?.files === submitFiles) {
            atchFileSn = uploadedComposeBundleRef.current.atchFileSn;
          } else {
            try {
              atchFileSn = await fileService.uploadFiles(submitFiles);
            } catch (uploadError: unknown) {
              toast(extractErrorMessage(uploadError, '첨부파일을 올리지 못했습니다. 입력 내용은 유지됩니다.'), 'error');
              return;
            }
            if (composeFilesGenerationRef.current !== submitFilesGeneration) {
              toast('첨부파일 목록이 바뀌어 등록을 중단했습니다. 첨부파일을 확인한 뒤 다시 등록해 주세요.', 'error');
              return;
            }
            uploadedComposeBundleRef.current = { files: submitFiles, atchFileSn };
          }
        }
        if (composeFilesGenerationRef.current !== submitFilesGeneration) {
          toast('첨부파일 목록이 바뀌어 등록을 중단했습니다. 첨부파일을 확인한 뒤 다시 등록해 주세요.', 'error');
          return;
        }
        await memoReportService.createMemoReport({
          rptTtl: values.rptTtl,
          rptCn: values.rptCn,
          rptrId: values.rptrId,
          // 보고 일자는 서버가 요구하는 값이라 화면이 오늘로 채운다(사용자가 고를 축이 아니다).
          memoRptYmd: getTodayYmd(),
          ...(atchFileSn !== undefined ? { atchFileSn } : {}),
        });
        toast('보고를 등록했습니다.', 'success');
        composeFilesGenerationRef.current += 1;
        composeFilesRef.current = [];
        setHasComposeFiles(false);
        uploadedComposeBundleRef.current = null;
        setComposeUploaderKey((prev) => prev + 1);
        setComposeOpen(false);
        await onCreated();
      } catch (error: unknown) {
        if (!composeForm.applyServerErrors(error)) {
          toast('보고를 등록하지 못했습니다. 입력 내용은 유지됩니다.', 'error');
        }
      } finally {
        composingRef.current = false;
        setComposing(false);
      }
    })(event);
  };

  return (
    <>
      <StandardModal isOpen={isComposeOpen} onClose={requestCloseCompose} closeDisabled={isComposing} title="보고 작성" maxWidth="xl">
        <Form {...composeForm}>
          {/* noValidate — 브라우저 기본 말풍선 대신 요약·인라인·첫 오류 포커스가 소유한다. */}
          <form onSubmit={submitCompose} noValidate className="space-y-6 text-left">
            <FormErrorSummary labels={COMPOSE_LABELS} onNavigate={composeForm.focusError} />

            <ShadcnFormField
              control={composeForm.control}
              name="rptTtl"
              required
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormLabel className="text-sm font-bold text-foreground">제목</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={100} placeholder="보고 제목" />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                </FormItem>
              )}
            />

            {/*
              rptrId 는 esntlId 축이므로 UserPicker 로 선택한다. 타이핑할 값이 아니라 폼 필드는 고르기 단추가 맡는다 — 필드 ref·오류
              연결(aria-invalid·aria-errormessage)·오류 초점이 모두 보이는 단추에 닿는다(포상 수상자 피커와 같은 구조).
            */}
            <ShadcnFormField
              control={composeForm.control}
              name="rptrId"
              required
              render={({ field }) => {
                const label = recipientName ? '받는 사람 변경' : '받는 사람 선택';
                return (
                  <FormItem className="space-y-2">
                    <FormLabel className="text-sm font-bold text-foreground">받는 사람</FormLabel>
                    <div className="flex items-center gap-3">
                      {/*
                        button 역할은 aria-required 를 가질 수 없다 — FormControl 이 넣는 값을 자식 prop(undefined)으로 덮는다(Slot 은 자식이 이긴다).
                        이름은 aria-label 이라 FormLabel 의 필수 표시가 닿지 않으므로, 필수 사실은 숨긴 문구를 설명으로 잇는다(Slot 이 설명 id 를 합친다).
                      */}
                      <FormControl>
                        <Button
                          ref={field.ref}
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={label}
                          aria-required={undefined}
                          aria-describedby={recipientRequiredId}
                          onBlur={field.onBlur}
                          onClick={() => setPickerOpen(true)}
                        >
                          {label}
                        </Button>
                      </FormControl>
                      <span id={recipientRequiredId} hidden>{tForm('required')}</span>
                      {/* 고른 사람은 단추의 설명(aria-describedby)으로도 읽힌다 — FormControl 이 설명 id 를 단추에 잇는다. */}
                      <FormDescription className="text-sm text-muted-foreground">
                        {recipientName ?? '선택된 사람이 없습니다.'}
                      </FormDescription>
                    </div>
                    <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                  </FormItem>
                );
              }}
            />

            <ShadcnFormField
              control={composeForm.control}
              name="rptCn"
              required
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormLabel className="text-sm font-bold text-foreground">내용</FormLabel>
                  <FormControl>
                    <textarea
                      {...field}
                      maxLength={4000}
                      placeholder="보고 내용을 입력하세요."
                      className="w-full min-h-[180px] rounded-md border border-input bg-muted/40 p-4 text-sm outline-none focus:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-all resize-y"
                    />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                </FormItem>
              )}
            />

            {canUploadAttachments ? (
              <div className="space-y-2">
                <span className="text-sm font-bold text-foreground">첨부파일</span>
                <StandardFileUploader
                  key={composeUploaderKey}
                  disabled={isComposing}
                  onFilesChange={handleComposeFilesChange}
                />
                <p className="text-xs text-muted-foreground">선택한 파일은 보고를 등록할 때 함께 올라갑니다.</p>
              </div>
            ) : null}

            <div className="flex justify-end gap-3">
              <Button type="button" variant="outline" onClick={requestCloseCompose} disabled={isComposing}>취소</Button>
              <Button type="submit" disabled={isComposing} aria-busy={isComposing || undefined}>
                {isComposing ? '등록 중…' : '보고 등록'}
              </Button>
            </div>
          </form>
        </Form>
      </StandardModal>

      <UserPicker
        isOpen={isPickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(picked) => {
          setPickerOpen(false);
          if (!picked.esntlId) {
            composeForm.setError('rptrId', {
              type: 'value',
              message: '선택한 사용자의 식별자를 확인할 수 없습니다. 다른 사용자를 선택해 주세요.',
            });
            setRecipientName(null);
            return;
          }
          composeForm.setValue('rptrId', picked.esntlId, { shouldValidate: true, shouldDirty: true });
          setRecipientName(picked.userNm ?? picked.esntlId);
        }}
      />
    </>
  );
}
