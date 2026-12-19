'use client';

import React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, History, Plus, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FormErrorSummary } from '@/components/ui/form';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { canPermission } from '@/lib/auth/permissions';
import { canOpenPage } from '@/lib/auth/page-access';
import { canAddScreensToMenus } from '@/lib/navigation/menu-screen-resolution';
import { generalMenuState } from '@/lib/navigation/route-menu-links';
import { useMenuAccessSources } from '@/lib/navigation/use-menu-access-sources';
import { findCmsPageMenuLinks } from '@/lib/cms/page-menu-links';
import { CMS_LAYOUT_LABELS, normalizeCmsDocument, type CmsDocumentIssue, type CmsLayout } from '@/lib/cms/document';
import { cmsService, type CmsPageDetail } from '@/services/business/cms/CmsService';
import { cmsKeys, cmsQueryOptions } from '@/queries/cms-query-options';
import { SectionEditor } from './SectionEditor';
import { PageMenuLinksPanel } from './PageMenuLinksPanel';
import { ContentPageEditorDialogs } from './ContentPageEditorDialogs';
import { cmsConflict, DUPLICATE_PATH_MESSAGE } from './content-page-errors';
import { focusDocumentLocation, issuesBySection, publishBlockers } from './content-page-issues';
import { contentPageDraftFormSchema, contentPageDraftValidationLabels } from './content-page-form-validation';
import {
  MENUS_ROUTE, draftOf, fieldValues, isLongIntro, later, menuNoteOf, sameDraft,
  type Draft, type PendingAction, type SaveContext,
} from './content-page-editor-helpers';
import { useContentPageSections } from './use-content-page-sections';
import { useContentPageMutations } from './use-content-page-mutations';
import { ContentPageEditorBanners } from './ContentPageEditorBanners';

export interface ContentPageEditorHandle {
  save: () => Promise<void>;
}

interface ContentPageEditorProps {
  contsSn: number;
  onDirtyChange: (dirty: boolean) => void;
  /** 초안 삭제·페이지 파기로 페이지가 없어진 뒤 부른다(ADR-0042). 목록이 고른 페이지를 비우고 다시 읽는다. */
  onDeleted?: () => void;
}

