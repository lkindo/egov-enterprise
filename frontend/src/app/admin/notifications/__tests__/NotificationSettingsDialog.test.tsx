import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationSettingsDialog } from '../NotificationSettingsDialog';

const mocks = vi.hoisted(() => ({ execute: vi.fn(), toast: vi.fn() }));

vi.mock('@/lib/api/generated-api-client', () => ({ executeGeneratedOperation: mocks.execute }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

type Descriptor = { id: string };
/** 서버에 저장된 값. 조회는 언제나 이것을 돌려준다. */
let stored: Record<string, boolean>;

function groups() {
  return [
    { category: 'APPROVAL', categoryNm: '결재', items: [
      { notiSeCd: 'APRV_TODO', notiSeNm: '내가 처리할 결재', description: '결재할 차례가 된 때', declinable: false, received: true },
      { notiSeCd: 'APRV_REF', notiSeNm: '참조 문서', description: '참조로 지정된 때', declinable: true, received: stored.APRV_REF },
    ] },
    { category: 'MAIL', categoryNm: '메일', items: [
      { notiSeCd: 'MAIL_FAILED', notiSeNm: '메일 발송 실패', description: '보낸 메일이 실패한 때', declinable: false, received: true },
    ] },
    { category: 'NOTE', categoryNm: '쪽지', items: [
      { notiSeCd: 'NOTE_ARRIVED', notiSeNm: '새 쪽지', description: '쪽지를 받은 때', declinable: true, received: stored.NOTE_ARRIVED },
    ] },
  ];
}

function serve(change: (body: { notiSeCd: string; received: boolean }) => Promise<void> | void) {
  mocks.execute.mockImplementation(async (descriptor: Descriptor, args: { body?: { notiSeCd: string; received: boolean } }) => {
    if (descriptor.id === 'getNotificationSettings') return groups();
    await change(args.body!);
    return null;
  });
}

function calls(id: string) {
  return mocks.execute.mock.calls.filter(([descriptor]) => (descriptor as Descriptor).id === id);
}

function open() {
  // 앱의 기본값과 같이 창 복귀 때 저절로 다시 읽지 않게 둔다. 켜 두면 창이 스스로 다시 읽는지를 볼 수 없다.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><NotificationSettingsDialog isOpen onClose={vi.fn()} /></QueryClientProvider>);
}

describe('NotificationSettingsDialog', () => {
  afterEach(() => { focusManager.setFocused(undefined); onlineManager.setOnline(true); });
  beforeEach(() => {
    vi.clearAllMocks();
    stored = { APRV_REF: true, NOTE_ARRIVED: false };
    serve((body) => { stored[body.notiSeCd] = body.received; });
  });

  it('끌 수 있는 종류만 스위치로 보이고 나머지는 항상 받는 알림에 모은다', async () => {
    open();

    expect(await screen.findByRole('switch', { name: '참조 문서' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '새 쪽지' })).not.toBeChecked();
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    expect(screen.getByRole('switch', { name: '참조 문서' })).toHaveAccessibleDescription('참조로 지정된 때');
    // 끌 수 있는 것이 없는 분류는 스위치 쪽에 빈 제목으로 남지 않는다.
    expect(screen.queryByRole('region', { name: '메일 알림' })).not.toBeInTheDocument();

    const always = within(screen.getByRole('region', { name: '항상 받는 알림' }));
    expect(always.getByText('결재 · 내가 처리할 결재')).toBeInTheDocument();
    expect(always.getByText('메일 · 메일 발송 실패')).toBeInTheDocument();
    expect(always.queryByText(/참조 문서/)).not.toBeInTheDocument();
  });

  it('바꾼 종류 하나만 저장하고 다시 읽은 값을 보인다', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('switch', { name: '참조 문서' }));

    await waitFor(() => expect(calls('getNotificationSettings')).toHaveLength(2));
    expect(calls('changeNotificationSetting').map(([, args]) => args)).toEqual([{ body: { notiSeCd: 'APRV_REF', received: false } }]);
    await waitFor(() => expect(screen.getByRole('switch', { name: '참조 문서' })).toHaveAttribute('aria-busy', 'false'));
    expect(screen.getByRole('switch', { name: '참조 문서' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: '새 쪽지' })).not.toBeChecked();
  });

  it('저장하는 동안 고른 값을 보이며 겹친 누름을 보내지 않고 초점을 지킨다', async () => {
    let finish!: () => void;
    serve(() => new Promise<void>((resolve) => { finish = resolve; }));
    open();
    const target = await screen.findByRole('switch', { name: '참조 문서' });
    target.focus();
    // 같은 틱의 두 번 누름은 다시 그리기 전이라 동기 잠금만 막는다.
    act(() => { target.click(); target.click(); });

    await waitFor(() => expect(target).toHaveAttribute('aria-busy', 'true'));
    expect(target).toHaveAttribute('aria-disabled', 'true');
    // jsdom 은 disabled 가 되어도 초점을 옮기지 않지만 브라우저는 초점을 버린다.
    expect(target).toBeEnabled();
    expect(target).not.toBeChecked();
    expect(target).toHaveFocus();
    expect(calls('changeNotificationSetting')).toHaveLength(1);
    await act(async () => { finish(); });
  });

  it('저장하지 못하면 스위치를 되돌리고 어느 종류인지 알린다', async () => {
    const user = userEvent.setup();
    serve(() => { throw new Error('네트워크 오류'); });
    open();
    await user.click(await screen.findByRole('switch', { name: '참조 문서' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringMatching(/^'참조 문서' 수신 설정: ./), 'error'));
    await waitFor(() => expect(screen.getByRole('switch', { name: '참조 문서' })).toHaveAttribute('aria-busy', 'false'));
    expect(screen.getByRole('switch', { name: '참조 문서' })).toBeChecked();

    // 잠금이 풀려 다시 바꿀 수 있다.
    serve((body) => { stored[body.notiSeCd] = body.received; });
    await user.click(screen.getByRole('switch', { name: '참조 문서' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: '참조 문서' })).not.toBeChecked());
    await waitFor(() => expect(stored.APRV_REF).toBe(false));
  });

  it('저장은 됐는데 응답을 잃으면 서버에 저장된 값을 보인다', async () => {
    const user = userEvent.setup();
    serve((body) => { stored[body.notiSeCd] = body.received; throw new Error('응답 없음'); });
    open();
    await user.click(await screen.findByRole('switch', { name: '참조 문서' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('switch', { name: '참조 문서' })).toHaveAttribute('aria-busy', 'false'));
    expect(screen.getByRole('switch', { name: '참조 문서' })).not.toBeChecked();
  });

  it('다른 탭에서 바꾸고 돌아오면 바뀐 값을 보인다', async () => {
    open();
    expect(await screen.findByRole('switch', { name: '참조 문서' })).toBeChecked();
    stored.APRV_REF = false;
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });

    await waitFor(() => expect(screen.getByRole('switch', { name: '참조 문서' })).not.toBeChecked());
  });

  it('돌아오기 전에 시작한 조회가 늦게 도착해도 바뀐 값을 덮지 않는다', async () => {
    let answerOld!: () => void;
    serve(() => undefined);
    const latest = mocks.execute.getMockImplementation()!;
    mocks.execute.mockImplementationOnce(() => new Promise((resolve) => {
      const old = groups();
      answerOld = () => resolve(old);
    }));
    open();
    await waitFor(() => expect(calls('getNotificationSettings')).toHaveLength(1));
    mocks.execute.mockImplementation(latest);
    stored.APRV_REF = false;
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });

    expect(await screen.findByRole('switch', { name: '참조 문서' })).not.toBeChecked();
    await act(async () => { answerOld(); });
    expect(screen.getByRole('switch', { name: '참조 문서' })).not.toBeChecked();
  });

  it('저장한 직후 연결이 끊기면 이전 값을 보이지 않고, 연결되면 저장된 값을 보인다', async () => {
    const user = userEvent.setup();
    serve((body) => { stored[body.notiSeCd] = body.received; onlineManager.setOnline(false); throw new Error('응답 없음'); });
    open();
    await user.click(await screen.findByRole('switch', { name: '참조 문서' }));

    expect(await screen.findByText(/연결이 끊겨 수신 설정을 확인하지 못했습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByRole('switch', { name: '참조 문서' })).not.toBeChecked();
  });

  it('저장한 뒤 다시 읽지 못하면 확인되지 않은 값을 보이지 않는다', async () => {
    const user = userEvent.setup();
    open();
    const target = await screen.findByRole('switch', { name: '참조 문서' });
    mocks.execute.mockImplementation(async (descriptor: Descriptor) => {
      if (descriptor.id === 'getNotificationSettings') throw new Error('조회 실패');
      return null;
    });
    await user.click(target);

    expect(await screen.findByText('수신 설정을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();

    stored.APRV_REF = false;
    serve(() => undefined);
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('switch', { name: '참조 문서' })).not.toBeChecked();
  });
});
