import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizationKeys } from '@/queries/authorization-keys';
import SecurityDeptAuthorityClient from '../SecurityDeptAuthorityClient';

const mocks = vi.hoisted(() => ({ permissions: [] as string[], getDepartments: vi.fn(), getGroups: vi.fn(), getDepartmentMemberships: vi.fn(), updateDepartmentMemberships: vi.fn(), confirm: vi.fn(), toast: vi.fn() }));
const { updateDepartmentMemberships } = mocks;
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'operator', authorizationVersion: 'a1', permissions: mocks.permissions } }) }));
vi.mock('@/services/foundation/system/AuthorizationAdminService', () => ({ authorizationAdminService: mocks }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/patterns/work-list-page', () => ({ WorkListPage: ({ title, actions, filter, children }: { title: string; actions: ReactNode; filter: ReactNode; children: ReactNode }) => <main><h1>{title}</h1>{actions}{filter}{children}</main> }));
const snapshot = { departmentId: 'D1', version: 'd1', complete: true, users: [
  { userId: 'ESNTL_A', loginId: 'login-a', userName: '사용자 가', groups: ['CONTENT'], version: 'm1', complete: true },
  { userId: 'ESNTL_B', loginId: 'login-b', userName: '사용자 나', groups: ['SURVEY'], version: 'm2', complete: true },
] };
async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(<QueryClientProvider client={client}><SecurityDeptAuthorityClient /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: '기획부' }));
  await screen.findByRole('region', { name: '부서 구성원 그룹 배정' });
  return { client, unmount };
}
const REASON = '담당 업무 변경';
/** 저장할 변경이 있을 때만 나타나는 사유 칸을 채운다. */
const fillReason = () => {
  const field = screen.queryByRole('textbox', { name: '바꾸는 사유' });
  if (field) fireEvent.change(field, { target: { value: REASON } });
};

