import React, { act } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import type { UserInfo } from '@/services/foundation/auth/authService';
import type { SmsDto } from '@/services/foundation/operation/SmsAdminService';
import type { PageResponse } from '@/types/foundation/system';

/**
 * 문자 발송 이력 — 화면이 떠 있는 채 계정이 바뀌면 이전 계정이 읽은 발송 이력을 다시 보이지 않는다.
 *
 * 서버는 발신자가 아닌 사람에게 발신 번호를 가리고 본문을 비워 보낸다. 첫 쪽(서버가 미리 채운 값)과 화면이 마지막으로 그린 쪽은 그것을
 * 읽은 계정의 것이라, 다른 탭의 로그인으로 계정이 바뀐 뒤 그 값으로 캐시를 다시 만들거나 새 계정의 응답을 기다리는 동안 자리표시로
 * 보이면 발신자 본인만 볼 내용이 다음 계정에게 보인다. 실제 AuthProvider·앱 조회 클라이언트로 본다.
 */
const mocks = vi.hoisted(() => ({
  getSmsList: vi.fn(),
  getDeliveryStatus: vi.fn(),
  getCurrentUser: vi.fn(),
  reload: vi.fn(),
  reopen: vi.fn(),
  sessionHandler: null as null | ((message: { type: 'signed-in' } | { type: 'signed-out' }) => void),
}));

vi.mock('@/services/foundation/operation/SmsAdminService', () => ({
  smsAdminService: {
    getSmsList: mocks.getSmsList,
    getDeliveryStatus: mocks.getDeliveryStatus,
    getSmsRecipients: vi.fn(),
    sendSms: vi.fn(),
  },
}));
vi.mock('@/services/foundation/auth/authService', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), getCurrentUser: mocks.getCurrentUser },
}));
// 다른 계정이 확정되면 AuthContext 가 문서를 다시 받으라고 한다. 이 시험은 다시 받기 전까지(또는 '나가기 확인'을 취소해 남은
//   화면에서) 화면이 스스로 이전 계정의 자료를 쓰지 않는지 본다.
vi.mock('@/lib/auth/page-reload', () => ({ reloadCurrentPage: mocks.reload, reopenForAnotherAccount: mocks.reopen }));
vi.mock('@/lib/auth/session-broadcast', () => ({
  announceSession: vi.fn(),
  listenSession: (handler: (message: { type: 'signed-in' } | { type: 'signed-out' }) => void) => {
    mocks.sessionHandler = handler;
    return () => { mocks.sessionHandler = null; };
  },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/uss/ion/sms',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ children }: React.PropsWithChildren) => <main>{children}</main>,
}));

const { AuthProvider } = await import('@/contexts/AuthContext');
const { default: SmsAdminClient } = await import('../SmsAdminClient');

const userOf = (id: string) => ({
  id, esntlId: `E-${id}`, name: id, role: 'USER', groups: [], permissions: ['SMS_READ'], authorizationVersion: 'v1',
}) as unknown as UserInfo;
const alice = userOf('alice');

/** 발신자(alice)에게는 번호와 본문이, 다른 사람에게는 가린 번호와 빈 본문이 온다. */
const pageOf = (page: number, row: Pick<SmsDto, 'sndngTelno' | 'sndngCn'>): PageResponse<SmsDto> => ({
  list: [{
    smsTrsmSn: page, ...row, recptnCnt: 1, successCnt: 1, failureCnt: 0, pendingCnt: 0, frstRgtrId: 'alice', crtDt: '2026-12-01T09:00:00',
  }],
  total: 25,
  page,
  size: 10,
  totalPage: 3,
});
const ALICE_FIRST = pageOf(1, { sndngTelno: '02-1234-5678', sndngCn: 'alice 가 보낸 첫 쪽 본문' });
const BOB_FIRST = pageOf(1, { sndngTelno: '02-****-5678', sndngCn: undefined });

function renderScreen() {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider initialUser={alice}>
        <SmsAdminClient initialSmsList={ALICE_FIRST} initialPrincipal={initialDataPrincipalOf(alice)} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return client;
}

