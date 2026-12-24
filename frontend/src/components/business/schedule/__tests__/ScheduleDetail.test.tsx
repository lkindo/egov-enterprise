import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeptSchedule } from '@/types/business/schedule';
import { ScheduleDetail } from '../ScheduleDetail';

const mocks = vi.hoisted(() => ({ getDeptSchedule: vi.fn(), respond: vi.fn(), respondFollowing: vi.fn(), toast: vi.fn(), permissions: [] as string[] }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/delivery-channels', () => ({ hasDeliveryChannel: () => true }));
vi.mock('@/app/components/ui/attachment-file-list', () => ({ AttachmentFileList: () => null }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptSchedule: mocks.getDeptSchedule,
  respondDeptScheduleAttendance: mocks.respond,
  respondFollowingDeptScheduleAttendance: mocks.respondFollowing,
}));

const SCHEDULE: DeptSchedule = {
  schdlSn: 7, version: 4, schdlSeCd: '2', schdlDeptId: 'D1', schdlNm: '분기 회의', schdlCn: '안건', authorNm: '박등록',
  schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1400', schdlEndHm: '1530', bfhdNotiSeCd: 'MIN30',
  attendeeCount: 2, myAtndRspnsCd: 'WAIT',
  attendees: [
    { esntlId: 'USR_A', userNm: '김참석', deptNm: '기획부', atndRspnsCd: 'ACCEPT' },
    { esntlId: 'USR_ME', userNm: '나참석', atndRspnsCd: 'WAIT' },
  ],
};
const httpError = (status: number) => Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status } });

function renderDetail(preview?: DeptSchedule, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(<QueryClientProvider client={client}><ScheduleDetail schdlSn={7} preview={preview} /></QueryClientProvider>);
  return { ...view, client };
}

/** 다시 읽고 그 결과가 화면에 그려질 때까지 기다린다. 조회 결과는 다음 틱에 전해져, 바로 단언하면 앞의 화면을 본다. */
const reread = (client: QueryClient) => act(async () => {
  await client.invalidateQueries();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
});

