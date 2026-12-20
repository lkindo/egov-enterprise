import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationAction, NotificationActionOutcome, NotificationActionSettlement, SlotContributions } from '@/extensions/slots';

/*
  [2026-10-16] 알림 카드의 바로 처리 단추는 다른 기능이 notification-actions 슬롯에 기여한다. 이 시험은 알림 기능 소유의 호스트
  계약이라 결재에 기대지 않는다 — 결재가 없는 구성에도 남으므로 권한 코드도 알림 기능 것만 쓴다. 가짜 기여로 잠금·되돌리기·결과·실패 사유·노출 술어·[열기] 를 본다. 실제 결재 기여의 판정은
  src/queries/__tests__/approval-notification-action.test.ts 가 본다.
*/
const mocks = vi.hoisted(() => ({
  registry: [] as SlotContributions<'notification-actions'>[],
  user: { esntlId: 'APPROVER', authorizationVersion: 'v1', permissions: ['NOTI_DISPATCH'] as string[] },
  toast: vi.fn(),
}));
vi.mock('@/extensions/generated-notification-actions', () => ({ get notificationActions() { return mocks.registry; } }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: mocks.user }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
import { AppNotificationDrawer } from '../app-notification-drawer';
import { advanceAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';

const TURN_LINK = '/approvals?tab=PENDING&doc=41';
const notifications = [
  { id: 1, title: '결재 요청', message: '‘출장’ 를 확인해 주세요.', time: '2026-10-16T09:00:00', isRead: false, linkUrl: TURN_LINK },
  { id: 2, title: '결재 결과', message: '승인되었습니다.', time: '2026-10-16T09:01:00', isRead: false, linkUrl: '/approvals?tab=SUBMITTED&doc=41' },
];

function action(submit: NotificationAction['submit'], visibleWhen: NotificationAction['visibleWhen'] = { permissions: ['NOTI_DISPATCH'] }): NotificationAction {
  return {
    id: 'probe-approve', order: 10, label: '승인', busyLabel: '확인 중…', name: '결재 바로 승인',
    failureMessage: '결재를 승인하지 못했습니다.', visibleWhen,
    match: (linkUrl: string) => (linkUrl === TURN_LINK ? '41' : null),
    submit,
  };
}

function renderDrawer(withQueryClient = true) {
  const handlers = { onClose: vi.fn(), onMarkRead: vi.fn(), onMarkAllRead: vi.fn(), onDelete: vi.fn() };
  const drawer = <AppNotificationDrawer isOpen notifications={notifications} {...handlers} />;
  render(withQueryClient ? <QueryClientProvider client={new QueryClient()}>{drawer}</QueryClientProvider> : drawer);
  return handlers;
}

function deferred<T>() {
  let resolve!: (value: T) => void; let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe('AppNotificationDrawer notification-actions host', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.permissions = ['NOTI_DISPATCH'];
    mocks.registry = [];
  });

  it('기여가 고른 알림에만 단추와 [열기] 를 두고, 다른 알림은 종전 바로가기를 둔다', () => {
    mocks.registry = [[action(vi.fn())]];
    renderDrawer();
    expect(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' })).toHaveTextContent('승인');
    expect(screen.getByRole('link', { name: '열기: 결재 요청' })).toHaveAttribute('href', TURN_LINK);
    expect(screen.queryByRole('link', { name: '결재 요청 업무로 이동' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '결재 결과 업무로 이동' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '결재 바로 승인: 결재 결과' })).not.toBeInTheDocument();
  });

  it('노출 술어의 권한이 없으면 단추를 두지 않는다', () => {
    mocks.user.permissions = ['NOTI_READ'];
    mocks.registry = [[action(vi.fn())]];
    renderDrawer();
    expect(screen.queryByRole('button', { name: /결재 바로 승인/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '결재 요청 업무로 이동' })).toBeInTheDocument();
  });

  it('쿼리 클라이언트가 없는 곳에서는 단추를 두지 않는다', () => {
    mocks.registry = [[action(vi.fn())]];
    renderDrawer(false);
    expect(screen.queryByRole('button', { name: /결재 바로 승인/ })).not.toBeInTheDocument();
  });

  it('연달아 눌러도 한 번만 보내고, 되돌릴 수 있는 처리는 되돌리기를 둔 뒤 결과를 알린다', async () => {
    const settled = deferred<NotificationActionSettlement>();
    const undo = vi.fn(() => true);
    const submit = vi.fn(async (): Promise<NotificationActionOutcome> => ({ message: '10초 뒤 처리합니다.', undo, undoMs: 10_000, settled: settled.promise, undoneMessage: '되돌렸습니다.' }));
    mocks.registry = [[action(submit)]];
    const handlers = renderDrawer();
    const button = screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' });
    fireEvent.click(button); fireEvent.click(button); fireEvent.click(button);
    await screen.findByRole('button', { name: '되돌리기: 결재 요청' });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ notificationId: 1, title: '결재 요청', target: '41' }));
    expect(handlers.onMarkRead).toHaveBeenCalledWith(1);
    expect(screen.getByText('10초 뒤 처리합니다.', { selector: 'p:not([aria-live])' })).toBeInTheDocument();
    await act(async () => { settled.resolve({ kind: 'done', message: '승인했습니다.' }); await settled.promise; });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('승인했습니다.', 'success'));
    expect(screen.queryByRole('button', { name: '되돌리기: 결재 요청' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' })).toBeDisabled();
    expect(undo).not.toHaveBeenCalled();
  });

  it('되돌리면 대기 처리를 취소하고, 뒤늦게 끝난 결과가 상태를 덮지 않는다', async () => {
    const settled = deferred<NotificationActionSettlement>();
    const undo = vi.fn(() => true);
    mocks.registry = [[action(async () => ({ message: '10초 뒤 처리합니다.', undo, undoMs: 10_000, settled: settled.promise, undoneMessage: '승인 처리를 되돌렸습니다.' }))]];
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' }));
    fireEvent.click(await screen.findByRole('button', { name: '되돌리기: 결재 요청' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('승인 처리를 되돌렸습니다.', { selector: 'p:not([aria-live])' })).toBeInTheDocument();
    await act(async () => { settled.resolve({ kind: 'done', message: '늦은 결과' }); await settled.promise; });
    expect(mocks.toast).not.toHaveBeenCalledWith('늦은 결과', 'success');
    expect(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' })).toBeEnabled();
  });

  it('같은 대기열을 나눠 쓰는 결재함에서 되돌려 settled 가 되돌림으로 끝나면, 카드도 되돌림으로 옮기고 이탈 경고를 거둔다', async () => {
    const settled = deferred<NotificationActionSettlement>();
    // 결재함이 먼저 취소했으므로 이 카드의 되돌리기는 할 일이 없다(누르면 '이미 보냈다' 고 잘못 말하던 결함).
    const undo = vi.fn(() => false);
    mocks.registry = [[action(async () => ({ message: '10초 뒤 처리합니다.', undo, undoMs: 10_000, settled: settled.promise, undoneMessage: '승인 처리를 되돌렸습니다.' }))]];
    renderDrawer();
    const approve = screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' });
    fireEvent.click(approve);
    await screen.findByRole('button', { name: '되돌리기: 결재 요청' });
    // 이탈 경고는 대기 상태를 그린 뒤 effect 가 건다 — 단추가 보인 순간에는 아직 걸리기 전일 수 있다(CI 부하에서 실패, 2026-10-18).
    //   한 번 걸리고 한 번 풀리는 것을 기다려 본다. 기다림이 끝나도 상태가 틀리면 그대로 실패한다.
    await waitFor(() => {
      const queuedLeave = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(queuedLeave);
      expect(queuedLeave.defaultPrevented).toBe(true);
    });

    await act(async () => { settled.resolve({ kind: 'undone' }); await settled.promise; });

    expect(await screen.findByText('승인 처리를 되돌렸습니다.', { selector: 'p:not([aria-live])' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '되돌리기: 결재 요청' })).not.toBeInTheDocument();
    await waitFor(() => {
      const leave = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leave);
      expect(leave.defaultPrevented).toBe(false);
    });
    expect(undo).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    // 대기 중에는 [승인] 자리에 되돌리기가 있었다 — 되돌림으로 옮기면 [승인] 이 다시 그려지고 누를 수 있다.
    expect(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' })).toBeEnabled();
  });

  it('판정 실패·서버 거부는 사유를 카드 아래 경보로, 무엇을 못 했는지는 토스트로 알리고 다시 누를 수 있다', async () => {
    const refused = Object.assign(new Error('refused'), { response: { status: 409, data: { message: '이미 처리됐거나 지금 내 차례가 아닙니다.' } } });
    const submit = vi.fn().mockRejectedValueOnce(refused);
    mocks.registry = [[action(submit)]];
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('이미 처리됐거나 지금 내 차례가 아닙니다.');
    expect(mocks.toast).toHaveBeenCalledWith('결재를 승인하지 못했습니다.', 'error');
    expect(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' })).toBeEnabled();
  });

  it('보낸 뒤의 서버 거부도 사유를 경보로 보인다', async () => {
    const settled = deferred<NotificationActionSettlement>();
    mocks.registry = [[action(async () => ({ message: '10초 뒤 처리합니다.', undo: () => true, undoMs: 10_000, settled: settled.promise }))]];
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' }));
    await screen.findByRole('button', { name: '되돌리기: 결재 요청' });
    await act(async () => {
      settled.reject(Object.assign(new Error('forbidden'), { response: { status: 403, data: { message: '결재 권한이 없습니다.' } } }));
      await settled.promise.catch(() => undefined);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('결재 권한이 없습니다.');
  });

  it('바로 처리는 한 번만 보내고, 판정하는 동안 단추를 잠그며(aria-busy), 실패하면 사유를 보인다', async () => {
    let rejectWrite: (error: unknown) => void = () => undefined;
    const submit = vi.fn();
    submit.mockReturnValueOnce(new Promise((_, reject) => { rejectWrite = reject; }));
    mocks.registry = [[action(submit)]];
    renderDrawer();
    const approve = screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' });

    act(() => { fireEvent.click(approve); fireEvent.click(approve); });

    // 호스트의 handleNotificationAction 이 기여의 action.submit 을 부른다 — 같은 알림은 한 번만이다.
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ notificationId: 1, target: '41' }));
    await waitFor(() => expect(approve).toBeDisabled());
    expect(approve).toHaveAttribute('aria-busy', 'true');
    expect(approve).toHaveTextContent('확인 중…');
    await act(async () => { rejectWrite(Object.assign(new Error('refused'), { response: { status: 403, data: { message: '결재 권한이 없습니다.' } } })); });

    expect(await screen.findByRole('alert')).toHaveTextContent('결재 권한이 없습니다.');
    expect(approve).toBeEnabled();
  });

  it('[열기] 는 읽음 처리하고 드로어를 닫는다', () => {
    mocks.registry = [[action(vi.fn())]];
    const handlers = renderDrawer();
    fireEvent.click(screen.getByRole('link', { name: '열기: 결재 요청' }));
    expect(handlers.onMarkRead).toHaveBeenCalledWith(1);
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('인증 epoch 가 전진하면 대기 중인 알림 액션 상태와 aria-live 문구를 비우고 뒤늦은 undone 제목을 표시하지 않는다', async () => {
    const settled = deferred<NotificationActionSettlement>();
    const undo = vi.fn(() => false);
    mocks.registry = [[action(async () => ({
      message: 'A 비밀 문서 승인을 10초 뒤 처리합니다.',
      undo,
      undoMs: 10_000,
      settled: settled.promise,
      undoneMessage: 'A 비밀 문서 승인을 되돌렸습니다.',
    }))]];
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' }));
    await screen.findByRole('button', { name: '되돌리기: 결재 요청' });

    await act(async () => {
      advanceAuthorizationRequestEpoch();
      settled.resolve({ kind: 'undone' });
      await settled.promise;
    });

    expect(screen.queryByRole('button', { name: '되돌리기: 결재 요청' })).not.toBeInTheDocument();
    expect(screen.queryByText(/A 비밀 문서/)).not.toBeInTheDocument();
  });

  it('완료 시 전역 토스트에는 문서 제목을 빼고 toastMessage 만 넘기며, epoch 전진 시 서랍의 제목도 제거한다', async () => {
    const settled = deferred<NotificationActionSettlement>();
    mocks.registry = [[action(async () => ({
      message: '‘A 비밀 문서’ 승인을 10초 뒤 처리합니다.',
      undo: () => true,
      undoMs: 10_000,
      settled: settled.promise,
      undoneMessage: '승인을 되돌렸습니다.',
    }))]];
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' }));
    await screen.findByRole('button', { name: '되돌리기: 결재 요청' });

    await act(async () => {
      settled.resolve({
        kind: 'done',
        message: '‘A 비밀 문서’ 승인했습니다.',
        toastMessage: '결재를 승인했습니다.',
      });
      await settled.promise;
    });

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('결재를 승인했습니다.', 'success'));
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.stringContaining('A 비밀 문서'), expect.anything());
    expect(screen.getByText('‘A 비밀 문서’ 승인했습니다.', { selector: 'p:not([aria-live])' })).toBeInTheDocument();

    act(() => { advanceAuthorizationRequestEpoch(); });
    expect(screen.queryByText(/A 비밀 문서/)).not.toBeInTheDocument();
  });

  it('이전 epoch 요청의 뒤늦은 finally 가 새 epoch 요청의 동일 알림 동기 잠금을 풀지 않는다', async () => {
    const first = deferred<NotificationActionOutcome>();
    const second = deferred<NotificationActionOutcome>();
    const submit = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    mocks.registry = [[action(submit)]];
    renderDrawer();
    const button = screen.getByRole('button', { name: '결재 바로 승인: 결재 요청' });

    fireEvent.click(button);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));

    act(() => { advanceAuthorizationRequestEpoch(); });
    fireEvent.click(button);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));

    await act(async () => {
      first.resolve({ message: '이전 요청 완료' });
      await first.promise;
    });
    // 새 epoch 의 요청이 진행 중일 때 이전 finally 가 잠금을 지워 두 번째 클릭이 들어가면 안 된다.
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.resolve({ message: '새 요청 완료' });
      await second.promise;
    });
  });

});
