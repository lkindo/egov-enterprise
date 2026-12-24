import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleCreateForm, type ScheduleFormValues } from '../ScheduleCreateForm';

/** 일정 입력 창의 시각·참석자·미리 알림. */
const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  toast: vi.fn(),
  search: vi.fn(),
  notifies: true,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: 'me', esntlId: 'USR_ME', permissions: [], authorizationVersion: 'v1' } }),
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/delivery-channels', () => ({ hasDeliveryChannel: () => mocks.notifies }));
vi.mock('@/services/business/user/UserSearchService', () => ({ userSearchService: { searchAssignableUsers: mocks.search } }));

const renderForm = (props: Partial<React.ComponentProps<typeof ScheduleCreateForm>> = {}) => render(
  <ScheduleCreateForm defaultYmd="20261224" onSubmit={mocks.submit} onCancel={vi.fn()} {...props} />,
);
const name = () => screen.getByRole('textbox', { name: /일정명/ });
const allDay = () => screen.getByRole('checkbox', { name: '종일' });
const field = (label: RegExp) => screen.getByLabelText(label);
const reminder = () => screen.getByRole('combobox', { name: '미리 알림' });
const submitted = async () => {
  fireEvent.submit(name().closest('form')!);
  await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
  return mocks.submit.mock.calls[0]![0] as ScheduleFormValues;
};
const pickAttendee = async (user: ReturnType<typeof userEvent.setup>, person: string) => {
  await user.click(screen.getByRole('button', { name: '참석자 추가' }));
  const picker = within(await screen.findByRole('dialog', { name: '참석자 검색' }));
  const keyword = picker.getByRole('textbox', { name: '사용자 검색어 입력' });
  await user.clear(keyword);
  await user.type(keyword, `${person}{Enter}`);
  await user.click(await picker.findByRole('button', { name: `사용자 선택: ${person}` }));
};