describe('일정 상세', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['SCHEDULE_READ', 'SCHEDULE_UPDATE'];
    mocks.getDeptSchedule.mockResolvedValue(SCHEDULE);
    mocks.respond.mockResolvedValue(undefined);
    mocks.respondFollowing.mockResolvedValue(undefined);
  });

  it('시각·미리 알림과 참석자의 응답을 보인다', async () => {
    renderDetail();
    expect(await screen.findByText('14:00 ~ 15:30')).toBeVisible();
    expect(screen.getByText('30분 전')).toBeVisible();
    const people = within(screen.getByRole('list', { name: '참석자 목록' })).getAllByRole('listitem').map((item) => item.textContent);
    expect(people).toEqual(['김참석기획부참석', '나참석미응답']);
  });

  it('참석 여부를 읽은 버전으로 보내고 일정을 다시 읽는다', async () => {
    renderDetail();
    const control = within(await screen.findByRole('group', { name: '내 참석 여부' }));
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, myAtndRspnsCd: 'ACCEPT' });

    fireEvent.click(control.getByRole('button', { name: '참석' }));
    fireEvent.click(control.getByRole('button', { name: '불참' }));

    await waitFor(() => expect(control.getByRole('button', { name: '참석' })).toHaveAttribute('aria-pressed', 'true'));
    expect(mocks.respond).toHaveBeenCalledTimes(1);
    expect(mocks.respond).toHaveBeenCalledWith(7, 'ACCEPT', 4);
    expect(mocks.toast).toHaveBeenCalledWith("'참석'으로 답했습니다.", 'success');
  });

  it('이후 일정에도 같은 답을 고르면 받은 회차에 함께 답하고, 이미 한 답도 옮길 수 있다', async () => {
    const followingInvitations = [
      { schdlSn: 8, version: 0, schdlBgngYmd: '20261231', atndRspnsCd: 'WAIT' },
      { schdlSn: 9, version: 2, schdlBgngYmd: '20270107', atndRspnsCd: 'ACCEPT' },
    ];
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, repeated: true, myAtndRspnsCd: 'ACCEPT', followingInvitations });
    renderDetail();
    const accept = await screen.findByRole('button', { name: '참석' });
    expect(screen.getByText('반복 일정')).toBeVisible();
    fireEvent.click(accept);
    expect(mocks.respond).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox', { name: '이후 일정 2건에도 같은 답' }));
    fireEvent.click(accept);
    fireEvent.click(accept);

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("이후 일정 2건까지 '참석'으로 답했습니다.", 'success'));
    expect(mocks.respondFollowing).toHaveBeenCalledTimes(1);
    expect(mocks.respondFollowing).toHaveBeenCalledWith(7, 'ACCEPT', 4, 'ACCEPT', followingInvitations);
    expect(mocks.respond).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '이후 일정 2건에도 같은 답' })).not.toBeChecked());
  });

  it('함께 답하기가 거절되거나 회차가 달라지면 고른 것을 풀고, 고르면 모든 날짜를 보인다', async () => {
    const invitation = (schdlSn: number, schdlBgngYmd: string) => ({ schdlSn, version: 0, schdlBgngYmd, atndRspnsCd: 'WAIT' });
    const four = [invitation(8, '20261231'), invitation(9, '20270107'), invitation(10, '20270114'), invitation(11, '20270121')];
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, repeated: true, followingInvitations: four });
    renderDetail();
    const checkbox = await screen.findByRole('checkbox', { name: '이후 일정 4건에도 같은 답' });
    expect(checkbox).toHaveAccessibleDescription(/2026-12-31 \(목\).*외 1건/);
    fireEvent.click(checkbox);
    expect(within(screen.getByRole('list', { name: '함께 답할 일정' })).getAllByRole('listitem').at(-1)).toHaveTextContent('2027-01-21 (목)');
    mocks.respondFollowing.mockRejectedValue(httpError(409));
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, repeated: true, followingInvitations: [...four, invitation(12, '20270128')] });

    fireEvent.click(screen.getByRole('button', { name: '참석' }));

    expect(await screen.findByRole('checkbox', { name: '이후 일정 5건에도 같은 답' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '불참' }));
    await waitFor(() => expect(mocks.respond).toHaveBeenCalledTimes(1));
    expect(mocks.respondFollowing).toHaveBeenCalledTimes(1);
  });

  it('다시 읽어 회차가 달라졌다가 처음으로 돌아와도 고른 것이 되살아나지 않는다', async () => {
    const invitation = (schdlSn: number) => ({ schdlSn, version: 0, schdlBgngYmd: '20261231', atndRspnsCd: 'WAIT' });
    const answers = [[invitation(8), invitation(9)], [invitation(8)], [invitation(8), invitation(9)]];
    const read = (index: number) => ({ ...SCHEDULE, repeated: true, followingInvitations: answers[index] });
    mocks.getDeptSchedule.mockResolvedValue(read(0));
    renderDetail();
    fireEvent.click(await screen.findByRole('checkbox', { name: '이후 일정 2건에도 같은 답' }));
    mocks.respondFollowing.mockRejectedValue(httpError(500));

    for (const index of [1, 2]) {
      mocks.getDeptSchedule.mockResolvedValue(read(index));
      if (index === 2) mocks.respond.mockRejectedValue(httpError(500));
      fireEvent.click(screen.getByRole('button', { name: '참석' }));
      await screen.findByRole('checkbox', { name: `이후 일정 ${answers[index]!.length}건에도 같은 답` });
      await waitFor(() => expect(screen.getByRole('button', { name: '참석' })).toBeEnabled());
    }

    expect(screen.getByRole('checkbox', { name: '이후 일정 2건에도 같은 답' })).not.toBeChecked();
  });

  it('함께 바꿀 수 있는 사람에게는 이후 회차의 날짜를 보인다', async () => {
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, repeated: true, following: [
      { schdlSn: 8, version: 0, schdlBgngYmd: '20261231', schdlBgngHm: '1400', sameContents: true },
    ] });
    renderDetail();
    expect(await screen.findByText('이후 1건: 2026-12-31 (목)')).toBeVisible();
  });

  it('그 사이 일시가 바뀌어 거절되면 새 일시를 다시 읽어 보인다', async () => {
    renderDetail();
    const accept = await screen.findByRole('button', { name: '참석' });
    mocks.respond.mockRejectedValue(httpError(409));
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, version: 5, schdlBgngHm: '1600', schdlEndHm: '1700' });

    fireEvent.click(accept);

    expect(await screen.findByText('16:00 ~ 17:00')).toBeVisible();
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('다시 읽기가 잠시 실패하면 전에 읽은 내용임을 알리고, 다시 읽을 때까지 답을 받지 않는다', async () => {
    renderDetail();
    const accept = await screen.findByRole('button', { name: '참석' });
    mocks.respond.mockRejectedValue(httpError(409));
    mocks.getDeptSchedule.mockRejectedValue(httpError(503));
    fireEvent.click(accept);

    expect(await screen.findByRole('alert')).toHaveTextContent('최신 일정을 불러오지 못해 전에 읽은 내용을 보이고 있습니다.');
    expect(screen.getByText('14:00 ~ 15:30')).toBeVisible();
    expect(accept).toBeDisabled();

    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, version: 5, schdlBgngHm: '1600', schdlEndHm: '1700' });
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(await screen.findByText('16:00 ~ 17:00')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(accept).toBeEnabled();
  });

  it('참석자가 아니면 응답 단추가 없고, 응답 권한이 없는 참석자에게는 이유를 보인다', async () => {
    mocks.getDeptSchedule.mockResolvedValue({ ...SCHEDULE, myAtndRspnsCd: undefined });
    const { unmount } = renderDetail();
    await screen.findByRole('list', { name: '참석자 목록' });
    expect(screen.queryByRole('group', { name: '내 참석 여부' })).not.toBeInTheDocument();
    unmount();

    mocks.permissions = ['SCHEDULE_READ'];
    mocks.getDeptSchedule.mockResolvedValue(SCHEDULE);
    renderDetail();
    expect(await screen.findByText(/참석 여부를 답하려면 일정 수정 권한이 필요합니다/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '참석' })).not.toBeInTheDocument();
  });

  it.each([
    [403, '이 일정을 볼 권한이 없습니다.', false],
    [404, '일정을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.', false],
    [503, '일정을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.', true],
  ])('상세 조회 실패 %s 의 이유를 나눠 말한다', async (status, message, retryable) => {
    mocks.getDeptSchedule.mockRejectedValue(httpError(status));
    renderDetail();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryAllByRole('button', { name: '다시 불러오기' })).toHaveLength(retryable ? 1 : 0);
  });

  it.each([2, 0])('목록에서 연 창(참석자 %s명)은 상세를 잠시 못 읽어도 읽은 행을 보이고, 최신이 아님과 다시 불러올 길을 알린다', async (attendeeCount) => {
    mocks.getDeptSchedule.mockRejectedValue(httpError(503));
    renderDetail({ ...SCHEDULE, attendees: undefined, attendeeCount });
    expect(await screen.findByRole('alert')).toHaveTextContent('최신 일정을 불러오지 못해 전에 읽은 내용을 보이고 있습니다.');
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeEnabled();
    expect(screen.getByText('안건')).toBeVisible();
    expect(screen.queryAllByText('참석자를 불러오지 못했습니다.')).toHaveLength(attendeeCount > 0 ? 1 : 0);
  });

  it('볼 수 없게 됐으면 목록에서 읽은 행도 보이지 않는다', async () => {
    mocks.getDeptSchedule.mockRejectedValue(httpError(403));
    renderDetail({ ...SCHEDULE, attendees: undefined });
    expect(await screen.findByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    expect(screen.queryByText('안건')).not.toBeInTheDocument();
  });

  it('볼 수 없다는 답을 받은 뒤에는 다시 읽기가 일시적으로 실패해도 전에 읽은 내용을 되살리지 않는다', async () => {
    const { client } = renderDetail();
    expect(await screen.findByText('안건')).toBeVisible();

    mocks.getDeptSchedule.mockRejectedValue(httpError(403));
    await reread(client);
    expect(await screen.findByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    mocks.getDeptSchedule.mockRejectedValue(httpError(503));
    await reread(client);

    expect(mocks.getDeptSchedule).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    expect(screen.queryByText('안건')).not.toBeInTheDocument();

    mocks.getDeptSchedule.mockResolvedValue(SCHEDULE);
    await reread(client);
    expect(await screen.findByText('안건')).toBeVisible();
  });

  it('캐시에 남은 상세가 목록보다 오래됐으면 다시 읽는 동안 목록의 내용을 보인다', async () => {
    const { client, unmount } = renderDetail();
    expect(await screen.findByText('안건')).toBeVisible();
    unmount();

    let resolveDetail!: (value: DeptSchedule) => void;
    mocks.getDeptSchedule.mockReturnValue(new Promise<DeptSchedule>((resolve) => { resolveDetail = resolve; }));
    renderDetail({ ...SCHEDULE, version: 5, schdlCn: '고친 안건', attendees: undefined }, client);

    expect(screen.getByText('고친 안건')).toBeVisible();
    expect(screen.queryByText('안건')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '참석' })).not.toBeInTheDocument();
    await act(async () => resolveDetail({ ...SCHEDULE, version: 5, schdlCn: '고친 안건' }));
    expect(await screen.findByRole('button', { name: '참석' })).toBeEnabled();
  });
});
