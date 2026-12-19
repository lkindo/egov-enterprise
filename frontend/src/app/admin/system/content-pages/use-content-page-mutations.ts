import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { handOffScreen } from '@/lib/navigation/target-handoff';
import { cmsPageRoute } from '@/lib/cms/page-menu-links';
import { focusDocumentLocation } from './content-page-issues';
import { cmsService, type CmsPageDetail } from '@/services/business/cms/CmsService';
import { cmsKeys, cmsQueryOptions } from '@/queries/cms-query-options';
import type { CmsDocumentLocation } from '@/lib/cms/document';
import type { useManualFormValidation } from '@/hooks/useManualFormValidation';
import type { LoadableRevision } from './RevisionsDialog';
import {
  MENUS_ROUTE,
  STATE_MESSAGES,
  draftOf,
  later,
  sameDraft,
  type Draft,
  type PendingAction,
} from './content-page-editor-helpers';

interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  variant?: 'destructive';
}

interface UseContentPageMutationsOptions {
  contsSn: number;
  baseline: CmsPageDetail | null;
  draft: Draft | null;
  dirty: boolean;
  pagePath: string;
  rootRef: MutableRefObject<HTMLDivElement | null>;
  pendingRef: MutableRefObject<boolean>;
  setSession: Dispatch<SetStateAction<{ contsSn: number; baseline: CmsPageDetail; draft: Draft } | null>>;
  updateDraft: (updater: (current: Draft) => Draft) => void;
  setPending: Dispatch<SetStateAction<PendingAction | null>>;
  setConflict: Dispatch<SetStateAction<boolean>>;
  setDraftCheck: Dispatch<SetStateAction<boolean>>;
  setPublishCheck: Dispatch<SetStateAction<boolean>>;
  setDialog: Dispatch<SetStateAction<'preview' | 'publish' | 'revisions' | 'purge' | null>>;
  validation: Pick<ReturnType<typeof useManualFormValidation>, 'setFormErrors'>;
  announce: (message: string) => void;
  toast: (message: string, type?: 'success' | 'error' | 'info' | 'loading') => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

export function useContentPageMutations({
  contsSn,
  baseline,
  draft,
  dirty,
  pagePath,
  rootRef,
  pendingRef,
  setSession,
  updateDraft,
  setPending,
  setConflict,
  setDraftCheck,
  setPublishCheck,
  setDialog,
  validation,
  announce,
  toast,
  confirm,
}: UseContentPageMutationsOptions) {
  const queryClient = useQueryClient();
  const router = useRouter();

  const refresh = async (next?: CmsPageDetail) => {
    if (next) queryClient.setQueryData(cmsKeys.detail(contsSn), next);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: cmsKeys.lists() }),
      queryClient.invalidateQueries({ queryKey: cmsKeys.home() }),
      queryClient.invalidateQueries({ queryKey: cmsKeys.revisions(contsSn) }),
      queryClient.invalidateQueries({ queryKey: cmsKeys.homeIntro() }),
      queryClient.invalidateQueries({ queryKey: [...cmsKeys.all, 'published'] }),
    ]);
  };

  const accept = async (next: CmsPageDetail, message: string | null, sent: Draft) => {
    setConflict(false);
    setSession((prev) => {
      const currentDraft = prev && prev.contsSn === contsSn ? prev.draft : draftOf(next);
      return {
        contsSn,
        baseline: next,
        draft: !sameDraft(currentDraft, sent) ? currentDraft : draftOf(next),
      };
    });
    await refresh(next);
    if (message) toast(message, 'success');
  };

  const changeState = async (
    action: 'unpublish' | 'archive' | 'unarchive',
    question?: { title: string; message: string; confirmText: string },
  ) => {
    if (!baseline || pendingRef.current) return;
    if (question && !(await confirm({ ...question, variant: action === 'unpublish' ? 'destructive' : undefined }))) return;
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(action);
    const version = baseline.version ?? 0;
    try {
      const next = action === 'unpublish' ? await cmsService.unpublish(contsSn, version)
        : action === 'archive' ? await cmsService.archive(contsSn, version)
          : await cmsService.unarchive(contsSn, version);
      await accept(next, STATE_MESSAGES[action], draftOf(next));
    } catch (error) {
      if (error && typeof error === 'object' && 'response' in error) {
        const status = (error as { response?: { status?: number } }).response?.status;
        if (status === 409) {
          setConflict(true);
          return;
        }
      }
      toast(extractErrorMessage(error, '상태를 바꾸지 못했습니다.'), 'error');
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const discard = async () => {
    if (!baseline) return;
    const ok = await confirm({ title: '변경 버리기', message: '저장하지 않은 변경을 모두 버리고 저장된 초안으로 되돌립니다.', confirmText: '변경 버리기', variant: 'destructive' });
    if (!ok) return;
    setConflict(false);
    setDraftCheck(false);
    setPublishCheck(false);
    validation.setFormErrors({}, false);
    setSession({ contsSn, baseline, draft: draftOf(baseline) });
    announce('저장된 초안으로 되돌렸습니다.');
  };

  /** 최신 상세를 서버에서 다시 읽는다. 실패하면 알리고 null. */
  const fetchLatest = async () => {
    try {
      return await queryClient.fetchQuery({ ...cmsQueryOptions.detail(contsSn), staleTime: 0 });
    } catch (error) {
      toast(extractErrorMessage(error, '최신 내용을 불러오지 못했습니다. 이 화면의 입력은 그대로 있습니다. 다시 시도해 주세요.'), 'error');
      return null;
    }
  };

  // 바꾼 것이 없으면 묻지 않는다 — 버릴 것이 없다.
  const reloadAfterConflict = async () => {
    if (dirty && !(await confirm({
      title: '최신 내용 불러오기',
      message: '이 화면에서 바꾼 내용을 버리고 다른 사람이 저장한 최신 초안을 불러옵니다.',
      confirmText: '변경 버리고 불러오기',
      variant: 'destructive',
    }))) return;
    const latest = await fetchLatest();
    if (!latest) return;
    setConflict(false);
    setDraftCheck(false);
    setPublishCheck(false);
    validation.setFormErrors({}, false);
    setSession({ contsSn, baseline: latest, draft: draftOf(latest) });
    announce('최신 초안을 불러왔습니다.');
  };

  // 최신 버전을 읽어 그 버전으로 이 화면의 초안을 다시 저장한다 — 다른 사람이 저장한 초안은 버려진다(게시본은 그대로다).
  const prepareOverwrite = async () => {
    if (!draft) return;
    const ok = await confirm({
      title: '내 변경으로 덮어쓰기',
      message: '다른 사람이 저장한 초안을 버리고 이 화면의 내용으로 초안을 다시 저장합니다. 게시본은 바뀌지 않습니다.',
      confirmText: '내 변경으로 덮어쓰기',
      variant: 'destructive',
    });
    if (!ok) return;
    const latest = await fetchLatest();
    if (!latest) return;
    // 그사이 처음 게시돼 주소가 고정됐으면 내가 바꾼 주소는 저장할 수 없다 — 고정된 주소로 되돌리고 나머지 변경으로 덮어쓴다.
    let value = draft;
    if (latest.pathLocked && latest.contsPathNm && draft.contsPathNm !== latest.contsPathNm) {
      value = { ...draft, contsPathNm: latest.contsPathNm };
      toast('그사이 게시돼 주소가 고정됐습니다. 주소는 게시된 주소로 되돌리고 나머지 변경으로 덮어씁니다.', 'info');
    }
    // 확인한 초안만 전송하고, 최신 버전을 기다리는 사이 입력한 내용은 편집기에 남긴다.
    setSession((prev) => {
      const current = prev?.contsSn === contsSn ? prev.draft : value;
      const retained = latest.pathLocked && latest.contsPathNm ? { ...current, contsPathNm: latest.contsPathNm } : current;
      return { contsSn, baseline: latest, draft: retained };
    });
    return { latest, value };
  };

  const loadRevision = async (revision: LoadableRevision) => {
    if (dirty && !(await confirm({
      title: '게시본 불러오기',
      message: `저장하지 않은 변경을 버리고 편집 중인 초안을 게시본 v${revision.revisionNumber}의 내용으로 바꿉니다. 저장하기 전에는 사용자 화면이 바뀌지 않습니다.`,
      confirmText: '변경 버리고 불러오기',
      variant: 'destructive',
    }))) return;
    setDialog(null);
    setDraftCheck(false);
    validation.setFormErrors({}, false);
    updateDraft((current) => ({
      ...current,
      contsTtl: revision.contsTtl ?? current.contsTtl,
      contsExpln: revision.contsExpln ?? '',
      document: revision.document,
    }));
    toast(`게시본 v${revision.revisionNumber}을 편집기로 불러왔습니다. 저장하면 새 초안이 되고, 게시하기 전에는 사용자 화면이 바뀌지 않습니다.`, 'info');
  };

  const goToIssue = (location: CmsDocumentLocation) => {
    setDialog(null);
    setPublishCheck(true);
    later(() => { focusDocumentLocation(rootRef.current, location); }, true);
  };

  const addToMenu = () => {
    if (!baseline) return;
    const label = baseline.publishedRevision?.contsTtl ?? baseline.contsTtl ?? null;
    if (!handOffScreen({ route: cmsPageRoute(pagePath), label })) {
      toast('메뉴 관리로 넘기지 못했습니다. 메뉴 관리에서 이 페이지 주소를 직접 등록해 주세요.', 'error');
      return;
    }
    router.push(MENUS_ROUTE);
  };

  return {
    accept,
    changeState,
    discard,
    reloadAfterConflict,
    prepareOverwrite,
    loadRevision,
    goToIssue,
    addToMenu,
  };
}
