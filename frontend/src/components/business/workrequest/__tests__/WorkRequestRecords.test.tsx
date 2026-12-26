import { useContext } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsavedChangesProvider } from '@/contexts/UnsavedChangesContext';
import type * as WorkRequestServiceModule from '@/services/business/workrequest/workRequestService';
import { WorkRequestRecords } from '../WorkRequestRecords';
import { failure, record, request } from './work-request-fixture';

const mocks = vi.hoisted(() => ({ permissions: [] as string[], getRecords: vi.fn(), createTalk: vi.fn(), deleteTalk: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/workrequest/workRequestService', async (load) => ({ ...await load<typeof WorkRequestServiceModule>(), workRequestService: { ...mocks, deleteTalk: mocks.deleteTalk } }));

const TALKABLE = request({ actions: ['TALK'] });
const onChanged = vi.fn();
const onDraftChange = vi.fn();
let client: QueryClient;
const view = (shown = TALKABLE) => <QueryClientProvider client={client}><WorkRequestRecords request={shown} onChanged={onChanged} onDraftChange={onDraftChange} /></QueryClientProvider>;
const rows = async () => within(await screen.findByRole('list', { name: '대화와 처리 기록' })).getAllByRole('listitem');
const write = (value: string) => fireEvent.change(screen.getByLabelText(/^남길 말/), { target: { value } });

describe('대화와 처리 기록', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
    mocks.permissions = ['TASK_DMND_READ', 'TASK_DMND_UPDATE'];
    onChanged.mockReset();
    mocks.getRecords.mockResolvedValue({ list: [record({ taskDmndPrcsHstrySn: 1, prcsSeCd: 'RQST', actorNm: '김요청', fromRequester: true })], total: 1 });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it('말과 처리 기록을 한 줄씩 보이고, 지운 말과 삭제된 사용자를 알린다', async () => {
    mocks.getRecords.mockResolvedValue({ total: 7, list: [
      record({ taskDmndPrcsHstrySn: 7, prcsSeCd: 'TALK', erased: true, actorNm: '김요청', fromRequester: true }),
      record({ taskDmndPrcsHstrySn: 6, prcsSeCd: 'TALK', prcsCn: '확인하겠습니다.' }),
      record({ taskDmndPrcsHstrySn: 5, prcsSeCd: 'RELEASE' }),
      record({ taskDmndPrcsHstrySn: 4, prcsSeCd: 'TRANSFER', actorNm: '박담당', dmndCnterNm: '시설 관리', prcsCn: '시설 쪽 일입니다.' }),
      record({ taskDmndPrcsHstrySn: 3, prcsSeCd: 'ASSIGN', actorNm: '박담당', handlerNm: '박담당' }),
      record({ taskDmndPrcsHstrySn: 2, prcsSeCd: 'ASSIGN', actorNm: '박담당', handlerNm: '박담당', selfAssigned: true }),
      record({ taskDmndPrcsHstrySn: 1, prcsSeCd: 'RQST', actorNm: '김요청', fromRequester: true }),
    ] });
    render(view());
    const shown = (await rows()).map((row) => row.textContent);
    expect(shown[0]).toContain('김요청요청자');
    expect(shown[0]).toContain('지운 글입니다.');
    expect(shown[1]).toContain('삭제된 사용자');
    expect(shown[2]).toContain('계정이 지워져 접수 대기로 돌아왔습니다.');
    expect(shown[3]).toMatch(/박담당님이 「시설 관리」 창구로 넘겼습니다\..*시설 쪽 일입니다\./);
    expect(shown[4], '이름이 같은 다른 담당자다').toContain('박담당님이 박담당님에게 맡겼습니다.');
    expect(shown[5]).toContain('박담당님이 맡았습니다.');
    expect(shown[6]).toContain('김요청님이 「전산 지원」 창구에 요청했습니다.');
  });

  it('쓰기 권한이 없으면 기록만 보인다', async () => {
    mocks.permissions = ['TASK_DMND_READ'];
    mocks.getRecords.mockResolvedValue({ list: [record({ prcsCn: '확인하겠습니다.', mine: true, erasable: true })], total: 1 });
    render(view());
    expect((await rows())[0]).toHaveTextContent('확인하겠습니다.');
    expect(screen.queryByLabelText(/^남길 말/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '지우기' })).not.toBeInTheDocument();
  });

  it('쓰기 시작할 때 보던 창구로 한 번만 보내고 새 기록을 읽는다', async () => {
    let finish!: () => void;
    mocks.createTalk.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    render(view());
    await rows();
    write(' 언제 오시나요? ');
    const send = screen.getByRole('button', { name: '말 남기기' });
    act(() => { fireEvent.click(send); fireEvent.click(send); });
    await waitFor(() => expect(mocks.createTalk).toHaveBeenCalledTimes(1));
    expect(mocks.createTalk).toHaveBeenCalledWith(7, 1, '언제 오시나요?');
    await act(async () => finish());
    await waitFor(() => expect(screen.getByLabelText(/^남길 말/)).toHaveValue(''));
    expect(mocks.getRecords).toHaveBeenCalledTimes(2);
  });

  it('첫 조회가 저장보다 늦게 와도 방금 남긴 말이 빠지지 않는다', async () => {
    let arrive!: (page: object) => void;
    mocks.getRecords.mockReset();
    mocks.getRecords.mockReturnValueOnce(new Promise((resolve) => { arrive = resolve; }))
      .mockResolvedValue({ list: [record({ prcsCn: '방금 남긴 말' })], total: 1 });
    mocks.createTalk.mockResolvedValue(undefined);
    render(view());
    write('방금 남긴 말');
    fireEvent.click(screen.getByRole('button', { name: '말 남기기' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('말을 남겼습니다.', 'success'));
    await act(async () => arrive({ list: [], total: 0 }));
    expect((await rows())[0]).toHaveTextContent('방금 남긴 말');
  });

  it('처음 쓰던 말을 두고 떠나려 하면 확인한다', async () => {
    mocks.confirm.mockResolvedValue(false);
    const router = { bfcacheId: 'test-page', push: vi.fn(), replace: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() };
    function Leave() {
      const guarded = useContext(AppRouterContext);
      return <button type="button" onClick={() => guarded?.push('/requests')}>떠나기</button>;
    }
    render(<AppRouterContext.Provider value={router}><UnsavedChangesProvider>{view()}<Leave /></UnsavedChangesProvider></AppRouterContext.Provider>);
    await rows();
    write('쓰던 말');
    fireEvent.click(screen.getByRole('button', { name: '떠나기' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(router.push).not.toHaveBeenCalled();
  });

  it('쓰는 사이 창구가 바뀌면 쓰던 말을 남기고, 새 창구로 보낼지 확인받은 뒤에만 보낸다', async () => {
    mocks.createTalk.mockRejectedValueOnce(failure(409, '그 사이 요청이 다른 창구로 넘어갔습니다.')).mockResolvedValue(undefined);
    const { rerender } = render(view());
    await rows();
    write('전산 담당자에게 하는 말');
    fireEvent.click(screen.getByRole('button', { name: '말 남기기' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());

    rerender(view({ ...TALKABLE, dmndCnterSn: 2, dmndCnterNm: '시설 관리', version: 4 }));
    expect(screen.getByText(/쓰는 사이 요청이 「시설 관리」 창구로 넘어갔습니다/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^남길 말/)).toHaveValue('전산 담당자에게 하는 말');
    expect(screen.getByRole('button', { name: '말 남기기' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '이 창구에 보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '말 남기기' }));
    await waitFor(() => expect(mocks.createTalk).toHaveBeenLastCalledWith(7, 2, '전산 담당자에게 하는 말'));
  });

  it('쓰던 말이 없으면 바뀐 창구로 바로 보낸다', async () => {
    mocks.createTalk.mockResolvedValue(undefined);
    const { rerender } = render(view());
    await rows();
    write('쓰다가');
    write('');
    rerender(view({ ...TALKABLE, dmndCnterSn: 2, dmndCnterNm: '시설 관리' }));
    expect(screen.queryByText(/쓰는 사이 요청이/)).not.toBeInTheDocument();
    write('안녕하세요');
    fireEvent.click(screen.getByRole('button', { name: '말 남기기' }));
    await waitFor(() => expect(mocks.createTalk).toHaveBeenCalledWith(7, 2, '안녕하세요'));
  });

  it('지울 수 있는 내 말만 확인받고 지운다', async () => {
    mocks.getRecords.mockResolvedValue({ total: 2, list: [record({ taskDmndPrcsHstrySn: 9, prcsCn: '비밀번호는…', mine: true, erasable: true }), record({ taskDmndPrcsHstrySn: 8, prcsCn: '남의 말' })] });
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mocks.deleteTalk.mockResolvedValue(undefined);
    render(view());
    // 지울 수 있는 말이 하나뿐이어야 찾힌다.
    const erase = await screen.findByRole('button', { name: '지우기' });
    fireEvent.click(erase);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(erase).toBeEnabled());
    expect(mocks.deleteTalk).not.toHaveBeenCalled();
    let reject!: (reason: unknown) => void;
    mocks.deleteTalk.mockReset();
    mocks.deleteTalk.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    act(() => { fireEvent.click(erase); fireEvent.click(erase); });
    await waitFor(() => expect(mocks.deleteTalk).toHaveBeenCalledWith(7, 9));
    expect(erase).toBeDisabled();
    expect(erase).toHaveAttribute('aria-busy', 'true');
    await act(async () => reject(failure(500, '지우지 못했습니다.')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('지우지 못했습니다.', 'error'));
    expect(mocks.deleteTalk).toHaveBeenCalledTimes(1);
    expect(erase).toBeEnabled();
  });

  it('볼 수 없게 되면 읽어 둔 대화를 치우고 상세를 다시 판정받는다', async () => {
    render(view());
    await rows();
    mocks.getRecords.mockRejectedValue(failure(404, '요청을 찾을 수 없습니다.'));
    await act(async () => { await client.invalidateQueries(); });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.queryByText(/김요청님이/)).not.toBeInTheDocument();
  });

  it('말을 남길 수 없는 사람에게는 입력칸이 없다', async () => {
    render(view(request()));
    await rows();
    expect(screen.queryByLabelText(/^남길 말/)).not.toBeInTheDocument();
  });
});
