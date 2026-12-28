import type { ReactElement, ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExternalHrClient from '../ExternalHrClient';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { operationKeys } from '@/queries/operation-keys';

const mocks = vi.hoisted(() => ({
  getEvents: vi.fn(),
  getEvent: vi.fn(),
  createExternalHr: vi.fn(),
  getExternalHrList: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 쓰기 권한을 모두 가진 관리자로 렌더한다.
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['EXT_HR_READ', 'EXT_HR_CREATE', 'EXT_HR_UPDATE', 'EXT_HR_DELETE', 'EVENT_READ'], authorizationVersion: 'v1' } }) }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/external-hr',
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// 닫기 잠금(closeDisabled)은 실제 StandardModal 이 Esc·배경·X 에 집행한다(standard-modal 시험). 여기서는 화면이 넘긴 값만 드러낸다.
vi.mock('next/dynamic', () => ({
  default: () => function TestModal({
    children,
    closeDisabled,
    footer,
    isOpen,
    onClose,
    title,
  }: {
    children: ReactNode;
    closeDisabled?: boolean;
    footer?: ReactNode;
    isOpen: boolean;
    onClose?: () => void;
    title: string;
  }) {
    return isOpen ? (
      <section aria-label={title} data-close-disabled={closeDisabled ? 'true' : undefined}>
        <button type="button" onClick={onClose}>모달 닫기 요청</button>
        {children}{footer}
      </section>
    ) : null;
  },
}));

vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({
    actions,
    children,
    filter,
    title,
  }: {
    actions?: ReactNode;
    children: ReactNode;
    filter?: ReactNode;
    title: string;
  }) => <main><h1>{title}</h1>{actions}{filter}{children}</main>,
}));

vi.mock('@/app/components/patterns/keyword-filter', () => ({
  KeywordFilter: ({ label }: { label: string }) => <input aria-label={label} />,
}));

vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: () => <div data-testid="data-table" />,
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({
  useConfirm: () => mocks.confirm,
}));

vi.mock('@/services/foundation/operation/eventService', () => ({
  eventService: {
    getEvents: (...args: unknown[]) => mocks.getEvents(...args),
    getEvent: (id: number) => mocks.getEvent(id),
  },
}));

vi.mock('@/services/foundation/operation/ExternalHrAdminService', () => ({
  externalHrAdminService: {
    createExternalHr: (...args: unknown[]) => mocks.createExternalHr(...args),
    getExternalHrList: (...args: unknown[]) => mocks.getExternalHrList(...args),
  },
}));

const EMPTY_PAGE = { list: [], total: 0, page: 1, size: 10, totalPage: 1 };

