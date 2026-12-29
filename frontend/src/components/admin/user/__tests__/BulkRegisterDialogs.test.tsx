import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeptBulkRegisterDialog } from '../DeptBulkRegisterDialog';
import { UserBulkRegisterDialog } from '../UserBulkRegisterDialog';

const mocks = vi.hoisted(() => ({
  userCheck: vi.fn(), userRegister: vi.fn(), userTemplate: vi.fn(),
  deptCheck: vi.fn(), deptRegister: vi.fn(), deptTemplate: vi.fn(),
  confirm: vi.fn(), toast: vi.fn(), downloadCsv: vi.fn(),
}));
vi.mock('@/services/foundation/system/UserAdminService', () => ({
  userAdminService: { checkBulkFile: mocks.userCheck, registerInBulk: mocks.userRegister, downloadBulkTemplate: mocks.userTemplate },
}));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({
  deptAdminService: { checkBulkFile: mocks.deptCheck, registerInBulk: mocks.deptRegister, downloadBulkTemplate: mocks.deptTemplate },
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/data-export-excel', () => ({ downloadCsv: mocks.downloadCsv }));

const user = (rowNo: number, change: object = {}) => ({
  rowNo, userId: `user${rowNo}`, userNm: '시험', ognzId: '', deptPath: '', emplNo: '', ofcpsNm: '', emlAddr: '', mblTelno: '', officeTelno: '',
  problems: [], ...change,
});
const chooseFile = () => fireEvent.change(screen.getByLabelText('등록할 엑셀 파일'), {
  target: { files: [new File(['x'], '명단.xlsx')] },
});
const refusal = (status: number, field: string, message: string) => {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError('failed', undefined, config, undefined, {
    status, statusText: '', headers: {}, config, data: { errors: [{ field, message }], message },
  });
};
const status = () => screen.getByRole('status', { hidden: true });

beforeEach(() => vi.clearAllMocks());

describe('UserBulkRegisterDialog', () => {
  const open = () => {
    const onClose = vi.fn();
    const onRegistered = vi.fn();
    render(<UserBulkRegisterDialog isOpen onClose={onClose} onRegistered={onRegistered} />);
    return { onClose, onRegistered };
  };

  it('고칠 행이 있으면 이유를 보이고 등록 단추를 잠근다', async () => {
    mocks.userCheck.mockResolvedValue([user(2), user(3, { problems: [{ column: '아이디', message: '이미 쓰는 아이디입니다.' }] })]);
    open();
    chooseFile();
    expect(await screen.findByText(/이미 쓰는 아이디입니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1명 등록' })).toBeDisabled();
    expect(mocks.userRegister).not.toHaveBeenCalled();
  });

  it('20명씩 나눠 보내고 사람마다 다른 비밀번호를 만들며, 목록에는 등록된 사람만 싣는다', async () => {
    mocks.userCheck.mockResolvedValue(Array.from({ length: 25 }, (_, index) => user(index + 2)));
    mocks.userRegister.mockResolvedValueOnce(20).mockResolvedValueOnce(5);
    const { onRegistered } = open();
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: '25명 등록' }));
    await waitFor(() => expect(status()).toHaveTextContent('등록됨 25'));

    expect(mocks.userRegister.mock.calls.map(([users]) => users.length)).toEqual([20, 5]);
    const sent = mocks.userRegister.mock.calls.flatMap(([users]) => users as { userId: string; pswd: string }[]);
    expect(new Set(sent.map((row) => row.pswd)).size).toBe(25);
    expect(onRegistered).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 목록 받기' }));
    const listed = mocks.downloadCsv.mock.calls[0]?.[0];
    expect(listed.map((row: { userId: string; password: string }) => [row.userId, row.password])).toEqual(sent.map((row) => [row.userId, row.pswd]));
  });

  it('등록하는 동안 userAdminService.registerInBulk 를 한 번만 부르고 단추를 잠그며, 실패하면 이유를 보인다', async () => {
    mocks.userCheck.mockResolvedValue([user(2)]);
    let rejectRegister: (reason: unknown) => void = () => {};
    mocks.userRegister.mockImplementationOnce(() => new Promise((_, reject) => { rejectRegister = reject; }));
    open();
    chooseFile();
    const registerButton = await screen.findByRole('button', { name: '1명 등록' });
    fireEvent.click(registerButton);
    fireEvent.click(registerButton);
    await waitFor(() => expect(registerButton).toBeDisabled());
    expect(registerButton).toHaveAttribute('aria-busy', 'true');
    expect(mocks.userRegister).toHaveBeenCalledTimes(1);
    rejectRegister(refusal(409, 'users[0].userId', '이미 있는 아이디입니다.'));
    expect(await screen.findByText(/2행의 user2을\(를\) 등록할 수 없어 멈췄습니다/)).toBeInTheDocument();
    expect(screen.getByText('이미 있는 아이디입니다.')).toBeInTheDocument();
  });

  it('서버가 한 사람을 거절하면 멈추고 그 사람만 빼고 이어서 등록한다', async () => {
    mocks.userCheck.mockResolvedValue(Array.from({ length: 22 }, (_, index) => user(index + 2)));
    mocks.userRegister.mockRejectedValueOnce(refusal(409, 'users[1].userId', '이미 있는 아이디입니다.')).mockImplementation(async (users) => users.length);
    open();
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: '22명 등록' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('3행의 user3');
    expect(mocks.userRegister).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '남은 21명 등록' }));
    await waitFor(() => expect(status()).toHaveTextContent('등록됨 21'));
    const resent = mocks.userRegister.mock.calls.slice(1).flatMap(([users]) => users.map((row: { userId: string }) => row.userId));
    expect(resent).not.toContain('user3');
    expect(status()).toHaveTextContent('등록 못 함 1');
  });

  it('응답을 받지 못한 사람은 확인 필요로 두고 다시 보내거나 비밀번호 목록에 넣지 않는다', async () => {
    mocks.userCheck.mockResolvedValue(Array.from({ length: 21 }, (_, index) => user(index + 2)));
    mocks.userRegister.mockRejectedValueOnce(new AxiosError('timeout', 'ECONNABORTED')).mockResolvedValue(1);
    open();
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: '21명 등록' }));
    await waitFor(() => expect(status()).toHaveTextContent('확인 필요 20'));
    fireEvent.click(screen.getByRole('button', { name: '남은 1명 등록' }));
    await waitFor(() => expect(status()).toHaveTextContent('등록됨 1'));
    expect(mocks.userRegister.mock.calls[1]?.[0]).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 목록 받기' }));
    expect(mocks.downloadCsv.mock.calls[0]?.[0]).toHaveLength(1);
  });

  it('등록했다는 수가 보낸 수와 다르면 아무의 비밀번호도 목록에 넣지 않고 목록을 다시 읽게 한다', async () => {
    mocks.userCheck.mockResolvedValue([user(2), user(3)]);
    mocks.userRegister.mockResolvedValue(1);
    const { onRegistered } = open();
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: '2명 등록' }));
    await waitFor(() => expect(status()).toHaveTextContent('확인 필요 2'));
    expect(screen.queryByRole('button', { name: '비밀번호 목록 받기' })).not.toBeInTheDocument();
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('등록하는 동안 Esc 로 닫으려 하면 다음 묶음을 보내지 않고 결과를 보인다', async () => {
    mocks.userCheck.mockResolvedValue(Array.from({ length: 40 }, (_, index) => user(index + 2)));
    let finishFirst: (count: number) => void = () => {};
    mocks.userRegister.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    const { onClose } = open();
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: '40명 등록' }));
    await screen.findByRole('button', { name: '멈추기' });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(await screen.findByRole('button', { name: '멈추는 중…' })).toBeDisabled();
    finishFirst(20);
    await waitFor(() => expect(status()).toHaveTextContent('등록됨 20 · 등록 전 20'));
    expect(mocks.userRegister).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('등록하기 전에 저장할 부서와 나머지 값을 모두 보인다', async () => {
    mocks.userCheck.mockResolvedValue([user(2, { ognzId: 'ORG_7', deptPath: '경영본부 > 인사팀', emplNo: 'A01', mblTelno: '01012345678' })]);
    open();
    chooseFile();
    expect(await screen.findByText('(ORG_7)')).toBeInTheDocument();
    expect(screen.getByText('사번 A01 · 휴대전화 01012345678')).toBeInTheDocument();
  });

  it('비밀번호 목록을 받지 않고 닫으려 하면 확인을 받는다', async () => {
    mocks.userCheck.mockResolvedValue([user(2)]);
    mocks.userRegister.mockResolvedValue(1);
    mocks.confirm.mockResolvedValueOnce(false);
    const { onClose } = open();
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: '1명 등록' }));
    await screen.findByRole('button', { name: '비밀번호 목록 받기' });
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '비밀번호 목록 받기' }));
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: '닫기' }).at(-1)!);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
  });
});