/** 콘텐츠 페이지 하나의 초안 편집(ADR-0039·ADR-0042). */
export const ContentPageEditor = React.forwardRef<ContentPageEditorHandle, ContentPageEditorProps>(
  function ContentPageEditor({ contsSn, onDirtyChange, onDeleted }, ref) {
    const { user } = useAuth();
    const canUpdate = canPermission(user, 'CMS_UPDATE');
    const canPublish = canPermission(user, 'CMS_PUBLISH');
    const canHome = canPermission(user, 'CMS_HOME_UPDATE');
    const canUpload = canPermission(user, 'FILE_UPLOAD');
    const canPurge = canPermission(user, 'CMS_PURGE');
    const canAddMenu = canAddScreensToMenus(user) && canOpenPage(user, MENUS_ROUTE);
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const confirm = useConfirm();
    const detail = useQuery(cmsQueryOptions.detail(contsSn));
    const home = useQuery(cmsQueryOptions.home());
    const { menuSource, groupSource, retry: retryMenus } = useMenuAccessSources({
      canReadMenus: canPermission(user, 'MENU_READ'),
      canReadGroups: canPermission(user, 'AUTHRT_READ'),
    });

    const [session, setSession] = React.useState<{ contsSn: number; baseline: CmsPageDetail; draft: Draft } | null>(null);
    const [conflict, setConflict] = React.useState(false);
    const [announcement, setAnnouncement] = React.useState('');
    const [dialog, setDialog] = React.useState<'preview' | 'publish' | 'revisions' | 'purge' | null>(null);
    const [pending, setPending] = React.useState<PendingAction | null>(null);
    const [draftCheck, setDraftCheck] = React.useState(false);
    const [publishCheck, setPublishCheck] = React.useState(false);
    const [deleted, setDeleted] = React.useState(false);
    const pendingRef = React.useRef(false);
    const rootRef = React.useRef<HTMLDivElement>(null);
    const infoFormRef = React.useRef<HTMLFormElement>(null);
    const validation = useManualFormValidation(contentPageDraftFormSchema, {
      labels: contentPageDraftValidationLabels,
      form: () => infoFormRef.current,
    });

    const activeSession = session?.contsSn === contsSn ? session : null;
    const baseline = activeSession?.baseline ?? detail.data ?? null;
    const draft = activeSession?.draft ?? (baseline ? draftOf(baseline) : null);

    // 이미 열린 세션에 편집이 없을 때 외부 detail 갱신(다시 불러오기 등)만 효과로 동기화해 렌더 중 setState 를 없앤다.
    React.useEffect(() => {
      if (!detail.data) return;
      setSession((prev) => {
        if (!prev || prev.contsSn !== contsSn || prev.baseline === detail.data) return prev;
        if (!sameDraft(prev.draft, draftOf(prev.baseline))) return prev;
        return { contsSn, baseline: detail.data, draft: draftOf(detail.data) };
      });
    }, [contsSn, detail.data]);

    const updateDraft = React.useCallback((updater: (current: Draft) => Draft) => {
      setSession((prev) => {
        const base = prev && prev.contsSn === contsSn ? prev.baseline : detail.data;
        if (!base) return prev;
        const currentDraft = prev && prev.contsSn === contsSn ? prev.draft : draftOf(base);
        return { contsSn, baseline: base, draft: updater(currentDraft) };
      });
    }, [contsSn, detail.data]);

    const pagePath = baseline?.contsPathNm ?? '';
    const menuLinks = React.useMemo(() => (menuSource === null || groupSource === null || pagePath === ''
      ? null : findCmsPageMenuLinks(pagePath, menuSource, groupSource)), [pagePath, menuSource, groupSource]);
    const archived = baseline?.status === 'ARCHIVED';
    const readOnly = !canUpdate || archived;
    const dirty = !deleted && Boolean(draft && baseline && !sameDraft(draft, draftOf(baseline)));
    React.useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
    useUnsavedChanges(() => ({ dirty, pending: pending !== null }));

    const announce = (message: string) => setAnnouncement(message);
    const sections = draft?.document.sections ?? [];
    const sectionHandlers = useContentPageSections({
      sections, document: draft?.document ?? null, rootRef, updateDraft, announce, toast, confirm,
    });

    const finishRemoval = (message: string) => {
      setDeleted(true);
      toast(message, 'success');
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: cmsKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: cmsKeys.home() }),
        queryClient.invalidateQueries({ queryKey: cmsKeys.homeIntro() }),
        queryClient.invalidateQueries({ queryKey: [...cmsKeys.all, 'published'] }),
      ]);
      onDeleted?.();
    };

    const showDraftProblems = (value: Draft) => {
      const fields = validation.validate(fieldValues(value));
      const normalized = normalizeCmsDocument(value.document, 'draft');
      if (normalized.ok) return;
      setDraftCheck(true);
      if (normalized.location.section === undefined) {
        toast(`본문을 저장하지 못했습니다. ${normalized.error}. 입력한 내용은 그대로 있습니다.`, 'error');
        return;
      }
      if (fields) later(() => { focusDocumentLocation(rootRef.current, normalized.location); });
    };

    const mutations = useContentPageMutations({
      contsSn, baseline, draft, dirty, pagePath, rootRef, pendingRef,
      setSession, updateDraft, setPending, setConflict, setDraftCheck, setPublishCheck,
      setDialog, validation, announce, toast, confirm,
    });

    const performSave = async (base: CmsPageDetail, value: Draft, context: SaveContext): Promise<CmsPageDetail | null> => {
      if (pendingRef.current) return null;
      pendingRef.current = true;
      setPending(context === 'overwrite' ? 'overwrite' : 'save');
      try {
        if (context === 'overwrite') {
          const prepared = await mutations.prepareOverwrite();
          if (!prepared) return null;
          base = prepared.latest;
          value = prepared.value;
        }
        const fields = contentPageDraftFormSchema.safeParse(fieldValues(value));
        const normalized = normalizeCmsDocument(value.document, 'draft');
        if (!fields.success || !normalized.ok) {
          if (context === 'publish') {
            setDialog(null);
            later(() => showDraftProblems(value), true);
            toast('초안을 저장하지 못해 게시하지 않았습니다. 표시한 곳을 고친 뒤 다시 게시해 주세요.', 'error');
          } else showDraftProblems(value);
          return null;
        }
        const next = await cmsService.saveDraft(contsSn, { ...fields.data, document: normalized.document, version: base.version ?? 0 });
        setDraftCheck(false);
        validation.setFormErrors({}, false);
        await mutations.accept(next, context === 'publish' ? null
          : context === 'overwrite' ? '내 변경으로 덮어써 초안을 저장했습니다. 게시본은 바뀌지 않았습니다.'
            : '초안을 저장했습니다. 게시본은 바뀌지 않았습니다.', value);
        return next;
      } catch (error) {
        const report = () => {
          const notPublished = '초안을 저장하지 못해 게시하지 않았습니다.';
          const conflictKind = cmsConflict(error);
          if (conflictKind === 'concurrent') { setConflict(true); return; }
          const fieldErrors = extractFieldErrors(error);
          if (conflictKind === 'duplicate-path') validation.setFormErrors({ contsPathNm: DUPLICATE_PATH_MESSAGE });
          else if (fieldErrors) validation.setFormErrors(fieldErrors);
          else {
            toast(extractErrorMessage(error, context === 'publish'
              ? `${notPublished} 입력한 내용은 그대로 있습니다.` : '초안을 저장하지 못했습니다. 입력한 내용은 그대로 있습니다.'), 'error');
            return;
          }
          if (context === 'publish') toast(`${notPublished} 표시한 칸을 고친 뒤 다시 게시해 주세요.`, 'error');
        };
        if (context === 'publish') { setDialog(null); later(report, true); }
        else report();
        return null;
      } finally {
        pendingRef.current = false;
        setPending(null);
      }
    };

    const saveDraft = async () => {
      if (pendingRef.current || !draft || !baseline || readOnly || !dirty) return;
      await performSave(baseline, draft, 'editor');
    };
    React.useImperativeHandle(ref, () => ({ save: saveDraft }));

    const handleOverwriteAfterConflict = async () => {
      if (!draft || !baseline || readOnly) return;
      await performSave(baseline, draft, 'overwrite');
    };

    if (detail.isError && !deleted) {
      return <p role="alert" className="text-[length:var(--font-size-body)] text-destructive-emphasis">페이지를 불러오지 못했습니다.</p>;
    }
    if (deleted) {
      return <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">이 페이지는 없어졌습니다. 목록에서 다른 페이지를 고르세요.</p>;
    }
    if (!baseline || !draft) {
      return <div className="h-64 animate-pulse rounded-md bg-muted" aria-label="페이지를 불러오는 중" />;
    }

    const deletePage = async () => {
      if (pendingRef.current) return;
      const name = baseline.contsTtl || '이 페이지';
      const ok = await confirm({
        title: '페이지 삭제',
        message: `‘${name}’ 페이지를 지웁니다. 저장한 초안과 이 페이지에 올린 이미지·내려받기 파일도 함께 지워지고 되살릴 수 없습니다. `
          + `한 번도 게시하지 않아 사용자에게 보인 적은 없습니다.${dirty ? ' 이 화면에서 저장하지 않은 변경도 함께 버려집니다.' : ''}`,
        confirmText: '페이지 삭제', variant: 'destructive',
      });
      if (!ok || pendingRef.current) return;
      pendingRef.current = true;
      setPending('delete');
      try {
        await cmsService.deleteDraftPage(contsSn, baseline.version ?? 0);
        finishRemoval('페이지를 지웠습니다.');
      } catch (error) {
        if (cmsConflict(error) === 'concurrent') setConflict(true);
        else toast(extractErrorMessage(error, '페이지를 지우지 못했습니다. 페이지와 입력한 내용은 그대로 있습니다.'), 'error');
      } finally {
        pendingRef.current = false;
        setPending(null);
      }
    };

    const toggleHome = async () => {
      if (pendingRef.current) return;
      const isHomeNow = home.data?.contsSn === contsSn;
      const current = home.data?.contsSn ? home.data.contsTtl : undefined;
      const ok = await confirm(isHomeNow
        ? {
          title: '업무 홈 소개에서 내리기',
          message: '업무 홈을 볼 수 있는 모든 사용자의 업무 홈 맨 위에서 이 페이지가 사라집니다. 페이지 게시는 그대로입니다.',
          confirmText: '내리기',
        }
        : {
          title: '업무 홈 소개로 보이기',
          message: `업무 홈을 볼 수 있는 모든 사용자의 업무 홈 맨 위에 이 페이지의 게시본이 보입니다.${current ? ` 지금 보이는 ‘${current}’은(는) 내려갑니다.` : ''}`
            + `${isLongIntro(baseline.document) ? ' 영역이 많거나 이미지가 있어 업무 홈의 카드가 아래로 밀릴 수 있습니다.' : ''} 업무 홈의 다른 내용은 그대로입니다.`,
          confirmText: '업무 홈에 보이기',
        });
      if (!ok || pendingRef.current) return;
      pendingRef.current = true;
      setPending('home');
      try {
        await cmsService.updateHome(isHomeNow ? null : contsSn, home.data?.version ?? 0);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: cmsKeys.lists() }),
          queryClient.invalidateQueries({ queryKey: cmsKeys.home() }),
          queryClient.invalidateQueries({ queryKey: cmsKeys.revisions(contsSn) }),
          queryClient.invalidateQueries({ queryKey: cmsKeys.homeIntro() }),
          queryClient.invalidateQueries({ queryKey: [...cmsKeys.all, 'published'] }),
        ]);
        toast(isHomeNow ? '업무 홈 소개에서 내렸습니다.' : '업무 홈 맨 위에 이 페이지가 보입니다.', 'success');
      } catch (error) {
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        if (status === 409) {
          await queryClient.invalidateQueries({ queryKey: cmsKeys.home() });
          toast('다른 사람이 업무 홈 소개를 먼저 바꿨습니다. 최신 상태를 다시 읽었습니다.', 'error');
        } else {
          toast(extractErrorMessage(error, '업무 홈 소개를 바꾸지 못했습니다.'), 'error');
        }
      } finally {
        pendingRef.current = false;
        setPending(null);
      }
    };

    const published = baseline.status === 'PUBLISHED';
    const isHome = home.data?.contsSn === contsSn;
    const busy = pending !== null;
    const revisionCount = baseline.revisionCount ?? 0;
    const menuNote = menuNoteOf(menuLinks);
    const menuState = menuLinks === null ? null : generalMenuState(menuLinks);
    const handleUnpublish = () => void mutations.changeState('unpublish', version => cmsService.unpublish(contsSn, version), {
      title: '게시 중지',
      message: `사용자는 주소로 들어와도 이 페이지를 볼 수 없게 됩니다.${isHome ? ' 업무 홈 소개에서도 내려갑니다.' : ''} ${menuNote} 초안과 게시 이력은 남습니다.`,
      confirmText: '게시 중지',
    });
    const handleArchive = () => void mutations.changeState('archive', version => cmsService.archive(contsSn, version), {
      title: '보관', message: `기본 목록에서 정리합니다. 보관 목록에서 다시 해제할 수 있습니다. ${menuNote}`, confirmText: '보관',
    });
    const handleUnarchive = () => void mutations.changeState('unarchive', version => cmsService.unarchive(contsSn, version));
    const stateActions = [
      canPublish && published, canPublish && !published && !archived,
      canPublish && archived, canUpdate && revisionCount === 0, canPurge && !published && revisionCount > 0,
    ].some(Boolean);
    const draftResult = draftCheck ? normalizeCmsDocument(draft.document, 'draft') : null;
    const liveIssues: CmsDocumentIssue[] = draftResult && !draftResult.ok
      ? [{ ...draftResult.location, message: draftResult.error }]
      : publishCheck && !readOnly ? publishBlockers(draft.document) : [];
    const sectionIssues = issuesBySection(liveIssues);

    return (
      <div ref={rootRef} className="space-y-4">
        <div aria-live="polite" role="status" className="sr-only">{announcement}</div>

        <ContentPageEditorBanners
          baseline={baseline} published={published} archived={archived} dirty={dirty} readOnly={readOnly}
          busy={busy} isHome={isHome} homeLoading={home.isLoading} conflict={conflict} pending={pending}
          revisionCount={revisionCount} pagePath={pagePath} menuState={menuState}
          canHome={canHome} canAddMenu={canAddMenu} onAddToMenu={mutations.addToMenu}
          handleToggleHome={() => void toggleHome()} onOpenRevisions={() => setDialog('revisions')}
          handleReloadAfterConflict={() => void mutations.reloadAfterConflict()}
          handleOverwriteAfterConflict={handleOverwriteAfterConflict}
        />

        {stateActions && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="페이지 상태">
            {canPublish && published && (
              <Button type="button" variant="ghost" disabled={busy} aria-busy={pending === 'unpublish'}
                onClick={handleUnpublish}>게시 중지</Button>
            )}
            {canPublish && !published && !archived && (
              <Button type="button" variant="ghost" disabled={busy || dirty} aria-busy={pending === 'archive'}
                onClick={handleArchive}>보관</Button>
            )}
            {canPublish && archived && (
              <Button type="button" variant="outline" disabled={busy} aria-busy={pending === 'unarchive'}
                onClick={handleUnarchive}>보관 해제</Button>
            )}
            {canUpdate && revisionCount === 0 && (
              <Button type="button" variant="ghost" className="text-destructive-emphasis" disabled={busy} aria-busy={pending === 'delete'}
                onClick={() => void deletePage()}>
                <Trash2 size={16} aria-hidden="true" /> 페이지 삭제
              </Button>
            )}
            {canPurge && !published && revisionCount > 0 && (
              <Button type="button" variant="ghost" className="text-destructive-emphasis" disabled={busy} onClick={() => setDialog('purge')}>
                <Trash2 size={16} aria-hidden="true" /> 영구 파기
              </Button>
            )}
          </div>
        )}

        <div role="group" aria-label="저장과 게시"
          className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-2 border-b border-border bg-card px-1 py-2">
          <Button type="button" onClick={saveDraft} disabled={readOnly || !dirty || busy} aria-busy={pending === 'save'}>
            {pending === 'save' ? '저장 중…' : '초안 저장'}
          </Button>
          <Button type="button" variant="outline" onClick={() => setDialog('preview')}>
            <Eye size={16} aria-hidden="true" /> 미리보기
          </Button>
          {canPublish && !archived && (
            <Button type="button" variant="outline" onClick={() => setDialog('publish')} disabled={busy}>
              <Send size={16} aria-hidden="true" /> 게시하기
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => setDialog('revisions')} disabled={revisionCount === 0}>
            <History size={16} aria-hidden="true" /> 게시 이력 {revisionCount}
          </Button>
          {dirty && !readOnly && (
            <Button type="button" variant="ghost" onClick={mutations.discard} disabled={busy}>변경 버리기</Button>
          )}
        </div>
        {canUpdate && !canPublish && !archived && (
          <p className="text-sm text-muted-foreground">게시는 콘텐츠 게시 권한자가 합니다. 저장한 초안은 목록의 ‘게시 대기’에 보입니다.</p>
        )}

        <FormErrorSummary errors={validation.errors} labels={contentPageDraftValidationLabels} onNavigate={validation.focusError} />
        <form ref={infoFormRef} noValidate onSubmit={(event) => event.preventDefault()}>
          <fieldset disabled={readOnly} className="grid gap-3 md:grid-cols-2">
            <legend className="sr-only">페이지 정보</legend>
            <label className="flex flex-col gap-1 text-sm text-muted-foreground md:col-span-2">
              페이지 제목 <span className="sr-only">(필수)</span>
              <Input {...validation.fieldProps('contsTtl')} value={draft.contsTtl} maxLength={256} required
                onChange={(event) => { validation.clearError('contsTtl'); updateDraft((current) => ({ ...current, contsTtl: event.target.value })); }} />
              {validation.errors.contsTtl ? <p {...validation.messageProps('contsTtl')} className="text-sm text-destructive-emphasis" /> : null}
            </label>
            <label className="flex flex-col gap-1 text-sm text-muted-foreground">
              주소
              <div className="flex items-center gap-1">
                <span aria-hidden="true" className="text-foreground">/pages/</span>
                <Input {...validation.fieldProps('contsPathNm')} value={draft.contsPathNm} maxLength={100}
                  disabled={readOnly || baseline.pathLocked === true}
                  aria-describedby={[validation.fieldProps('contsPathNm')['aria-describedby'], 'cms-path-help'].filter(Boolean).join(' ')}
                  onChange={(event) => { validation.clearError('contsPathNm'); updateDraft((current) => ({ ...current, contsPathNm: event.target.value.toLowerCase() })); }} />
              </div>
              <span id="cms-path-help" className="text-sm text-muted-foreground">
                {baseline.pathLocked ? '게시한 적이 있어 주소를 바꿀 수 없습니다(메뉴와 공유한 링크를 지킵니다).' : '영문 소문자·숫자·하이픈. 처음 게시하면 고정됩니다.'}
              </span>
              {validation.errors.contsPathNm ? <p {...validation.messageProps('contsPathNm')} className="text-sm text-destructive-emphasis" /> : null}
            </label>
            <label className="flex flex-col gap-1 text-sm text-muted-foreground">
              요약(제목 아래에 보임, 선택)
              <Textarea {...validation.fieldProps('contsExpln')} value={draft.contsExpln} maxLength={4000} rows={2}
                onChange={(event) => { validation.clearError('contsExpln'); updateDraft((current) => ({ ...current, contsExpln: event.target.value })); }} />
              {validation.errors.contsExpln ? <p {...validation.messageProps('contsExpln')} className="text-sm text-destructive-emphasis" /> : null}
            </label>
          </fieldset>
        </form>

        <div className="space-y-3">
          <h3 className="text-base font-semibold text-foreground">본문 영역 <span className="text-sm font-normal text-muted-foreground">· {sections.length}개</span></h3>
          {sections.map((section, index) => (
            <SectionEditor key={section.id} section={section} index={index} total={sections.length} readOnly={readOnly} canUpload={canUpload}
              issues={sectionIssues.get(index)} onChange={sectionHandlers.updateSection}
              onLayoutChange={(layout) => sectionHandlers.changeLayout(index, layout)} onMove={(direction) => sectionHandlers.moveSection(index, direction)}
              onRemove={() => void sectionHandlers.removeSection(index)} onNotice={(message) => toast(message, 'info')}
              onInsertBelow={(layout) => sectionHandlers.insertBelow(index, layout)} onDuplicate={() => sectionHandlers.duplicateSection(index)} />
          ))}
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="영역 더하기">
              <span className="text-sm text-muted-foreground">영역 더하기</span>
              {(Object.keys(CMS_LAYOUT_LABELS) as CmsLayout[]).map((layout) => (
                <Button key={layout} type="button" variant="outline" size="sm" disabled={sections.length >= 50} onClick={() => sectionHandlers.addSection(layout)}>
                  <Plus size={14} aria-hidden="true" /> {CMS_LAYOUT_LABELS[layout]}
                </Button>
              ))}
            </div>
          )}
          <p className="text-sm text-muted-foreground">좁은 화면에서는 영역 순서, 그 안에서는 왼쪽 칸부터 한 줄로 보입니다.</p>
        </div>

        {pagePath && (
          <PageMenuLinksPanel contsPathNm={pagePath} title={baseline.contsTtl ?? pagePath} links={menuLinks}
            menuSource={menuSource} groupSource={groupSource} retry={retryMenus} />
        )}

        <ContentPageEditorDialogs dialog={dialog} contsSn={contsSn} baseline={baseline} draft={draft} dirty={dirty}
          isHome={isHome} readOnly={readOnly} canPurge={canPurge} pagePath={pagePath} revisionCount={revisionCount}
          menuState={menuState} menuNote={menuNote} pendingRef={pendingRef} queryClient={queryClient}
          setDialog={setDialog} setPublishCheck={setPublishCheck} setConflict={setConflict}
          performSave={performSave} accept={mutations.accept} onGoToIssue={mutations.goToIssue}
          onLoadRevision={mutations.loadRevision} onFinishRemoval={finishRemoval} />
      </div>
    );
  },
);
