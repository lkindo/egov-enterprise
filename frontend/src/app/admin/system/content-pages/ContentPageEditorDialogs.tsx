import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { cmsKeys } from '@/queries/cms-query-options';
import type { CmsPageDetail } from '@/services/business/cms/CmsService';
import type { CmsDocumentLocation } from '@/lib/cms/document';
import type { generalMenuState } from '@/lib/navigation/route-menu-links';
import { PreviewDialog } from './PreviewDialog';
import { PublishDialog } from './PublishDialog';
import { RevisionsDialog, type LoadableRevision } from './RevisionsDialog';
import { PurgePageDialog } from './PurgeDialogs';
import { draftOf, type Draft, type SaveContext } from './content-page-editor-helpers';

interface ContentPageEditorDialogsProps {
  dialog: 'preview' | 'publish' | 'revisions' | 'purge' | null;
  contsSn: number;
  baseline: CmsPageDetail;
  draft: Draft;
  dirty: boolean;
  isHome: boolean;
  readOnly: boolean;
  canPurge: boolean;
  pagePath: string;
  revisionCount: number;
  menuState: ReturnType<typeof generalMenuState> | null;
  menuNote: string;
  pendingRef: MutableRefObject<boolean>;
  queryClient: QueryClient;
  setDialog: Dispatch<SetStateAction<'preview' | 'publish' | 'revisions' | 'purge' | null>>;
  setPublishCheck: Dispatch<SetStateAction<boolean>>;
  setConflict: Dispatch<SetStateAction<boolean>>;
  performSave: (base: CmsPageDetail, value: Draft, context: SaveContext) => Promise<CmsPageDetail | null>;
  accept: (next: CmsPageDetail, message: string | null, sent: Draft) => Promise<void>;
  onGoToIssue: (location: CmsDocumentLocation) => void;
  onLoadRevision: (revision: LoadableRevision) => Promise<void>;
  onFinishRemoval: (message: string) => void;
}

export function ContentPageEditorDialogs({
  dialog,
  contsSn,
  baseline,
  draft,
  dirty,
  isHome,
  readOnly,
  canPurge,
  pagePath,
  revisionCount,
  menuState,
  menuNote,
  pendingRef,
  queryClient,
  setDialog,
  setPublishCheck,
  setConflict,
  performSave,
  accept,
  onGoToIssue,
  onLoadRevision,
  onFinishRemoval,
}: ContentPageEditorDialogsProps) {
  if (dialog === 'preview') {
    return <PreviewDialog draft={draft} onClose={() => setDialog(null)} />;
  }
  if (dialog === 'publish') {
    return (
      <PublishDialog
        contsSn={contsSn}
        baseline={baseline}
        draft={draft}
        dirty={dirty}
        isHome={isHome}
        canEdit={!readOnly}
        onClose={() => setDialog(null)}
        onSaveDraft={async () => {
          if (pendingRef.current || readOnly) return null;
          return dirty ? performSave(baseline, draft, 'publish') : baseline;
        }}
        onPublished={(next) => {
          setDialog(null);
          setPublishCheck(false);
          const number = next.publishedRevision?.revisionNumber;
          void accept(next, `게시했습니다. 로그인 사용자는 이제 주소와 안내 페이지 목록에서 v${number ?? ''} 게시본을 봅니다.`
            + `${menuState === 'pass' ? '' : ' 사이드바에서 찾게 하려면 메뉴에 연결하세요.'}`, draftOf(next));
        }}
        onConflict={() => { setDialog(null); setConflict(true); }}
        onGoToIssue={onGoToIssue}
      />
    );
  }
  if (dialog === 'revisions') {
    return (
      <RevisionsDialog
        contsSn={contsSn}
        version={baseline.version ?? 0}
        readOnly={readOnly}
        canPurge={canPurge}
        onClose={() => setDialog(null)}
        onLoad={(revision) => void onLoadRevision(revision)}
        onPurged={(next, number) => {
          void queryClient.invalidateQueries({ queryKey: [...cmsKeys.all, 'revision', contsSn] });
          void accept(next, `게시본 v${number}을 파기했습니다. 뒤에 게시한 본의 번호는 하나씩 당겨집니다.`, draftOf(next));
        }}
        onConflict={() => { setDialog(null); setConflict(true); }}
      />
    );
  }
  if (dialog === 'purge') {
    return (
      <PurgePageDialog
        contsSn={contsSn}
        contsPathNm={pagePath}
        version={baseline.version ?? 0}
        revisionCount={revisionCount}
        dirty={dirty}
        menuNote={menuNote}
        onClose={() => setDialog(null)}
        onPurged={() => { setDialog(null); onFinishRemoval('페이지를 파기했습니다.'); }}
        onConflict={() => { setDialog(null); setConflict(true); }}
      />
    );
  }
  return null;
}