describe('DeptBulkRegisterDialog', () => {
  const dept = (rowNo: number, path: string, change: object = {}) => ({ rowNo, path, ognzExpln: '', ognzId: '', upOgnzId: '', problems: [], ...change });

  it('새 부서와 이미 있는 부서를 가르고 등록하면 닫는다', async () => {
    mocks.deptCheck.mockResolvedValue([dept(2, '경영본부', { ognzId: 'HQ' }), dept(3, '경영본부 > 총무팀', { upOgnzId: 'HQ', ognzExpln: '살림' })]);
    mocks.deptRegister.mockResolvedValue(1);
    const onClose = vi.fn();
    const onRegistered = vi.fn();
    render(<DeptBulkRegisterDialog isOpen onClose={onClose} onRegistered={onRegistered} />);
    chooseFile();
    expect(await screen.findByText('살림')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '새 부서 1개 등록' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.deptRegister).toHaveBeenCalledWith([
      { path: '경영본부', ognzExpln: '', ognzId: 'HQ', upOgnzId: '' }, { path: '경영본부 > 총무팀', ognzExpln: '살림', ognzId: '', upOgnzId: 'HQ' },
    ]);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('등록하는 동안 deptAdminService.registerInBulk 를 한 번만 부르고 단추를 잠그며, 실패하면 이유를 보이고 창을 남긴다', async () => {
    mocks.deptCheck.mockResolvedValue([dept(2, '신설본부')]);
    let rejectRegister: (reason: unknown) => void = () => {};
    mocks.deptRegister.mockImplementationOnce(() => new Promise((_, reject) => { rejectRegister = reject; }));
    const onClose = vi.fn();
    render(<DeptBulkRegisterDialog isOpen onClose={onClose} onRegistered={vi.fn()} />);
    chooseFile();
    const registerButton = await screen.findByRole('button', { name: '새 부서 1개 등록' });
    fireEvent.click(registerButton);
    fireEvent.click(registerButton);
    await waitFor(() => expect(registerButton).toBeDisabled());
    expect(registerButton).toHaveAttribute('aria-busy', 'true');
    expect(mocks.deptRegister).toHaveBeenCalledTimes(1);
    rejectRegister(refusal(400, 'depts[0].path', '같은 부서가 있습니다.'));
    expect(await screen.findByText('같은 부서가 있습니다.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('고칠 행이 있거나 새 부서가 없으면 등록하지 못한다', async () => {
    mocks.deptCheck.mockResolvedValueOnce([dept(2, '없는본부 > 팀', { problems: [{ column: '부서 경로', message: '상위 부서가 없습니다.' }] }), dept(3, '신설본부')])
      .mockResolvedValueOnce([dept(2, '경영본부', { ognzId: 'HQ' })]);
    render(<DeptBulkRegisterDialog isOpen onClose={vi.fn()} onRegistered={vi.fn()} />);
    chooseFile();
    expect(await screen.findByText(/상위 부서가 없습니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '새 부서 1개 등록' })).toBeDisabled();
    chooseFile();
    await waitFor(() => expect(screen.getByRole('button', { name: '새 부서 0개 등록' })).toBeDisabled());
  });
});
