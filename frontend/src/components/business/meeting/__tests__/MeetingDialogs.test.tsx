import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type * as MeetingServiceModule from '@/services/business/meeting/meetingService';
import { MeetingReopenDialog } from '../MeetingReopenDialog';
import { MeetingStartDialog } from '../MeetingStartDialog';
import { failure, meeting } from './meeting-fixture';

const mocks = vi.hoisted(() => ({ create: vi.fn(), reopen: vi.fn(), toast: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'writer', authorizationVersion: '1', permissions: ['MTG_READ', 'MTG_CREATE', 'MTG_UPDATE'] } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/services/business/meeting/meetingService', async (load) => ({ ...await load<typeof MeetingServiceModule>(), meetingService: mocks }));

const show = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const type = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

beforeEach(() => { for (const mock of Object.values(mocks)) mock.mockReset(); });

describe('회의록 쓰기 창', () => {
  it('빠진 항목은 보내지 않고 알려 주며, 회의 정보만으로 한 번 만들어 이어서 쓸 회의록을 알린다', async () => {
    let finish!: (mtgSn: number) => void;
    mocks.create.mockReturnValueOnce(new Promise<number>((resolve) => { finish = resolve; }));
    const onCreated = vi.fn();
    show(<MeetingStartDialog onClose={vi.fn()} onCreated={onCreated} />);
    const save = await screen.findByRole('button', { name: '만들고 이어서 쓰기' });
    fireEvent.click(save);
    for (const message of [/회의 제목을 입력하세요\./, /시작 시각을 입력하세요\./]) expect(await screen.findAllByText(message)).not.toHaveLength(0);
    expect(mocks.create).not.toHaveBeenCalled();

    type(/^회의 제목/, ' 월간 회의 ');
    type(/^날짜/, '2026-12-30');
    type(/^시작 시각/, '14:00');
    type(/^종료 시각/, '15:30');
    act(() => { fireEvent.click(save); fireEvent.click(save); });
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith({ mtgNm: '월간 회의', mtgYmd: '20261230', mtgBgngHm: '1400', mtgEndHm: '1530', attendeeIds: [], agendas: [], todos: [] });
    expect(save).toBeDisabled();
    await act(async () => finish(9));
    expect(onCreated).toHaveBeenCalledWith(9);
  });

  it('만들지 못하면 적은 내용을 남기고 이유를 말한다', async () => {
    mocks.create.mockRejectedValue(failure(500));
    const onCreated = vi.fn();
    show(<MeetingStartDialog onClose={vi.fn()} onCreated={onCreated} />);
    await screen.findByRole('button', { name: '만들고 이어서 쓰기' });
    type(/^회의 제목/, '월간 회의');
    type(/^시작 시각/, '14:00');
    type(/^종료 시각/, '15:30');
    fireEvent.click(screen.getByRole('button', { name: '만들고 이어서 쓰기' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('회의록을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.', 'error'));
    expect(screen.getByLabelText(/^회의 제목/)).toHaveValue('월간 회의');
    expect(onCreated).not.toHaveBeenCalled();
  });
});

describe('회의록 다시 열기 창', () => {
  it('창을 연 뒤 다시 확정되면 사유를 남긴 채 막아, 새 차수의 확인 표시를 지우지 않는다', async () => {
    const client = new QueryClient();
    const tree = (current: ReturnType<typeof meeting>) => <QueryClientProvider client={client}><MeetingReopenDialog meeting={current} onClose={vi.fn()} /></QueryClientProvider>;
    const { rerender } = render(tree(meeting({ mtgSttsCd: 'CFMTN', cfmtnCycl: 1 })));
    const submit = await screen.findByRole('button', { name: '다시 열기' });
    type(/^다시 여는 사유/, '금액이 틀렸습니다.');
    rerender(tree(meeting({ mtgSttsCd: 'CFMTN', cfmtnCycl: 2, version: 6 })));
    expect(screen.getByText(/^그사이 회의록이 바뀌었습니다\./)).toBeInTheDocument();
    expect(submit).toBeDisabled();
    expect(screen.getByLabelText(/^다시 여는 사유/)).toHaveValue('금액이 틀렸습니다.');
    fireEvent.submit(submit.ownerDocument.getElementById('meeting-reopen-form')!);
    await act(async () => { await Promise.resolve(); });
    expect(mocks.reopen.mock.calls.every(([, version]) => version === 3), '보내더라도 창을 연 때의 버전이다').toBe(true);
  });

  it('사유를 적어야 다시 열고, 거절되면 적은 사유를 남긴다', async () => {
    mocks.reopen.mockRejectedValueOnce(failure(409, { message: '작성 중인 회의록입니다.' })).mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    show(<MeetingReopenDialog meeting={meeting({ mtgSttsCd: 'CFMTN', cfmtnCycl: 1 })} onClose={onClose} />);
    const submit = await screen.findByRole('button', { name: '다시 열기' });
    fireEvent.click(submit);
    expect(await screen.findAllByText(/사유를 입력하세요\./)).not.toHaveLength(0);
    type(/^다시 여는 사유/, '금액이 틀렸습니다.');
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('작성 중인 회의록입니다.', 'error'));
    expect(screen.getByLabelText(/^다시 여는 사유/)).toHaveValue('금액이 틀렸습니다.');
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.reopen).toHaveBeenLastCalledWith(7, 3, '금액이 틀렸습니다.');
  });
});
