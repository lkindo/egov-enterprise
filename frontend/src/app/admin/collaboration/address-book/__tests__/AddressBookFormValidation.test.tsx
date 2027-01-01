import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addressBookCreateFormSchema,
  addressBookEditFormSchema,
  mapAddressBookCreateFieldErrors,
  toMemberRequest,
} from '../address-book-form-validation';
import { AddressBookCreateDialog } from '../AddressBookCreateDialog';
import { AddressBookMemberDialog } from '../AddressBookMemberDialog';
import SelectAddressBookDetailClient from '../select-address-book-detail/[id]/SelectAddressBookDetailClient';

const mocks = vi.hoisted(() => ({
  permissions: ['ADBK_CREATE', 'ADBK_UPDATE', 'ADBK_DELETE'] as string[],
  authorizationVersion: 'v1',
  back: vi.fn(),
  createAddressBook: vi.fn(),
  confirm: vi.fn(),
  deleteAddressBook: vi.fn(),
  getAddressBook: vi.fn(),
  invalidateQueries: vi.fn(),
  push: vi.fn(),
  toast: vi.fn(),
  updateAddressBook: vi.fn(),
}));

beforeEach(() => {
  mocks.permissions = ['ADBK_CREATE', 'ADBK_UPDATE', 'ADBK_DELETE'];
  mocks.authorizationVersion = 'v1';
});

const EDIT_TOKEN = 'a'.repeat(64);
const LATEST_EDIT_TOKEN = 'b'.repeat(64);

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '7' }),
  useRouter: () => ({ back: mocks.back, push: mocks.push }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'user-1', name: '테스트 사용자', permissions: mocks.permissions, authorizationVersion: mocks.authorizationVersion }, loading: false }),
}));

vi.mock('@/services/business/user/addressbook/AddressbookUserService', () => ({
  addressbookUserService: {
    createAddressBook: mocks.createAddressBook,
    deleteAddressBook: mocks.deleteAddressBook,
    getAddressBook: mocks.getAddressBook,
    updateAddressBook: mocks.updateAddressBook,
  },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({
  useConfirm: () => mocks.confirm,
}));

vi.mock('@/app/components/layout/page-header', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(mocks.invalidateQueries);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SelectAddressBookDetailClient />
    </QueryClientProvider>,
  );
  return { ...view, queryClient, rerenderDetail: () => view.rerender(
    <QueryClientProvider client={queryClient}><SelectAddressBookDetailClient /></QueryClientProvider>,
  ) };
}

describe('주소록 행위 권한', () => {
  const member = { adbkMbrSn: 41, nm: '구성원 갑', emlAddr: '' };
  const book = { adbkSn: 7, adbkNm: '읽을 주소록', rlsScopeCd: 'G', editToken: EDIT_TOKEN, wrterId: 'user-1', frstRgtrId: 'user-1', crtDt: '', adbkMan: [member] };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAddressBook.mockResolvedValue(book);
    mocks.updateAddressBook.mockResolvedValue(undefined);
    mocks.deleteAddressBook.mockResolvedValue(undefined);
    mocks.invalidateQueries.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it.each([
    { permissions: ['ADBK_READ'], update: false, remove: false },
    { permissions: ['ADBK_UPDATE'], update: true, remove: false },
    { permissions: ['ADBK_DELETE'], update: false, remove: true },
  ])('상세는 각 행위 권한만 연다: $permissions', async ({ permissions, update, remove }) => {
    mocks.permissions = permissions;
    renderDetail();
    const name = await screen.findByRole('textbox', { name: /주소록 명칭/ });
    expect(name.hasAttribute('readonly')).toBe(!update);
    expect(screen.queryByRole('button', { name: '구성원 추가' }) !== null).toBe(update);
    expect(screen.queryByRole('button', { name: '구성원 갑 수정' }) !== null).toBe(update);
    expect(screen.queryByRole('button', { name: '구성원 갑 삭제' }) !== null).toBe(update);
    expect(screen.queryByRole('button', { name: /저장$/ }) !== null).toBe(update);
    expect(screen.queryByRole('button', { name: '읽을 주소록 주소록 삭제' }) !== null).toBe(remove);
    if (!update) fireEvent.submit(name.closest('form')!);
    expect(mocks.updateAddressBook).not.toHaveBeenCalled();
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
  });

  it('권한 스냅샷 없이 등록 폼을 직접 제출해도 쓰지 않는다', async () => {
    mocks.authorizationVersion = '';
    render(<AddressBookCreateDialog isOpen onClose={() => {}} onCreated={() => {}} />);
    const name = screen.getByRole('textbox', { name: /주소록 명칭/ });
    fireEvent.change(name, { target: { value: '등록 시도' } });
    fireEvent.change(screen.getByRole('textbox', { name: /구성원 성명/ }), { target: { value: '갑' } });
    await act(async () => { fireEvent.submit(name.closest('form')!); });
    expect(mocks.createAddressBook).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '주소록 등록' })).toBeDisabled();
  });

  it('구성원 편집 중 수정 권한을 잃어도 입력을 보존하고 제출은 막는다', () => {
    const props = { book, member, onClose: vi.fn(), onSaved: vi.fn() };
    const view = render(<AddressBookMemberDialog {...props} />);
    const name = screen.getByRole('textbox', { name: /성명/ });
    fireEvent.change(name, { target: { value: '편집한 이름' } });
    mocks.permissions = ['ADBK_READ'];
    view.rerender(<AddressBookMemberDialog {...props} />);
    expect(name).toHaveValue('편집한 이름');
    expect(screen.getByRole('button', { name: '구성원 저장' })).toBeDisabled();
    fireEvent.submit(name.closest('form')!);
    expect(mocks.updateAddressBook).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it.each([
    { button: '읽을 주소록 주소록 삭제', permission: 'ADBK_DELETE' },
    { button: '구성원 갑 삭제', permission: 'ADBK_UPDATE' },
  ])('확인창에서 $permission 권한을 잃으면 확인 뒤에도 전송하지 않는다', async ({ button }) => {
    let confirm!: (value: boolean) => void;
    mocks.confirm.mockReturnValue(new Promise<boolean>((resolve) => { confirm = resolve; }));
    const view = renderDetail();
    fireEvent.click(await screen.findByRole('button', { name: button }));
    mocks.permissions = ['ADBK_READ'];
    view.rerenderDetail();
    await act(async () => { confirm(true); });
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
    expect(mocks.updateAddressBook).not.toHaveBeenCalled();
  });
});