function renderWithClient(node: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

function fillTextBox(name: RegExp, value: string) {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
}

async function fillExternalHrForm() {
  // 컨트롤이 숫자 입력에서 선택으로 바뀌었다(대상 변경이지 단언 약화가 아니다).
  // 선택지는 조회 후 채워진다 — 옵션이 렌더되기 전에 값을 바꾸면 select 가 무시한다.
  await screen.findByRole('option', { name: '가을 워크숍' });
  fireEvent.change(screen.getByRole('combobox', { name: /소속 행사/ }), { target: { value: '1' } });
  fillTextBox(/외부인사 ID/, 'HR-001');
  fillTextBox(/^성명.*필수/, '홍길동');
  fillTextBox(/소속기관/, '테스트 기관');
  fillTextBox(/지역번호/, '02');
  fillTextBox(/국번/, '1234');
  fillTextBox(/종번/, '5678');
  fillTextBox(/^이메일.*필수/, 'tester@example.com');
  fillTextBox(/생년월일/, '19900101');
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, nextReject) => {
    resolve = next;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

/** jsdom 은 초점이 있던 칸이 잠겨도 초점을 옮기지 않는다(focus fixup 없음) — 브라우저처럼 body 로 옮긴다. */
function moveFocusToBodyLikeBrowser() {
  act(() => {
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute('tabindex');
  });
}

describe('ExternalHrClient useAppForm 소비', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getExternalHrList.mockResolvedValue(EMPTY_PAGE);
    mocks.getEvent.mockResolvedValue({ evntSn: 1, evntNm: '가을 워크숍' });
    // [2026-08-28] 행사 일련번호 자유 입력 → 선택. 선택지가 있어야 폼을 채울 수 있다.
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '가을 워크숍' }], total: 1, totalPage: 1 });
    mocks.createExternalHr.mockResolvedValue({});
    mocks.confirm.mockResolvedValue(true);
  });

  it('ExternalHr: invalid submit은 write 없이 summary와 첫 필드로 연결된다', async () => {
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    const firstField = screen.getByRole('combobox', { name: /소속 행사/ });

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(firstField).toHaveFocus());
    expect(firstField).toHaveAttribute('aria-required', 'true');
    expect(firstField).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('textbox', { name: /외부인사 ID/ })).toHaveAttribute('maxlength', '20');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    expect(mocks.createExternalHr).not.toHaveBeenCalled();
  });

  it('등록 창의 검색은 선택한 행사를 보존하고 검색 버튼은 등록을 실행하지 않는다', async () => {
    mocks.getEvents.mockResolvedValueOnce({ list: [{ evntSn: 1, evntNm: '첫 행사' }], total: 5001 })
      .mockResolvedValueOnce({ list: [{ evntSn: 5001, evntNm: '마지막 행사' }], total: 1 });
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    const select = screen.getByRole('combobox', { name: /소속 행사/ });
    const search = await screen.findByLabelText('소속 행사 검색어');
    fireEvent.change(select, { target: { value: '1' } });
    fireEvent.change(search, { target: { value: '마지막' } });
    fireEvent.click(screen.getByRole('button', { name: '소속 행사 검색' }));
    await screen.findByRole('option', { name: '마지막 행사' });
    expect(select).toHaveValue('1');
    fireEvent.change(select, { target: { value: '5001' } });
    expect(select).toHaveDisplayValue('마지막 행사');
    expect(mocks.createExternalHr).not.toHaveBeenCalled();
  });

  it.each([1, 101])('행사 %i건 중 등록할 행사가 사라지면 그 선택만 비우고 다른 행사로 등록할 수 있다', async total => {
    const client = createAppQueryClient();
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '가을 워크숍' }], total });
    render(<QueryClientProvider client={client}><ExternalHrClient initialPage={EMPTY_PAGE} /></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();
    const select = screen.getByRole('combobox', { name: /소속 행사/ });
    const submit = screen.getByRole('button', { name: /최종 등록/ });
    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 2, evntNm: '다음 행사' }], total });
    if (total > 100) mocks.getEvent.mockRejectedValueOnce({ response: { status: 404 } });
    await act(async () => { await client.invalidateQueries({ queryKey: operationKeys.externalHrEventOptions }); });
    await waitFor(() => expect(select).toHaveValue(''));
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.getEvent).toHaveBeenCalledTimes(total > 100 ? 1 : 0);
    fireEvent.click(submit);
    await waitFor(() => expect(select).toHaveFocus());
    expect(mocks.createExternalHr).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: '2' } });
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.createExternalHr).toHaveBeenCalledWith(expect.objectContaining({ evntSn: 2, otsdHrId: 'HR-001' })));
  });

  it('등록 요청 중 행사가 삭제되면 선택지를 다시 읽고 다른 입력은 보존한다', async () => {
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();
    mocks.createExternalHr.mockRejectedValueOnce({ response: { status: 404 } });
    mocks.getEvents.mockResolvedValue({ list: [], total: 0 });
    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));
    expect(await screen.findByText(/등록된 행사가 없습니다/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /소속 행사/ })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /외부인사 ID/ })).toHaveValue('HR-001');
  });

  it('행사 목록 조회가 실패하면 "행사 없음" 대신 조회 실패와 다시 불러오기를 보인다', async () => {
    mocks.getEvents.mockRejectedValue(new Error('network'));
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));

    expect(await screen.findByText('행사 목록을 불러오지 못했습니다.', { exact: false, selector: '[role="alert"]' })).toBeInTheDocument();
    expect(screen.queryByText(/등록된 행사가 없습니다/)).not.toBeInTheDocument();

    mocks.getEvents.mockResolvedValue({ list: [{ evntSn: 1, evntNm: '가을 워크숍' }], total: 1, totalPage: 1 });
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByRole('option', { name: '가을 워크숍' })).toBeInTheDocument();
  });

  it('앱 설정의 QueryClient 에서도 행사 조회의 첫 503 은 오류 경계로 올리지 않고 등록 창이 알린다', async () => {
    mocks.getEvents.mockRejectedValue({ response: { status: 503 } });
    const appClient = createAppQueryClient();
    // 앱 규칙은 5xx 를 한 번 재시도한다 — 시험에서는 기다리지 않게 그 조회만 재시도를 끈다.
    appClient.setQueryDefaults(operationKeys.externalHrEventOptions, { retry: false });
    render(<QueryClientProvider client={appClient}><ExternalHrClient initialPage={EMPTY_PAGE} /></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));

    expect(await screen.findByText('행사 목록을 불러오지 못했습니다.', { exact: false, selector: '[role="alert"]' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /최종 등록/ })).toBeInTheDocument();
  });

  it('ExternalHr: server field error를 보존한 값과 해당 필드에 연결한다', async () => {
    const message = '이미 등록된 외부인사입니다.';
    mocks.createExternalHr.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'otsdHrNm', message }] } },
    });
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    expect(await screen.findByText(message)).toBeVisible();
    const target = screen.getByRole('textbox', { name: /^성명.*필수/ });
    await waitFor(() => expect(target).toHaveFocus());
    expect(target).toHaveValue('홍길동');
    expect(target).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.toast).not.toHaveBeenCalledWith('등록 중 오류가 발생했습니다.', 'error');
  });

  it('ExternalHr: 같은 tick의 중복 제출을 동기 lock으로 차단한다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createExternalHr.mockReturnValueOnce(pending.promise);
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();
    const submit = screen.getByRole('button', { name: /최종 등록/ });

    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(mocks.createExternalHr).toHaveBeenCalledTimes(1));
    await act(async () => pending.resolve({}));
  });

  it('ExternalHr: native submit을 지원하고 저장 중 닫기를 막아 서버 오류 위치를 보존한다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createExternalHr.mockReturnValueOnce(pending.promise);
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();
    const modal = screen.getByRole('region', { name: '외부 인사 정보 등록' });
    const formElement = modal.querySelector('form')!;

    fireEvent.submit(formElement);

    await waitFor(() => expect(mocks.createExternalHr).toHaveBeenCalledTimes(1));
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '모달 닫기 요청' }));
    expect(screen.getByRole('region', { name: '외부 인사 정보 등록' })).toBeVisible();

    await act(async () => pending.reject({
      response: { data: { errors: [{ field: 'otsdHrNm', message: '저장할 수 없는 외부인사입니다.' }] } },
    }));
    expect(await screen.findByText('저장할 수 없는 외부인사입니다.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /^성명.*필수/ })).toHaveValue('홍길동');
    expect(cancel).toBeEnabled();
  });

  it('ExternalHr: 폼이 묻지 않은 필드는 지어내 보내지 않는다', async () => {
    // 종전에는 gndrCd:'M' 과 crTypeCd:'STANDARD' 를 덧붙여, 성별을 한 번도 묻지 않는 이 화면이
    // 등록되는 모든 외부 인사를 남성으로 저장했다. 두 컬럼 모두 nullable 이고 읽는 곳도 없다.
    // 이 계약은 "화면이 받지 않은 값을 payload 가 창작하지 않는다"를 고정한다.
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(mocks.createExternalHr).toHaveBeenCalledTimes(1));
    const payload = mocks.createExternalHr.mock.calls[0]![0] as Record<string, unknown>;

    expect(payload).not.toHaveProperty('gndrCd');
    expect(payload).not.toHaveProperty('crTypeCd');
    // 사용자가 실제로 입력한 값은 그대로 전달돼야 한다 — 축소가 아니라 창작만 막는 계약이다.
    expect(payload.otsdHrNm).toBe('홍길동');
    expect(payload.otsdHrId).toBe('HR-001');
  });

  it('입력 없이 연 등록 창은 취소하면 확인 없이 닫힌다', async () => {
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));

    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: '외부 인사 정보 등록' })).not.toBeInTheDocument());
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('입력한 뒤 취소·닫기 요청은 미저장 확인을 거치고, 계속 작성을 고르면 창과 값을 남긴다', async () => {
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    fillTextBox(/^성명.*필수/, '홍길동');

    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('region', { name: '외부 인사 정보 등록' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: /^성명.*필수/ })).toHaveValue('홍길동');

    fireEvent.click(screen.getByRole('button', { name: '모달 닫기 요청' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: '외부 인사 정보 등록' })).not.toBeInTheDocument());
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
  });

  it('저장 요청 중에는 입력과 닫기를 잠그고 제출 단추가 진행 중임을 알리며, 실패하면 다시 푼다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createExternalHr.mockReturnValueOnce(pending.promise);
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();
    const modal = screen.getByRole('region', { name: '외부 인사 정보 등록' });
    const name = screen.getByRole('textbox', { name: /^성명.*필수/ });

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(name).toBeDisabled());
    expect(modal).toHaveAttribute('data-close-disabled', 'true');
    expect(screen.getByRole('button', { name: '등록 중…' })).toHaveAttribute('aria-busy', 'true');

    await act(async () => pending.reject(new Error('server')));

    await waitFor(() => expect(name).toBeEnabled());
    expect(modal).not.toHaveAttribute('data-close-disabled');
    expect(screen.getByRole('button', { name: /최종 등록/ })).not.toHaveAttribute('aria-busy');
    expect(name).toHaveValue('홍길동');
  });

  it('초점 이동이 잠금 해제 커밋보다 먼저 돌아도 서버 필드 오류 칸에 초점을 준다', async () => {
    // 초점 이동을 잠금 해제 커밋 전으로 당긴다 — 잠긴 칸에 한 번 준 초점은 무시되므로, 해제 뒤 다시 주는지가 판정이다.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(performance.now());
      return 0;
    });
    try {
      const message = '이미 등록된 외부인사입니다.';
      const pending = deferred<Record<string, never>>();
      mocks.createExternalHr.mockReturnValueOnce(pending.promise);
      renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
      fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
      await fillExternalHrForm();
      const target = screen.getByRole('textbox', { name: /^성명.*필수/ });

      fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));
      // 잠금이 커밋된 뒤에 거부해야 첫 초점 시도가 잠긴 칸에 닿는다. act 로 감싸지 않아 해제는 실제처럼 다음 커밋에 일어난다.
      await waitFor(() => expect(target).toBeDisabled());
      pending.reject({ response: { data: { errors: [{ field: 'otsdHrNm', message }] } } });

      expect(await screen.findByText(message)).toBeVisible();
      await waitFor(() => expect(target).toHaveFocus());
      expect(target).toBeEnabled();
    } finally {
      raf.mockRestore();
    }
  });

  it('입력에서 Enter 로 제출해 필드 오류가 아닌 실패(500)를 받으면 초점을 그 입력으로 되돌린다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createExternalHr.mockReturnValueOnce(pending.promise);
    renderWithClient(<ExternalHrClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /인사 등록/ }));
    await fillExternalHrForm();
    const email = screen.getByRole('textbox', { name: /^이메일.*필수/ });
    act(() => email.focus());

    // 입력 안의 Enter 는 그 form 을 제출한다(암묵 제출) — 제출 순간의 초점은 그 입력이다.
    fireEvent.submit(document.getElementById('external-hr-register-form')!);
    await waitFor(() => expect(email).toBeDisabled());
    moveFocusToBodyLikeBrowser();
    expect(document.body).toHaveFocus();

    await act(async () => pending.reject({ isAxiosError: true, response: { status: 500, data: { message: 'internal' } } }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('등록 중 오류가 발생했습니다.', 'error'));
    await waitFor(() => expect(email).toHaveFocus());
  });
});
