'use client';

import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { z } from 'zod';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Form, FormErrorSummary } from '@/components/ui/form';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useAppForm } from '@/hooks/useAppForm';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { saveClCodeAction, saveCmmnCodeAction } from '@/app/actions/codeActions';
import type { CmmnClCode, CmmnCode } from '@/types/foundation/system';
import type { FlattenedCodeNode } from './treeUtils';
import { CodeClusterFields, CodeGroupFields } from './CodeFormFields';
import { CODE_USAGE_DETAILS_LABEL, CodeUsageList, codeGroupLabel, codeUsagesOf } from './code-usage';
import {
  codeClusterFormSchema,
  codeGroupFormSchema,
  CODE_CLUSTER_FIELD_LABELS,
  CODE_GROUP_FIELD_LABELS,
} from './common-code-form-schemas';

export const CLUSTER_FORM_DEFAULTS: z.infer<typeof codeClusterFormSchema> = {
  clsfCd: '',
  clsfCdNm: '',
  clsfCdExpln: '',
  useYn: 'Y',
};

type StructureModalState =
  | { kind: 'cluster' | 'group'; mode: 'create' | 'edit'; version?: number }
  | null;

export interface CommonCodeStructureModalHandle {
  openCreateCluster: () => void;
  openEditCluster: (values: z.infer<typeof codeClusterFormSchema>, version?: number) => void;
  openCreateGroup: (defaultCluster: string) => void;
  openEditGroup: (values: z.infer<typeof codeGroupFormSchema>, version?: number) => void;
}

interface CommonCodeStructureModalProps {
  clCodes: CmmnClCode[];
  groups: CmmnCode[];
  flattenedNodes: FlattenedCodeNode[];
  groupCountOf: (clusterId: string) => number;
  onRefresh: () => void;
  onPendingChange: (pending: boolean) => void;
}

