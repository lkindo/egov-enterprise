import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { boardDraftMemoryStorage, buildBoardDraftStorageKey } from '@/lib/drafts/board-draft-storage';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { boardPostKeys } from '@/queries/board-post-keys';
import type { BoardOpening } from '../board-regist-form';
import { BoardRevisionOpening } from '../BoardRevisionOpening';

const mocks = vi.hoisted(() => ({ get: vi.fn(), files: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'writer', esntlId: 'writer-owner' } }) }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { getPostRevision: mocks.get } }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: mocks.files } }));
vi.mock('../BoardRegistClient', () => ({
  BoardRegistClient: ({ opening }: { opening: BoardOpening }) => <pre data-testid="editor">{JSON.stringify(opening)}</pre>,
}));

const KEY = buildBoardDraftStorageKey({ ownerId: 'writer-owner', boardId: 'BBS_01', action: 'update', recordId: '7' });
const figure = (name: string) => `<figure data-board-file="${name}" data-media-kind="image" data-media-label="사진"></figure>`;
const draft = () => boardDraftMemoryStorage.setItem(KEY, JSON.stringify({
  version: 2, title: '쓰던 제목', content: '<p>쓰던 본문</p>', savedAt: '2026-12-25T00:00:00Z', expiresAt: Date.now() + 60_000 }));

