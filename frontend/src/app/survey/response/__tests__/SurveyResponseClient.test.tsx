import { homeKeys } from '@/queries/home-keys';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import SurveyResponseClient from '../SurveyResponseClient';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  deleteResponse: vi.fn(),
  getResponses: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  permissions: ['SURVEY_RSP_READ', 'SURVEY_RSP_DELETE'],
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { authorizationVersion: 'test-v1', permissions: mocks.permissions } }) }));

// 네이티브 confirm → useConfirm 모달(모듈 mock).
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/lib/api/survey', () => ({
  cancelSurveySubmission: (...args: unknown[]) => mocks.deleteResponse(...args),
  getQustnrRespondInfoList: (...args: unknown[]) => mocks.getResponses(...args),
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), error: mocks.toastError, success: mocks.toastSuccess }),
}));

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function renderSubject(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(<QueryClientProvider client={client}><SurveyResponseClient /></QueryClientProvider>);
}

/** 이전 쪽 유지·진행 중 조회 재사용은 앱 조회 기본값에서 나온다 — 그 동작을 보는 시험은 실제 기본값으로 그린다. */
function renderWithAppClient() {
  return render(<QueryClientProvider client={createAppQueryClient()}><SurveyResponseClient /></QueryClientProvider>);
}

describe('SurveyResponseClient destructive boundary', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    onlineManager.setOnline(true);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // 앞 시험이 중간에 실패해 남긴 '한 번만' 응답이 다음 시험의 첫 조회로 새지 않게 한다.
    mocks.getResponses.mockReset();
    mocks.deleteResponse.mockReset();
    mocks.permissions = ['SURVEY_RSP_READ', 'SURVEY_RSP_DELETE'];
    mocks.confirm.mockResolvedValue(true);
    mocks.getResponses.mockResolvedValue({
      list: [{
        srvyRspnsSn: 7,
        srvySn: 201,
        srvyTtl: '만족도 조사',
        rspnsNm: '홍길동',
        rspdntAnsCn: '만족합니다.',
        crtDt: '2026-08-26',
      }],
      total: 1,
      totalPage: 1,
    });
  });

  /*
   * 여러 설문의 응답이 한 목록에 섞인다. 행과 확인창이 설문을 말하지 않으면 관리자는 같은 이름의 응답자가 다른 설문에 낸
   * 제출을 지울 수 있다 — 취소는 그 설문·그 응답자의 답 전체를 되돌릴 수 없게 지운다.
   */
  it('행마다 어느 설문의 응답인지 보이고, 전체 제출 취소 확인창이 설문 제목과 번호를 말한다', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    mocks.getResponses.mockResolvedValue({
      list: [
        { srvyRspnsSn: 7, srvySn: 201, srvyTtl: '만족도 조사', rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-08-26' },
        { srvyRspnsSn: 8, srvySn: 202, srvyTtl: '복지 수요 조사', rspnsNm: '홍길동', rspdntAnsCn: '보통입니다.', crtDt: '2026-08-27' },
        { srvyRspnsSn: 9, srvySn: 203, srvyTtl: '', rspnsNm: '김영희', rspdntAnsCn: '좋습니다.', crtDt: '2026-08-28' },
      ],
      total: 3,
      totalPage: 1,
    });
    renderSubject();

    const welfareRow = (await screen.findByText('복지 수요 조사')).closest('tr')!;
    expect(within(welfareRow).getByText('설문 번호 202')).toBeVisible();
    // 지워진 설문의 응답은 제목이 없다 — 빈 칸이 아니라 번호로 가린다.
    const untitledRow = screen.getByText('제목 없는 설문').closest('tr')!;
    expect(within(untitledRow).getByText('설문 번호 203')).toBeVisible();

    await act(async () => within(welfareRow).getByRole('button', { name: '홍길동 전체 제출 취소' }).click());

    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining("홍길동님이 '복지 수요 조사'(설문 번호 202)에 낸 모든 문항·선택 답변을 함께 취소"),
    }));
    expect(mocks.deleteResponse).not.toHaveBeenCalled();
  });

  it('등록 일시를 초까지의 한국 시각으로 보여 준다', async () => {
    mocks.getResponses.mockResolvedValue({
      list: [{ srvyRspnsSn: 7, srvySn: 201, srvyTtl: '만족도 조사', rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-12-31T11:16:05.728193' }],
      total: 1,
      totalPage: 1,
    });
    renderSubject();

    const row = (await screen.findByText('만족도 조사')).closest('tr')!;
    expect(within(row).getByText('2026-12-31 11:16:05')).toBeVisible();
  });

  it('행의 설문을 누르면 그 설문의 응답만 첫 쪽부터 다시 찾고, 전체 설문 보기로 되돌린다', async () => {
    const user = userEvent.setup();
    mocks.getResponses.mockResolvedValue({
      list: [
        { srvyRspnsSn: 7, srvySn: 201, srvyTtl: '만족도 조사', rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-08-26' },
        { srvyRspnsSn: 8, srvySn: 202, srvyTtl: '복지 수요 조사', rspnsNm: '김영희', rspdntAnsCn: '보통입니다.', crtDt: '2026-08-27' },
      ],
      total: 12,
      totalPage: 2,
    });
    renderSubject();
    await screen.findByText('복지 수요 조사');
    await user.click(screen.getByRole('button', { name: /^다음/ }));
    await waitFor(() => expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 2, size: 10, keyword: '' }));
    await screen.findByText('복지 수요 조사');

    // 제목이 같은 설문도 가려지게 단추 이름이 번호를 함께 읽는다.
    await user.click(screen.getByRole('button', { name: /^복지 수요 조사,\s*설문 번호\s*202의 응답만 보기$/ }));

    await waitFor(() => expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '', srvySn: 202 }));
    expect(await screen.findByText('(설문 번호 202)의 응답만 보고 있습니다.', { exact: false })).toBeVisible();
    // 누른 단추는 사라진다 — 초점은 푸는 단추로 간다.
    const clear = screen.getByRole('button', { name: '전체 설문 보기' });
    await waitFor(() => expect(clear).toHaveFocus());
    await screen.findAllByText('설문 번호 202');
    expect(screen.queryByRole('button', { name: /의 응답만 보기$/ })).toBeNull();

    await user.click(clear);

    await waitFor(() => expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '' }));
    expect(screen.queryByRole('button', { name: '전체 설문 보기' })).toBeNull();
    await waitFor(() => expect(screen.getByText('응답 목록')).toHaveFocus());
  });

  /*
   * 앱 조회 기본값은 새 조건을 읽는 동안 직전 쪽을 남긴다. 설문 조건이 바뀔 때도 남기면 '이 설문의 응답만' 안내 아래
   * 다른 설문의 행과 취소 단추가 보인다. 같은 설문 안에서 쪽을 넘길 때는 공통 규칙대로 직전 쪽을 유지한다.
   */
  it('설문으로 좁힌 응답이 오기 전에는 다른 설문의 행과 취소 단추를 남기지 않고, 같은 설문 안에서 쪽을 넘길 때는 직전 쪽을 유지한다', async () => {
    const user = userEvent.setup();
    const satisfaction = { srvyRspnsSn: 7, srvySn: 201, srvyTtl: '만족도 조사', rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-08-26' };
    const welfare = { srvyRspnsSn: 8, srvySn: 202, srvyTtl: '복지 수요 조사', rspnsNm: '김영희', rspdntAnsCn: '보통입니다.', crtDt: '2026-08-27' };
    const filtered = deferred<unknown>();
    const nextPage = deferred<unknown>();
    mocks.getResponses
      .mockResolvedValueOnce({ list: [satisfaction, welfare], total: 12, totalPage: 2 })
      .mockReturnValueOnce(filtered.promise)
      .mockReturnValueOnce(nextPage.promise);
    renderWithAppClient();
    await user.click(await screen.findByRole('button', { name: /^복지 수요 조사,\s*설문 번호\s*202의 응답만 보기$/ }));

    expect(await screen.findByText('(설문 번호 202)의 응답만 보고 있습니다.', { exact: false })).toBeVisible();
    expect(screen.queryByText('만족도 조사')).toBeNull();
    expect(screen.queryByRole('button', { name: /전체 제출 취소$/ })).toBeNull();
    expect(screen.getByTestId('work-list-toolbar')).not.toHaveTextContent(/총\s*\d+건/);

    await act(async () => filtered.resolve({ list: [{ ...welfare, srvyTtl: '복지 수요 조사(개정)' }], total: 11, totalPage: 2 }));
    expect(await screen.findByRole('button', { name: '김영희 전체 제출 취소' })).toBeVisible();
    // 좁힌 사이 설문 제목이 바뀌었으면 안내도 행의 제목을 따른다.
    expect(screen.getAllByText('복지 수요 조사(개정)')).toHaveLength(2);
    expect(screen.queryByText('복지 수요 조사')).toBeNull();

    await user.click(screen.getByRole('button', { name: /^다음/ }));
    await waitFor(() => expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 2, size: 10, keyword: '', srvySn: 202 }));
    expect(screen.getByRole('button', { name: '김영희 전체 제출 취소' })).toBeVisible();
    await act(async () => nextPage.resolve({ list: [], total: 11, totalPage: 2 }));
  });

  /*
   * 연결이 끊긴 동안 처음 보는 조건의 조회는 떠나지 못하고 멈춘다 — 읽는 중이 아니다. 받지 못한 목록을 0건·응답 없음이라고
   * 말하면 관리자는 그 설문에 응답이 없다고 읽는다.
   */
  it('연결이 끊긴 채 처음 보는 설문으로 좁히면 0건·응답 없음이라고 말하지 않고, 연결되면 그 설문의 응답을 보인다', async () => {
    const user = userEvent.setup();
    const satisfaction = { srvyRspnsSn: 7, srvySn: 201, srvyTtl: '만족도 조사', rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-08-26' };
    const welfare = { srvyRspnsSn: 8, srvySn: 202, srvyTtl: '복지 수요 조사', rspnsNm: '김영희', rspdntAnsCn: '보통입니다.', crtDt: '2026-08-27' };
    mocks.getResponses
      .mockResolvedValueOnce({ list: [satisfaction, welfare], total: 2, totalPage: 1 })
      .mockResolvedValue({ list: [welfare], total: 1, totalPage: 1 });
    renderWithAppClient();
    const narrow = await screen.findByRole('button', { name: /^복지 수요 조사,\s*설문 번호\s*202의 응답만 보기$/ });

    act(() => onlineManager.setOnline(false));
    await user.click(narrow);

    expect(await screen.findByText('(설문 번호 202)의 응답만 보고 있습니다.', { exact: false })).toBeVisible();
    expect(mocks.getResponses).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('work-list-toolbar')).not.toHaveTextContent(/총\s*\d+건/);
    expect(screen.getByRole('table', { name: '설문 응답 목록' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText(/총 0건/)).toBeNull();
    expect(screen.queryByText('이 설문에 등록된 응답이 없습니다.')).toBeNull();

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(screen.getByTestId('work-list-toolbar')).toHaveTextContent('총 1건'));
    expect(screen.getByRole('button', { name: '김영희 전체 제출 취소' })).toBeVisible();
    // 김영희 행은 처음 목록에도 있다 — 건수만 바뀌고 다른 설문의 행이 남는 경우를 가른다.
    expect(screen.queryByRole('button', { name: '홍길동 전체 제출 취소' })).toBeNull();
    expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '', srvySn: 202 });
  });

  /*
   * 취소보다 먼저 떠난 목록 조회는 지우기 전의 행을 싣고 늦게 온다. 다시 읽기는 아직 데이터가 없는 진행 중 조회를 그대로
   * 재사용하므로, 그 조회를 버리지 않으면 지운 행이 방금 읽은 것처럼 되살아난다.
   */
  it('전체 제출 취소가 끝나기 전에 떠난 목록 조회가 늦게 와도 지운 행을 되살리지 않는다', async () => {
    const user = userEvent.setup();
    const row = { srvyRspnsSn: 7, srvySn: 201, srvyTtl: '만족도 조사', rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-08-26' };
    const removal = deferred<void>();
    const beforeRemoval = deferred<unknown>();
    mocks.deleteResponse.mockReturnValueOnce(removal.promise);
    mocks.getResponses
      .mockResolvedValueOnce({ list: [row], total: 1, totalPage: 1 })
      .mockReturnValueOnce(beforeRemoval.promise)
      .mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    renderWithAppClient();
    const remove = await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });
    act(() => remove.click());
    await waitFor(() => expect(mocks.deleteResponse).toHaveBeenCalledTimes(1));

    // 취소 응답을 기다리는 동안 그 설문으로 좁힌다 — 이 조회는 지우기 전의 행을 읽는다.
    await user.click(screen.getByRole('button', { name: /^만족도 조사,\s*설문 번호\s*201의 응답만 보기$/ }));
    await waitFor(() => expect(mocks.getResponses).toHaveBeenCalledTimes(2));

    await act(async () => removal.resolve());
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('전체 제출을 취소했습니다.'));
    await act(async () => beforeRemoval.resolve({ list: [row], total: 1, totalPage: 1 }));

    expect(await screen.findByText('이 설문에 등록된 응답이 없습니다.')).toBeVisible();
    expect(screen.queryByText('홍길동')).toBeNull();
    expect(mocks.getResponses).toHaveBeenCalledTimes(3);
    expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '', srvySn: 201 });
  });

  it('검색어를 칠 때마다 조회하지 않고 조회를 누를 때 한 번 첫 쪽부터 찾으며, PII 조건을 sessionStorage 에 저장하지 않는다', async () => {
    window.sessionStorage.clear();
    const user = userEvent.setup();
    renderSubject();
    await screen.findByText('홍길동');
    expect(mocks.getResponses).toHaveBeenCalledTimes(1);

    await user.type(screen.getByRole('textbox', { name: '응답자 이름 검색' }), '홍길');
    expect(mocks.getResponses).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(mocks.getResponses).toHaveBeenCalledTimes(2));
    expect(mocks.getResponses).toHaveBeenLastCalledWith({ page: 1, size: 10, keyword: '홍길' });
    expect(window.sessionStorage.length).toBe(0);
  });

  it.each([['통계 보기', '/survey/stats'], ['홍길동 응답 상세보기', '/survey/response/7']])(
    '%s 이동은 중첩 버튼 없는 단일 링크이고 Tab으로 진입·이탈한다', async (name, href) => {
      const user = userEvent.setup();
      renderSubject();
      const link = await screen.findByRole('link', { name });
      expect(link.tagName).toBe('A');
      expect(link).toHaveAttribute('href', href);
      expect(within(link).queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
      for (let count = 0; count < 25 && document.activeElement !== link; count++) await user.tab();
      expect(link).toHaveFocus();
      await user.tab();
      expect(link.contains(document.activeElement)).toBe(false);
      await user.tab({ shift: true });
      expect(link).toHaveFocus();
    },
  );

  /**
   * [2026-08-29] 첫 화면이 1페이지를 요청한다. [ADR-0036] 서버 page 도 1부터라 첫 화면은 `page: 1` 이다.
   *
   * 서버가 0부터 세던 때는 1-base 인 `pageNo` 를 그대로 실어 `page: 1`(= 그 기준 두 번째 페이지)을
   * 보냈다. 응답이 한 페이지뿐이면 표는 '검색 결과가 없습니다.' 인데 머리말은 '총 1건의
   * 응답이 조회되었습니다.' 라고 말하고, 페이저는 '1 / 1' 로 양쪽이 비활성이라 사용자는
   * 있는 데이터에 닿을 방법이 없었다.
   */
  it('첫 페이지를 page 1 로 요청한다 — 화면의 1페이지가 서버의 1페이지다', async () => {
    renderSubject();
    await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });

    expect(mocks.getResponses).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, size: 10 }),
    );
  });

  it('모든 문항과 선택을 취소함을 안내하고 사용자가 돌아가면 요청하지 않는다', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    renderSubject();
    const cancel = await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });
    await act(async () => cancel.click());
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '전체 제출 취소',
      message: expect.stringContaining("홍길동님이 '만족도 조사'(설문 번호 201)에 낸 모든 문항·선택 답변을 함께 취소"),
      confirmText: '전체 제출 취소',
      // 취소 동작 옆의 닫기 단추를 '취소'라 부르지 않는다 — 어느 쪽이 취소인지 헷갈린다.
      cancelText: '그대로 두기',
    }));
    expect(mocks.deleteResponse).not.toHaveBeenCalled();
    expect(cancel).toBeEnabled();
  });

  it('응답 읽기 권한만 있으면 상세는 열 수 있지만 제출 취소를 제공하지 않는다', async () => {
    mocks.permissions = ['SURVEY_RSP_READ'];
    renderSubject();
    expect(await screen.findByRole('link', { name: '홍길동 응답 상세보기' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '홍길동 전체 제출 취소' })).not.toBeInTheDocument();
    expect(mocks.deleteResponse).not.toHaveBeenCalled();
  });

  it('취소 뒤 참여 목록, 설문 상세, 홈 카드도 제출 전 상태를 다시 읽는다', async () => {
    const client = new QueryClient();
    const keys = [['surveys', 1, 10], ['survey', 201], [...homeKeys.all, 'surveys-to-answer']];
    for (const key of keys) client.setQueryData(key, {});
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.deleteResponse.mockResolvedValueOnce(undefined);
    renderSubject(client);
    const cancel = await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });
    await act(async () => cancel.click());
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('확인된 삭제는 같은 tick 중복 요청을 막고 pending 상태를 안내한다', async () => {
    const pending = deferred<void>();
    mocks.deleteResponse.mockReturnValueOnce(pending.promise);
    renderSubject();
    const remove = await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });

    act(() => {
      remove.click();
      remove.click();
    });

    await waitFor(() => expect(mocks.deleteResponse).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '홍길동 전체 제출 취소 중' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: '응답자 이름 검색' })).toBeVisible();

    await act(async () => pending.resolve());
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('전체 제출을 취소했습니다.'));
  });

  it('확인 콜백 전에 동기 잠금하고 중복 삭제·pending·실패 복구를 한 경로에서 보장한다', async () => {
    const pending = deferred<void>();
    mocks.deleteResponse.mockReturnValue(pending.promise);
    mocks.getResponses.mockResolvedValueOnce({
      list: [
        { srvyRspnsSn: 7, rspnsNm: '홍길동', rspdntAnsCn: '만족합니다.', crtDt: '2026-08-26' },
        { srvyRspnsSn: 8, rspnsNm: '김영희', rspdntAnsCn: '보통입니다.', crtDt: '2026-08-26' },
      ],
      total: 2,
      totalPage: 1,
    });
    renderSubject();
    const remove = await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });
    const otherRemove = screen.getByRole('button', { name: '김영희 전체 제출 취소' });
    let reentered = false;
    // 확인 모달이 열린 동안(응답 대기 중) 다른 행을 눌러도 동기 잠금이 막는다.
    mocks.confirm.mockImplementation(async () => {
      if (!reentered) {
        reentered = true;
        otherRemove.click();
      }
      return true;
    });

    act(() => remove.click());

    await waitFor(() => expect(mocks.deleteResponse).toHaveBeenCalledTimes(1));
    const busy = screen.getByRole('button', { name: '홍길동 전체 제출 취소 중' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');

    await act(async () => pending.reject(new Error('전체 제출 취소 API 장애')));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('전체 제출을 취소하지 못했습니다. 응답 상태와 권한을 확인해 주세요.'));
    expect(screen.getByText('홍길동')).toBeVisible();
    expect(screen.getByRole('button', { name: '홍길동 전체 제출 취소' })).toBeEnabled();
  });

  it('삭제 실패를 알리고 동일 응답을 다시 삭제할 수 있도록 pending 상태를 해제한다', async () => {
    mocks.deleteResponse.mockRejectedValueOnce(new Error('전체 제출 취소 API 장애'));
    renderSubject();

    const remove = await screen.findByRole('button', { name: '홍길동 전체 제출 취소' });
    await act(async () => {
      remove.click();
    });

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('전체 제출을 취소하지 못했습니다. 응답 상태와 권한을 확인해 주세요.'));
    expect(screen.getByRole('button', { name: '홍길동 전체 제출 취소' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '홍길동 전체 제출 취소' })).not.toHaveAttribute('aria-busy');
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  /*
   * 목록 조회 실패는 0건도 전송 오류 원문도 아니다. 조건 없이 비어 있는 목록은
   * 검색 결과 없음이 아니다(G15).
   */
  it('목록 조회가 실패하면 0건과 오류 원문 대신 실패와 다시 불러오기를 보인다', async () => {
    mocks.getResponses.mockRejectedValue(new Error('Request failed with status code 500'));
    renderSubject();

    expect(await screen.findByText('응답 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.')).toBeInTheDocument();
    expect(screen.getByTestId('work-list-toolbar')).not.toHaveTextContent(/총\s*\d+건/);
    expect(screen.queryByText(/총 0건/)).toBeNull();
    expect(screen.queryByText(/Request failed|연결 오류/)).toBeNull();
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeEnabled();
  });

  it("🚨 '기타' 답과 이름 없는 이전 응답을 빈 칸으로 두지 않는다 (DIP V8)", async () => {
    mocks.getResponses.mockResolvedValue({
      list: [
        { srvyRspnsSn: 9, rspnsNm: '김기타', etcAnsCn: '재택 근무 확대', crtDt: '2026-09-26' },
        { srvyRspnsSn: 10, rspnsNm: '', rspdntAnsCn: '만족합니다.', crtDt: '2026-09-01' },
      ],
      total: 2,
      totalPage: 1,
    });
    renderSubject();

    expect(await screen.findByText('기타: 재택 근무 확대')).toBeInTheDocument();
    expect(screen.getByText('이름 없음(이전 응답)')).toBeInTheDocument();
  });

  it('검색어 없이 비어 있으면 검색 결과 없음이 아니라 등록된 응답이 없다고 말한다', async () => {
    mocks.getResponses.mockResolvedValue({ list: [], total: 0, totalPage: 1 });
    renderSubject();

    expect(await screen.findByText('등록된 응답이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
  });

  it('선택형 표시: 서버가 보강한 선택 내용과 삭제된 항목 안내를 표시하고 자유답·기타 우선순위를 보존한다', async () => {
    const base = {
      srvySn: 201, srvyTmpltSn: 11, srvyQstnSn: 301, srvyArtclSn: 401,
      rspdntAnsCn: '', etcAnsCn: '', frstRgtrId: 'test-user', crtDt: '2026-09-27',
    };
    mocks.getResponses.mockResolvedValue({
      list: [
        { ...base, srvyRspnsSn: 21, rspnsNm: '선택 응답', rspdntAnsCn: '교육' },
        { ...base, srvyRspnsSn: 22, srvyArtclSn: 402, rspnsNm: '선택 응답', rspdntAnsCn: '복지' },
        { ...base, srvyRspnsSn: 23, srvyArtclSn: 499, rspnsNm: '항목 조회 불가 응답' },
        { ...base, srvyRspnsSn: 24, rspnsNm: '직접 작성 응답', rspdntAnsCn: '작성한 답변', etcAnsCn: '보조 입력' },
        { ...base, srvyRspnsSn: 25, rspnsNm: '기타 선택 응답', rspdntAnsCn: ' ', etcAnsCn: '재택 근무 확대' },
      ],
      total: 5,
      totalPage: 1,
    });
    renderSubject();

    expect(await screen.findByText('교육')).toBeVisible();
    expect(screen.getByText('복지')).toBeVisible();
    expect(screen.getAllByText('선택 응답')).toHaveLength(2);
    const unavailableRow = screen.getByText('항목 조회 불가 응답').closest('tr')!;
    expect(within(unavailableRow).getByText('선택 항목을 확인할 수 없습니다.')).toBeVisible();
    expect(screen.getByText('작성한 답변')).toBeVisible();
    expect(screen.queryByText(/보조 입력/)).toBeNull();
    expect(screen.getByText('기타: 재택 근무 확대')).toBeVisible();
    expect(mocks.getResponses).toHaveBeenCalledTimes(1);
    expect(mocks.deleteResponse).not.toHaveBeenCalled();
  });

  // 한 문항에 '기타' 항목이 여럿이면 글만으로는 어느 항목의 답인지 모른다. 서버가 확인한 항목 내용을 앞에 붙인다.
  it("기타 답 앞에 고른 '기타' 항목의 이름을 붙여 같은 문항의 기타 답을 구별한다", async () => {
    const base = {
      srvySn: 201, srvyTmpltSn: 11, srvyQstnSn: 301, rspdntAnsCn: '', frstRgtrId: 'test-user', crtDt: '2026-12-17',
    };
    mocks.getResponses.mockResolvedValue({
      list: [
        { ...base, srvyRspnsSn: 31, srvyArtclSn: 411, rspnsNm: '응답자', artclCn: '기타 비용', etcAnsCn: '가격이 비쌉니다' },
        { ...base, srvyRspnsSn: 32, srvyArtclSn: 412, rspnsNm: '응답자', artclCn: '기타 일정', etcAnsCn: '주말이 좋습니다' },
      ],
      total: 2,
      totalPage: 1,
    });
    renderSubject();

    expect(await screen.findByText('기타 비용: 가격이 비쌉니다')).toBeVisible();
    expect(screen.getByText('기타 일정: 주말이 좋습니다')).toBeVisible();
  });
});
