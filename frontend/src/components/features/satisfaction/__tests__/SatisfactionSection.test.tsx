import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '@/mocks/server';
import SatisfactionSection from '../SatisfactionSection';
import { satisfactionService, type Satisfaction } from '@/services/business/board/SatisfactionService';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { satisfactionCreateSchema } from '../satisfaction-form-validation';

const testState = vi.hoisted(() => ({
  /** 기본은 일반 사용자. 관리자 경로(대리 삭제)는 개별 테스트가 바꾼다. */
  role: 'USER' as string | undefined,
  permissions: [] as string[],
  confirm: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', name: '홍길동', role: testState.role, permissions: testState.permissions, authorizationVersion: 'v1' } }),
}));

vi.mock('@/app/components/ui/confirm-modal', () => ({
  useConfirm: () => testState.confirm,
}));

vi.mock('@/services/business/board/SatisfactionService', () => ({
  satisfactionService: {
    list: vi.fn(),
    average: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    moderate: vi.fn(),
  },
}));

const firstPage = (list: Satisfaction[]) => ({ list, total: list.length, page: 1, size: 10, totalPage: list.length ? 1 : 0 });
const mocked = vi.mocked(satisfactionService);

function renderWidget(acceptsNewRatings = true) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SatisfactionSection bbsId="BBS_01" pstSn={1} acceptsNewRatings={acceptsNewRatings} />
    </QueryClientProvider>
  );
}

/** 앱 전역 규칙(첫 5xx 는 오류 경계로 승격)을 그대로 쓴다 — 보조 구획이 그 규칙에서 빠지는지 본다. */
function renderWithAppClient() {
  const queryClient = createAppQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <SatisfactionSection bbsId="BBS_01" pstSn={1} />
    </QueryClientProvider>
  );
  return queryClient;
}

const http503 = () => Object.assign(new Error('HTTP 503'), { response: { status: 503 } });

