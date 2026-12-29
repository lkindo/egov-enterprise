import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReportBoxServiceModule from '@/services/business/report/reportBoxService';
import { ReportBoxDetailDialog } from '../ReportBoxDetailDialog';

const mocks = vi.hoisted(() => ({ permissions: ['WORK_RPT_READ', 'WORK_RPT_UPDATE'], open: vi.fn(), saveOpinion: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }),
  useOptionalAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/report/reportBoxService', async (load) => ({
  ...await load<typeof ReportBoxServiceModule>(),
  reportBoxService: { open: mocks.open, saveOpinion: mocks.saveOpinion },
}));

const TOKEN = 'a'.repeat(64);
const NEW_TOKEN = 'b'.repeat(64);
const RECEIVED = { kind: 'WORK', reportSn: 5, title: '주간 업무', reportYmd: '20261224', content: '이번 주에 한 일', authorNm: '김작성', mine: false,
  receiverCount: 3, receivers: [{ userNm: '박팀장', me: true, readAt: '2026-12-24T10:00:00' }], answerable: true, attachments: [], readToken: TOKEN };
const SENT = { ...RECEIVED, mine: true, answerable: false, readToken: undefined, receivers: [
  { userNm: '박팀장', me: false, readAt: '2026-12-24T10:00:00', opinion: '다음 주 일정도 적어 주세요.' },
  { me: false },
] };
const refused = (status: number, data: unknown = { message: '거절' }) =>
  new AxiosError('거절', undefined, undefined, undefined, { status, statusText: '', headers: {}, config: { headers: new AxiosHeaders() }, data });

