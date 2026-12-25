import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardRevision } from '@/services/business/user/board/BoardUserService';
import { boardPostKeys } from '@/queries/board-post-keys';
import { BoardRevisionsDialog } from '../BoardRevisionsDialog';

const mocks = vi.hoisted(() => ({ get: vi.fn(), remove: vi.fn(), confirm: vi.fn(), toast: vi.fn(), load: vi.fn(), close: vi.fn() }));
vi.mock('@/services/business/user/board/BoardUserService', () => ({ boardUserService: { getPostRevision: mocks.get, deletePostRevision: mocks.remove } }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'writer', permissions: ['BOARD_UPDATE'], authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

const LATEST: BoardRevision = { pstRvsnSn: 9, pstTtl: '둘째 제목', editorName: null, crtDt: '2026-12-25T14:03:11', deletable: true };
const FIRST: BoardRevision = { pstRvsnSn: 3, pstTtl: '첫 제목', editorName: '홍길동', crtDt: '2026-12-24T09:00:00', deletable: true };

const show = (revisions = [LATEST, FIRST]) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <BoardRevisionsDialog bbsId="BBS_01" pstSn={7} revisions={revisions} atchFileSn={undefined} attachments={[]} onLoad={mocks.load} onClose={mocks.close} />
    </QueryClientProvider>,
  );
  return { dialog: within(screen.getByRole('dialog', { name: '수정 이력' })), invalidate, client };
};

describe('수정 이력 창', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.get.mockImplementation((_bbsId: string, _pstSn: number, sn: number) =>
      Promise.resolve({ pstRvsnSn: sn, pstTtl: sn === 9 ? '둘째 제목' : '첫 제목', pstCn: `<p>본문 ${sn}</p>` }));
  });

  it('가장 최근 것을 먼저 보이고, 고르면 그때의 내용을 보이며, 그 번호로 불러온다', async () => {
    const { dialog } = show();

    expect(await dialog.findByText('본문 9')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: /2026-12-25 14:03, 알 수 없음 님이 고치기 전/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(dialog.getByRole('button', { name: /2026-12-24 09:00, 홍길동 님이 고치기 전/ }));
    expect(await dialog.findByText('본문 3')).toBeInTheDocument();
    expect(dialog.queryByText('본문 9')).not.toBeInTheDocument();

    fireEvent.click(dialog.getByRole('button', { name: '이 내용 불러오기' }));
    expect(mocks.load).toHaveBeenCalledWith(3);
  });

  it('내용을 읽기 전과 읽지 못했을 때는 불러올 수 없다', async () => {
    mocks.get.mockRejectedValue({ response: { status: 404 } });
    const { dialog } = show();

    expect(dialog.getByRole('button', { name: '이 내용 불러오기' })).toBeDisabled();
    expect(await dialog.findByRole('alert')).toHaveTextContent('지워졌거나 볼 수 없는 내용입니다.');
    expect(dialog.getByRole('button', { name: '이 내용 불러오기' })).toBeDisabled();
  });

  it('읽어 둔 내용이 있어도 다시 읽지 못했으면 불러올 수 없다', async () => {
    const { dialog, client } = show();
    await dialog.findByText('본문 9');
    mocks.get.mockRejectedValue({ response: { status: 404 } });

    await act(async () => { await client.refetchQueries({ queryKey: boardPostKeys.revision('BBS_01', 7, 9) }); });

    expect(await dialog.findByRole('alert')).toHaveTextContent('지워졌거나 볼 수 없는 내용입니다.');
    expect(dialog.getByRole('button', { name: '이 내용 불러오기' })).toBeDisabled();
  });

  it('🔐 작성자에게만 삭제를 보이고, 확인을 받은 뒤에만 지우고 목록을 다시 읽는다', async () => {
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { dialog, invalidate, client } = show();
    client.setQueryData(boardPostKeys.revisions('BBS_01', 7), [LATEST, FIRST]);
    const remove = dialog.getByRole('button', { name: '이 이력 삭제' });

    fireEvent.click(remove);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(remove).toBeEnabled());
    expect(mocks.remove).not.toHaveBeenCalled();

    fireEvent.click(remove);
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith('BBS_01', 7, 9));
    expect(mocks.confirm.mock.calls[1]![0].message).toContain('되살릴 수 없습니다');
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: boardPostKeys.revisions('BBS_01', 7), exact: true }));
    // 다시 읽기가 실패해도 지운 이력의 제목이 남지 않는다.
    expect(client.getQueryData(boardPostKeys.revisions('BBS_01', 7))).toEqual([FIRST]);
    // 읽어 둔 내용을 버리고 다시 묻는다. 여기서는 목록을 바꾸지 않아 지운 것이 아직 골라져 있다.
    await waitFor(() => expect(mocks.get.mock.calls.filter(([, , sn]) => sn === 9)).toHaveLength(2));
  });

  it('같은 tick 의 삭제 재요청을 막고, 실패하면 이력을 남긴 채 알린다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocks.confirm.mockResolvedValue(true);
    mocks.remove.mockReturnValue(new Promise<void>((_, reject) => { rejectDelete = reject; }));
    const { dialog, client } = show();
    client.setQueryData(boardPostKeys.revisions('BBS_01', 7), [LATEST, FIRST]);
    const remove = dialog.getByRole('button', { name: '이 이력 삭제' });

    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');

    rejectDelete(new Error('삭제 서버 오류'));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(client.getQueryData(boardPostKeys.revisions('BBS_01', 7))).toEqual([LATEST, FIRST]);
    await waitFor(() => expect(remove).toBeEnabled());
  });

  it('고친 사람에게는 삭제를 두지 않는다', () => {
    const { dialog } = show([{ ...LATEST, deletable: false }]);

    expect(dialog.queryByRole('button', { name: '이 이력 삭제' })).not.toBeInTheDocument();
  });
});
