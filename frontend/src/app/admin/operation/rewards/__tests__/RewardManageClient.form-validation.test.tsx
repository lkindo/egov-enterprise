import type { ReactElement, ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RewardManageClient from '../RewardManageClient';

const mocks = vi.hoisted(() => ({
  createReward: vi.fn(),
  getRewardList: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
}));

// 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 쓰기 권한을 모두 가진 관리자로 렌더한다.
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: ['REWARD_READ', 'REWARD_CREATE', 'REWARD_UPDATE', 'REWARD_DELETE'], authorizationVersion: 'v1' } }) }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/operation/rewards',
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


/*
  [2026-10-20] 수상자는 공용 사용자 피커로 고른다. 피커 자신의 검색·접근성은 피커 시험이 지키므로 여기서는 고른 결과만 돌려주는
  대역을 둔다 — 화면이 고른 사람의 식별자를 보내고 이름·부서를 보이는지가 이 시험의 판정이다.
*/
vi.mock('@/app/components/ui/user-picker', () => ({
  UserPicker: ({ isOpen, onSelect, title }: {
    isOpen: boolean; title?: string;
    onSelect: (user: { esntlId?: string; userNm?: string; deptNm?: string }) => void;
  }) => (isOpen ? (
    <div role="dialog" aria-label={title}>
      <button type="button" onClick={() => onSelect({ esntlId: 'USR_000000000007', userNm: '홍길동', deptNm: '총무과' })}>홍길동 선택</button>
      <button type="button" onClick={() => onSelect({ userNm: '식별자 없음' })}>식별자 없는 사용자 선택</button>
    </div>
  ) : null),
}));

