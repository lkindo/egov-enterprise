'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { BoardRichTextContent } from '@/components/ui/BoardRichTextContent';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { RICH_TEXT_CONTENT_CLASSES, RICH_TEXT_TABLE_CLASSES } from '@/lib/rich-text-styles';
import { cn } from '@/lib/utils';
import { boardPostKeys } from '@/queries/board-post-keys';
import { boardUserService, type BoardRevision } from '@/services/business/user/board/BoardUserService';
import type { fileService } from '@/services/foundation/file/FileService';

/** '2026-12-25 14:03' — 서버 일시는 시간대 표기 없는 한국 시각이라 문자열로만 자른다. */
const editedAt = (revision: BoardRevision) => revision.crtDt.slice(0, 16).replace('T', ' ');

/**
 * 글의 수정 이력(ADR-0077). 글을 고치기 전 제목과 본문을 보이고, 고른 내용을 수정 화면에 불러온다. 서버가 작성자에게는 모든 이력을, 다른
 * 사람에게는 그 사람이 고친 것만 준다. 여기서 글을 바로 바꾸지 않는다 — 되돌리기는 수정 화면에서 저장해야 끝난다.
 */
export function BoardRevisionsDialog({ bbsId, pstSn, revisions, atchFileSn, attachments, onLoad, onClose }: {
  bbsId: string;
  pstSn: number;
  /** 하나 이상 있을 때만 연다. */
  revisions: readonly BoardRevision[];
  atchFileSn: number | undefined;
  attachments: Awaited<ReturnType<typeof fileService.getFileList>>;
  onLoad: (pstRvsnSn: number) => void;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const deletion = useSingleFlight<number>();
  const [selectedSn, setSelectedSn] = useState(revisions[0]?.pstRvsnSn);
  // 고른 이력을 지웠거나 목록이 다시 읽혀 없어졌으면 가장 최근 것을 보인다.
  const selected = revisions.find((revision) => revision.pstRvsnSn === selectedSn) ?? revisions[0];
  const content = useQuery({
    queryKey: boardPostKeys.revision(bbsId, pstSn, selected?.pstRvsnSn ?? 0),
    queryFn: () => boardUserService.getPostRevision(bbsId, pstSn, selected!.pstRvsnSn),
    enabled: selected !== undefined,
    throwOnError: false,
  });
  if (!selected) return null;

  const handleDelete = async () => {
    const target = selected;
    await deletion.runFor(target.pstRvsnSn, async () => {
      try {
        const confirmed = await confirm({
          title: '수정 이력 삭제',
          message: `${editedAt(target)}에 고치기 전의 내용을 지웁니다. 지우면 되살릴 수 없습니다. 지금 글은 그대로입니다.`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!confirmed) return;
        await boardUserService.deletePostRevision(bbsId, pstSn, target.pstRvsnSn);
        // 아래 다시 읽기가 실패해도 지운 이력의 제목을 남기지 않는다.
        queryClient.setQueryData<BoardRevision[]>(boardPostKeys.revisions(bbsId, pstSn),
          (rows) => rows?.filter((row) => row.pstRvsnSn !== target.pstRvsnSn));
        toast('수정 이력을 지웠습니다.', 'success');
      } catch (error) {
        toast(extractErrorMessage(error, '수정 이력을 지우지 못했습니다. 잠시 후 다시 시도해 주세요.'), 'error');
      }
      // 실패했어도 다시 읽는다 — 다른 창에서 이미 지웠을 수 있다. 읽어 둔 내용은 목록에서 빠진 뒤에 버린다.
      await queryClient.invalidateQueries({ queryKey: boardPostKeys.revisions(bbsId, pstSn), exact: true });
      await queryClient.resetQueries({ queryKey: boardPostKeys.revision(bbsId, pstSn, target.pstRvsnSn) });
    });
  };

  return (
    <StandardModal
      isOpen
      onClose={onClose}
      closeDisabled={deletion.pendingKey !== null}
      title="수정 이력"
      maxWidth="5xl"
      footer={(
        <>
          {canPermission(user, 'BOARD_UPDATE') && selected.deletable && (
            <Button type="button" variant="outline" disabled={deletion.pendingKey !== null} aria-busy={deletion.pendingKey !== null || undefined}
              onClick={() => { void handleDelete(); }}>이 이력 삭제</Button>
          )}
          <Button type="button" disabled={deletion.pendingKey !== null || !content.isSuccess} onClick={() => onLoad(selected.pstRvsnSn)}>
            이 내용 불러오기
          </Button>
        </>
      )}
    >
      <div className="space-y-3 pt-2">
        <p className="text-sm text-muted-foreground">
          글을 고치기 전의 제목과 본문입니다. 불러오면 수정 화면이 열리고, 저장해야 글에 반영됩니다. 첨부 파일은 되살리지 않습니다.
        </p>
        <div className="grid gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
          <ul aria-label="고치기 전 내용 목록" className="max-h-48 space-y-1 overflow-y-auto md:max-h-[28rem]">
            {revisions.map((revision) => (
              <li key={revision.pstRvsnSn}>
                <button
                  type="button"
                  aria-pressed={revision === selected}
                  onClick={() => setSelectedSn(revision.pstRvsnSn)}
                  className={cn(
                    'w-full rounded-md border px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    revision === selected ? 'border-primary bg-primary/10' : 'border-border',
                  )}
                >
                  <span className="block text-xs tabular-nums text-muted-foreground">
                    {editedAt(revision)}, {revision.editorName ?? '알 수 없음'} 님이 고치기 전
                  </span>
                  <span className="block truncate text-sm font-medium text-foreground">{revision.pstTtl || '(제목 없음)'}</span>
                </button>
              </li>
            ))}
          </ul>
          <section aria-label="고치기 전 내용" aria-busy={content.isPending || undefined} className="min-w-0 rounded-md border border-border p-4">
            {content.isError ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive-emphasis">
                {getHttpStatus(content.error) === 404 ? '지워졌거나 볼 수 없는 내용입니다.' : '내용을 불러오지 못했습니다.'}
                <Button type="button" variant="outline" size="sm" onClick={() => { void content.refetch(); }}>다시 시도</Button>
              </div>
            ) : content.data === undefined ? (
              <p role="status" className="text-sm text-muted-foreground">내용을 불러오는 중입니다.</p>
            ) : (
              <>
                <h3 className="mb-3 border-b border-border pb-2 font-semibold text-foreground">{content.data.pstTtl || '(제목 없음)'}</h3>
                <BoardRichTextContent
                  className={cn(RICH_TEXT_CONTENT_CLASSES, 'leading-relaxed', RICH_TEXT_TABLE_CLASSES)}
                  html={content.data.pstCn ?? ''}
                  atchFileSn={atchFileSn}
                  attachments={attachments}
                />
              </>
            )}
          </section>
        </div>
      </div>
    </StandardModal>
  );
}
