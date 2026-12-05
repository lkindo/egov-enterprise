'use client';

import React, { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Form, FormErrorSummary } from '@/components/ui/form';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useAppForm } from '@/hooks/useAppForm';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { saveCodeDetail } from '@/app/actions/codeActions';
import { commonCodeKeys } from '@/queries/common-code-keys';
import type { CmmnCode, CmmnDetailCode } from '@/types/foundation/system';
import type { GroupCode } from '@/types/foundation/code';
import { CodeDetailFields } from './CodeFormFields';
import { CODE_USAGE_DETAILS_LABEL, CodeUsageList, codeGroupLabel, codeUsagesOf } from './code-usage';
import {
  codeDetailFormSchema,
  CODE_DETAIL_FIELD_LABELS,
} from './common-code-form-schemas';

const DETAIL_FORM_DEFAULTS: z.infer<typeof codeDetailFormSchema> = {
  dtlCd: '',
  dtlCdNm: '',
  useYn: 'Y',
  dtlCdExpln: '',
};

interface CommonCodeDetailModalProps {
  isOpen: boolean;
  editingDetail: CmmnDetailCode | null;
  modalTargetGroup: Pick<GroupCode, 'cdId' | 'cdIdNm'> | null;
  groups: CmmnCode[];
  isDeletingDetail: boolean;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}

export function CommonCodeDetailModal({
  isOpen,
  editingDetail,
  modalTargetGroup,
  groups,
  isDeletingDetail,
  onClose,
  onPendingChange,
}: CommonCodeDetailModalProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  const submitAttemptRef = useRef(false);
  const savePendingRef = useRef(false);
  const [isDetailSaving, setIsDetailSaving] = useState(false);

  const form = useAppForm<
    typeof codeDetailFormSchema,
    z.infer<typeof codeDetailFormSchema>
  >(codeDetailFormSchema, {
    defaultValues: DETAIL_FORM_DEFAULTS,
  });
  const resetForm = form.reset;
  const isFormPending = isDetailSaving || form.formState.isSubmitting;
  const isWritePending = isFormPending || isDeletingDetail;

  useEffect(() => {
    onPendingChange(isFormPending);
  }, [isFormPending, onPendingChange]);

  useEffect(() => {
    if (isOpen) {
      if (editingDetail) {
        resetForm({
          dtlCd: editingDetail.dtlCd,
          dtlCdNm: editingDetail.dtlCdNm,
          useYn: (editingDetail.useYn as 'Y' | 'N') || 'Y',
          dtlCdExpln: editingDetail.dtlCdExpln || '',
        });
      } else {
        resetForm(DETAIL_FORM_DEFAULTS);
      }
    }
  }, [editingDetail, isOpen, resetForm]);

  const closeDetailModal = () => {
    if (submitAttemptRef.current || savePendingRef.current
      || isDeletingDetail || form.formState.isSubmitting) return;
    onClose();
  };

  const onSubmit = async (values: z.infer<typeof codeDetailFormSchema>) => {
    if (savePendingRef.current || isDeletingDetail) return;
    if (!modalTargetGroup) {
      const message = '저장할 코드 그룹을 확인할 수 없습니다. 창을 닫고 다시 시도해 주세요.';
      form.setError('root.server', { type: 'server', message });
      void form.focusError('root.server', 'server');
      submitAttemptRef.current = false;
      return;
    }
    const targetGroupId = modalTargetGroup.cdId;

    const usages = codeUsagesOf(groups.find((group) => group.cdId === targetGroupId));
    if (editingDetail && usages.length > 0) {
      const disabling = editingDetail.useYn !== 'N' && values.useYn === 'N';
      const renaming = (editingDetail.dtlCdNm ?? '') !== values.dtlCdNm;
      if (disabling || renaming) {
        const ok = await confirm({
          title: disabling ? '이 제품이 읽는 상세 코드를 사용 안 함으로 전환' : '이 제품이 읽는 상세 코드의 이름 변경',
          message: `${codeGroupLabel(modalTargetGroup)} 그룹은 이 제품이 읽는 그룹입니다. ‘${editingDetail.dtlCdNm}’(코드 ${editingDetail.dtlCd})의 `
            + (disabling ? '사용 여부를 바꾸면' : '이름을 바꾸면') + ' 아래 사용처에 바로 반영됩니다.',
          details: <CodeUsageList usages={usages} />,
          detailsLabel: CODE_USAGE_DETAILS_LABEL,
          confirmText: '저장',
        });
        if (!ok) {
          submitAttemptRef.current = false;
          return;
        }
      }
    }

    savePendingRef.current = true;
    setIsDetailSaving(true);
    try {
      const res = await saveCodeDetail(null, {
        ...values,
        useYn: values.useYn as 'Y' | 'N',
        cdId: targetGroupId,
        isNew: !editingDetail,
        // [2026-10-18] 수정 창을 열 때 읽은 버전 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
        version: editingDetail?.version,
      });

      if (res.success) {
        toast(res.message, 'success');
        await queryClient.invalidateQueries({ queryKey: commonCodeKeys.detailCodes(targetGroupId) });
        onClose();
      } else {
        if (res.conflict) void queryClient.invalidateQueries({ queryKey: commonCodeKeys.detailCodes(targetGroupId) });
        if (!form.applyServerErrors(res)) {
          toast(res.message, 'error');
        }
      }
    } catch (error) {
      if (!form.applyServerErrors(error)) {
        toast('서버 통신 중 오류가 발생했습니다. 입력 내용은 유지되므로 잠시 후 다시 시도해 주세요.', 'error');
      }
    } finally {
      savePendingRef.current = false;
      submitAttemptRef.current = false;
      setIsDetailSaving(false);
    }
  };

  const submitDetailForm = (event?: React.BaseSyntheticEvent) => {
    if (submitAttemptRef.current || savePendingRef.current || isDeletingDetail) {
      event?.preventDefault();
      return;
    }
    submitAttemptRef.current = true;
    const submit = form.handleSubmit(onSubmit, () => {
      submitAttemptRef.current = false;
    });
    void submit(event).catch(() => {
      submitAttemptRef.current = false;
      savePendingRef.current = false;
      setIsDetailSaving(false);
    });
  };

  return (
    <StandardModal
      isOpen={isOpen}
      onClose={closeDetailModal}
      title={editingDetail ? '상세 코드 수정' : '상세 코드 등록'}
      maxWidth="3xl"
      footer={
        <div className="flex w-full gap-4">
          <Button
            variant="outline"
            onClick={closeDetailModal}
            disabled={isWritePending}
            className="flex-1 rounded-lg border-2 border-border text-xs font-bold shadow-sm"
          >
            취소
          </Button>
          <Button
            type="button"
            onClick={() => submitDetailForm()}
            disabled={isWritePending}
            aria-busy={isFormPending || undefined}
            className="flex-[2] rounded-lg border-none bg-primary text-xs font-bold text-primary-foreground shadow-sm"
          >
            <Plus size={18} aria-hidden="true" className="group-hover:rotate-90 transition-transform" />
            {isFormPending ? '저장 중…' : '저장'}
          </Button>
        </div>
      }
    >
      <Form {...form}>
        <form noValidate onSubmit={submitDetailForm} className="space-y-10 pt-4">
          <FormErrorSummary
            labels={CODE_DETAIL_FIELD_LABELS}
            onNavigate={form.focusError}
          />
          <CodeDetailFields form={form} parentGroupId={modalTargetGroup?.cdId} isEditing={!!editingDetail} />
        </form>
      </Form>
    </StandardModal>
  );
}
