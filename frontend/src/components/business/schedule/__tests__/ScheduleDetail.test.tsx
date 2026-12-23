import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeptSchedule } from '@/types/business/schedule';
import { ScheduleDetail } from '../ScheduleDetail';

const mocks = vi.hoisted(() => ({ getDeptSchedule: vi.fn(), respond: vi.fn(), toast: vi.fn(), permissions: [] as string[] }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/delivery-channels', () => ({ hasDeliveryChannel: () => true }));
vi.mock('@/app/components/ui/attachment-file-list', () => ({ AttachmentFileList: () => null }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptSchedule: mocks.getDeptSchedule,
  respondDeptScheduleAttendance: mocks.respond,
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

function renderDetail(preview?: DeptSchedule) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ScheduleDetail schdlSn={7} preview={preview} /></QueryClientProvider>);
}

describe('일정 상세', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['SCHEDULE_READ', 'SCHEDULE_UPDATE'];
    mocks.getDeptSchedule.mockResolvedValue(SCHEDULE);
    mocks.respond.mockResolvedValue(undefined);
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

  it('목록에서 연 창은 상세를 잠시 못 읽어도 읽은 행을 보이고, 볼 수 없게 됐으면 행도 보이지 않는다', async () => {
    const row = { ...SCHEDULE, attendees: undefined };
    mocks.getDeptSchedule.mockRejectedValue(httpError(503));
    const { unmount } = renderDetail(row);
    expect(await screen.findByRole('alert')).toHaveTextContent('참석자를 불러오지 못했습니다.');
    expect(screen.getByText('안건')).toBeVisible();
    unmount();

    mocks.getDeptSchedule.mockRejectedValue(httpError(403));
    renderDetail(row);
    expect(await screen.findByRole('alert')).toHaveTextContent('이 일정을 볼 권한이 없습니다.');
    expect(screen.queryByText('안건')).not.toBeInTheDocument();
  });
});
