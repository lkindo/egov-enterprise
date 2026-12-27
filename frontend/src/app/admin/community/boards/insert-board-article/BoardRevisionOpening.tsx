'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useBoardMenu } from '../use-board-menu';
import { useAutoSaveDraft } from '@/hooks/use-auto-save-draft';
import { removeMissingBoardMedia } from '@/lib/attachments/board-media';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { boardPostKeys } from '@/queries/board-post-keys';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { fileService } from '@/services/foundation/file/FileService';
import { BoardRevisionDraftPrompt } from '../detail/BoardRevisionDraftPrompt';
import { BoardRegistClient } from './BoardRegistClient';
import { draftDiffersFromSaved, type BoardInitialData, type BoardOpening } from './board-regist-form';

const NO_DRAFT = () => ({ title: '', content: '' });
const DRAFT_OPENING: BoardOpening = { kind: 'draft' };
/** 남는 글자도 그림·영상도 없는가. */
const isBlank = (html: string) => {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  return body.querySelector('[data-board-file]') === null && (body.textContent ?? '').trim() === '';
};

/**
 * 수정 이력의 제목과 본문으로 수정 화면을 연다(ADR-0077). 바탕은 지금의 글이고 제목과 본문만 바꿔 채운다.
 *
 * 초안이 있으면 무엇으로 수정할지 먼저 한 번 묻고, 이전 내용을 고른 그때 첨부 목록과 이력을 차례로 읽는다. 미리 읽어 두거나 따로 다시 읽으면
 * 그 사이 지운 이력이나 첨부로 시작할 수 있다. 다 읽기 전에는 자동 저장도 돌지 않아, 읽지 못하면 쓰던 초안이 그대로 남는다.
 */
export function BoardRevisionOpening({ initialData, bbsId, pstSn, pstRvsnSn }: {
  initialData: BoardInitialData;
  bbsId: string;
  pstSn: number;
  pstRvsnSn: number;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const menu = useBoardMenu(bbsId);
  const userKey = user?.esntlId ?? user?.id;
  const atchFileSn = initialData.atchFileSn ?? undefined;
  const draftScope = useMemo(() => (userKey
    ? { ownerId: String(userKey), boardId: bbsId, action: 'update' as const, recordId: String(pstSn) } : null), [userKey, bbsId, pstSn]);
  const { peekDraft } = useAutoSaveDraft({ scope: draftScope, enabled: false, getData: NO_DRAFT });
  // 한 번 정하면 다시 묻지 않는다 — 수정을 시작하면 자동 저장이 새 초안을 만든다.
  const [choice, setChoice] = useState<BoardOpening['kind'] | null>(null);
  if (userKey && choice === null && !draftDiffersFromSaved(peekDraft(), initialData, false)) setChoice('revision');

  // 이 화면만의 자리에 읽는다. 이력 창이 읽던 답을 이어 쓰지 않고, 다시 시도할 때도 둘을 함께 읽는다. 이력은 맨 나중에 읽는다 — 첨부 요청이
  // 늦어지거나 로그인을 갱신하고 다시 나가도, 그 사이 지운 이력으로 시작하지 않는다.
  const [openedAt] = useState(() => Date.now());
  const content = useQuery({
    queryKey: [...boardPostKeys.revision(bbsId, pstSn, pstRvsnSn), 'opening', openedAt],
    queryFn: async ({ signal }) => {
      const files = atchFileSn === undefined ? [] : await fileService.getFileList(atchFileSn)
        // 첨부의 404 를 지워진 이력으로 안내하지 않게 감싼다.
        .catch((cause: unknown) => { throw new Error('첨부 목록을 읽지 못했습니다.', { cause }); });
      const revision = await boardUserService.getPostRevision(bbsId, pstSn, pstRvsnSn);
      // 수정 화면이 저장을 검사할 때 같은 첨부 목록을 쓰게 한다. 이미 떠난 화면이면 그 뒤에 바뀐 목록을 덮지 않게 두고 끝낸다.
      if (atchFileSn !== undefined) {
        await queryClient.cancelQueries({ queryKey: boardPostKeys.files(atchFileSn) });
        signal.throwIfAborted();
        queryClient.setQueryData(boardPostKeys.files(atchFileSn), files);
      }
      return { revision, files };
    },
    enabled: choice === 'revision',
    staleTime: Infinity,
    gcTime: 0,
    refetchOnReconnect: false,
    throwOnError: false,
  });
  const opening = useMemo((): BoardOpening | null => {
    if (!content.data) return null;
    const { revision, files } = content.data;
    const { html, removed } = removeMissingBoardMedia(revision.pstCn ?? '', files.map((file) => file.orignlFileNm));
    return {
      kind: 'revision',
      title: revision.pstTtl ?? '',
      content: html,
      notice: [
        '고치기 전의 제목과 본문을 불러왔습니다. 저장해야 글에 반영됩니다.',
        removed > 0 && `지금 첨부에 없는 그림·영상 ${removed}개는 뺐습니다.`,
        isBlank(html) && '본문이 비어 있습니다. 내용을 써야 저장할 수 있습니다.',
      ].filter(Boolean).join(' '),
    };
  }, [content.data]);

  if (choice === 'draft') return <BoardRegistClient initialData={initialData} bbsId={bbsId} pstSn={pstSn} opening={DRAFT_OPENING} />;
  if (opening) return <BoardRegistClient initialData={initialData} bbsId={bbsId} pstSn={pstSn} opening={opening} />;

  const back = () => {
    // 여기서 지워졌다고 안내한 이력이 글 상세의 이력 창에 남지 않게 한다.
    void queryClient.resetQueries({ queryKey: boardPostKeys.revisions(bbsId, pstSn) });
    router.replace(`/admin/community/boards/detail?bbsId=${encodeURIComponent(bbsId)}&pstSn=${pstSn}`);
  };
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold tracking-tight text-foreground">{menu.name ? `${menu.name} 글 수정` : '게시글 수정'}</h1>
      {userKey && choice === null ? (
        <BoardRevisionDraftPrompt onCancel={back} onDraft={() => setChoice('draft')} onRevision={() => setChoice('revision')} />
      ) : content.isError && !content.isFetching ? (
        <div role="alert" className="space-y-3">
          <p className="text-[length:var(--font-size-body)] text-foreground">
            {getHttpStatus(content.error) === 404
              ? '지워졌거나 볼 수 없는 이전 내용입니다.'
              : '이전 내용과 첨부 목록을 불러오지 못했습니다. 수정하던 초안이 있으면 그대로 있습니다.'}
          </p>
          <div className="flex gap-2">
            <Button type="button" onClick={() => { void content.refetch(); }}>다시 시도</Button>
            <Button type="button" variant="outline" onClick={back}>글로 돌아가기</Button>
          </div>
        </div>
      ) : <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">이전 내용을 불러오는 중입니다.</p>}
    </div>
  );
}