const show = (atchFileSn?: number, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => {
  render(
    <QueryClientProvider client={client}>
      <BoardRevisionOpening bbsId="BBS_01" pstSn={7} pstRvsnSn={3}
        initialData={{ pstSn: 7, pstTtl: '지금 제목', pstCn: '<p>지금 본문</p>', scrtYn: 'N', atchFileSn }} />
    </QueryClientProvider>,
  );
  return client;
};
const opened = async () => JSON.parse((await screen.findByTestId('editor')).textContent!) as BoardOpening & Record<string, string>;

describe('수정 이력 불러오기', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    boardDraftMemoryStorage.clear();
    mocks.get.mockResolvedValue({ pstRvsnSn: 3, pstTtl: '옛 제목', pstCn: '<p>옛 본문</p>' });
  });

  it('초안이 없으면 묻지 않고 이전 제목과 본문으로 수정 화면을 연다', async () => {
    show();

    expect(await opened()).toMatchObject({ kind: 'revision', title: '옛 제목', content: '<p>옛 본문</p>',
      notice: '고치기 전의 제목과 본문을 불러왔습니다. 저장해야 글에 반영됩니다.' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('지금 첨부에 없는 그림은 빼고 몇 개인지 알린다. 첨부 목록을 받기 전에는 판단하지 않는다', async () => {
    let answer: (files: unknown) => void = () => undefined;
    mocks.files.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mocks.get.mockResolvedValue({ pstRvsnSn: 3, pstTtl: '옛 제목', pstCn: `<p>글</p>${figure('media-a.png')}${figure('media-b.png')}` });
    show(900);

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(screen.getByRole('status')).toHaveTextContent('이전 내용을 불러오는 중입니다.');
    answer([{ orignlFileNm: 'media-a.png' }]);
    const { content, notice } = await opened();
    expect(content).toContain('media-a.png');
    expect(content).not.toContain('media-b.png');
    expect(notice).toContain('그림·영상 1개는 뺐습니다.');
    expect(notice).not.toContain('본문이 비어 있습니다');
  });

  it('빼고 나서 본문이 비면 내용을 써야 한다고 알린다', async () => {
    mocks.get.mockResolvedValue({ pstRvsnSn: 3, pstTtl: '옛 제목', pstCn: `<p>&nbsp;</p>${figure('media-b.png')}` });
    show();

    expect((await opened()).notice).toContain('본문이 비어 있습니다. 내용을 써야 저장할 수 있습니다.');
  });

  it.each([
    ['이력', () => mocks.get.mockRejectedValue(new Error('down')), undefined],
    ['첨부 목록', () => mocks.files.mockRejectedValue(new Error('down')), 900],
  ] as const)('%s을 읽지 못하면 수정 화면을 열지 않고 초안을 그대로 둔다', async (_label, fail, atchFileSn) => {
    draft();
    fail();
    show(atchFileSn);

    expect(await screen.findByRole('alert')).toHaveTextContent('이전 내용과 첨부 목록을 불러오지 못했습니다.');
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
    expect(boardDraftMemoryStorage.getItem(KEY)).not.toBeNull();
    mocks.get.mockResolvedValue({ pstRvsnSn: 3, pstTtl: '옛 제목', pstCn: '<p>옛 본문</p>' });
    mocks.files.mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('dialog', { name: '수정하던 초안이 있습니다' })).toBeInTheDocument();
  });

  it.each([
    ['지운 이력', () => mocks.get.mockRejectedValue({ response: { status: 404 } }), '지워졌거나 볼 수 없는 이전 내용입니다.'],
    ['첨부 목록', () => mocks.files.mockRejectedValue(new Error('down')), '이전 내용과 첨부 목록을 불러오지 못했습니다.'],
  ] as const)('%s을 다시 읽지 못하면 이력 창에서 읽어 둔 것으로 수정을 시작하지 않는다', async (_label, fail, message) => {
    const client = createAppQueryClient();
    client.setQueryData(boardPostKeys.revision('BBS_01', 7, 3), { pstRvsnSn: 3, pstTtl: '옛 제목', pstCn: '<p>옛 본문</p>' });
    client.setQueryData(boardPostKeys.files(900), []);
    mocks.files.mockResolvedValue([]);
    draft();
    fail();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    show(900, client);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(boardDraftMemoryStorage.getItem(KEY)).not.toBeNull();
  });

  it('첨부만 읽지 못한 뒤 다시 시도하면 이력도 새로 읽는다. 그 사이 지운 이력으로 시작하지 않는다', async () => {
    draft();
    mocks.files.mockRejectedValueOnce(new Error('down')).mockResolvedValue([]);
    show(900);
    expect(await screen.findByRole('alert')).toHaveTextContent('이전 내용과 첨부 목록을 불러오지 못했습니다.');

    mocks.get.mockRejectedValue({ response: { status: 404 } });
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('지워졌거나 볼 수 없는 이전 내용입니다.'));
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(boardDraftMemoryStorage.getItem(KEY)).not.toBeNull();
  });

  it('새로 읽은 첨부 목록을 수정 화면이 쓰는 자리에 둔다', async () => {
    const client = createAppQueryClient();
    client.setQueryData(boardPostKeys.files(900), []);
    mocks.files.mockResolvedValue([{ orignlFileNm: 'media-a.png' }]);
    mocks.get.mockResolvedValue({ pstRvsnSn: 3, pstTtl: '옛 제목', pstCn: `<p>글</p>${figure('media-a.png')}` });
    show(900, client);

    expect((await opened()).content).toContain('media-a.png');
    expect(client.getQueryData(boardPostKeys.files(900))).toEqual([{ orignlFileNm: 'media-a.png' }]);
    // 수정 화면은 이 목록이 새것이라 다시 묻지 않는다.
    expect(client.getQueryState(boardPostKeys.files(900))!.dataUpdatedAt).toBeGreaterThan(Date.now() - 30_000);
  });

  it('초안이 있으면 셋 중 하나를 한 번만 묻고, 취소하면 초안을 두고 글로 돌아간다', async () => {
    draft();
    show();

    fireEvent.click(await screen.findByRole('button', { name: '취소' }));
    expect(mocks.replace).toHaveBeenCalledWith('/admin/community/boards/detail?bbsId=BBS_01&pstSn=7');
    expect(boardDraftMemoryStorage.getItem(KEY)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '초안으로 수정' }));
    expect(await opened()).toEqual({ kind: 'draft' });
  });

  it('수정을 시작한 뒤 자동 저장이 초안을 만들어도 다시 묻지 않는다', async () => {
    mocks.files.mockResolvedValue([]);
    const client = show(900);
    await opened();

    draft();
    mocks.files.mockResolvedValue([{ orignlFileNm: '새 첨부.txt' }]);
    await client.invalidateQueries({ queryKey: boardPostKeys.files(900) });
    expect(screen.getByTestId('editor')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