vi.mock('@/services/foundation/operation/RewardAdminService', () => ({
  rewardAdminService: {
    createReward: (...args: unknown[]) => mocks.createReward(...args),
    getRewardList: (...args: unknown[]) => mocks.getRewardList(...args),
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

function pickAwardee(name = '홍길동 선택') {
  fireEvent.click(screen.getByRole('button', { name: /^수상자 (선택|변경)$/ }));
  fireEvent.click(screen.getByRole('button', { name }));
}

function fillRewardForm() {
  fillTextBox(/^포상 명칭.*필수/, '모범 사원상');
  pickAwardee();
  fillTextBox(/포상 코드/, 'R01');
  fillTextBox(/포상 일자/, '20260826');
  fillTextBox(/공적 내용/, '공적 내용');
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

describe('RewardManageClient useAppForm 소비', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRewardList.mockResolvedValue(EMPTY_PAGE);
    mocks.createReward.mockResolvedValue({});
    mocks.confirm.mockResolvedValue(true);
  });

  it('Reward: invalid submit은 write 없이 summary와 첫 필드로 연결된다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    const firstField = screen.getByRole('textbox', { name: /^포상 명칭.*필수/ });

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(firstField).toHaveFocus());
    expect(firstField).toHaveAttribute('aria-required', 'true');
    expect(firstField).toHaveAttribute('aria-invalid', 'true');
    expect(firstField).toHaveAttribute('maxlength', '300');
    // 공적 내용은 공용 Textarea 라 다른 칸과 같은 오류 경계를 받는다(data-slot 은 FormControl 이 덮어 판정에 쓰지 않는다).
    const merit = screen.getByRole('textbox', { name: /공적 내용/ });
    expect(merit).toHaveAttribute('aria-invalid', 'true');
    expect(merit).toHaveClass('aria-invalid:border-destructive-emphasis');
    // 글자 크기·줄높이는 다른 칸과 같은 본문 토큰이다(공용 기본 text-base md:text-sm 을 둘 다 덮는다).
    expect(merit).toHaveClass('text-[length:var(--font-size-body)]', 'md:text-[length:var(--font-size-body)]', 'leading-relaxed');
    expect(merit).not.toHaveClass('text-base');
    expect(merit).not.toHaveClass('md:text-sm');
    // 등록 창은 조회 전용이 아니라 저장 중 잠금의 흐림을 그대로 받는다.
    expect(merit).not.toHaveClass('disabled:opacity-100');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    expect(mocks.createReward).not.toHaveBeenCalled();
  });

  it('포상 일자 칸의 자리표시자는 형식 오류 문구와 같은 예시를 보인다 — 한 칸에 예시가 둘이 되지 않는다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    const dateField = screen.getByRole('textbox', { name: /포상 일자/ });

    // 빈 값은 생성 스키마의 날짜 정규식을 지나 8자리 길이 검사의 안내 문구를 받는다.
    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    const [message] = await screen.findAllByText(/포상일자 8자리를 입력하세요/);
    const example = message?.textContent?.match(/예: (\d{8})/)?.[1];
    expect(example).toMatch(/^\d{8}$/);
    expect(dateField).toHaveAttribute('placeholder', example);
  });

  it('Reward: server field error를 inline summary와 해당 필드에 연결한다', async () => {
    const message = '포상 명칭이 중복되었습니다.';
    mocks.createReward.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'rwardNm', message }] } },
    });
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    expect(await screen.findByText(message)).toBeVisible();
    const target = screen.getByRole('textbox', { name: /^포상 명칭.*필수/ });
    await waitFor(() => expect(target).toHaveFocus());
    expect(target).toHaveValue('모범 사원상');
    expect(target).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.toast).not.toHaveBeenCalledWith('포상 기록 등록 중 오류가 발생했습니다.', 'error');
  });

  it('[2026-10-20] 수상자는 피커로 고르고, 고른 사람의 이름·부서를 보이며 본문에는 내부 식별자를 싣는다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    // 자유 입력 칸이 없다 — 식별자는 사람이 타이핑할 값이 아니다.
    expect(screen.queryByRole('textbox', { name: /수상자/ })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('USR_000000000001')).not.toBeInTheDocument();
    expect(screen.getByText('선택한 수상자가 없습니다. 이름으로 검색해 고릅니다.')).toBeInTheDocument();

    fillRewardForm();

    const changeButton = screen.getByRole('button', { name: '수상자 변경' });
    expect(screen.getByText('홍길동')).toBeInTheDocument();
    expect(screen.getByText('ID USR_000000000007')).toBeInTheDocument();
    expect(changeButton).toHaveAccessibleDescription(/홍길동.*총무과/);
    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(mocks.createReward).toHaveBeenCalledTimes(1));
    const body = mocks.createReward.mock.calls[0]![0];
    expect(body).toMatchObject({ rwardwnrId: 'USR_000000000007' });
    expect(body).not.toHaveProperty('rwardwnrNm');
    expect(body).not.toHaveProperty('rwardwnrDeptNm');
  });

  it('[2026-10-20] 수상자를 고르지 않으면 쓰지 않고, 오류 요약과 초점이 피커를 여는 단추로 간다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillTextBox(/^포상 명칭.*필수/, '모범 사원상');
    fillTextBox(/포상 코드/, 'R01');
    fillTextBox(/포상 일자/, '20260826');
    fillTextBox(/공적 내용/, '공적 내용');

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    const picker = screen.getByRole('button', { name: '수상자 선택' });
    await waitFor(() => expect(picker).toHaveFocus());
    expect(picker).toHaveAttribute('aria-invalid', 'true');
    expect(picker).toHaveAccessibleErrorMessage('수상자를 선택해 주세요.');
    // button 역할은 aria-required 를 가질 수 없다(axe aria-allowed-attr) — 필수 사실은 설명으로 전한다.
    expect(picker).not.toHaveAttribute('aria-required');
    expect(picker).toHaveAccessibleDescription(/^\(필수\) 선택한 수상자가 없습니다/);
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent('수상자');
    expect(mocks.createReward).not.toHaveBeenCalled();
  });

  it('[2026-10-20] 식별자가 없는 검색 결과는 담지 않고 그 필드의 오류로 말한다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));

    pickAwardee('식별자 없는 사용자 선택');

    expect(await screen.findByText('선택한 사용자의 식별자를 확인할 수 없습니다. 다른 사용자를 선택해 주세요.')).toBeVisible();
    expect(screen.getByRole('button', { name: '수상자 선택' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('[2026-10-20] 서버가 수상자를 거부하면(400) 그 사유를 그대로 보이고 입력을 남긴다', async () => {
    const reason = '수상자가 사용 중인 계정이 아닙니다. 사용 중인 사용자를 수상자로 선택해 주세요.';
    mocks.createReward.mockRejectedValueOnce({ isAxiosError: true, response: { status: 400, data: { message: reason } } });
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(reason, 'error'));
    expect(screen.getByRole('region', { name: '포상 기록 등록' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: /^포상 명칭.*필수/ })).toHaveValue('모범 사원상');
  });

  it('Reward: 등록 본문에 승인 필드를 싣지 않는다 — 승인 절차가 없어 계약에서 걷었다 (DIP I6 ③, 2026-10-19)', async () => {
    mocks.createReward.mockResolvedValueOnce({});
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(mocks.createReward).toHaveBeenCalledTimes(1));
    const body = mocks.createReward.mock.calls[0]![0];
    expect(body).toMatchObject({ rwardNm: '모범 사원상' });
    for (const serverOwned of ['confmAt', 'sanctnerId', 'sanctnDt', 'returnResn', 'ifmlAtrzSn']) {
      expect(body).not.toHaveProperty(serverOwned);
    }
  });

  it('Reward: 같은 tick의 중복 제출을 동기 lock으로 차단한다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createReward.mockReturnValueOnce(pending.promise);
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();
    const submit = screen.getByRole('button', { name: /최종 등록/ });

    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(mocks.createReward).toHaveBeenCalledTimes(1));
    await act(async () => pending.resolve({}));
  });

  it('Reward: native submit을 지원하고 저장 중 닫기를 막아 서버 오류 위치를 보존한다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createReward.mockReturnValueOnce(pending.promise);
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();
    const modal = screen.getByRole('region', { name: '포상 기록 등록' });

    fireEvent.submit(modal.querySelector('form')!);

    await waitFor(() => expect(mocks.createReward).toHaveBeenCalledTimes(1));
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '모달 닫기 요청' }));
    expect(screen.getByRole('region', { name: '포상 기록 등록' })).toBeVisible();

    await act(async () => pending.reject({
      response: { data: { errors: [{ field: 'rwardNm', message: '저장할 수 없는 포상 명칭입니다.' }] } },
    }));
    expect(await screen.findByText('저장할 수 없는 포상 명칭입니다.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /^포상 명칭.*필수/ })).toHaveValue('모범 사원상');
    expect(cancel).toBeEnabled();
  });

  it('입력 없이 연 등록 창은 취소하면 확인 없이 닫힌다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));

    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: '포상 기록 등록' })).not.toBeInTheDocument());
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('수상자를 피커로만 골라도 미저장 입력이다 — 취소·닫기 요청은 확인을 거치고, 계속 작성을 고르면 창을 남긴다', async () => {
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    pickAwardee();

    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('region', { name: '포상 기록 등록' })).toBeVisible();
    expect(screen.getByRole('button', { name: '수상자 변경' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '모달 닫기 요청' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: '포상 기록 등록' })).not.toBeInTheDocument());
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
  });

  it('저장 요청 중에는 입력과 닫기를 잠그고 제출 단추가 진행 중임을 알리며, 실패하면 다시 푼다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createReward.mockReturnValueOnce(pending.promise);
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();
    const modal = screen.getByRole('region', { name: '포상 기록 등록' });
    const name = screen.getByRole('textbox', { name: /^포상 명칭.*필수/ });

    fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));

    await waitFor(() => expect(name).toBeDisabled());
    expect(screen.getByRole('button', { name: '수상자 변경' })).toBeDisabled();
    expect(modal).toHaveAttribute('data-close-disabled', 'true');
    expect(screen.getByRole('button', { name: '등록 중…' })).toHaveAttribute('aria-busy', 'true');

    await act(async () => pending.reject(new Error('server')));

    await waitFor(() => expect(name).toBeEnabled());
    expect(modal).not.toHaveAttribute('data-close-disabled');
    expect(screen.getByRole('button', { name: /최종 등록/ })).not.toHaveAttribute('aria-busy');
    expect(name).toHaveValue('모범 사원상');
  });

  it('초점 이동이 잠금 해제 커밋보다 먼저 돌아도 서버 필드 오류 칸에 초점을 준다', async () => {
    // 초점 이동을 잠금 해제 커밋 전으로 당긴다 — 잠긴 칸에 한 번 준 초점은 무시되므로, 해제 뒤 다시 주는지가 판정이다.
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(performance.now());
      return 0;
    });
    try {
      const message = '포상 명칭이 중복되었습니다.';
      const pending = deferred<Record<string, never>>();
      mocks.createReward.mockReturnValueOnce(pending.promise);
      renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
      fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
      fillRewardForm();
      const target = screen.getByRole('textbox', { name: /^포상 명칭.*필수/ });

      fireEvent.click(screen.getByRole('button', { name: /최종 등록/ }));
      // 잠금이 커밋된 뒤에 거부해야 첫 초점 시도가 잠긴 칸에 닿는다. act 로 감싸지 않아 해제는 실제처럼 다음 커밋에 일어난다.
      await waitFor(() => expect(target).toBeDisabled());
      pending.reject({ response: { data: { errors: [{ field: 'rwardNm', message }] } } });

      expect(await screen.findByText(message)).toBeVisible();
      await waitFor(() => expect(target).toHaveFocus());
      expect(target).toBeEnabled();
    } finally {
      raf.mockRestore();
    }
  });

  it('입력에서 Enter 로 제출해 필드 오류가 아닌 실패(500)를 받으면 초점을 그 입력으로 되돌린다', async () => {
    const pending = deferred<Record<string, never>>();
    mocks.createReward.mockReturnValueOnce(pending.promise);
    renderWithClient(<RewardManageClient initialPage={EMPTY_PAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /포상 기록 등록/ }));
    fillRewardForm();
    const code = screen.getByRole('textbox', { name: /포상 코드/ });
    act(() => code.focus());

    // 입력 안의 Enter 는 그 form 을 제출한다(암묵 제출) — 제출 순간의 초점은 그 입력이다.
    fireEvent.submit(document.getElementById('reward-register-form')!);
    await waitFor(() => expect(code).toBeDisabled());
    moveFocusToBodyLikeBrowser();
    expect(document.body).toHaveFocus();

    await act(async () => pending.reject({ isAxiosError: true, response: { status: 500, data: {} } }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('포상 기록 등록 중 오류가 발생했습니다.', 'error'));
    await waitFor(() => expect(code).toHaveFocus());
  });
});