export const CommonCodeStructureModal = React.forwardRef<CommonCodeStructureModalHandle, CommonCodeStructureModalProps>(
  function CommonCodeStructureModal(
    {
      clCodes,
      groups,
      flattenedNodes,
      groupCountOf,
      onRefresh,
      onPendingChange,
    },
    ref,
  ) {
    const { toast } = useToast();
    const confirm = useConfirm();
    const [modal, setModal] = useState<StructureModalState>(null);
    const [isSaving, setIsSaving] = useState(false);
    const submitAttemptRef = useRef(false);
    const savePendingRef = useRef(false);

    const clusterForm = useAppForm<
      typeof codeClusterFormSchema,
      z.infer<typeof codeClusterFormSchema>
    >(codeClusterFormSchema, {
      defaultValues: CLUSTER_FORM_DEFAULTS,
    });

    const groupForm = useAppForm<
      typeof codeGroupFormSchema,
      z.infer<typeof codeGroupFormSchema>
    >(codeGroupFormSchema, {
      defaultValues: { cdId: '', cdIdNm: '', cdIdExpln: '', clsfCd: '', useYn: 'Y' },
    });

    const isPending = isSaving || clusterForm.formState.isSubmitting || groupForm.formState.isSubmitting;

    useEffect(() => {
      onPendingChange(isPending);
    }, [isPending, onPendingChange]);

    // reset() 은 반드시 setModal 전에 동기 호출해, 폼이 열리는 첫 렌더부터 초기값을 갖게 한다.
    useImperativeHandle(ref, () => ({
      openCreateCluster: () => {
        clusterForm.reset(CLUSTER_FORM_DEFAULTS);
        setModal({ kind: 'cluster', mode: 'create' });
      },
      openEditCluster: (values, version) => {
        clusterForm.reset(values);
        setModal({ kind: 'cluster', mode: 'edit', version });
      },
      openCreateGroup: (defaultCluster) => {
        groupForm.reset({ cdId: '', cdIdNm: '', cdIdExpln: '', clsfCd: defaultCluster, useYn: 'Y' });
        setModal({ kind: 'group', mode: 'create' });
      },
      openEditGroup: (values, version) => {
        groupForm.reset(values);
        setModal({ kind: 'group', mode: 'edit', version });
      },
    }));

    const closeModal = () => {
      if (submitAttemptRef.current || savePendingRef.current) return;
      setModal(null);
    };

    const onSubmitCluster = async (values: z.infer<typeof codeClusterFormSchema>) => {
      if (savePendingRef.current) return;
      const isNew = modal?.mode === 'create';

      if (!isNew && values.useYn === 'N') {
        const affected = groupCountOf(values.clsfCd);
        if (affected > 0) {
          const readGroups = flattenedNodes.filter((node): node is Extract<FlattenedCodeNode, { type: 'group' }> =>
            node.type === 'group' && node.parentId === values.clsfCd && codeUsagesOf(node.data).length > 0);
          const ok = await confirm({
            title: '분류를 사용 안 함으로 전환',
            message: '이 분류를 사용 안 함으로 바꾸면 소속 코드 그룹 ' + affected + '개가 목록에서 함께 사라집니다. 그룹과 상세 코드가 지워지는 것은 아니며, 분류를 다시 사용으로 되돌리면 그대로 나타납니다.'
              + (readGroups.length > 0 ? ' 이 가운데 ' + readGroups.length + '개는 이 제품이 읽는 그룹이라, 분류를 다시 사용으로 되돌릴 때까지 아래 사용처가 그 코드를 받지 못합니다.' : ''),
            confirmText: '사용 안 함으로 전환',
            ...(readGroups.length > 0 ? {
              detailsLabel: CODE_USAGE_DETAILS_LABEL,
              details: (
                <div className="space-y-3">
                  {readGroups.map((node) => (
                    <div key={node.id} className="space-y-1">
                      <p className="text-sm font-semibold text-foreground">{codeGroupLabel(node.data)}</p>
                      <CodeUsageList usages={codeUsagesOf(node.data)} />
                    </div>
                  ))}
                </div>
              ),
            } : {}),
          });
          if (!ok) {
            submitAttemptRef.current = false;
            return;
          }
        }
      }

      savePendingRef.current = true;
      setIsSaving(true);
      try {
        const res = await saveClCodeAction(null, { ...values, isNew, version: isNew ? undefined : modal?.version });
        if (res.success) {
          toast(res.message, 'success');
          setModal(null);
          onRefresh();
        } else {
          if (res.conflict) onRefresh();
          if (!clusterForm.applyServerErrors(res)) toast(res.message, 'error');
        }
      } catch (error) {
        if (!clusterForm.applyServerErrors(error)) {
          toast('서버 통신 중 오류가 발생했습니다. 입력 내용은 유지되므로 잠시 후 다시 시도해 주세요.', 'error');
        }
      } finally {
        savePendingRef.current = false;
        submitAttemptRef.current = false;
        setIsSaving(false);
      }
    };

    const onSubmitGroup = async (values: z.infer<typeof codeGroupFormSchema>) => {
      if (savePendingRef.current) return;
      const isNew = modal?.mode === 'create';

      const source = isNew ? undefined : groups.find((group) => group.cdId === values.cdId);
      const usages = codeUsagesOf(source);
      if (!isNew && source && source.useYn !== 'N' && values.useYn === 'N' && usages.length > 0) {
        const ok = await confirm({
          title: '이 제품이 읽는 그룹을 사용 안 함으로 전환',
          message: `${codeGroupLabel(source)} 그룹은 이 제품이 읽는 그룹입니다. 사용 안 함으로 바꾸면 이 화면의 상세 코드 목록에 그 상세 코드가 보이지 않습니다. 아래 사용처도 이 그룹의 코드를 더 받지 못합니다(예: 결재 업무 구분이 비면 결재를 올릴 수 없습니다). 아래 사용처를 확인한 뒤 진행하세요.`,
          details: <CodeUsageList usages={usages} />,
          detailsLabel: CODE_USAGE_DETAILS_LABEL,
          confirmText: '사용 안 함으로 전환',
        });
        if (!ok) {
          submitAttemptRef.current = false;
          return;
        }
      }

      savePendingRef.current = true;
      setIsSaving(true);
      try {
        const res = await saveCmmnCodeAction(null, { ...values, isNew, version: isNew ? undefined : modal?.version });
        if (res.success) {
          toast(res.message, 'success');
          setModal(null);
          onRefresh();
        } else {
          if (res.conflict) onRefresh();
          if (!groupForm.applyServerErrors(res)) toast(res.message, 'error');
        }
      } catch (error) {
        if (!groupForm.applyServerErrors(error)) {
          toast('서버 통신 중 오류가 발생했습니다. 입력 내용은 유지되므로 잠시 후 다시 시도해 주세요.', 'error');
        }
      } finally {
        savePendingRef.current = false;
        submitAttemptRef.current = false;
        setIsSaving(false);
      }
    };

    const submitStructureForm = (event?: React.BaseSyntheticEvent) => {
      if (submitAttemptRef.current || savePendingRef.current) {
        event?.preventDefault();
        return;
      }
      submitAttemptRef.current = true;
      const handler = modal?.kind === 'cluster'
        ? clusterForm.handleSubmit(onSubmitCluster, () => { submitAttemptRef.current = false; })
        : groupForm.handleSubmit(onSubmitGroup, () => { submitAttemptRef.current = false; });
      void handler(event).catch(() => {
        submitAttemptRef.current = false;
        savePendingRef.current = false;
        setIsSaving(false);
      });
    };

    return (
      <StandardModal
        isOpen={modal !== null}
        onClose={closeModal}
        closeDisabled={isPending}
        title={modal?.kind === 'cluster'
          ? (modal.mode === 'create' ? '코드 분류 등록' : '코드 분류 수정')
          : (modal?.mode === 'create' ? '코드 그룹 등록' : '코드 그룹 수정')}
        maxWidth="2xl"
        footer={
          <div className="flex w-full gap-4">
            <Button
              variant="outline"
              onClick={closeModal}
              disabled={isPending}
              className="flex-1 rounded-lg border-2 border-border text-xs font-bold shadow-sm"
            >
              취소
            </Button>
            <Button
              type="button"
              onClick={() => submitStructureForm()}
              disabled={isPending}
              aria-busy={isPending || undefined}
              className="flex-[2] rounded-lg border-none bg-primary text-xs font-bold text-primary-foreground shadow-sm"
            >
              <Save size={18} aria-hidden="true" />
              {isPending ? '저장 중…' : '저장'}
            </Button>
          </div>
        }
      >
        {modal?.kind === 'cluster' ? (
          <Form {...clusterForm}>
            <form noValidate onSubmit={submitStructureForm} className="space-y-8 pt-4">
              <FormErrorSummary labels={CODE_CLUSTER_FIELD_LABELS} onNavigate={clusterForm.focusError} />
              <CodeClusterFields form={clusterForm} mode={modal.mode} />
            </form>
          </Form>
        ) : modal ? (
          <Form {...groupForm}>
            <form noValidate onSubmit={submitStructureForm} className="space-y-8 pt-4">
              <FormErrorSummary labels={CODE_GROUP_FIELD_LABELS} onNavigate={groupForm.focusError} />
              <CodeGroupFields form={groupForm} mode={modal.mode} clCodes={clCodes} />
            </form>
          </Form>
        ) : null}
      </StandardModal>
    );
  },
);