describe('일정 입력 창의 시각과 미리 알림', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notifies = true;
    mocks.submit.mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    // 한국 2026-12-24 13:20
    vi.setSystemTime(new Date('2026-12-24T04:20:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('새 일정은 종일로 열리고, 종일을 끄면 다음 정시부터 한 시간과 30분 전 알림을 채운다', async () => {
    renderForm();
    expect(allDay()).toBeChecked();
    expect(screen.queryByLabelText(/시작 시각/)).not.toBeInTheDocument();
    expect(reminder()).toHaveValue('');

    fireEvent.click(allDay());

    expect(field(/시작 시각/)).toHaveValue('14:00');
    expect(field(/종료 시각/)).toHaveValue('15:00');
    expect(reminder()).toHaveValue('MIN30');
    fireEvent.change(name(), { target: { value: '회의' } });
    expect(await submitted()).toMatchObject({ schdlBgngHm: '1400', schdlEndHm: '1500', bfhdNotiSeCd: 'MIN30' });
    expect(mocks.submit.mock.calls[0]![0]).not.toHaveProperty('allDay');
  });

  it('시각이 있는 일정을 종일로 바꾸면 두 시각을 비우고, 종일에 없는 미리 알림도 거둔다', async () => {
    renderForm({
      mode: 'edit',
      initialData: { schdlNm: '회의', schdlBgngYmd: '20261230', schdlEndYmd: '20261230', schdlBgngHm: '0930', schdlEndHm: '1000', bfhdNotiSeCd: 'MIN10' },
    });
    expect(allDay()).not.toBeChecked();
    expect(reminder()).toHaveValue('MIN10');

    fireEvent.click(allDay());

    expect(within(reminder()).getAllByRole('option').map((option) => option.textContent)).toEqual(['없음', '당일 오전 9시', '하루 전 오전 9시']);
    expect(await submitted()).toMatchObject({ schdlBgngHm: '', schdlEndHm: '', bfhdNotiSeCd: '' });
  });

  it('시작을 종료 뒤로 옮기면 길이를 지키며 종료도 옮긴다', () => {
    renderForm({ initialData: { schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1400', schdlEndHm: '1530' } });

    fireEvent.change(field(/시작 시각/), { target: { value: '23:00' } });

    expect(field(/종료일/)).toHaveValue('2026-12-25');
    expect(field(/종료 시각/)).toHaveValue('00:30');
  });

  it('시작을 치는 도중의 값으로 길이를 재지 않는다', () => {
    renderForm({ initialData: { schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1400', schdlEndHm: '1500' } });
    const begin = field(/시작 시각/);

    // 브라우저는 '16' 을 치는 동안 '01:00' 도 보낸다.
    fireEvent.focus(begin);
    fireEvent.change(begin, { target: { value: '01:00' } });
    fireEvent.change(begin, { target: { value: '16:00' } });
    expect(field(/종료 시각/)).toHaveValue('17:00');
    expect(field(/종료일/)).toHaveValue('2026-12-24');

    // 다시 앞으로 고치면 처음의 종료로 돌아온다.
    fireEvent.change(begin, { target: { value: '13:00' } });
    expect(field(/종료 시각/)).toHaveValue('15:00');
  });

  it('같은 날 종료 시각이 시작 시각보다 늦지 않으면 막고 종료 시각으로 이동한다', async () => {
    renderForm({ initialData: { schdlNm: '회의', schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1400', schdlEndHm: '1530' } });
    fireEvent.change(field(/종료 시각/), { target: { value: '14:00' } });

    fireEvent.submit(name().closest('form')!);

    expect(await screen.findAllByText(/종료 시각은 시작 시각보다 늦어야 합니다/)).not.toHaveLength(0);
    await waitFor(() => expect(field(/종료 시각/)).toHaveFocus());
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('시각을 비우면 종일로 저장하지 않고 막는다', async () => {
    renderForm({ initialData: { schdlNm: '회의', schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1400', schdlEndHm: '1530' } });
    fireEvent.change(field(/시작 시각/), { target: { value: '' } });

    fireEvent.submit(name().closest('form')!);

    expect(await screen.findAllByText(/시작 시각을 입력하세요/)).not.toHaveLength(0);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('알림 시각이 이미 지났으면 보내지 않는다고 알린다', () => {
    renderForm({ initialData: { schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1340', schdlEndHm: '1500', bfhdNotiSeCd: 'MIN30' } });
    expect(screen.getByText('알림 시각이 지나 보내지 않습니다.')).toBeVisible();

    fireEvent.change(reminder(), { target: { value: 'MIN10' } });

    expect(screen.queryByText('알림 시각이 지나 보내지 않습니다.')).not.toBeInTheDocument();
  });

  it('반복이면 알림 시각이 지난 일정에만 보내지 않는다고 알린다', () => {
    renderForm({ mode: 'create', initialData: { schdlBgngYmd: '20261224', schdlEndYmd: '20261224', schdlBgngHm: '1340', schdlEndHm: '1500', bfhdNotiSeCd: 'MIN30' } });
    fireEvent.change(screen.getByRole('combobox', { name: '반복' }), { target: { value: 'WEEK' } });

    expect(screen.getByText('알림 시각이 지난 일정에는 보내지 않습니다.')).toBeVisible();
  });

  it('알림 기능이 없는 구성에서는 미리 알림을 묻지도 고르지도 않는다', async () => {
    mocks.notifies = false;
    renderForm();
    fireEvent.click(allDay());

    expect(screen.queryByRole('combobox', { name: '미리 알림' })).not.toBeInTheDocument();
    fireEvent.change(name(), { target: { value: '회의' } });
    expect(await submitted()).toMatchObject({ schdlBgngHm: '1400', bfhdNotiSeCd: '' });
  });

  it.each([
    ['종일에 없는', 'MIN30', ''],
    ['종일에도 있는', 'DAY1', 'DAY1'],
  ])('알림 기능이 없어도 저장돼 있던 %s 미리 알림(%s)은 종일로 바꿀 때 서버가 받는 값으로 보낸다', async (_label, saved, sent) => {
    mocks.notifies = false;
    renderForm({
      mode: 'edit',
      initialData: { schdlNm: '회의', schdlBgngYmd: '20261230', schdlEndYmd: '20261230', schdlBgngHm: '0930', schdlEndHm: '1000', bfhdNotiSeCd: saved },
    });

    fireEvent.click(allDay());

    expect(await submitted()).toMatchObject({ schdlBgngHm: '', bfhdNotiSeCd: sent });
  });

  it('알림 기능이 없는 구성에서 종일을 켰다 끄면 저장돼 있던 미리 알림을 그대로 보낸다', async () => {
    mocks.notifies = false;
    renderForm({
      mode: 'edit',
      initialData: { schdlNm: '회의', schdlBgngYmd: '20261230', schdlEndYmd: '20261230', schdlBgngHm: '0930', schdlEndHm: '1000', bfhdNotiSeCd: 'MIN10' },
    });

    fireEvent.click(allDay());
    fireEvent.click(allDay());

    expect(await submitted()).toMatchObject({ schdlBgngHm: '0930', schdlEndHm: '1000', bfhdNotiSeCd: 'MIN10' });
  });
});

describe('일정 입력 창의 반복', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notifies = true;
    mocks.submit.mockResolvedValue(undefined);
  });
  const unit = () => screen.getByRole('combobox', { name: '반복' });
  const weekday = (label: string) => screen.getByRole('button', { name: `${label}요일` });

  it('고르지 않으면 규칙을 보내지 않고, 매주를 고르면 요일과 끝내는 날을 정해 몇 건이 생기는지 보인다', async () => {
    renderForm({ defaultYmd: '20261228' });
    expect(screen.queryByLabelText(/반복을 끝내는 날/)).not.toBeInTheDocument();

    fireEvent.change(unit(), { target: { value: 'WEEK' } });

    expect(weekday('월')).toHaveAttribute('aria-pressed', 'true');
    expect(weekday('월')).toBeDisabled();
    fireEvent.click(weekday('수'));
    fireEvent.change(screen.getByRole('combobox', { name: '반복 간격' }), { target: { value: '2' } });
    fireEvent.change(field(/반복을 끝내는 날/), { target: { value: '2027-01-15' } });
    expect(screen.getByText(/일정 4건을 등록합니다: 2026-12-28 \(월\) ~ 2027-01-13 \(수\)/)).toBeVisible();

    fireEvent.change(name(), { target: { value: '회의' } });
    const sent = await submitted();
    expect(sent.repeat).toEqual({ unit: 'WEEK', every: 2, days: ['MONDAY', 'WEDNESDAY'], lastYmd: '20270115' });
    expect(Object.keys(sent).filter((key) => key.startsWith('repeat'))).toEqual(['repeat']);
  });

  it('시작일을 옮기면 그 요일로 다시 세고, 매월은 그 날이 없는 달을 건너뛴다고 알린다', async () => {
    renderForm({ defaultYmd: '20261228' });
    fireEvent.change(unit(), { target: { value: 'MONTH' } });
    expect(screen.queryByRole('button', { name: '월요일' })).not.toBeInTheDocument();
    fireEvent.change(field(/^시작일/), { target: { value: '2026-12-31' } });
    expect(screen.getByText(/31일이 없는 달은 건너뜁니다/)).toBeVisible();
    fireEvent.change(field(/반복을 끝내는 날/), { target: { value: '2027-03-31' } });
    expect(screen.getByText(/일정 3건을 등록합니다/)).toBeVisible();

    fireEvent.change(name(), { target: { value: '회의' } });
    expect((await submitted()).repeat).toEqual({ unit: 'MONTH', every: 1, lastYmd: '20270331' });
  });

  it('저장할 수 없는 반복은 이유를 끝내는 날에 보이고 보내지 않는다', async () => {
    renderForm({ defaultYmd: '20261228' });
    fireEvent.change(name(), { target: { value: '회의' } });
    fireEvent.change(unit(), { target: { value: 'DAY' } });
    fireEvent.change(field(/반복을 끝내는 날/), { target: { value: '2027-06-30' } });

    fireEvent.submit(name().closest('form')!);

    expect(await screen.findAllByText(/반복은 한 번에 100회까지 등록할 수 있습니다/)).not.toHaveLength(0);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('수정 창에서는 반복을 묻지 않는다', () => {
    renderForm({ mode: 'edit', initialData: { schdlNm: '회의', schdlBgngYmd: '20261228', schdlEndYmd: '20261228' } });
    expect(screen.queryByRole('combobox', { name: '반복' })).not.toBeInTheDocument();
  });
});

describe('일정 입력 창의 참석자', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notifies = true;
    mocks.submit.mockResolvedValue(undefined);
    mocks.search.mockImplementation(async (keyword: string) => [
      { esntlId: keyword === '나' ? 'USR_ME' : `USR_${keyword}`, userNm: keyword, deptNm: '기획부' },
    ]);
  });

  it('검색 창의 제출은 일정을 저장하지 않고, 고른 사람의 식별자만 보낸다', async () => {
    const user = userEvent.setup();
    renderForm();
    fireEvent.change(name(), { target: { value: '회의' } });

    await pickAttendee(user, '김참석');

    expect(mocks.submit).not.toHaveBeenCalled();
    expect(within(screen.getByRole('list', { name: '참석자 목록' })).getByText('김참석')).toBeVisible();
    expect((await submitted()).attendeeIds).toEqual(['USR_김참석']);
  });

  it('참석자를 빼면 남은 사람만 보내고, 모두 빼면 빈 목록을 보낸다', async () => {
    const user = userEvent.setup();
    renderForm({
      mode: 'edit',
      initialData: {
        schdlNm: '회의', schdlBgngYmd: '20261224', schdlEndYmd: '20261224',
        attendees: [{ esntlId: 'USR_A', userNm: '김참석' }, { esntlId: 'USR_B', userNm: '이참석' }],
      },
    });

    await user.click(screen.getByRole('button', { name: '김참석 참석자에서 빼기' }));
    expect(screen.getByRole('group', { name: '참석자 (1명)' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '이참석 참석자에서 빼기' }));

    expect((await submitted()).attendeeIds).toEqual([]);
  });

  it.each([
    ['미리 알림을 고르면 알림도 받는다고', true, '당일 오전 9시', '등록한 사람은 참석자로 넣지 않아도 일정을 볼 수 있고, 시작 알림을 끄지 않았으면 미리 알림도 받습니다.'],
    ['미리 알림이 없으면 볼 수 있다고만', true, null, '등록한 사람은 참석자로 넣지 않아도 일정을 볼 수 있습니다.'],
    ['알림 기능이 없으면 볼 수 있다고만', false, null, '등록한 사람은 참석자로 넣지 않아도 일정을 볼 수 있습니다.'],
  ])('등록하는 본인은 넣지 않고, %s 알린다', async (_label, notifies, picked, message) => {
    const user = userEvent.setup();
    mocks.notifies = notifies;
    renderForm({ defaultYmd: '29991224' });
    if (picked) await user.selectOptions(reminder(), picked);

    // 한 글자 검색은 보내지 않으므로 두 글자로 찾는다.
    mocks.search.mockResolvedValue([{ esntlId: 'USR_ME', userNm: '나본인' }]);
    await pickAttendee(user, '나본인');

    expect(mocks.toast).toHaveBeenCalledWith(message, 'info');
    expect(screen.queryByRole('list', { name: '참석자 목록' })).not.toBeInTheDocument();
  });

  it('50명이면 더 넣지 못한다', () => {
    renderForm({
      initialData: { attendees: Array.from({ length: 50 }, (_, index) => ({ esntlId: `USR_${index}`, userNm: `참석 ${index}` })) },
    });
    expect(screen.getByRole('button', { name: '참석자 추가' })).toBeDisabled();
    expect(screen.getByText('참석자는 50명까지 넣을 수 있습니다.')).toBeVisible();
  });
});
