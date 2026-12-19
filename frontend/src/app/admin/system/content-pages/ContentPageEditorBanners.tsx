import { History, Home } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { CmsPageDetail } from '@/services/business/cms/CmsService';
import type { generalMenuState } from '@/lib/navigation/route-menu-links';
import { PageNextSteps } from './PageNextSteps';
import { statusLabel } from './content-page-status';
import type { PendingAction } from './content-page-editor-helpers';

interface ContentPageEditorBannersProps {
  baseline: CmsPageDetail;
  published: boolean;
  archived: boolean;
  dirty: boolean;
  readOnly: boolean;
  busy: boolean;
  isHome: boolean;
  homeLoading: boolean;
  conflict: boolean;
  pending: PendingAction | null;
  revisionCount: number;
  pagePath: string;
  menuState: ReturnType<typeof generalMenuState> | null;
  canHome: boolean;
  canAddMenu: boolean;
  onAddToMenu: () => void;
  handleToggleHome: () => void;
  onOpenRevisions: () => void;
  handleReloadAfterConflict: () => void;
  handleOverwriteAfterConflict: () => void;
}

export function ContentPageEditorBanners({
  baseline,
  published,
  archived,
  dirty,
  readOnly,
  busy,
  isHome,
  homeLoading,
  conflict,
  pending,
  revisionCount,
  pagePath,
  menuState,
  canHome,
  canAddMenu,
  onAddToMenu,
  handleToggleHome,
  onOpenRevisions,
  handleReloadAfterConflict,
  handleOverwriteAfterConflict,
}: ContentPageEditorBannersProps) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={published ? 'default' : 'secondary'}>{statusLabel(baseline.status)}</Badge>
        {published && baseline.unpublishedChanges && <Badge variant="outline">게시본과 다른 저장 초안</Badge>}
        {dirty && <Badge variant="outline">저장하지 않은 변경</Badge>}
        {isHome && <Badge variant="outline"><Home size={12} aria-hidden="true" /> 업무 홈 소개</Badge>}
        <span className="text-sm text-muted-foreground">
          {baseline.publishedRevision
            ? `지금 사용자에게 보이는 게시본 v${baseline.publishedRevision.revisionNumber}`
            : '사용자에게 보이는 게시본이 없습니다'}
        </span>
      </div>

      {published && pagePath && (
        <PageNextSteps
          contsPathNm={pagePath}
          menuState={menuState}
          canAddMenu={canAddMenu}
          onAddToMenu={onAddToMenu}
          home={canHome ? { isHome, pending: pending === 'home', disabled: busy || homeLoading, onToggle: handleToggleHome } : null}
        />
      )}

      {baseline.documentError && (
        <div role="alert" className="space-y-2 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-[length:var(--font-size-body)] text-foreground">
          <p className="font-semibold">저장된 초안의 본문을 읽지 못해 빈 본문으로 열었습니다.</p>
          <p>읽지 못한 까닭: {baseline.documentError}</p>
          <p>
            저장된 초안은 서버에 그대로 있습니다.{' '}
            {revisionCount > 0 ? '게시 이력에서 지난 게시본을 불러와 고치세요.' : '불러올 게시본이 없으니 본문을 다시 작성하세요.'}{' '}
            이대로 저장하면 저장된 초안이 지금 화면의 내용으로 바뀝니다.
          </p>
          {revisionCount > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={onOpenRevisions}>
              <History size={16} aria-hidden="true" /> 게시 이력 열기
            </Button>
          )}
        </div>
      )}

      {conflict && (
        <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-[length:var(--font-size-body)]">
          <p className="text-foreground">
            다른 사람이 먼저 이 페이지를 바꿨습니다. 그래서 이 화면의 요청을 저장하지 않았습니다. 이 화면의 입력은 그대로 있습니다 — 둘 중 하나를 고르세요.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={handleReloadAfterConflict} disabled={busy}>
              {dirty ? '최신 내용 불러오기(이 화면의 변경을 버림)' : '최신 내용 불러오기'}
            </Button>
            {dirty && !readOnly && (
              <Button type="button" variant="outline" size="sm" onClick={handleOverwriteAfterConflict} disabled={pending !== null} aria-busy={pending === 'overwrite'}>
                내 변경으로 덮어쓰기(다른 사람의 저장 내용을 버림)
              </Button>
            )}
          </div>
        </div>
      )}

      {archived && (
        <p role="status" className="rounded-md border border-border bg-muted px-4 py-3 text-[length:var(--font-size-body)]">
          보관한 페이지입니다. 고치거나 게시하려면 보관을 해제하세요.
        </p>
      )}
    </>
  );
}