/** 다른 탭에서 bob 으로 로그인했다는 신호를 받는다. */
async function signInAsBobElsewhere() {
  mocks.getCurrentUser.mockResolvedValue(userOf('bob'));
  await act(async () => { mocks.sessionHandler?.({ type: 'signed-in' }); });
  await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mocks.reopen).toHaveBeenCalledTimes(1));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('문자 발송 이력 — 화면이 떠 있는 채 계정이 바뀔 때', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
    mocks.getCurrentUser.mockResolvedValue(alice);
    mocks.getDeliveryStatus.mockResolvedValue({ deliveryConfigured: false, defaultSenderTelno: null });
    mocks.getSmsList.mockImplementation(() => new Promise(() => {}));
  });

  it('같은 계정의 일상 확인은 서버가 채운 첫 쪽을 그대로 쓴다', async () => {
    renderScreen();
    expect(await screen.findByText('alice 가 보낸 첫 쪽 본문')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalledTimes(2));

    expect(screen.getByText('alice 가 보낸 첫 쪽 본문')).toBeInTheDocument();
    expect(mocks.getSmsList).not.toHaveBeenCalled();
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(mocks.reopen).not.toHaveBeenCalled();
  });

  it('다른 계정으로 바뀌면 이전 계정의 첫 쪽을 다시 쓰지 않고 새 계정으로 다시 읽는다', async () => {
    renderScreen();
    expect(await screen.findByText('alice 가 보낸 첫 쪽 본문')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
    const bobFirst = deferred<PageResponse<SmsDto>>();
    mocks.getSmsList.mockImplementation(() => bobFirst.promise);

    await signInAsBobElsewhere();

    await waitFor(() => expect(mocks.getSmsList).toHaveBeenCalledWith(expect.objectContaining({ page: 1, size: 10 })));
    expect(screen.queryByText('alice 가 보낸 첫 쪽 본문')).not.toBeInTheDocument();
    expect(screen.queryByText('02-1234-5678')).not.toBeInTheDocument();

    await act(async () => { bobFirst.resolve(BOB_FIRST); });
    expect(await screen.findByText('발신자 본인만 내용을 볼 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('alice 가 보낸 첫 쪽 본문')).not.toBeInTheDocument();
  });

  it('다른 계정으로 바뀐 뒤 새 계정의 응답을 기다리는 동안 이전 계정이 보던 쪽을 자리표시로 보이지 않는다', async () => {
    const user = userEvent.setup();
    mocks.getSmsList.mockImplementation(({ page }: { page: number }) => Promise.resolve(
      page === 1 ? ALICE_FIRST : pageOf(2, { sndngTelno: '02-1234-5678', sndngCn: 'alice 가 보낸 둘째 쪽 본문' }),
    ));
    renderScreen();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(await screen.findByText('alice 가 보낸 둘째 쪽 본문')).toBeInTheDocument();
    const bobSecond = deferred<PageResponse<SmsDto>>();
    mocks.getSmsList.mockImplementation(() => bobSecond.promise);

    await signInAsBobElsewhere();

    await waitFor(() => expect(mocks.getSmsList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    expect(screen.queryByText('alice 가 보낸 둘째 쪽 본문')).not.toBeInTheDocument();
    expect(screen.queryByText('02-1234-5678')).not.toBeInTheDocument();

    await act(async () => { bobSecond.resolve(pageOf(2, { sndngTelno: '02-****-5678', sndngCn: undefined })); });
    expect(await screen.findByText('발신자 본인만 내용을 볼 수 있습니다.')).toBeInTheDocument();
  });

  it('다음 쪽을 불러오는 도중 다른 계정으로 바뀌면 자리표시로 보이던 이전 계정의 쪽을 거둔다', async () => {
    // 자리표시를 보이는 중에 같은 자리표시 함수면 TanStack Query 는 함수를 다시 부르지 않고 직전 값을 쓴다 — 그 경우를 본다.
    const user = userEvent.setup();
    const aliceSecond = deferred<PageResponse<SmsDto>>();
    mocks.getSmsList.mockImplementation(() => aliceSecond.promise);
    renderScreen();
    await waitFor(() => expect(mocks.getCurrentUser).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(mocks.getSmsList).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
    // alice 의 둘째 쪽을 기다리는 동안 첫 쪽이 자리표시로 보인다.
    expect(screen.getByText('alice 가 보낸 첫 쪽 본문')).toBeInTheDocument();
    const bobSecond = deferred<PageResponse<SmsDto>>();
    mocks.getSmsList.mockImplementation(() => bobSecond.promise);

    await signInAsBobElsewhere();

    // 계정을 확인하기 전과 뒤에 한 번씩 다시 읽을 수 있다(GAP-AUTHSWITCH-001) — 횟수가 아니라 둘째 쪽을 다시 읽었는지 본다.
    await waitFor(() => expect(mocks.getSmsList.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(mocks.getSmsList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    await waitFor(() => expect(screen.queryByText('alice 가 보낸 첫 쪽 본문')).not.toBeInTheDocument());
    expect(screen.queryByText('02-1234-5678')).not.toBeInTheDocument();

    await act(async () => { bobSecond.resolve(pageOf(2, { sndngTelno: '02-****-5678', sndngCn: undefined })); });
    expect(await screen.findByText('발신자 본인만 내용을 볼 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('alice 가 보낸 첫 쪽 본문')).not.toBeInTheDocument();

    // 전환 전에 보낸 alice 의 둘째 쪽 요청이 늦게 끝나도 화면에 붙지 않는다.
    await act(async () => { aliceSecond.resolve(pageOf(2, { sndngTelno: '02-1234-5678', sndngCn: 'alice 가 보낸 둘째 쪽 본문' })); });
    expect(screen.queryByText('alice 가 보낸 둘째 쪽 본문')).not.toBeInTheDocument();
    expect(screen.queryByText('02-1234-5678')).not.toBeInTheDocument();
    expect(screen.getByText('발신자 본인만 내용을 볼 수 있습니다.')).toBeInTheDocument();
  });
});