describe('address-book form validation contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAddressBook.mockResolvedValue({ adbkSn: 8 });
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteAddressBook.mockResolvedValue(undefined);
    mocks.getAddressBook.mockResolvedValue({
      adbkSn: 7,
      editToken: EDIT_TOKEN,
      adbkNm: '팀 주소록',
      rlsScopeCd: 'G',
      frstRgtrId: 'user-1',
      adbkMan: [],
    });
    mocks.invalidateQueries.mockResolvedValue(undefined);
    mocks.updateAddressBook.mockResolvedValue(undefined);
  });

  it('generated 주소록/구성원 경계를 유지하며 필수·길이·전화·이메일 형식을 강화한다', () => {
    const validCreate = {
      adbkNm: '파트너 주소록',
      rlsScopeCd: 'G',
      // [2026-08-28] 구성원 성명은 이제 별도 입력이다 — 종전에는 주소록 명칭을 복제했다.
      nm: '홍길동',
      telNo: '010-1234-5678',
      email: 'owner@example.com',
    };

    const parsed = addressBookCreateFormSchema.safeParse(validCreate);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.telNo).toBe('01012345678');
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, adbkNm: '가'.repeat(200) }).success).toBe(true);
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, adbkNm: '가'.repeat(201) }).success).toBe(false);
    // 성명을 비우면 등록을 막는다 — 비면 상세 표의 '성명' 열이 다시 빈칸이 된다.
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, nm: '' }).success).toBe(false);
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, telNo: '010-12AB-5678' }).success).toBe(false);
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, telNo: '1'.repeat(12) }).success).toBe(false);
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, email: 'invalid-email' }).success).toBe(false);
    expect(addressBookCreateFormSchema.safeParse({ ...validCreate, email: 'owner@example..com' }).success).toBe(false);
    expect(addressBookEditFormSchema.safeParse({ adbkNm: '팀 주소록', rlsScopeCd: '' }).success).toBe(false);
  });

  it('등록 시 구성원 성명 오류를 해당 입력에 연결하고 기존 무명 구성원은 빈 문자열로 바꾸지 않는다', () => {
    expect(mapAddressBookCreateFieldErrors({ 'adbkMan[0].nm': '성명 오류' })).toEqual({ nm: '성명 오류' });
    expect(mapAddressBookCreateFieldErrors({ 'adbkMan.0.nm': '성명 오류' })).toEqual({ nm: '성명 오류' });
    expect(toMemberRequest({ adbkMbrSn: 1, nm: null }).nm).toBeUndefined();
  });

  // 공개 범위는 서버가 저장만 하고 열람 판정에 쓰지 않는다 — 화면에 두면 공유된다고 읽힌다. 서버 필수값이라 저장된 값을 그대로 되돌려 보낸다.
  it('상세는 접근에 쓰이지 않는 공개 범위를 보이지 않고, 명칭을 저장할 때 저장된 공개 범위를 그대로 보낸다', async () => {
    mocks.getAddressBook.mockResolvedValue({ adbkSn: 7, editToken: EDIT_TOKEN, adbkNm: '팀 주소록', rlsScopeCd: 'P', frstRgtrId: 'user-1', adbkMan: [] });
    const user = userEvent.setup();
    renderDetail();
    const name = await screen.findByRole('textbox', { name: /주소록 명칭/ });

    expect(screen.queryByText(/공개 범위/)).toBeNull();
    expect(screen.queryByLabelText(/공개 범위/)).toBeNull();
    expect(screen.queryByDisplayValue('P')).toBeNull();

    await user.clear(name);
    await user.type(name, '새 팀 주소록');
    await user.click(screen.getByRole('button', { name: /저장$/ }));

    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1));
    expect(mocks.updateAddressBook).toHaveBeenCalledWith(7, { adbkNm: '새 팀 주소록', rlsScopeCd: 'P', editToken: EDIT_TOKEN });
  });

  it('등록 길이 오류는 write 없이 인라인으로 연결하고 첫 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    render(<AddressBookCreateDialog isOpen onClose={() => {}} onCreated={() => {}} />);
    const name = screen.getByRole('textbox', { name: /주소록 명칭/ });
    fireEvent.change(name, { target: { value: '가'.repeat(201) } });

    await user.click(screen.getByRole('button', { name: /주소록 등록$/ }));

    expect(mocks.createAddressBook).not.toHaveBeenCalled();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 200자');
    await waitFor(() => expect(name).toHaveFocus());
  });

  it('등록 서버 구성원 필드 오류를 로컬 입력에 귀속하고 값을 유지한다', async () => {
    mocks.createAddressBook.mockRejectedValueOnce({
      response: {
        data: {
          errors: [{ field: 'adbkMan[0].emlAddr', message: '이미 등록된 이메일입니다.' }],
        },
      },
    });
    const user = userEvent.setup();
    render(<AddressBookCreateDialog isOpen onClose={() => {}} onCreated={() => {}} />);
    const name = screen.getByRole('textbox', { name: /주소록 명칭/ });
    const phone = screen.getByRole('textbox', { name: '휴대전화' });
    const email = screen.getByRole('textbox', { name: '이메일' });
    await user.type(name, '보존할 주소록');
    await user.type(screen.getByRole('textbox', { name: /구성원 성명/ }), '홍길동');
    await user.type(phone, '010-1234-5678');
    await user.type(email, 'owner@example.com');

    await user.click(screen.getByRole('button', { name: /주소록 등록$/ }));

    expect(await screen.findByText('이미 등록된 이메일입니다.')).toBeVisible();
    expect(name).toHaveValue('보존할 주소록');
    expect(phone).toHaveValue('010-1234-5678');
    expect(email).toHaveValue('owner@example.com');
    // 주소록 명칭과 구성원 성명은 서로 다른 칸이다 — 한쪽을 다른 쪽으로 복제하거나 빠뜨리면 구성원이 엉뚱한 이름으로 남는다.
    expect(mocks.createAddressBook).toHaveBeenCalledWith(expect.objectContaining({
      adbkNm: '보존할 주소록',
      adbkMan: [expect.objectContaining({
        nm: '홍길동',
        emlAddr: 'owner@example.com',
        mblTelno: '01012345678',
      })],
    }));
    // [DIP B5 F8] 작성자 ID 를 구성원에 넣지 않는다 — 서버가 그 값으로 구성원을 대조해 서로를 덮었다.
    expect(mocks.createAddressBook.mock.calls[0]![0].adbkMan[0]).not.toHaveProperty('userId');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(email).toHaveFocus());
  });

  it('등록 pending 시작 전 동기 잠금으로 같은 submit을 한 번만 보낸다', async () => {
    let resolveCreate!: () => void;
    mocks.createAddressBook.mockReturnValueOnce(new Promise((resolve) => {
      resolveCreate = () => resolve({ adbkSn: 8 });
    }));
    const onCreated = vi.fn();
    render(<AddressBookCreateDialog isOpen onClose={() => {}} onCreated={onCreated} />);
    const name = screen.getByRole('textbox', { name: /주소록 명칭/ });
    fireEvent.change(name, { target: { value: '중복 방지 주소록' } });
    fireEvent.change(screen.getByRole('textbox', { name: /구성원 성명/ }), { target: { value: '홍길동' } });
    const submit = screen.getByRole('button', { name: /주소록 등록$/ });
    const form = submit.closest('form');
    expect(form).not.toBeNull();

    fireEvent.submit(form!);
    fireEvent.submit(form!);

    expect(mocks.createAddressBook).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
    resolveCreate();
    // [2026-09-12 §A3-1] 모달은 라우터로 이동하지 않는다 — 목록을 다시 읽는 것이 이행의 실질이다.
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it('수정 길이 오류는 write 없이 인라인으로 연결하고 첫 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    renderDetail();
    const name = await screen.findByDisplayValue('팀 주소록');
    fireEvent.change(name, { target: { value: '가'.repeat(201) } });

    await user.click(screen.getByRole('button', { name: /저장$/ }));

    expect(mocks.updateAddressBook).not.toHaveBeenCalled();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 200자');
    await waitFor(() => expect(name).toHaveFocus());
  });

  it('수정 서버 필드 오류를 인라인으로 연결하고 편집값을 유지한다', async () => {
    mocks.updateAddressBook.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'adbkNm', message: '이미 사용 중인 주소록 명칭입니다.' }] } },
    });
    const user = userEvent.setup();
    renderDetail();
    const name = await screen.findByDisplayValue('팀 주소록');
    await user.clear(name);
    await user.type(name, '보존할 수정 명칭');

    await user.click(screen.getByRole('button', { name: /저장$/ }));

    expect(await screen.findByText('이미 사용 중인 주소록 명칭입니다.')).toBeVisible();
    expect(name).toHaveValue('보존할 수정 명칭');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(name).toHaveFocus());
  });

  it('수정 pending 시작 전 동기 잠금으로 같은 submit을 한 번만 보낸다', async () => {
    let resolveUpdate!: () => void;
    mocks.updateAddressBook.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveUpdate = resolve;
    }));
    renderDetail();
    await screen.findByDisplayValue('팀 주소록');
    const submit = screen.getByRole('button', { name: /저장$/ });
    const remove = screen.getByRole('button', { name: '팀 주소록 주소록 삭제' });
    const form = submit.closest('form');
    expect(form).not.toBeNull();

    fireEvent.submit(form!);
    fireEvent.click(remove);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1));
    expect(mocks.deleteAddressBook).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toHaveAccessibleName('저장 중...');
    // 글자와 aria-busy 가 상태를 말한다 — 진행 문구 자체를 깜빡이지 않는다.
    expect(within(submit).getByText('저장 중...')).not.toHaveClass('animate-pulse');
    resolveUpdate();
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
  });

  it('상세 삭제는 같은 tick의 재요청을 막고 실패 후 편집값과 화면을 보존한다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    const pendingDelete = new Promise<void>((_, reject) => {
      rejectDelete = reject;
    });
    mocks.deleteAddressBook.mockReturnValue(pendingDelete);
    renderDetail();
    const name = await screen.findByDisplayValue('팀 주소록');
    fireEvent.change(name, { target: { value: '보존할 수정 명칭' } });
    const remove = screen.getByRole('button', { name: '팀 주소록 주소록 삭제' });
    const submit = screen.getByRole('button', { name: /저장$/ });
    const form = submit.closest('form');
    expect(form).not.toBeNull();

    act(() => {
      fireEvent.click(remove);
      fireEvent.submit(form!);
      fireEvent.click(remove);
    });

    await waitFor(() => expect(mocks.deleteAddressBook).toHaveBeenCalledTimes(1));
    expect(mocks.updateAddressBook).not.toHaveBeenCalled();
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(remove).toHaveAccessibleName('팀 주소록 주소록 삭제 중');
    expect(submit).toBeDisabled();
    expect(submit).not.toHaveAttribute('aria-busy');

    rejectDelete(new Error('삭제 서버 오류'));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('삭제 서버 오류', 'error'));
    expect(name).toHaveValue('보존할 수정 명칭');
    expect(remove).not.toBeDisabled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('상세 삭제 성공 직후 언마운트 전에는 재조회(404)하지 않고 언마운트 시 상세 캐시를 비운다', async () => {
    const user = userEvent.setup();
    const view = renderDetail();
    await screen.findByDisplayValue('팀 주소록');
    expect(mocks.getAddressBook).toHaveBeenCalledTimes(1);

    mocks.getAddressBook.mockImplementation(async () => {
      throw { response: { status: 404 } };
    });
    await user.click(screen.getByRole('button', { name: '팀 주소록 주소록 삭제' }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/admin/collaboration/address-book/select-address-book-list'));
    expect(mocks.getAddressBook).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(view.queryClient.getQueryData(['address-book-detail', 7])).toBeUndefined();
  });
});

