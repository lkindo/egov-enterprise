'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { useAutoSaveDraft } from '@/hooks/use-auto-save-draft';
import { removeMissingBoardMedia } from '@/lib/attachments/board-media';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { boardPostKeys } from '@/queries/board-post-keys';
import { boardUserService } from '@/services/business/user/board/BoardUserService';
import { fileService } from '@/services/foundation/file/FileService';
import { BoardRegistClient } from './BoardRegistClient';
import { draftDiffersFromSaved, type BoardInitialData, type BoardOpening } from './board-regist-form';

const NO_DRAFT = () => ({ title: '', content: '' });
/** 태그를 걷으면 남는 글자가 없고 그림·영상도 없는가. */
const isBlank = (html: string) => !html.includes('data-board-file')
  && html.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '') === '';

/**
 * 수정 이력의 제목과 본문으로 수정 화면을 연다(ADR-0077). 바탕은 지금의 글이고 제목과 본문만 바꿔 채운다.
 *
 * 이력과 첨부 목록을 모두 읽은 뒤에만 수정 화면을 띄운다. 그 전에는 자동 저장도 돌지 않아, 읽지 못하면 쓰던 초안이 그대로 남는다. 초안이
 * 있으면 무엇으로 수정할지 여기서 한 번만 묻는다.
 */
export function BoardRevisionOpening({ initialData, bbsId, pstSn, pstRvsnSn }: {
  initialData: BoardInitialData;
  bbsId: string;
  pstSn: number;
  pstRvsnSn: number;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const userKey = user?.esntlId ?? user?.id;
  const [choice, setChoice] = useState<BoardOpening['kind'] | null>(null);
  const atchFileSn = initialData.atchFileSn ?? undefined;
  // 화면을 열 때마다 따로 읽는다. 이력 창에서 읽어 둔 것을 쓰면 그 사이 지운 이력을 되살리고 쓰던 초안까지 지운다.
  const [openedAt] = useState(() => Date.now());
  const revision = useQuery({
    queryKey: [...boardPostKeys.revision(bbsId, pstSn, pstRvsnSn), openedAt],
    queryFn: () => boardUserService.getPostRevision(bbsId, pstSn, pstRvsnSn),
    gcTime: 0,
    throwOnError: false,
  });
  const files = useQuery({
    queryKey: [...boardPostKeys.files(atchFileSn), openedAt],
    queryFn: () => fileService.getFileList(atchFileSn!),
    enabled: atchFileSn !== undefined,
    gcTime: 0,
    throwOnError: false,
  });
  const draftScope = useMemo(() => (userKey
    ? { ownerId: String(userKey), boardId: bbsId, action: 'update' as const, recordId: String(pstSn) } : null), [userKey, bbsId, pstSn]);
  const { peekDraft } = useAutoSaveDraft({ scope: draftScope, enabled: false, getData: NO_DRAFT });

  const loaded = useMemo((): BoardOpening | null => {
    if (!revision.data || (atchFileSn !== undefined && !files.data)) return null;
    const { html, removed } = removeMissingBoardMedia(revision.data.pstCn ?? '', (files.data ?? []).map((file) => file.orignlFileNm));
    return {
      kind: 'revision',
      title: revision.data.pstTtl ?? '',
      content: html,
      notice: [
        '고치기 전의 제목과 본문을 불러왔습니다. 저장해야 글에 반영됩니다.',
        removed > 0 && `지금 첨부에 없는 그림·영상 ${removed}개는 뺐습니다.`,
        isBlank(html) && '본문이 비어 있습니다. 내용을 써야 저장할 수 있습니다.',
      ].filter(Boolean).join(' '),
    };
  }, [revision.data, files.data, atchFileSn]);

  const back = () => router.replace(`/admin/community/boards/detail?bbsId=${encodeURIComponent(bbsId)}&pstSn=${pstSn}`);

  // 한 번 정하면 다시 묻지 않는다 — 수정을 시작하면 자동 저장이 새 초안을 만든다.
  if (loaded && userKey && choice === null && !draftDiffersFromSaved(peekDraft(), initialData, false)) setChoice('revision');

  if (loaded && userKey) {
    if (choice !== null) {
      return <BoardRegistClient initialData={initialData} bbsId={bbsId} pstSn={pstSn} opening={choice === 'draft' ? { kind: 'draft' } : loaded} />;
    }
    return (
      <>
        <h1 className="text-xl font-bold tracking-tight text-foreground">게시글 수정</h1>
        <StandardModal
          isOpen
          onClose={back}
          title="수정하던 초안이 있습니다"
          footer={(
            <>
              <Button type="button" variant="outline" onClick={back}>취소</Button>
              <Button type="button" variant="outline" onClick={() => setChoice('draft')}>초안으로 수정</Button>
              <Button type="button" onClick={() => setChoice('revision')}>이전 내용 불러오기</Button>
            </>
          )}
        >
          <p className="pt-2 text-sm text-muted-foreground">
            이 글을 수정하던 초안이 현재 탭에 있습니다. 이전 내용을 불러오면 초안은 사라집니다. 취소하면 초안을 그대로 두고 글로 돌아갑니다.
          </p>
        </StandardModal>
      </>
    );
  }

  const failed = revision.isError || files.isError;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold tracking-tight text-foreground">게시글 수정</h1>
      {failed ? (
        <div role="alert" className="space-y-3">
          <p className="text-[length:var(--font-size-body)] text-foreground">
            {getHttpStatus(revision.error) === 404
              ? '지워졌거나 볼 수 없는 이전 내용입니다.'
              : '이전 내용과 첨부 목록을 불러오지 못했습니다. 수정하던 초안이 있으면 그대로 있습니다.'}
          </p>
          <div className="flex gap-2">
            <Button type="button" onClick={() => { if (revision.isError) void revision.refetch(); if (files.isError) void files.refetch(); }}>다시 시도</Button>
            <Button type="button" variant="outline" onClick={back}>글로 돌아가기</Button>
          </div>
        </div>
      ) : <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">이전 내용을 불러오는 중입니다.</p>}
    </div>
  );
}