describe('SatisfactionSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.list.mockResolvedValue(firstPage([]));
    // list 가 비어 있으면 서버는 average 를 싣지 않는다. 종전 fixture 의 { average: 0 } 은
    // 서버가 만들지 않는 조합이었고, 그래서 화면이 0.0 을 그리는 것이 정상처럼 보였다.
    mocked.average.mockResolvedValue({});
    mocked.remove.mockResolvedValue(undefined);
    mocked.update.mockResolvedValue(undefined);
    mocked.moderate.mockResolvedValue(undefined);
    testState.role = 'USER';
    testState.permissions = ['SATISFY_CREATE', 'SATISFY_UPDATE', 'SATISFY_DELETE'];
    testState.confirm.mockResolvedValue(true);
  });

  it('대행 권한만으로 일반 등록·수정·삭제를 열지 않고 기존 평가를 유지한다', async () => {
    testState.permissions = ['SATISFY_UPDATE_ALL', 'SATISFY_DELETE_ALL'];
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 4, dgstfnCn: '기존 평가', useYn: 'Y' }]));
    renderWidget();
    expect(await screen.findByText('기존 평가')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /만족도 (등록|수정|삭제)/ })).not.toBeInTheDocument();
    expect(screen.getByText('만족도를 등록할 권한이 없습니다.')).toBeInTheDocument();
  });

  it('수정 권한만 있으면 수정만 제공한다', async () => {
    testState.permissions = ['SATISFY_UPDATE'];
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 4, useYn: 'Y' }]));
    renderWidget();
    expect(await screen.findByRole('button', { name: /만족도 수정/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /만족도 (등록|삭제)/ })).not.toBeInTheDocument();
  });

  it('운영 권한이 확인 중 회수되면 대리 삭제나 일반 삭제를 보내지 않는다', async () => {
    let answer!: (ok: boolean) => void;
    testState.permissions = ['SATISFY_MODERATE'];
    testState.confirm.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 4, useYn: 'Y' }]));
    const client = createAppQueryClient();
    const widget = () => (
      <QueryClientProvider client={client}>
        <SatisfactionSection bbsId="BBS_01" pstSn={1} />
      </QueryClientProvider>
    );
    const view = render(widget());
    fireEvent.click(await screen.findByRole('button', { name: /만족도 삭제/ }));
    expect(testState.confirm).toHaveBeenCalledOnce();
    testState.permissions = ['SATISFY_DELETE'];
    view.rerender(widget());
    await act(async () => answer(true));
    expect(mocked.moderate).not.toHaveBeenCalled();
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it('전체 인원과 현재 쪽을 구별하고 마지막 쪽이 비면 앞쪽을 다시 읽는다', async () => {
    const first = { list: [{ dgstfnSn: 12, dgstfnScr: 5, dgstfnCn: '최신 평가', useYn: 'Y' }], page: 1, size: 10, total: 11, totalPage: 2 };
    const last = { ...first, page: 2, list: [{ dgstfnSn: 2, dgstfnScr: 4, dgstfnCn: '이전 평가', useYn: 'Y' }] };
    mocked.average.mockResolvedValue({ average: 4 });
    mocked.list.mockResolvedValueOnce(first).mockResolvedValueOnce(last)
      .mockResolvedValueOnce({ ...last, list: [], total: 10, totalPage: 1 })
      .mockResolvedValue({ ...first, total: 10, totalPage: 1 });
    renderWidget();
    expect(await screen.findByText('(11명)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('2'));
    expect(await screen.findByText('이전 평가')).toBeInTheDocument();
    expect(mocked.list).toHaveBeenLastCalledWith('BBS_01', 1, 2);
    fireEvent.click(screen.getByRole('button', { name: /삭제/ }));
    expect(await screen.findByText('(10명)')).toBeInTheDocument();
    expect(await screen.findByText('최신 평가')).toBeInTheDocument();
    expect(mocked.list).toHaveBeenLastCalledWith('BBS_01', 1, 1);
  });

  it('[DIP B5 F9] 만족도 조사를 쓰지 않는 게시판은 입력 폼 대신 사유를 보이고, 남은 평가는 그대로 보인다', async () => {
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, bbsId: 'BBS_01', pstSn: 1, dgstfnScr: 4, dgstfnCn: '좋아요', useYn: 'Y' }]));
    mocked.average.mockResolvedValue({ average: 4 });
    renderWidget(false);

    expect(await screen.findByText('좋아요')).toBeInTheDocument();
    expect(screen.getByText('이 게시판은 새 만족도 평가를 받지 않습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '만족도 등록' })).not.toBeInTheDocument();
  });

  it('일반 삭제도 확인 대화상자를 거치며 취소하면 삭제하지 않는다', async () => {
    testState.permissions = ['SATISFY_DELETE'];
    testState.confirm.mockResolvedValueOnce(false);
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 4, dgstfnCn: '내 평가', useYn: 'Y' }]));
    renderWidget();
    fireEvent.click(await screen.findByRole('button', { name: /만족도 삭제/ }));
    await waitFor(() => expect(testState.confirm).toHaveBeenCalledOnce());
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it('게시글 경로(bbsId/pstSn)를 서비스에 그대로 전달한다', async () => {
    renderWidget();

    await waitFor(() => {
      expect(mocked.list).toHaveBeenCalledWith('BBS_01', 1, 1);
      expect(mocked.average).toHaveBeenCalledWith('BBS_01', 1);
    });
  });

  it('generated SatisfactionDto와 entity/화면의 점수·내용·Y/N 경계를 보존한다', () => {
    const valid = {
      dgstfnScr: 5,
      dgstfnCn: '가'.repeat(4000),
      useYn: 'Y',
    };

    expect(satisfactionCreateSchema.safeParse(valid).success).toBe(true);
    expect(satisfactionCreateSchema.safeParse({ ...valid, dgstfnScr: 0 }).success).toBe(false);
    expect(satisfactionCreateSchema.safeParse({ ...valid, dgstfnScr: 6 }).success).toBe(false);
    expect(satisfactionCreateSchema.safeParse({ ...valid, dgstfnScr: 1.5 }).success).toBe(false);
    expect(satisfactionCreateSchema.safeParse({ ...valid, dgstfnCn: '가'.repeat(4001) }).success).toBe(false);
    expect(satisfactionCreateSchema.safeParse({ ...valid, useYn: 'X' }).success).toBe(false);
  });

  it('평균과 응답 수를 표시한다', async () => {
    mocked.average.mockResolvedValue({ average: 4.25 });
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 1, dgstfnScr: 5, dgstfnCn: '좋아요', useYn: 'Y' },
      { dgstfnSn: 2, dgstfnScr: 3, useYn: 'Y' },
    ]));

    renderWidget();

    expect(await screen.findByText('4.3')).toBeInTheDocument();
    expect(screen.getByText('(2명)')).toBeInTheDocument();
    expect(screen.getByText('좋아요')).toBeInTheDocument();
  });

  it('평가자는 비공개로 표시한다', async () => {
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 4, useYn: 'Y' }]));

    renderWidget();

    expect(await screen.findByText('평가자 비공개')).toBeInTheDocument();
  });

  // 별 아이콘은 이름이 없어 보조기술에서 빠진다 — 개별 평가는 점수를 글자로 함께 두고, 숫자가 옆에 보이는 평균은 두 번 읽지 않는다.
  it('개별 평가의 점수를 보조기술에 글자로 알리고 평균 별점은 숫자와 겹쳐 읽지 않는다', async () => {
    mocked.average.mockResolvedValue({ average: 4.25 });
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 3, useYn: 'Y' }]));

    renderWidget();

    expect(await screen.findByText('5점 만점에 3점')).toBeInTheDocument();
    expect(await screen.findByText('4.3')).toBeInTheDocument();
    expect(screen.queryByText('5점 만점에 4점')).not.toBeInTheDocument();
  });

  it('목록을 불러오는 동안 대기 상태를 보조기술에 알린다', async () => {
    mocked.list.mockReturnValue(new Promise(() => undefined));

    renderWidget();

    expect(await screen.findByRole('status')).toHaveTextContent('만족도를 불러오는 중입니다.');
    expect(screen.queryByText('아직 등록된 만족도가 없습니다.')).not.toBeInTheDocument();
  });

  // 오프라인으로 멈춘 조회는 isLoading 이 거짓이다 — 값이 없는 동안은 평가가 없다고 말하지 않는다.
  it('오프라인으로 조회가 멈춰 있으면 평가가 없다고 하지 않고 대기 상태로 둔다', async () => {
    onlineManager.setOnline(false);
    try {
      renderWidget();

      expect(await screen.findByRole('status')).toHaveTextContent('만족도를 불러오는 중입니다.');
      expect(screen.queryByText('아직 등록된 만족도가 없습니다.')).not.toBeInTheDocument();
      expect(mocked.list).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('목록 첫 조회가 5xx 로 실패해도 오류 경계로 올리지 않고 구획 안에서 실패를 알린다', async () => {
    mocked.list.mockRejectedValue(http503());

    renderWithAppClient();

    const failure = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(failure).toHaveTextContent('만족도 목록을 불러오지 못했습니다.');
    expect(within(failure).getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  /*
    평균 구획에는 인라인 실패 안내가 없다 — 실패는 API 클라이언트의 전역 알림(api-error)이 알린다. 평균만 실제 서비스와
    인터셉터를 지나게 해, 그 요청에 알림을 끄는 옵션이 붙으면 실패가 아무에게도 알려지지 않는 것을 붉게 잡는다.
  */
  it('평균 첫 조회가 5xx 로 실패해도 오류 경계로 올리지 않고 전역 알림으로 알리며 목록은 그대로 보인다', async () => {
    const actual = await vi.importActual<typeof import('@/services/business/board/SatisfactionService')>(
      '@/services/business/board/SatisfactionService',
    );
    mocked.average.mockImplementation(actual.satisfactionService.average);
    server.use(http.get('*/api/v1/boards/:bbsId/posts/:pstSn/satisfactions/average', () => new HttpResponse(null, { status: 503 })));
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 4, dgstfnCn: '좋아요', useYn: 'Y' }]));
    const apiErrors: Array<{ status?: number }> = [];
    const onApiError = (event: Event) => apiErrors.push((event as CustomEvent<{ status?: number }>).detail);
    window.addEventListener('api-error', onApiError);

    try {
      const queryClient = renderWithAppClient();

      expect(await screen.findByText('좋아요')).toBeInTheDocument();
      await waitFor(
        () => expect(queryClient.getQueryState(['satisfaction-average', 'BBS_01', 1])?.status).toBe('error'),
        { timeout: 5000 },
      );
      // 실패 상태로 다시 그린 뒤에 본다 — 승격되면 이 렌더에서 던져 구획이 사라진다.
      await act(async () => {});
      expect(apiErrors.length).toBeGreaterThan(0);
      expect(apiErrors.every((detail) => detail.status === 503)).toBe(true);
      expect(screen.getByText('좋아요')).toBeInTheDocument();
      expect(screen.queryByText('아직 평가가 없습니다')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener('api-error', onApiError);
    }
  });

  /** 별점 없이 제출하면 서버까지 가지 않는다 — 서버는 어차피 거부하지만 왕복이 낭비다. */
  it('별점을 고르지 않고 제출하면 서비스를 호출하지 않는다', async () => {
    const user = userEvent.setup();
    renderWidget();

    await user.click(await screen.findByRole('button', { name: '만족도 등록' }));

    expect(await screen.findByText('별점을 선택해 주세요.')).toBeInTheDocument();
    expect(mocked.create).not.toHaveBeenCalled();
    const scoreGroup = screen.getByRole('radiogroup', { name: '별점' });
    expect(scoreGroup).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(scoreGroup).toHaveFocus());
  });

  it('의견 길이 오류는 write 없이 인라인으로 연결하고 의견 입력으로 이동한다', async () => {
    const user = userEvent.setup();
    renderWidget();
    await user.click(await screen.findByRole('radio', { name: '4점' }));
    const content = screen.getByRole('textbox', { name: '만족도 의견' });
    fireEvent.change(content, { target: { value: '가'.repeat(4001) } });

    await user.click(screen.getByRole('button', { name: '만족도 등록' }));

    expect(mocked.create).not.toHaveBeenCalled();
    expect(content).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByRole('alert', { name: /입력 오류/ })).toHaveTextContent('최대 4000자');
    await waitFor(() => expect(content).toHaveFocus());
  });

  it('서버 필드 오류를 인라인으로 연결하고 별점·의견을 보존한다', async () => {
    mocked.create.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'dgstfnCn', message: '의견에 사용할 수 없는 표현이 있습니다.' }] } },
    });
    const user = userEvent.setup();
    renderWidget();
    await user.click(await screen.findByRole('radio', { name: '4점' }));
    const content = screen.getByRole('textbox', { name: '만족도 의견' });
    await user.type(content, '보존할 의견');

    await user.click(screen.getByRole('button', { name: '만족도 등록' }));

    expect(await screen.findByText('의견에 사용할 수 없는 표현이 있습니다.')).toBeVisible();
    expect(content).toHaveValue('보존할 의견');
    expect(screen.getByRole('radio', { name: '4점' })).toHaveAttribute('aria-checked', 'true');
    expect(content).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(content).toHaveFocus());
  });

  it('pending 시작 전 동기 잠금으로 같은 submit을 한 번만 보낸다', async () => {
    let resolveCreate!: (value: number) => void;
    mocked.create.mockReturnValueOnce(new Promise<number>((resolve) => {
      resolveCreate = resolve;
    }));
    const user = userEvent.setup();
    renderWidget();
    await user.click(await screen.findByRole('radio', { name: '4점' }));
    const submit = screen.getByRole('button', { name: '만족도 등록' });
    const form = submit.closest('form');

    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => expect(mocked.create).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    await act(async () => {
      resolveCreate(1);
    });
    expect(submit).not.toHaveAttribute('aria-busy');
  });

  it('별점을 고르고 제출하면 선택한 점수가 그대로 전달된다', async () => {
    const user = userEvent.setup();
    mocked.create.mockResolvedValue(1);
    renderWidget();

    await user.click(await screen.findByRole('radio', { name: '4점' }));
    await user.click(screen.getByRole('button', { name: '만족도 등록' }));

    await waitFor(() => {
      expect(mocked.create).toHaveBeenCalledWith('BBS_01', 1,
        expect.objectContaining({ dgstfnScr: 4, useYn: 'Y' }));
    });
  });

  /**
   * 🔒 화면이 권한을 흉내내지 않는다는 것을 고정한다.
   *
   * 삭제 권한 판정은 백엔드(소유자/관리자 또는 익명 비밀번호)에 있다. 화면이 자체적으로
   * 버튼을 숨기면 서버 규칙과 갈라지고 그 불일치는 조용히 누적된다. 그래서 버튼은 항상
   * 노출하고 서버가 거부하면 그 사실을 사용자에게 그대로 보여준다.
   */
  it('🔒 삭제 실패(권한 없음) 시 서버 판정을 그대로 노출한다', async () => {
    const user = userEvent.setup();
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 5, useYn: 'Y' }]));
    mocked.remove.mockRejectedValue(new Error('본인 확인에 실패했습니다.'));

    renderWidget();

    await user.click(await screen.findByRole('button', { name: '비공개 평가자의 만족도 삭제' }));

    expect(await screen.findByText('본인 확인에 실패했습니다.')).toBeInTheDocument();
    expect(mocked.remove).toHaveBeenCalledWith('BBS_01', 1, 7);
  });

  it('새 평가를 받지 않는 게시판에서도 삭제 실패를 알린다 — 오류 문구가 등록 폼 안에만 있으면 폼이 없을 때 보이지 않는다', async () => {
    const user = userEvent.setup();
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 5, useYn: 'Y' }]));
    mocked.remove.mockRejectedValue(new Error('본인 확인에 실패했습니다.'));

    renderWidget(false);

    expect(screen.queryByRole('button', { name: '만족도 등록' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: '비공개 평가자의 만족도 삭제' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('본인 확인에 실패했습니다.');
  });

  it('삭제는 같은 tick 중복 실행을 막고 pending 상태를 안내한다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 7, dgstfnScr: 5, useYn: 'Y' }]));
    mocked.remove.mockReturnValueOnce(new Promise((_, reject) => { rejectDelete = reject; }));
    renderWidget();
    const deleteButton = await screen.findByRole('button', { name: '비공개 평가자의 만족도 삭제' });

    act(() => {
      deleteButton.click();
      deleteButton.click();
    });

    await waitFor(() => expect(mocked.remove).toHaveBeenCalledTimes(1));
    const pendingButton = screen.getByRole('button', { name: '비공개 평가자의 만족도 삭제 중…' });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectDelete(new Error('삭제 처리 실패')));
    expect(await screen.findByText('삭제 처리 실패')).toBeVisible();
  });

  /*
    [2026-09-08] 수정 배선 계약.

    ADR-0011 이 만족도 수정을 인증된 owner-or-admin 으로 열어 뒀는데 화면에는 등록·삭제만
    있었다 — 별을 잘못 누르면 지우고 다시 매기는 수밖에 없었다. 서버가 갱신하는 것은
    점수와 내용 둘뿐이므로 편집도 그 둘만 다룬다.
  */
  it('수정은 기존 점수·내용으로 열리고 저장하면 그 둘을 보낸다', async () => {
    const user = userEvent.setup();
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 7, dgstfnScr: 2, dgstfnCn: '보통입니다', useYn: 'Y' },
    ]));
    renderWidget();

    await user.click(await screen.findByRole('button', { name: '비공개 평가자의 만족도 수정' }));
    const textarea = screen.getByLabelText('만족도 의견 수정');
    expect(textarea).toHaveValue('보통입니다');

    await user.clear(textarea);
    await user.type(textarea, '다시 보니 좋았습니다');
    // 점수도 함께 올린다 — 서버는 두 필드를 통째로 받는다.
    const group = screen.getByRole('radiogroup', { name: '만족도 점수 수정' });
    await user.click(within(group).getByRole('radio', { name: '5점' }));
    await user.click(screen.getByRole('button', { name: '만족도 저장' }));

    await waitFor(() => expect(mocked.update).toHaveBeenCalledTimes(1));
    expect(mocked.update).toHaveBeenCalledWith('BBS_01', 1, 7, expect.objectContaining({
      dgstfnScr: 5,
      dgstfnCn: '다시 보니 좋았습니다',
    }));
  });

  it('🔒 수정 실패(권한 없음)는 서버 판정을 그대로 노출하고 편집 값을 지키지 않는다', async () => {
    const user = userEvent.setup();
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 7, dgstfnScr: 3, dgstfnCn: '보통', useYn: 'Y' },
    ]));
    mocked.update.mockRejectedValue(new Error('수정 권한이 없습니다.'));
    renderWidget();

    await user.click(await screen.findByRole('button', { name: '비공개 평가자의 만족도 수정' }));
    await user.click(screen.getByRole('button', { name: '만족도 저장' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('수정 권한이 없습니다.');
    // 편집 모드가 유지돼 사용자가 다시 시도하거나 취소할 수 있다.
    expect(screen.getByLabelText('만족도 의견 수정')).toBeInTheDocument();
  });

  it('수정 중에는 삭제 버튼을 잠근다 — 편집 중인 항목이 사라지지 않게 한다', async () => {
    const user = userEvent.setup();
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 7, dgstfnScr: 3, dgstfnCn: '보통', useYn: 'Y' },
    ]));
    renderWidget();

    await user.click(await screen.findByRole('button', { name: '비공개 평가자의 만족도 수정' }));
    expect(screen.queryByRole('button', { name: /비공개 평가자의 만족도 삭제/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await screen.findByRole('button', { name: '비공개 평가자의 만족도 삭제' })).toBeInTheDocument();
    expect(mocked.update).not.toHaveBeenCalled();
  });

  /*
    [2026-09-08] 대리 삭제 경로.

    두 삭제 API 는 결과가 같지만 판정이 다르다 — 일반 삭제의 `assertCanModify` 는 작성자
    (frstRgtrId)가 비어 있으면 **대행 권한이 있어도 거부**하고, 대리 삭제는 운영 관리 권한
    (SATISFY_MODERATE)만 본다.
    ADR-0011 이전의 익명 평가처럼 작성자 정보가 없는 행은 대리 삭제로만 지울 수 있다.
  */
  it.each([
    ['SATISFY_DELETE'],
    ['SATISFY_CREATE', 'SATISFY_UPDATE', 'SATISFY_DELETE'],
  ])('일반 사용자의 삭제는 일반 경로로 나간다 (%s 포함)', async (...permissions) => {
    testState.permissions = permissions;
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 7, dgstfnScr: 3, dgstfnCn: '보통', useYn: 'Y' },
    ]));
    renderWidget();

    fireEvent.click(await screen.findByRole('button', { name: /비공개 평가자의 만족도 삭제/ }));

    await waitFor(() => expect(testState.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocked.remove).toHaveBeenCalledWith('BBS_01', 1, 7));
    expect(mocked.moderate).not.toHaveBeenCalled();
  });

  it('관리자의 삭제는 대리 삭제 경로로 나가고 대상을 밝힌 확인을 거친다', async () => {
    testState.role = 'ADMIN';
    testState.permissions = ['SATISFY_MODERATE'];
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 7, dgstfnScr: 3, dgstfnCn: '보통', useYn: 'Y' },
    ]));
    renderWidget();

    fireEvent.click(await screen.findByRole('button', { name: /비공개 평가자의 만족도 삭제/ }));

    await waitFor(() => expect(testState.confirm).toHaveBeenCalledTimes(1));
    expect(testState.confirm.mock.calls[0]![0].message).toContain('비공개 평가자');
    expect(testState.confirm.mock.calls[0]![0].message).not.toContain('김철수');
    await waitFor(() => expect(mocked.moderate).toHaveBeenCalledWith('BBS_01', 1, 7));
    expect(mocked.remove).not.toHaveBeenCalled();
  });

  it('관리자가 확인을 취소하면 아무것도 지우지 않는다', async () => {
    testState.role = 'ROLE_SYSTEM';
    testState.permissions = ['SATISFY_MODERATE'];
    testState.confirm.mockResolvedValue(false);
    mocked.list.mockResolvedValue(firstPage([
      { dgstfnSn: 7, dgstfnScr: 3, dgstfnCn: '보통', useYn: 'Y' },
    ]));
    renderWidget();

    fireEvent.click(await screen.findByRole('button', { name: /비공개 평가자의 만족도 삭제/ }));

    await waitFor(() => expect(testState.confirm).toHaveBeenCalledTimes(1));
    expect(mocked.moderate).not.toHaveBeenCalled();
    expect(mocked.remove).not.toHaveBeenCalled();
    // 취소 후 다시 시도할 수 있어야 한다 — 잠금이 풀린다.
    expect(await screen.findByRole('button', { name: /비공개 평가자의 만족도 삭제$/ })).toBeEnabled();
  });

  it('만족도가 없으면 안내 문구를 보여준다', async () => {
    renderWidget();

    expect(await screen.findByText('아직 등록된 만족도가 없습니다.')).toBeInTheDocument();
  });

  it('목록을 읽지 못하면 평가가 없다고 하지 않고 실패를 알리며, 다시 시도하면 목록을 보인다', async () => {
    const user = userEvent.setup();
    mocked.average.mockResolvedValue({ average: 4 });
    mocked.list.mockRejectedValueOnce(new Error('upstream 500'));
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 4, dgstfnCn: '좋아요', useYn: 'Y' }]));

    renderWidget();

    const failure = await screen.findByRole('alert');
    expect(within(failure).getByText('만족도 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('아직 등록된 만족도가 없습니다.')).not.toBeInTheDocument();
    // 평균은 따로 읽힌다 — 읽지 못한 목록의 길이(0)를 응답 수로 붙이지 않는다.
    expect(await screen.findByText('4.0')).toBeInTheDocument();
    expect(screen.queryByText('(0명)')).not.toBeInTheDocument();

    await user.click(within(failure).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('좋아요')).toBeInTheDocument();
    expect(screen.getByText('(1명)')).toBeInTheDocument();
    expect(screen.queryByText('만족도 목록을 불러오지 못했습니다.')).not.toBeInTheDocument();
  });

  it('평균을 읽지 못하면 머리글이 평가가 없다고 말하지 않는다', async () => {
    mocked.average.mockRejectedValue(new Error('network'));
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 4, dgstfnCn: '좋아요', useYn: 'Y' }]));

    renderWidget();

    expect(await screen.findByText('좋아요')).toBeInTheDocument();
    await waitFor(() => expect(mocked.average).toHaveBeenCalled());
    expect(screen.queryByText('아직 평가가 없습니다')).not.toBeInTheDocument();
  });

  /**
   * [2026-08-29] 평가가 하나도 없을 때 별점 0개·0.0 을 그리면, 화면이 **측정하지 않은 것을
   * 측정값으로** 말하는 것이 된다. 백엔드는 이제 average 를 싣지 않는다(Map.of 제약 제거).
   */
  it('평가가 하나도 없으면 별점 대신 그 사실을 말한다', async () => {
    mocked.average.mockResolvedValue({});
    mocked.list.mockResolvedValue(firstPage([]));

    renderWidget();

    expect(await screen.findByText('아직 평가가 없습니다')).toBeInTheDocument();
    // 0.0 을 그리면 "모두 최하점" 과 구분되지 않는다.
    expect(screen.queryByText('0.0')).not.toBeInTheDocument();
  });

  /**
   * [2026-08-29] CI e2e 가 잡은 실제 회귀의 회귀 방지.
   *
   * <p>생성 타입은 `average?: number` 로 <b>optional</b> 이라고 선언하지만, springdoc 이
   * `@Schema(nullable=true)` 를 스펙에 반영하지 않았고 Spring 기본 직렬화는 null 을 그대로
   * 실었다. 그래서 실제 응답은 `{ average: null }` 이었고 `=== undefined` 검사가 이를 놓쳐
   * `null.toFixed(1)` 로 터졌다(`Cannot read properties of null`).
   *
   * <p>타입이 "올 수 없다" 고 말하는 값을 일부러 넣는다 — <b>선언과 전송이 어긋날 수 있는
   * 경계</b>이기 때문이다. 서버는 이제 키를 싣지 않지만(NON_NULL), 화면은 둘 다 견뎌야 한다.
   */
  it('average 가 null 로 와도 터지지 않고 빈 상태로 말한다', async () => {
    mocked.average.mockResolvedValue({ average: null } as never);
    // ⚠ 목록을 비워 두면 **로딩 상태와 빈 상태의 출력이 같아** 쿼리가 해결되기 전에 통과한다
    //   (실측: `=== undefined` 로 되돌려도 green 이었다 — vacuous). 목록 항목을 로드 완료의
    //   신호로 삼아, 단언이 실제 응답을 본 뒤에 일어나게 한다.
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 4, dgstfnCn: '좋아요', useYn: 'Y' }]));

    renderWidget();
    expect(await screen.findByText('좋아요')).toBeInTheDocument();

    expect(screen.getByText('아직 평가가 없습니다')).toBeInTheDocument();
    // 이 두 문자열은 has-average 분기에서만 렌더된다 — 남아 있으면 null 을 값으로 취급한 것이다.
    expect(screen.queryByText('0.0')).not.toBeInTheDocument();
    expect(screen.queryByText('(1명)')).not.toBeInTheDocument();
  });

  it('실제로 0점대 평균이면 수치를 그린다 — 빈 상태와 다르다', async () => {
    mocked.average.mockResolvedValue({ average: 0 });
    mocked.list.mockResolvedValue(firstPage([{ dgstfnSn: 1, dgstfnScr: 1, useYn: 'Y' }]));

    renderWidget();

    expect(await screen.findByText('0.0')).toBeInTheDocument();
    expect(screen.queryByText('아직 평가가 없습니다')).not.toBeInTheDocument();
  });
});