describe('department multi-group assignment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['AUTHRT_READ', 'AUTHRT_ASSIGN'];
    mocks.getDepartments.mockResolvedValue([{ id: 'D1', name: '기획부' }, { id: 'D2', name: '인사부' }]);
    mocks.getGroups.mockResolvedValue([{ code: 'CONTENT', name: '콘텐츠', version: 'g1' }, { code: 'SURVEY', name: '설문', version: 'g2' }, { code: 'ROLE_ANONYMOUS', name: '공개 메뉴', version: 'g3' }]);
    mocks.getDepartmentMemberships.mockResolvedValue(snapshot);
    updateDepartmentMemberships.mockResolvedValue({ ...snapshot, version: 'd2' });
    mocks.confirm.mockResolvedValue(true);
  });
  it('전체 명부를 표시하되 선택 전에는 적용하지 않는다', async () => {
    await setup();
    expect(screen.getByRole('checkbox', { name: /사용자 가 · login-a/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: '선택한 0명에게 적용' })).toBeDisabled();
    expect(mocks.getDepartmentMemberships).toHaveBeenCalledWith('D1');
  });
  it('선택 사용자에게 한 그룹만 ADD하고 기존 타 그룹은 요청으로 덮어쓰지 않는다', async () => {
    await setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가 · login-a/ }));
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 1명에게 적용' }));
    expect(updateDepartmentMemberships).toHaveBeenCalledWith('D1', { userIds: ['ESNTL_A'], groupCode: 'SURVEY', action: 'ADD', endYmd: null, reason: REASON, version: 'd1', complete: true });
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('다른 그룹은 유지됩니다') }));
    // 확인창은 선택지에 보이는 그룹 이름으로 말하고, 서버가 그룹을 식별하는 코드를 함께 적는다.
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('선택한 1명에게 설문 (SURVEY) 그룹을 추가합니다.') }));
  });
  it('이름이 같은 그룹도 확인문의 코드로 가르고 요청은 고른 코드로 보낸다', async () => {
    mocks.getGroups.mockResolvedValue([{ code: 'CONTENT', name: '콘텐츠', version: 'g1' }, { code: 'SURVEY_HQ', name: '설문', version: 'g2' }, { code: 'SURVEY_BR', name: '설문', version: 'g4' }]);
    await setup();
    const groupSelect = screen.getByRole('combobox', { name: '권한 그룹' });
    expect(within(groupSelect).getAllByRole('option').map((option) => option.textContent)).toEqual(['그룹 선택', '콘텐츠(CONTENT)', '설문(SURVEY_HQ)', '설문(SURVEY_BR)']);
    await userEvent.selectOptions(groupSelect, 'SURVEY_BR');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가 · login-a/ }));
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 1명에게 적용' }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('선택한 1명에게 설문 (SURVEY_BR) 그룹을 추가합니다.') }));
    expect(updateDepartmentMemberships).toHaveBeenCalledWith('D1', { userIds: ['ESNTL_A'], groupCode: 'SURVEY_BR', action: 'ADD', endYmd: null, reason: REASON, version: 'd1', complete: true });
  });
  it('이름이 다른 그룹의 코드 표기로 끝나도 확인문은 고른 그룹의 코드를 붙인다', async () => {
    mocks.getGroups.mockResolvedValue([{ code: 'HQ', name: '설문', version: 'g1' }, { code: 'LAB', name: '설문 (HQ)', version: 'g2' }]);
    await setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'LAB');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가 · login-a/ }));
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 1명에게 적용' }));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('선택한 1명에게 설문 (HQ) (LAB) 그룹을 추가합니다.') }));
    expect(updateDepartmentMemberships).toHaveBeenCalledWith('D1', { userIds: ['ESNTL_A'], groupCode: 'LAB', action: 'ADD', endYmd: null, reason: REASON, version: 'd1', complete: true });
  });
  it('회수는 REMOVE delta로 전송하고 전체 구성원 선택도 명시적으로 수행한다', async () => {
    await setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '변경 방식' }), 'REMOVE');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'CONTENT');
    await userEvent.click(screen.getByRole('button', { name: '전체 구성원 선택' }));
    expect(screen.getByText(/선택한 사용자에게서 지정한 그룹만 회수합니다\./)).toBeInTheDocument();
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 2명에게 적용' }));
    expect(updateDepartmentMemberships).toHaveBeenCalledWith('D1', { userIds: ['ESNTL_A', 'ESNTL_B'], groupCode: 'CONTENT', action: 'REMOVE', endYmd: null, reason: REASON, version: 'd1', complete: true });
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('선택한 2명에게서 콘텐츠 (CONTENT) 그룹을 회수합니다.') }));
  });
  it('부서가 없거나 검색어와 맞는 부서가 없으면 빈 목록 안내를 보인다', async () => {
    mocks.getDepartments.mockResolvedValue([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SecurityDeptAuthorityClient /></QueryClientProvider>);
    const departmentList = screen.getByRole('region', { name: '부서 목록' });
    expect(await within(departmentList).findByText('등록된 부서가 없습니다.')).toHaveAttribute('role', 'status');
    mocks.getDepartments.mockResolvedValue([{ id: 'D1', name: '기획부' }]);
    await act(async () => { await client.invalidateQueries(); });
    await within(departmentList).findByRole('button', { name: '기획부' });
    expect(within(departmentList).queryByRole('status')).not.toBeInTheDocument();
    const search = screen.getByRole('textbox', { name: '부서 검색' });
    expect(search).toHaveAttribute('placeholder', '부서명 또는 부서 ID');
    expect(search).toHaveAccessibleDescription('부서명 또는 부서 ID');
    await userEvent.type(search, 'd1');
    expect(within(departmentList).getByRole('button', { name: '기획부' })).toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, '없는부서');
    expect(within(departmentList).getByRole('status')).toHaveTextContent('"없는부서"에 대한 검색 결과가 없습니다.');
  });
  it('공백만 넣은 검색어는 조건이 없는 것으로 보고 부서 목록을 그대로 보인다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SecurityDeptAuthorityClient /></QueryClientProvider>);
    const departmentList = screen.getByRole('region', { name: '부서 목록' });
    await within(departmentList).findByRole('button', { name: '기획부' });
    await userEvent.type(screen.getByRole('textbox', { name: '부서 검색' }), '  ');
    expect(within(departmentList).getByRole('button', { name: '기획부' })).toBeInTheDocument();
    expect(within(departmentList).getByRole('button', { name: '인사부' })).toBeInTheDocument();
    expect(within(departmentList).queryByText('등록된 부서가 없습니다.')).not.toBeInTheDocument();
    expect(within(departmentList).queryByRole('status')).not.toBeInTheDocument();
  });
  it('명부 구성원의 부분 배정 응답은 변경을 막는다', async () => {
    mocks.getDepartmentMemberships.mockResolvedValue({ ...snapshot, users: [{ ...snapshot.users[0], complete: false }] });
    await setup();
    expect(screen.getByRole('alert')).toHaveTextContent('전체 명부를 확인하지 못해');
    expect(screen.getByRole('button', { name: '전체 구성원 선택' })).toBeDisabled();
  });
  it('다른 관리자의 명부 revision을 적용하기 전에는 저장을 막는다', async () => {
    const { client } = await setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('button', { name: '전체 구성원 선택' }));
    act(() => client.setQueryData(['authorization', 'operator', 'a1', 'department-memberships', 'D1'], { ...snapshot, version: 'd3' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '선택한 2명에게 적용' })).toBeDisabled());
    expect(updateDepartmentMemberships).not.toHaveBeenCalled();
  });
  it('A2 방향키 선택과 상세 패널 Tab 이동을 유지한다', async () => {
    await setup();
    const first = screen.getByRole('button', { name: '기획부' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const next = screen.getByRole('button', { name: '인사부' });
    await waitFor(() => expect(next).toHaveAttribute('aria-current', 'true'));
    expect(next).toHaveFocus();
    await screen.findByRole('region', { name: '부서 구성원 그룹 배정' });
    fireEvent.keyDown(next, { key: 'Tab' });
    expect(screen.getByRole('button', { name: '선택 취소 · 최신 명부 적용' })).toHaveFocus();
  });
  it('선택한 부서는 주색 안쪽 고리·연한 주색 면·굵기로 가르고 aria-current·aria-pressed 를 유지한다', async () => {
    await setup();
    const chosen = screen.getByRole('button', { name: '기획부' });
    const other = screen.getByRole('button', { name: '인사부' });
    expect(chosen).toHaveAttribute('aria-pressed', 'true');
    expect(chosen).toHaveAttribute('aria-current', 'true');
    for (const cls of ['ring-1', 'ring-inset', 'ring-primary', 'bg-primary/10', 'font-bold', 'text-foreground']) expect(chosen).toHaveClass(cls);
    expect(chosen).not.toHaveClass('border-primary');
    expect(chosen).not.toHaveClass('bg-secondary');
    expect(other).toHaveAttribute('aria-pressed', 'false');
    for (const cls of ['ring-primary', 'bg-primary/10', 'font-bold']) expect(other).not.toHaveClass(cls);
  });
  it('부서 전환 중에는 이전 부서 명부를 재사용하지 않는다', async () => {
    await setup();
    mocks.getDepartmentMemberships.mockReturnValue(new Promise(() => undefined));
    await userEvent.click(screen.getByRole('button', { name: '인사부' }));
    expect(screen.queryByRole('region', { name: '부서 구성원 그룹 배정' })).not.toBeInTheDocument();
  });
  it('공개 메뉴 그룹은 ADD 대상에서 제외하고 기존 잘못된 배정의 REMOVE는 허용한다', async () => {
    await setup();
    expect(screen.queryByRole('option', { name: '공개 메뉴(ROLE_ANONYMOUS)' })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '변경 방식' }), 'REMOVE');
    expect(screen.getByRole('option', { name: '공개 메뉴(ROLE_ANONYMOUS)' })).toBeInTheDocument();
  });
  it('조회 전용 사용자에게 배정 동작을 제공하지 않는다', async () => {
    mocks.permissions = ['AUTHRT_READ'];
    await setup();
    expect(screen.queryByRole('button', { name: /명에게 적용/ })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /사용자 가/ })).toBeDisabled();
  });
  it('같은 tick 중복 적용을 차단하고 실패 후 명부와 선택을 유지한다', async () => {
    let rejectWrite: (error: Error) => void = () => undefined;
    updateDepartmentMemberships.mockImplementation(() => new Promise((_resolve, reject) => { rejectWrite = reject; }));
    await setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가/ }));
    const submit = screen.getByRole('button', { name: '선택한 1명에게 적용' });
    fillReason();
    act(() => { fireEvent.click(submit); fireEvent.click(submit); });
    await waitFor(() => expect(updateDepartmentMemberships).toHaveBeenCalledTimes(1));
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toBeDisabled();
    act(() => rejectWrite(new Error('명부가 변경되었습니다.')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('명부가 변경되었습니다.', 'error'));
    expect(screen.getByRole('checkbox', { name: /사용자 가/ })).toBeChecked();
  });
  it('적용이 409 로 거부되면 명부를 다시 읽어 옛 버전으로 다시 적용하지 못하게 하고 최신 명부 적용을 안내한다', async () => {
    updateDepartmentMemberships.mockRejectedValueOnce(Object.assign(new Error('구성원이나 배정이 바뀌었습니다.'), { response: { status: 409 } }));
    await setup();
    const readsBefore = mocks.getDepartmentMemberships.mock.calls.length;
    mocks.getDepartmentMemberships.mockResolvedValue({ ...snapshot, version: 'd3' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가/ }));
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 1명에게 적용' }));

    await waitFor(() => expect(screen.getByText('구성원이나 배정 정보가 변경되었습니다. 최신 명부를 적용한 뒤 다시 선택하세요.')).toBeInTheDocument());
    expect(mocks.getDepartmentMemberships.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(screen.getByRole('button', { name: '선택한 1명에게 적용' })).toBeDisabled();
    expect(updateDepartmentMemberships).toHaveBeenCalledTimes(1);
  });
  it('409 뒤 다시 읽기마저 실패해도 편집기와 고른 구성원을 남기고 적용을 잠그며, 다시 읽기가 되살아나면 최신 명부 적용을 안내한다', async () => {
    updateDepartmentMemberships.mockRejectedValueOnce(Object.assign(new Error('구성원이나 배정이 바뀌었습니다.'), { response: { status: 409 } }));
    await setup();
    mocks.getDepartmentMemberships.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 503'), { isAxiosError: true, response: { status: 503 } }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가/ }));
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 1명에게 적용' }));

    const readFailed = "명부를 다시 불러오지 못해 적용을 잠갔습니다. 위의 '새로 조회'로 다시 시도하세요.";
    expect(await screen.findByText(readFailed)).toHaveAttribute('role', 'status');
    expect(screen.getByRole('region', { name: '부서 구성원 그룹 배정' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /사용자 가/ })).toBeChecked();
    expect(screen.getByRole('button', { name: '선택한 1명에게 적용' })).toBeDisabled();

    mocks.getDepartmentMemberships.mockResolvedValue({ ...snapshot, version: 'd3' });
    await userEvent.click(screen.getByRole('button', { name: '새로 조회' }));
    await waitFor(() => expect(screen.queryByText(readFailed)).not.toBeInTheDocument());
    expect(screen.getByText('구성원이나 배정 정보가 변경되었습니다. 최신 명부를 적용한 뒤 다시 선택하세요.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /사용자 가/ })).toBeChecked();
    expect(screen.getByRole('button', { name: '선택한 1명에게 적용' })).toBeDisabled();
    expect(updateDepartmentMemberships).toHaveBeenCalledTimes(1);
  });
  it('그룹 목록만 다시 읽기에 실패해도 편집기와 고른 구성원을 남기고 적용을 잠근다', async () => {
    await setup();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가/ }));
    mocks.getGroups.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 503'), { isAxiosError: true, response: { status: 503 } }));
    await userEvent.click(screen.getByRole('button', { name: '새로 조회' }));

    expect(await screen.findByText("명부를 다시 불러오지 못해 적용을 잠갔습니다. 위의 '새로 조회'로 다시 시도하세요.")).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /사용자 가/ })).toBeChecked();
    expect(screen.getByRole('button', { name: '선택한 1명에게 적용' })).toBeDisabled();
    expect(updateDepartmentMemberships).not.toHaveBeenCalled();
  });
  it('화면을 떠난 뒤 늦게 온 409 는 그 부서 명부만 다시 읽고, 다른 화면이 보는 권한 조회는 다시 읽지 않는다', async () => {
    let rejectWrite: (error: unknown) => void = () => undefined;
    updateDepartmentMemberships.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectWrite = reject; }));
    const { client, unmount } = await setup();
    // 같은 QueryClient 를 쓰는 다른 화면(권한 그룹 허브)의 그룹 상세 — 다시 읽히다 실패하면 그 화면의 저장하지 않은 그룹 초안이 내려간다.
    const otherScreenRead = vi.fn().mockResolvedValue({ code: 'CONTENT', version: 'g1' });
    const otherScreen = new QueryObserver(client, { queryKey: [...authorizationKeys.scope('operator', 'a1'), 'group', 'CONTENT'], queryFn: otherScreenRead });
    const stop = otherScreen.subscribe(() => undefined);
    // 같은 종류의 다른 부서 명부 — 무효화 키에서 부서를 빠뜨리면 이 조회가 다시 읽힌다.
    const otherDepartmentRead = vi.fn().mockResolvedValue({ ...snapshot, departmentId: 'D2' });
    const otherDepartment = new QueryObserver(client, { queryKey: [...authorizationKeys.scope('operator', 'a1'), 'department-memberships', 'D2'], queryFn: otherDepartmentRead });
    const stopOtherDepartment = otherDepartment.subscribe(() => undefined);
    await waitFor(() => expect(otherScreenRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(otherDepartmentRead).toHaveBeenCalledTimes(1));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: '권한 그룹' }), 'SURVEY');
    await userEvent.click(screen.getByRole('checkbox', { name: /사용자 가/ }));
    fillReason();
    await userEvent.click(screen.getByRole('button', { name: '선택한 1명에게 적용' }));
    await waitFor(() => expect(updateDepartmentMemberships).toHaveBeenCalledTimes(1));

    unmount();
    await act(async () => { rejectWrite(Object.assign(new Error('구성원이나 배정이 바뀌었습니다.'), { response: { status: 409 } })); });
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('구성원이나 배정이 바뀌었습니다.', 'error'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(otherScreenRead).toHaveBeenCalledTimes(1);
    expect(otherDepartmentRead).toHaveBeenCalledTimes(1);
    expect(client.getQueryState([...authorizationKeys.scope('operator', 'a1'), 'department-memberships', 'D1'])?.isInvalidated).toBe(true);
    stop();
    stopOtherDepartment();
  });
});