describe('주소록 구성원 추가·수정·삭제 (DIP B5 F8)', () => {
  const members = [
    { adbkMbrSn: 31, nm: '갑', emlAddr: 'gap@example.com', mblTelno: '01011112222', homeTelno: '0212345678', userId: 'AUTHOR' },
    { adbkMbrSn: 32, nm: '을', emlAddr: 'eul@example.com', mblTelno: '01033334444', faxNo: '0299998888', userId: 'AUTHOR' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.getAddressBook.mockResolvedValue({ adbkSn: 7, adbkNm: '팀 주소록', rlsScopeCd: 'G', frstRgtrId: 'user-1', editToken: EDIT_TOKEN, adbkMan: members });
    mocks.updateAddressBook.mockResolvedValue(undefined);
    mocks.invalidateQueries.mockResolvedValue(undefined);
  });

  it('구성원을 추가하면 기존 구성원을 번호·집 전화·팩스까지 그대로 함께 보내고 새 구성원은 번호 없이 보낸다', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('갑');

    await user.click(screen.getByRole('button', { name: '구성원 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '구성원 추가' });
    await user.type(within(dialog).getByRole('textbox', { name: /성명/ }), '병');
    await user.type(within(dialog).getByRole('textbox', { name: '휴대전화' }), '010-5555-6666');
    await user.click(within(dialog).getByRole('button', { name: '구성원 추가' }));

    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1));
    const [adbkSn, body] = mocks.updateAddressBook.mock.calls[0]!;
    expect(adbkSn).toBe(7);
    expect(body.adbkNm).toBe('팀 주소록');
    expect(body.rlsScopeCd).toBe('G');
    expect(body.adbkMan).toEqual([
      { adbkMbrSn: 31, nm: '갑', emlAddr: 'gap@example.com', homeTelno: '0212345678', mblTelno: '01011112222', ofcTelno: undefined, faxNo: undefined },
      { adbkMbrSn: 32, nm: '을', emlAddr: 'eul@example.com', homeTelno: undefined, mblTelno: '01033334444', ofcTelno: undefined, faxNo: '0299998888' },
      { nm: '병', emlAddr: '', mblTelno: '01055556666' },
    ]);
    // 연결된 사용자는 서버 소유다 — 요청에 싣지 않는다.
    for (const member of body.adbkMan) expect(member).not.toHaveProperty('userId');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('구성원을 추가했습니다.', 'success'));
  });

  it('구성원을 고치면 그 구성원만 바뀌고 이 화면이 묻지 않는 집 전화는 그대로 남는다', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('갑');

    await user.click(screen.getByRole('button', { name: '갑 수정' }));
    const dialog = await screen.findByRole('dialog', { name: '구성원 수정' });
    const name = within(dialog).getByRole('textbox', { name: /성명/ });
    expect(name).toHaveValue('갑');
    await user.clear(name);
    await user.type(name, '갑돌');
    await user.click(within(dialog).getByRole('button', { name: '구성원 저장' }));

    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1));
    const body = mocks.updateAddressBook.mock.calls[0]![1];
    expect(body.adbkMan[0]).toMatchObject({ adbkMbrSn: 31, nm: '갑돌', homeTelno: '0212345678' });
    expect(body.adbkMan[1]).toMatchObject({ adbkMbrSn: 32, nm: '을', faxNo: '0299998888' });
  });

  it('성명이 비면 저장하지 않고 서버의 번호 붙은 오류는 편집 중인 입력에 붙인다', async () => {
    mocks.updateAddressBook.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'adbkMan[2].emlAddr', message: '이메일 형식이 아닙니다.' }] } },
    });
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('갑');

    await user.click(screen.getByRole('button', { name: '구성원 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '구성원 추가' });
    await user.click(within(dialog).getByRole('button', { name: '구성원 추가' }));
    expect(mocks.updateAddressBook).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('textbox', { name: /성명/ })).toHaveAttribute('aria-invalid', 'true');

    await user.type(within(dialog).getByRole('textbox', { name: /성명/ }), '병');
    await user.type(within(dialog).getByRole('textbox', { name: '이메일' }), 'byeong@example.com');
    await user.click(within(dialog).getByRole('button', { name: '구성원 추가' }));

    expect(await within(dialog).findByText('이메일 형식이 아닙니다.')).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: '이메일' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('구성원 삭제는 같은 tick 중복 실행을 막고 busy 상태와 실패 피드백을 제공한다', async () => {
    let rejectUpdate!: (reason?: unknown) => void;
    mocks.updateAddressBook.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectUpdate = reject; }));
    renderDetail();
    await screen.findByText('갑');
    const remove = screen.getByRole('button', { name: '을 삭제' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.updateAddressBook.mock.calls[0]![1].adbkMan).toEqual([
      expect.objectContaining({ adbkMbrSn: 31, nm: '갑' }),
    ]);
    const pending = screen.getByRole('button', { name: '을 삭제 중' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');

    await act(async () => rejectUpdate(new Error('Network Error')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('구성원을 빼지 못했습니다.', 'error'));
    expect(screen.getByRole('button', { name: '을 삭제' })).toBeEnabled();
  });

  it('구성원을 저장한 뒤 작성 중이던 명칭을 이어서 저장하면 갱신된 editToken을 보내 409 자기 충돌을 일으키지 않는다', async () => {
    const user = userEvent.setup();
    renderDetail();
    const nameInput = await screen.findByDisplayValue('팀 주소록');
    await user.clear(nameInput);
    await user.type(nameInput, '미저장 수정 명칭');

    const refreshedAfterMemberAdd = {
      adbkSn: 7,
      adbkNm: '팀 주소록',
      rlsScopeCd: 'G',
      frstRgtrId: 'user-1',
      editToken: LATEST_EDIT_TOKEN,
      adbkMan: [...members, { adbkMbrSn: 33, nm: '병', emlAddr: '', mblTelno: '01055556666' }],
    };
    mocks.getAddressBook.mockResolvedValueOnce(refreshedAfterMemberAdd);

    await user.click(screen.getByRole('button', { name: '구성원 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '구성원 추가' });
    await user.type(within(dialog).getByRole('textbox', { name: /성명/ }), '병');
    await user.type(within(dialog).getByRole('textbox', { name: '휴대전화' }), '010-5555-6666');
    await user.click(within(dialog).getByRole('button', { name: '구성원 추가' }));

    await screen.findByText('병');
    expect(nameInput).toHaveValue('미저장 수정 명칭');

    await user.click(screen.getByRole('button', { name: /저장$/ }));
    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(2));
    expect(mocks.updateAddressBook).toHaveBeenLastCalledWith(7, {
      adbkNm: '미저장 수정 명칭',
      rlsScopeCd: 'G',
      editToken: LATEST_EDIT_TOKEN,
    });
  });

  it('미저장 명칭 초안이 있는 동안 서버 명칭이 바뀌면 구성원 갱신 후 editToken을 자동 채택하지 않고 명칭 충돌을 표시한다', async () => {
    const user = userEvent.setup();
    renderDetail();
    const nameInput = await screen.findByDisplayValue('팀 주소록');
    await user.clear(nameInput);
    await user.type(nameInput, '내 초안 명칭');

    const concurrentlyRenamed = {
      adbkSn: 7,
      adbkNm: '다른 탭이 바꾼 명칭',
      rlsScopeCd: 'G',
      frstRgtrId: 'user-1',
      editToken: LATEST_EDIT_TOKEN,
      adbkMan: [...members, { adbkMbrSn: 33, nm: '병', emlAddr: '', mblTelno: '01055556666' }],
    };
    mocks.getAddressBook.mockResolvedValueOnce(concurrentlyRenamed);

    await user.click(screen.getByRole('button', { name: '구성원 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '구성원 추가' });
    await user.type(within(dialog).getByRole('textbox', { name: /성명/ }), '병');
    await user.type(within(dialog).getByRole('textbox', { name: '휴대전화' }), '010-5555-6666');
    await user.click(within(dialog).getByRole('button', { name: '구성원 추가' }));

    await screen.findByText('병');
    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    expect(within(conflict).getByText('서버 주소록 명칭: 다른 탭이 바꾼 명칭')).toBeVisible();
    expect(within(conflict).getByText('내 입력 명칭: 내 초안 명칭')).toBeVisible();
    expect(nameInput).toHaveValue('내 초안 명칭');
    expect(screen.getByRole('button', { name: /저장$/ })).toBeDisabled();
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);

    await user.click(within(conflict).getByRole('button', { name: '최신 내용에 내 변경 반영' }));
    await user.click(screen.getByRole('button', { name: /저장$/ }));
    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(2));
    expect(mocks.updateAddressBook).toHaveBeenLastCalledWith(7, {
      adbkNm: '내 초안 명칭',
      rlsScopeCd: 'G',
      editToken: LATEST_EDIT_TOKEN,
    });
  });
});

describe('AddressBookMemberDialog 제출 계약 (DIP B5 F8)', () => {
  const book = { adbkSn: 7, adbkNm: '팀 주소록', rlsScopeCd: 'G', editToken: EDIT_TOKEN, wrterId: 'w', frstRgtrId: 'user-1', crtDt: '', adbkMan: [{ adbkMbrSn: 41, nm: '갑', emlAddr: '' }] };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('구성원 저장은 pending 시작 전 동기 잠금으로 한 번만 보내고 실패하면 입력을 보존한다', async () => {
    let rejectUpdate!: (reason?: unknown) => void;
    mocks.updateAddressBook.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectUpdate = reject; }));
    const onSaved = vi.fn();
    render(<AddressBookMemberDialog book={book} member={null} onClose={() => {}} onSaved={onSaved} />);
    const name = screen.getByRole('textbox', { name: /성명/ });
    fireEvent.change(name, { target: { value: '정' } });
    const submit = screen.getByRole('button', { name: '구성원 추가' });
    const form = submit.closest('form');
    expect(form).not.toBeNull();

    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');

    await act(async () => rejectUpdate(new Error('Network Error')));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('구성원을 저장하지 못했습니다.', 'error'));
    expect(name).toHaveValue('정');
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('주소록 충돌 복구', () => {
  const firstMember = { adbkMbrSn: 31, nm: '갑', emlAddr: 'gap@example.com', mblTelno: '01011112222', homeTelno: '0212345678' };
  const original = { adbkSn: 7, adbkNm: '팀 주소록', rlsScopeCd: 'G', editToken: EDIT_TOKEN, wrterId: 'w', frstRgtrId: 'user-1', crtDt: '', adbkMan: [firstMember] };
  const latest = {
    ...original,
    editToken: LATEST_EDIT_TOKEN,
    adbkNm: '서버가 바꾼 주소록',
    adbkMan: [
      { ...firstMember, emlAddr: 'new@example.com', homeTelno: '0298765432' },
      { adbkMbrSn: 32, nm: '새 구성원', emlAddr: '', faxNo: '0211112222' },
    ],
  };
  const staleError = { response: { status: 409, data: { message: '다른 변경이 먼저 저장되었습니다.' } } };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.getAddressBook.mockResolvedValue(original);
    mocks.invalidateQueries.mockResolvedValue(undefined);
    mocks.updateAddressBook.mockResolvedValue(undefined);
    mocks.updateAddressBook.mockRejectedValueOnce(staleError);
  });

  it('백그라운드 재조회는 작성 중 명칭과 편집 기준을 자동 교체하지 않는다', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderDetail();
    const name = await screen.findByDisplayValue('팀 주소록');
    fireEvent.change(name, { target: { value: '작성 중 명칭' } });
    mocks.getAddressBook.mockResolvedValueOnce(latest);
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['address-book-detail', 7] }); });
    expect(name).toHaveValue('작성 중 명칭');
    await user.click(screen.getByRole('button', { name: /저장$/ }));
    await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    expect(mocks.updateAddressBook).toHaveBeenLastCalledWith(7, expect.objectContaining({
      adbkNm: '작성 중 명칭', editToken: EDIT_TOKEN,
    }));
  });

  it('409 후 명칭 입력을 보존하고 명시 조회·비교·재적용 선택 뒤에만 최신 기준으로 저장한다', async () => {
    const user = userEvent.setup();
    renderDetail();
    const name = await screen.findByDisplayValue('팀 주소록');
    await user.clear(name);
    await user.type(name, '내가 쓴 명칭');
    await user.click(screen.getByRole('button', { name: /저장$/ }));

    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    expect(name).toHaveValue('내가 쓴 명칭');
    expect(mocks.updateAddressBook).toHaveBeenLastCalledWith(7, expect.objectContaining({ editToken: EDIT_TOKEN }));
    expect(mocks.getAddressBook).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /저장$/ })).toBeDisabled();

    mocks.getAddressBook.mockResolvedValueOnce(latest);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    expect(await within(conflict).findByText('서버 주소록 명칭: 서버가 바꾼 주소록')).toBeVisible();
    expect(name).toHaveValue('내가 쓴 명칭');
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /저장$/ })).toBeDisabled();

    await user.click(within(conflict).getByRole('button', { name: '최신 내용에 내 변경 반영' }));
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /저장$/ }));
    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(2));
    expect(mocks.updateAddressBook).toHaveBeenLastCalledWith(7, {
      adbkNm: '내가 쓴 명칭', rlsScopeCd: 'G', editToken: LATEST_EDIT_TOKEN,
    });
  });

  it('최신 내용 조회 실패도 입력을 유지하고 다시 확인한 뒤 명시적으로 내 변경을 취소할 수 있다', async () => {
    const user = userEvent.setup();
    renderDetail();
    const name = await screen.findByDisplayValue('팀 주소록');
    fireEvent.change(name, { target: { value: '보존할 명칭' } });
    await user.click(screen.getByRole('button', { name: /저장$/ }));
    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    mocks.getAddressBook.mockRejectedValueOnce(new Error('Network Error'));
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    expect(await within(conflict).findByText('최신 내용을 불러오지 못했습니다. 다시 확인해 주세요.')).toBeVisible();
    expect(name).toHaveValue('보존할 명칭');
    expect(within(conflict).queryByRole('button', { name: '최신 내용에 내 변경 반영' })).not.toBeInTheDocument();

    mocks.getAddressBook.mockResolvedValueOnce(latest);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    await user.click(await within(conflict).findByRole('button', { name: '내 변경 취소하고 최신 내용 보기' }));
    expect(name).toHaveValue('서버가 바꾼 주소록');
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);
  });

  it('구성원 수정 충돌은 내 변경 필드만 최신 목록에 재적용하고 새 구성원·최신 연락처·stable ID를 보존한다', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(<AddressBookMemberDialog book={original} member={firstMember} onClose={() => {}} onSaved={onSaved} />);
    const name = screen.getByRole('textbox', { name: /성명/ });
    await user.clear(name);
    await user.type(name, '내가 고친 성명');
    await user.click(screen.getByRole('button', { name: '구성원 저장' }));
    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    expect(name).toHaveValue('내가 고친 성명');
    expect(onSaved).not.toHaveBeenCalled();
    expect(mocks.getAddressBook).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '구성원 저장' })).toBeDisabled();

    mocks.getAddressBook.mockResolvedValueOnce(latest);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    expect(await within(conflict).findByText('서버 이메일: new@example.com')).toBeVisible();
    expect(screen.getByRole('textbox', { name: '이메일' })).toHaveValue('gap@example.com');
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용에 내 변경 반영' }));
    expect(name).toHaveValue('내가 고친 성명');
    expect(screen.getByRole('textbox', { name: '이메일' })).toHaveValue('new@example.com');
    await user.click(screen.getByRole('button', { name: '구성원 저장' }));
    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(2));
    const body = mocks.updateAddressBook.mock.calls[1]![1];
    expect(body).toMatchObject({ adbkNm: latest.adbkNm, editToken: LATEST_EDIT_TOKEN });
    expect(body.adbkMan).toEqual([
      expect.objectContaining({ adbkMbrSn: 31, nm: '내가 고친 성명', emlAddr: 'new@example.com', homeTelno: '0298765432' }),
      expect.objectContaining({ adbkMbrSn: 32, nm: '새 구성원', faxNo: '0211112222' }),
    ]);
  });

  it('구성원 추가를 최신 목록에 다시 반영할 때 서버의 새 구성원을 지우지 않는다', async () => {
    const user = userEvent.setup();
    render(<AddressBookMemberDialog book={original} member={null} onClose={() => {}} onSaved={() => {}} />);
    const name = screen.getByRole('textbox', { name: /성명/ });
    await user.type(name, '내 새 구성원');
    await user.click(screen.getByRole('button', { name: '구성원 추가' }));
    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    mocks.getAddressBook.mockResolvedValueOnce(latest);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    await user.click(await within(conflict).findByRole('button', { name: '최신 내용에 내 변경 반영' }));
    expect(name).toHaveValue('내 새 구성원');
    await user.click(screen.getByRole('button', { name: '구성원 추가' }));
    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(2));
    expect(mocks.updateAddressBook.mock.calls[1]![1]).toMatchObject({
      editToken: LATEST_EDIT_TOKEN,
      adbkMan: [expect.objectContaining({ adbkMbrSn: 31 }), expect.objectContaining({ adbkMbrSn: 32 }), expect.objectContaining({ nm: '내 새 구성원' })],
    });
  });

  it('서버에서 삭제된 구성원은 오래된 입력으로 되살리지 않고 입력을 유지한다', async () => {
    const user = userEvent.setup();
    render(<AddressBookMemberDialog book={original} member={firstMember} onClose={() => {}} onSaved={() => {}} />);
    const name = screen.getByRole('textbox', { name: /성명/ });
    fireEvent.change(name, { target: { value: '보존할 성명' } });
    await user.click(screen.getByRole('button', { name: '구성원 저장' }));
    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    mocks.getAddressBook.mockResolvedValueOnce({ ...latest, adbkMan: [] });
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    expect(await within(conflict).findByText('이 구성원은 삭제되었습니다. 편집 내용을 다시 반영할 수 없습니다.')).toBeVisible();
    expect(within(conflict).getByRole('button', { name: '최신 내용에 내 변경 반영' })).toBeDisabled();
    expect(name).toHaveValue('보존할 성명');
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);
  });

  it('구성원 삭제 충돌은 최신 목록 비교·선택 후 해당 번호만 빼고 새 구성원을 보존한다', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('갑');
    await user.click(screen.getByRole('button', { name: '갑 삭제' }));
    const conflict = await screen.findByRole('alert', { name: '다른 변경과 충돌했습니다' });
    expect(mocks.updateAddressBook.mock.calls[0]![1].editToken).toBe(EDIT_TOKEN);
    mocks.getAddressBook.mockResolvedValueOnce(latest);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용 확인' }));
    expect(await within(conflict).findByText(/서버 구성원: 갑 \/ new@example.com/)).toBeVisible();
    expect(mocks.updateAddressBook).toHaveBeenCalledTimes(1);
    await user.click(within(conflict).getByRole('button', { name: '최신 내용에 내 변경 반영' }));
    await waitFor(() => expect(mocks.updateAddressBook).toHaveBeenCalledTimes(2));
    expect(mocks.updateAddressBook.mock.calls[1]![1]).toMatchObject({
      adbkNm: latest.adbkNm, editToken: LATEST_EDIT_TOKEN,
      adbkMan: [expect.objectContaining({ adbkMbrSn: 32, nm: '새 구성원', faxNo: '0211112222' })],
    });
  });

  it('타인 주소록 상세는 *_ALL 대행 권한 없이 수정·구성원 편집·삭제를 숨긴다', async () => {
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_UPDATE', 'ADBK_DELETE'];
    mocks.getAddressBook.mockResolvedValue({ ...original, adbkNm: '타인 팀 주소록', frstRgtrId: 'other-1' });
    renderDetail();

    const name = await screen.findByRole('textbox', { name: /주소록 명칭/ });
    expect(name).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: /삭제$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '구성원 추가' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /저장$/ })).not.toBeInTheDocument();
  });

  it('타인 주소록 상세는 ADBK_DELETE 와 ADBK_DELETE_ALL 보유 시 소유자를 확인 문구에 넣어 삭제한다', async () => {
    const user = userEvent.setup();
    mocks.permissions = ['ADBK_READ', 'ADBK_READ_ALL', 'ADBK_DELETE', 'ADBK_DELETE_ALL'];
    mocks.getAddressBook.mockResolvedValue({ ...original, adbkNm: '타인 팀 주소록', frstRgtrId: 'other-1' });
    renderDetail();

    await user.click(await screen.findByRole('button', { name: '타인 팀 주소록 주소록 삭제' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('other-1') }),
    ));
    await waitFor(() => expect(mocks.deleteAddressBook).toHaveBeenCalledWith(7, EDIT_TOKEN));
  });
});
