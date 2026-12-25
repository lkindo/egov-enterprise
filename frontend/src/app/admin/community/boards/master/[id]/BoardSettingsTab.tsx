'use client';

import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { History, Loader2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { knowledgeTabsForBoard } from '@/app/admin/help/knowledge-tab-boards';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { canPermission } from '@/lib/auth/permissions';
import { canOpenPage } from '@/lib/auth/page-access';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { summarizeError } from '@/lib/safe-error-log';
import { handOffMenuFocus } from '@/lib/navigation/target-handoff';
import { findBoardMenuLinks, type BoardMenuLink } from '@/lib/board/board-menu-links';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { boardMasterQueryOptions, invalidateBoardCaches } from '@/queries/board-master-query-options';
import {
  boardAdminService,
  type BoardMasterDetail,
  type BoardMasterUpdateRequest,
} from '@/services/foundation/system/BoardAdminService';
import { BoardMasterUpdateRequestSchema } from '@/types/generated-zod';
import { BYTES_PER_MB } from './board-setting-values';
import { boardOperationsHref } from '../board-operations-tabs';
import { boardUsageNotes, helpCenterAvailable, isHelpQnaBoard, privatePostPolicyWarnings } from '../board-usage';
import { useBoardAccessSources } from '../useBoardAccessSources';
import { BoardChangeHistoryDialog } from './BoardChangeHistoryDialog';
import { BoardSettingsPurgeDialog, BoardSettingsReviewDialog } from './BoardSettingsDialogs';
import { BoardSettingsFormSections } from './BoardSettingsFormSections';
import {
  baselineOf,
  DESIGNATED_BOARD_NOT_PURGEABLE,
  DESIGNATION_PURPOSES,
  FIELDS,
  MENU_RETURN_LABEL,
  settingsLabels,
  settingsSchema,
  toPrivatePostPolicy,
  type ActivePins,
  type Draft,
  type FieldKey,
  type ImpactContext,
} from './board-settings-schema';

const PIN_COUNT_FIELDS = ['upendFixUplmtNocs', 'upendFixBscDayCnt'] as const;

/** 게시판 운영 화면의 설정 탭(A3-1 인라인 편집, 확인 표·영향 고지·영구 삭제 포함). */
export function BoardSettingsTab({ detail, onReload }: {
  detail: BoardMasterDetail;
  /** 저장·충돌 뒤 최신 상세를 다시 읽는다. */
  onReload: () => Promise<unknown>;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { toast } = useToast();
  const { user } = useAuth();
  const canUpdate = canPermission(user, 'BBS_MST_UPDATE');
  const canDelete = canPermission(user, 'BBS_MST_DELETE');
  const canReadAllPosts = canPermission(user, 'BOARD_READ_ALL');
  const canOpenMenus = canOpenPage(user, '/admin/system/menus');
  const validation = useManualFormValidation(settingsSchema, { labels: settingsLabels });
  const [draft, setDraft] = useState<Draft>({});
  const [reviewOpen, setReviewOpen] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const pendingRef = useRef(false);

  const baseline = baselineOf(detail);
  const value = (key: FieldKey): string | number => (key in draft ? (draft[key] ?? baseline[key]) : baseline[key]);
  const changed = (key: FieldKey) => key in draft && draft[key] !== baseline[key];
  const changes = FIELDS.filter(({ key }) => changed(key));
  const guardedNavigate = useUnsavedChanges({ dirty: changes.length > 0, pending: saving });
  const usage = boardUsageNotes(detail.bbsId, detail.designations);
  const policyWarnings = privatePostPolicyWarnings(detail.bbsId, detail.designations, String(value('prvtPstPlcyCd')));
  // 비밀 문의(도움말 1:1 문의)는 도움말 센터의 화면이라, 도움말이 없는 구성에서는 Q&A 게시판에 함께 있다고 말하지 않는다.
  const qnaDesignated = helpCenterAvailable && isHelpQnaBoard(detail.bbsId, detail.designations);
  const designatedPurposes = detail.designations.map((designation) => DESIGNATION_PURPOSES[designation] ?? designation);
  const designatedPurgeReason = designatedPurposes.length > 0
    ? `[${detail.bbsTtl}] 게시판은 앱이 ${designatedPurposes.join(', ')} 용도로 지정해 쓰고 있어 영구 삭제할 수 없습니다. 쓰지 않으려면 사용 안 함으로 두세요.`
    : null;

  const { menuSource, groupSource } = useBoardAccessSources();
  const menuLinks = useMemo(() => (menuSource === null || groupSource === null
    ? null
    : findBoardMenuLinks(detail.bbsId, menuSource, groupSource, detail.bbsTtl)),
  [detail.bbsId, detail.bbsTtl, menuSource, groupSource]);
  const linkedMenus = menuLinks?.status === 'ready' ? menuLinks.links : [];
  const activeLinkedMenus = linkedMenus.filter((link) => link.exposure.kind !== 'inactive');

  const loweringPinLimit = reviewOpen && Number(value('upendFixUplmtNocs')) < Number(baseline.upendFixUplmtNocs);
  const pinCount = useQuery({
    ...boardMasterQueryOptions.operationPosts(detail.bbsId, { page: 1, size: 1, pinned: true }),
    select: (data) => data.total,
    enabled: canReadAllPosts && loweringPinLimit && detail.bbsId.length > 0,
  });
  const activePins: ActivePins = !canReadAllPosts ? { state: 'no-permission' }
    : pinCount.isError ? { state: 'failed' }
      : typeof pinCount.data === 'number' ? { state: 'ready', count: pinCount.data }
        : { state: 'loading' };
  const hubBoard = knowledgeTabsForBoard(detail.bbsId).length > 0
    || detail.designations.some((designation) => designation === 'QNA' || designation === 'WIKI');
  const impactContext: ImpactContext = {
    communityBound: detail.cmntySn != null,
    fixedNames: [
      ...(detail.designations.some((designation) => designation === 'NOTICE' || designation === 'TASK') ? ['업무 홈 카드 제목'] : []),
      ...(hubBoard ? ['지식 허브 탭 이름'] : []),
    ],
    activePins,
  };

  // 상단 고정을 끄면 상한·기본 일수 칸은 읽기 전용이 된다. 그 칸에 남은 잘못된 값은 저장된 값으로 되돌려, 고칠 수 없는 칸의
  //   오류가 저장을 막지 않게 한다. 올바르게 바꾼 값은 끈 뒤에도 그대로 싣는다. 저장된 값까지 범위 밖이면(정상 API 로는 생기지
  //   않는다) 되돌려도 오류가 그대로라 손대지 않는다.
  const validPinCount = (field: (typeof PIN_COUNT_FIELDS)[number], raw: string | number | undefined) =>
    settingsSchema.shape[field].safeParse(Number(raw)).success;
  const edit = (key: FieldKey, next: string | number) => {
    const reverted = key === 'upendFixPsbltyYn' && next === 'N'
      ? PIN_COUNT_FIELDS.filter((field) => !validPinCount(field, value(field)) && validPinCount(field, baseline[field]))
      : [];
    reverted.forEach((field) => validation.clearError(field));
    setDraft((current) => {
      const updated: Draft = { ...current, [key]: next };
      reverted.forEach((field) => { delete updated[field]; });
      return updated;
    });
  };

  const openMenu = (link: BoardMenuLink) => {
    const screenRouter = router;
    void guardedNavigate((approvedRouter) => {
      const handedOff = handOffMenuFocus({
        menuSn: link.menuNo,
        returnTo: { route: boardOperationsHref(detail.bbsId), label: MENU_RETURN_LABEL },
      });
      if (!handedOff) {
        toast('메뉴를 넘기지 못했습니다. 브라우저 저장소를 쓸 수 없는 상태입니다. 메뉴 관리에서 직접 찾아 주세요.', 'error');
        return;
      }
      const router = approvedRouter ?? screenRouter;
      router.push('/admin/system/menus');
    });
  };

  // 건드리지 않은 파일당 크기는 다시 판정하지 않는다(전역 상한 인하 배포 시 다른 항목 수정이 막히지 않도록 0으로 검증 통과 후 저장값 유지).
  const fileSizeTouched = () => changed('atchPsbltyFileSz');
  const fileSizeMbToValidate = () => (fileSizeTouched() ? Number(value('atchPsbltyFileSz')) / BYTES_PER_MB : 0);

  const openReview = () => {
    if (!canUpdate || changes.length === 0) return;
    const validated = validation.validate({
      bbsTtl: String(value('bbsTtl') ?? ''),
      bbsExpln: String(value('bbsExpln') ?? ''),
      atchPsbltyFileQty: Number(value('atchPsbltyFileQty')),
      atchPsbltyFileSzMb: fileSizeMbToValidate(),
      upendFixUplmtNocs: Number(value('upendFixUplmtNocs')),
      upendFixBscDayCnt: Number(value('upendFixBscDayCnt')),
    });
    if (validated) setReviewOpen(true);
  };

  const handleSave = async () => {
    if (!canUpdate || pendingRef.current) return;
    const validated = validation.validate({
      bbsTtl: String(value('bbsTtl') ?? ''),
      bbsExpln: String(value('bbsExpln') ?? ''),
      atchPsbltyFileQty: Number(value('atchPsbltyFileQty')),
      atchPsbltyFileSzMb: fileSizeMbToValidate(),
      upendFixUplmtNocs: Number(value('upendFixUplmtNocs')),
      upendFixBscDayCnt: Number(value('upendFixBscDayCnt')),
    });
    if (!validated) {
      setReviewOpen(false);
      return;
    }
    const request: BoardMasterUpdateRequest = {
      bbsTtl: validated.bbsTtl,
      bbsExpln: validated.bbsExpln ?? '',
      ansPsbltyYn: detail.ansPsbltyYn === 'Y' ? 'Y' : 'N',
      fileAtchPsbltyYn: value('fileAtchPsbltyYn') === 'N' ? 'N' : 'Y',
      atchPsbltyFileQty: validated.atchPsbltyFileQty,
      atchPsbltyFileSz: fileSizeTouched() ? Math.round(validated.atchPsbltyFileSzMb * BYTES_PER_MB) : Math.max(0, Number(baseline.atchPsbltyFileSz)),
      useYn: value('useYn') === 'N' ? 'N' : 'Y',
      ansYn: value('ansYn') === 'N' ? 'N' : 'Y',
      stsfdgYn: value('stsfdgYn') === 'N' ? 'N' : 'Y',
      rsvtPstgPsbltyYn: value('rsvtPstgPsbltyYn') === 'Y' ? 'Y' : 'N',
      upendFixPsbltyYn: value('upendFixPsbltyYn') === 'Y' ? 'Y' : 'N',
      upendFixUplmtNocs: validated.upendFixUplmtNocs,
      upendFixBscDayCnt: validated.upendFixBscDayCnt,
      prvtPstPlcyCd: toPrivatePostPolicy(value('prvtPstPlcyCd')),
      rcmdtnUseYn: value('rcmdtnUseYn') === 'N' ? 'N' : 'Y',
      hstryMngYn: value('hstryMngYn') === 'Y' ? 'Y' : 'N',
      version: detail.version,
    };
    pendingRef.current = true;
    setSaving(true);
    try {
      await boardAdminService.updateBoardMaster(detail.bbsId, BoardMasterUpdateRequestSchema.parse(request));
      toast('게시판 설정을 저장했습니다.', 'success');
      setDraft({});
      setConflict(false);
      setReviewOpen(false);
      await Promise.all([onReload(), invalidateBoardCaches(queryClient)]);
    } catch (error) {
      if (isConflictError(error)) {
        setConflict(true);
        setReviewOpen(false);
        toast(extractErrorMessage(error, '다른 사용자가 먼저 수정했습니다. 저장하지 않았습니다.'), 'error');
        await onReload();
      } else {
        const fieldErrors = extractFieldErrors(error);
        if (fieldErrors) {
          setReviewOpen(false);
          validation.setFormErrors(fieldErrors);
        } else toast(extractErrorMessage(error, '게시판 설정을 저장하지 못했습니다.'), 'error');
      }
    } finally {
      pendingRef.current = false;
      setSaving(false);
    }
  };

  const reviewPurge = async () => {
    if (!canDelete || pendingRef.current || designatedPurgeReason) return;
    pendingRef.current = true;
    setDeleting(true);
    try {
      const deletable = await boardAdminService.isBoardMasterDeletable(detail.bbsId);
      if (!deletable) {
        await confirm({
          title: '영구 삭제할 수 없습니다',
          message: `[${detail.bbsTtl}] 게시판은 글이 한 번이라도 있었던 게시판이라 영구 삭제할 수 없습니다. 지운 글도 기록이 남아 있습니다. 쓰지 않을 게시판은 사용 안 함 상태로 두세요.`,
          confirmText: '확인',
          variant: 'default',
        });
        return;
      }
      setPurgeOpen(true);
    } catch (error) {
      toast(extractErrorMessage(error, '영구 삭제할 수 있는지 확인하지 못했습니다.'), 'error');
    } finally {
      pendingRef.current = false;
      setDeleting(false);
    }
  };

  const handlePurge = async () => {
    if (!canDelete || pendingRef.current) return;
    pendingRef.current = true;
    setDeleting(true);
    try {
      await boardAdminService.deleteBoardMasterPhysically(detail.bbsId);
      toast('게시판을 영구 삭제했습니다.', 'success');
      setPurgeOpen(false);
      void invalidateBoardCaches(queryClient, { removedBbsId: detail.bbsId });
      router.push('/admin/community/boards/master');
    } catch (error) {
      if (summarizeError(error).code === DESIGNATED_BOARD_NOT_PURGEABLE) {
        setPurgeOpen(false);
        toast(extractErrorMessage(error, '앱이 지정 용도로 쓰는 게시판이라 영구 삭제할 수 없습니다.'), 'error');
        await onReload();
      } else toast(extractErrorMessage(error, '영구 삭제하지 못했습니다.'), 'error');
    } finally {
      pendingRef.current = false;
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {(usage.length > 0 || qnaDesignated) && (
        <section aria-labelledby="board-settings-constraints" className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-4">
          <h2 id="board-settings-constraints" className="text-[length:var(--font-size-body)] font-semibold text-foreground">이 게시판의 고정 제약</h2>
          <ul className="list-disc space-y-1 pl-5 text-[length:var(--font-size-body)] text-muted-foreground">
            {usage.map((note) => <li key={note}>{note}</li>)}
            {qnaDesignated && <li>질의응답 지정 게시판이라 비밀 문의(도움말 1:1 문의)와 공개 질문(지식 허브 질의응답)이 함께 있습니다.</li>}
          </ul>
        </section>
      )}

      {conflict && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-[length:var(--font-size-body)] text-foreground">
          다른 사용자가 먼저 수정해 저장하지 않았습니다. 최신 값을 다시 불러왔습니다. 변경 내용을 다시 확인한 뒤 저장하세요.
        </p>
      )}

      <form
        aria-labelledby="board-settings-basic"
        className="space-y-[var(--form-gap)]"
        noValidate
        onSubmit={(event) => { event.preventDefault(); openReview(); }}
      >
        <FormErrorSummary errors={validation.errors} labels={settingsLabels} onNavigate={validation.focusError} />
        <BoardSettingsFormSections
          detail={detail}
          validation={validation}
          value={value}
          edit={edit}
          canUpdate={canUpdate}
          saving={saving}
          policyWarnings={policyWarnings}
          nameField={(
            <div className="space-y-1.5">
              <Label htmlFor="board-settings-name">게시판 명칭</Label>
              <Input
                id="board-settings-name"
                {...validation.fieldProps('bbsTtl')}
                value={String(value('bbsTtl') ?? '')}
                maxLength={100}
                required
                disabled={!canUpdate || saving}
                onChange={(event) => { validation.clearError('bbsTtl'); edit('bbsTtl', event.target.value); }}
              />
              {validation.errors.bbsTtl ? <p {...validation.messageProps('bbsTtl')} className="text-xs font-bold text-destructive-emphasis" /> : null}
            </div>
          )}
        />

        <div className="flex flex-wrap items-center gap-3">
          <span role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
            {canUpdate ? `변경 ${changes.length.toLocaleString()}건` : '설정을 바꿀 권한이 없습니다(게시판 관리 수정 권한).'}
          </span>
          {canUpdate && (
            <>
              <Button type="button" variant="outline" size="sm" disabled={changes.length === 0 || saving}
                onClick={() => { setDraft({}); validation.setFormErrors({}, false); setConflict(false); }}>
                변경 취소
              </Button>
              <Button type="submit" size="sm" disabled={changes.length === 0 || saving}>변경 내용 확인</Button>
            </>
          )}
          <Button type="button" variant="ghost" size="sm" className="gap-1.5" onClick={() => setHistoryOpen(true)}>
            <History className="size-4" aria-hidden="true" />
            변경 이력
          </Button>
        </div>
      </form>

      {canDelete && (
        <section aria-labelledby="board-settings-purge" className="space-y-2 rounded-md border border-destructive/30 p-4">
          <h2 id="board-settings-purge" className="text-[length:var(--font-size-body)] font-semibold text-foreground">영구 삭제</h2>
          <p className="text-[length:var(--font-size-body)] text-muted-foreground">
            사용 안 함 게시판만 영구 삭제할 수 있고, 글이 한 번이라도 있었던 게시판은 영구 삭제할 수 없습니다(지운 글도 기록이 남습니다).
            앱이 지정해 쓰는 게시판(공지·FAQ·업무·질의응답·위키)도 영구 삭제할 수 없습니다.
          </p>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="gap-1.5"
            disabled={detail.useYn !== 'N' || designatedPurgeReason !== null || deleting || saving}
            aria-describedby={designatedPurgeReason ? 'board-settings-purge-designated' : undefined}
            aria-busy={(deleting && !purgeOpen) || undefined}
            onClick={() => void reviewPurge()}
          >
            {deleting && !purgeOpen ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Trash2 className="size-4" aria-hidden="true" />}
            게시판 영구 삭제
          </Button>
          {designatedPurgeReason
            ? <p id="board-settings-purge-designated" className="text-xs text-muted-foreground">{designatedPurgeReason}</p>
            : detail.useYn !== 'N' && <p className="text-xs text-muted-foreground">먼저 게시판 사용을 사용 안 함으로 바꿔 저장하세요.</p>}
        </section>
      )}

      <BoardSettingsReviewDialog
        baseline={baseline}
        draft={draft}
        changes={changes}
        changed={changed}
        impactContext={impactContext}
        policyWarnings={policyWarnings}
        usage={usage}
        menuLinks={menuLinks}
        linkedMenus={linkedMenus}
        activeLinkedMenus={activeLinkedMenus}
        canOpenMenus={canOpenMenus}
        onOpenMenu={openMenu}
        reviewOpen={reviewOpen}
        onCloseReview={() => setReviewOpen(false)}
        saving={saving}
        handleSave={handleSave}
      />

      <BoardSettingsPurgeDialog
        detail={detail}
        menuLinks={menuLinks}
        linkedMenus={linkedMenus}
        canOpenMenus={canOpenMenus}
        onOpenMenu={openMenu}
        purgeOpen={purgeOpen}
        onClosePurge={() => setPurgeOpen(false)}
        deleting={deleting}
        handlePurge={handlePurge}
      />

      {historyOpen && (
        <BoardChangeHistoryDialog bbsId={detail.bbsId} boardName={detail.bbsTtl} onClose={() => setHistoryOpen(false)} />
      )}
    </div>
  );
}