const onClose = vi.fn();
function show(client = new QueryClient({ defaultOptions: { queries: { retry: false } } }), kind: 'WORK' | 'MEMO' = 'WORK') {
  return render(<QueryClientProvider client={client}><ReportBoxDetailDialog reference={{ kind, reportSn: 5 }} onClose={onClose} /></QueryClientProvider>);
}
const write = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('보고 상세', () => {
  beforeEach(() => {
    for (const mock of [...Object.values(mocks), onClose]) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['WORK_RPT_READ', 'WORK_RPT_UPDATE'];
    mocks.open.mockResolvedValue(RECEIVED);
  });

  it('받은 사람에게는 몇 명이 함께 받았는지만 알리고, 의견은 읽은 내용의 확인값과 함께 보낸다', async () => {
    mocks.saveOpinion.mockResolvedValue(undefined);
    show();
    expect(await screen.findByText('나를 포함해 3명이 받았습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '받는 사람' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '의견 남기기' })).toBeDisabled();

    write(/^의견/, ' 확인했습니다. ');
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.saveOpinion).toHaveBeenCalledWith(expect.objectContaining({ kind: 'WORK', reportSn: 5 }), '확인했습니다.', TOKEN);
  });

  it('빈 글은 보내지 않고 그 칸에 이유를 붙인다', async () => {
    mocks.open.mockResolvedValue({ ...RECEIVED, receivers: [{ userNm: '박팀장', me: true, opinion: '앞서 남긴 의견' }] });
    show();
    expect(await screen.findByLabelText(/^의견/)).toHaveValue('앞서 남긴 의견');
    write(/^의견/, '   ');
    fireEvent.click(screen.getByRole('button', { name: '의견 고치기' }));
    expect((await screen.findAllByText('의견을 입력하세요.')).length).toBeGreaterThan(0);
    expect(mocks.saveOpinion).not.toHaveBeenCalled();
  });

  it('읽는 사이 보고가 바뀌었으면 쓰던 글을 남긴 채 바뀐 내용을 보이고, 다음 저장은 새 확인값으로 보낸다', async () => {
    mocks.saveOpinion.mockRejectedValueOnce(refused(409)).mockResolvedValueOnce(undefined);
    show();
    await screen.findByText('이번 주에 한 일');
    write(/^의견/, '좋습니다');
    mocks.open.mockResolvedValue({ ...RECEIVED, content: '고친 내용', readToken: NEW_TOKEN });
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));

    expect(await screen.findByText('고친 내용')).toBeInTheDocument();
    expect(await screen.findByText(/바뀌어 다시 불러왔습니다/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^의견/)).toHaveValue('좋습니다');
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.saveOpinion).toHaveBeenLastCalledWith(expect.anything(), '좋습니다', NEW_TOKEN);
  });

  it('저장이 거절된 뒤 보고를 다시 읽지 못하면 앞서 읽은 내용도 보이지 않는다', async () => {
    mocks.saveOpinion.mockRejectedValueOnce(refused(409));
    show();
    await screen.findByText('이번 주에 한 일');
    write(/^의견/, '좋습니다');
    mocks.open.mockRejectedValue(refused(404));
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));

    expect(await screen.findByText('지워졌거나 볼 수 없는 보고입니다.')).toBeInTheDocument();
    expect(screen.queryByText('이번 주에 한 일')).not.toBeInTheDocument();
  });

  it('다시 읽기가 끊겼다가 이어지면 쓰던 글을 되살리고 새 확인값으로 저장한다', async () => {
    mocks.saveOpinion.mockRejectedValueOnce(refused(409)).mockResolvedValueOnce(undefined);
    show();
    await screen.findByText('이번 주에 한 일');
    write(/^의견/, '길게 쓴 의견');
    mocks.open.mockRejectedValueOnce(refused(503));
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));
    expect(await screen.findByText(/보고를 불러오지 못했습니다.*쓰던 글은 남아 있습니다/s)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^의견/)).not.toBeInTheDocument();

    mocks.open.mockResolvedValue({ ...RECEIVED, content: '고친 내용', readToken: NEW_TOKEN });
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByLabelText(/^의견/)).toHaveValue('길게 쓴 의견');
    expect(screen.getByText('고친 내용')).toBeInTheDocument();
    expect(screen.getByText(/바뀌어 다시 불러왔습니다/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));
    await waitFor(() => expect(mocks.saveOpinion).toHaveBeenLastCalledWith(expect.anything(), '길게 쓴 의견', NEW_TOKEN));
  });

  it('거절된 뒤 다시 읽기가 멈춰 있으면 저장만 막고 창은 닫을 수 있으며, 다시 열어도 앞의 내용을 보이지 않는다', async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.saveOpinion.mockRejectedValueOnce(refused(409));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = show(client);
    await screen.findByText('이번 주에 한 일');
    write(/^의견/, '좋습니다');
    mocks.open.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));

    expect(await screen.findByText(/다시 불러오는 중입니다/)).toBeInTheDocument();
    expect(screen.queryByText(/바뀌어 다시 불러왔습니다/)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(/^의견/)).not.toHaveAttribute('readonly'));
    expect(screen.getByRole('button', { name: '의견 남기기' })).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

    first.unmount();
    show(client);
    expect(await screen.findByText('보고를 불러오는 중입니다.')).toBeInTheDocument();
    expect(screen.queryByText('이번 주에 한 일')).not.toBeInTheDocument();
  });

  it('저장하는 동안에는 글을 더 쓰거나 창을 닫지 못한다', async () => {
    let finish = () => {};
    mocks.saveOpinion.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    show();
    await screen.findByText('이번 주에 한 일');
    write(/^의견/, '좋습니다');
    fireEvent.click(screen.getByRole('button', { name: '의견 남기기' }));

    await waitFor(() => expect(screen.getByLabelText(/^의견/)).toHaveAttribute('readonly'));
    for (const close of screen.getAllByRole('button', { name: /닫기/ })) fireEvent.click(close);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();

    await act(async () => { finish(); });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('첨부는 확인값과 함께 받은 목록을 보이고, 목록을 받지 못했으면 의견을 쓰지 못한다', async () => {
    mocks.open.mockResolvedValue({ ...RECEIVED, atchFileSn: 11, attachments: [{ fileSn: 1, fileName: '실적표.xlsx', fileSize: 2048 }] });
    const first = show();
    expect(await screen.findByText('실적표.xlsx')).toBeInTheDocument();
    expect(screen.getByLabelText(/^의견/)).toBeInTheDocument();
    first.unmount();

    mocks.open.mockResolvedValue({ ...RECEIVED, atchFileSn: 11, attachments: null });
    show();
    expect(await screen.findByText('첨부파일 목록을 볼 수 있는 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^의견/)).not.toBeInTheDocument();
  });

  it('자기에게 보낸 메모 보고는 읽은 때를 보면서 지시도 남긴다', async () => {
    mocks.open.mockResolvedValue({ ...RECEIVED, kind: 'MEMO', mine: true, receiverCount: 1 });
    show(undefined, 'MEMO');
    expect(await screen.findByRole('region', { name: '받는 사람' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '지시 남기기' })).toBeInTheDocument();
  });

  it('다시 열 때 앞서 읽은 내용을 잠깐이라도 보이지 않는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = show(client);
    await screen.findByText('이번 주에 한 일');
    first.unmount();
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));

    mocks.open.mockReturnValue(new Promise(() => {}));
    show(client);
    expect(await screen.findByText('보고를 불러오는 중입니다.')).toBeInTheDocument();
    expect(screen.queryByText('이번 주에 한 일')).not.toBeInTheDocument();
  });

  it('작성자는 누가 읽었고 무엇을 남겼는지 보고, 의견 칸은 없다', async () => {
    mocks.open.mockResolvedValue(SENT);
    show();
    const receivers = within(await screen.findByRole('region', { name: '받는 사람' }));
    expect(receivers.getByText('2026-12-24 10:00:00 읽음')).toBeInTheDocument();
    expect(receivers.getByText('다음 주 일정도 적어 주세요.')).toBeInTheDocument();
    expect(receivers.getByText('삭제된 사용자')).toBeInTheDocument();
    expect(receivers.getByText('아직 읽지 않음')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^의견/)).not.toBeInTheDocument();
  });

  it('메모 보고는 받은 사람이 남기는 것을 지시라고 부르고, 수정 권한이 없으면 남긴 것만 보인다', async () => {
    mocks.open.mockResolvedValue({ ...RECEIVED, kind: 'MEMO', receiverCount: 1, receivers: [{ userNm: '박팀장', me: true, opinion: '진행하세요' }] });
    const first = show(undefined, 'MEMO');
    expect(await screen.findByRole('button', { name: '지시 고치기' })).toBeInTheDocument();
    first.unmount();

    mocks.permissions = ['WORK_RPT_READ'];
    show(undefined, 'MEMO');
    expect(within(await screen.findByRole('region', { name: '지시' })).getByText('진행하세요')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^지시/, { selector: 'textarea' })).not.toBeInTheDocument();
  });

  it('쓰던 의견을 원래 값이나 공백으로 되돌리면 닫기 확인 없이 바로 닫힌다', async () => {
    mocks.confirm.mockResolvedValue(false);
    const first = show();
    await screen.findByText('이번 주에 한 일');

    write(/^의견/, '임시 의견');
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();

    write(/^의견/, '   ');
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);

    write(/^의견/, '');
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    first.unmount();

    mocks.open.mockResolvedValue({ ...RECEIVED, receivers: [{ userNm: '박팀장', me: true, opinion: '앞서 남긴 의견' }] });
    show();
    expect(await screen.findByLabelText(/^의견/)).toHaveValue('앞서 남긴 의견');
    write(/^의견/, '바꾼 의견');
    write(/^의견/, '앞서 남긴 의견');
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(3));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
  });
});
