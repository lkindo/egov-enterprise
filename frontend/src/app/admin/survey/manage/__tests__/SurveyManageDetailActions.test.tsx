/**
 * 여론조사 상세 — 폐기·삭제 액션 계약.
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 두 경로 모두 **위아래로 다 열려 있는데 화면만 없었다.**
 *
 *   - 삭제: `DELETE /api/v1/polls/{pollSn}` → `OnlinePollService.deletePoll` →
 *     `pollUserService.deletePoll` 까지 있는데 UI 소비자가 0건이었다. 잘못 만든 설문을
 *     지울 방법이 제품에 없었다.
 *   - 폐기: `pollDsuseYn` 이 폼 state 에만 있고 입력 컨트롤이 없어 **항상 'N'(사용)으로
 *     굳어 있었다.** 서버는 이 값을 실제로 집행한다 — `OnlinePollService.vote` 가 'Y' 면
 *     '종료되었거나 폐기된 설문입니다.' 로 투표를 거부한다. 즉 진행 중인 설문을 멈출
 *     방법이 없었다.
 *
 * 두 액션은 **되돌릴 수 있는지가 다르다.** 삭제는 FK(NO ACTION) 때문에 서비스가
 * `tb_onln_poll_rslt` 를 먼저 지우므로 이미 모인 투표 결과가 함께 사라진다. 폐기는 결과를
 * 보존하고 되돌릴 수 있다. 확인 문구가 그 차이를 말하지 않으면 사용자는 더 센 쪽을 고른다.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SurveyManageDetailClient from '../[id]/SurveyManageDetailClient';

const mocks = vi.hoisted(() => ({
  getPollDetail: vi.fn(),
  updatePoll: vi.fn(),
  deletePoll: vi.fn(),
  confirm: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '7' }),
  useRouter: () => ({ push: mocks.push, back: mocks.back }),
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
// 수정·삭제 버튼은 그 동작의 기능 권한으로 보인다 — 기본은 두 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
vi.mock('@/services/business/user/poll/PollUserService', () => ({
  createPoll: vi.fn(),
  pollUserService: {
    getPollDetail: mocks.getPollDetail,
    updatePoll: mocks.updatePoll,
    deletePoll: mocks.deletePoll,
  },
}));

const POLL = {
  pollSn: 7,
  pollNm: '사내 식당 만족도',
  pollBgngYmd: '20260801',
  pollEndYmd: '20260831',
  pollKndCd: '001',
  pollDsuseYn: 'N',
  version: 3,
  pollArticles: [
    { pollSn: 7, pollArtclSn: 71, pollArtclNm: '매우 만족', pollIemCo: 3 },
    { pollSn: 7, pollArtclSn: 72, pollArtclNm: '불만족', pollIemCo: 1 },
  ],
};

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={client}>
      <SurveyManageDetailClient />
    </QueryClientProvider>,
  );
  return { ...view, client, invalidate };
}

describe('여론조사 상세 — 폐기와 삭제', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'POLL_UPDATE', 'POLL_DELETE'];
    mocks.getPollDetail.mockResolvedValue(POLL);
    mocks.updatePoll.mockResolvedValue(undefined);
    mocks.deletePoll.mockResolvedValue(undefined);
    mocks.confirm.mockResolvedValue(true);
  });

  it.each([
    ['아직 시작하지 않은 설문', { pollBgngYmd: '20261208', pollEndYmd: '20261231', pollDsuseYn: 'N' }, '예정'],
    ['기간이 지난 설문', { pollBgngYmd: '20261101', pollEndYmd: '20261206', pollDsuseYn: 'N' }, '종료'],
    ['기간 안의 설문', { pollBgngYmd: '20261201', pollEndYmd: '20261231', pollDsuseYn: 'N' }, '진행중'],
    ['폐기한 설문', { pollBgngYmd: '20261201', pollEndYmd: '20261231', pollDsuseYn: 'Y' }, '폐기(투표 중지)'],
  ])('진행 상태는 목록과 같은 기간 판정을 따른다 — %s', async (_name, period, label) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T03:00:00Z')); // 한국 시간 2026-12-07 12:00
    try {
      mocks.getPollDetail.mockResolvedValue({ ...POLL, ...period });
      renderClient();

      const term = await screen.findByText('진행 상태', { selector: 'dt' });
      expect(term.nextElementSibling).toHaveTextContent(label);
    } finally {
      vi.useRealTimers();
    }
  });

  it('응답 선택지와 득표수를 보여 준다 — 종전에는 화면이 존재를 몰랐다', async () => {
    renderClient();

    expect(await screen.findByText('매우 만족')).toBeInTheDocument();
    expect(screen.getByText('3표')).toBeInTheDocument();
    expect(screen.getByText('응답이 있거나 집계를 확인할 수 없으면 선택지가 잠깁니다', { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('poll-edit-button'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByLabelText('선택지 1')).toBeNull();
    expect(screen.queryByRole('button', { name: '선택지 추가' })).toBeNull();
  });

  /*
    [2026-09-12 §A3-1] 입력 컨트롤이 수정 모달로 올라갔다. 그래서 이 계약은 "컨트롤이 화면에
    있다" 가 아니라 **"수정 어포던스를 눌러 그 컨트롤에 도달한다"** 를 본다 — 버튼이 죽어도
    컨트롤 존재 단언은 통과하기 때문이다(이번 주 회귀 4건이 정확히 그 형태였다).
  */
  it('수정을 누르면 진행 상태 컨트롤에 도달한다 — 진행 중 투표를 멈추는 유일한 되돌릴 수 있는 경로다', async () => {
    renderClient();

    fireEvent.click(await screen.findByTestId('poll-edit-button'));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    // 서버가 실제로 집행하는 값이라(vote 가 'Y' 면 거부) 컨트롤이 없으면 멈출 방법이 없다.
    expect(screen.getByLabelText('진행 상태')).toBeInTheDocument();
    expect(screen.getByText('폐기하면 새 투표를 받지 않습니다.', { exact: false })).toBeInTheDocument();
  });

  /*
    수정 모달은 **열릴 때만 마운트한다**. 상시 마운트해 두고 isOpen 만 토글하면 모달의
    useState-from-props 초기값이 갱신되지 않아 먼저 연 대상의 값이 남는다.
  */
  it('수정 모달은 열기 전에는 DOM 에 없다', async () => {
    renderClient();

    await screen.findByTestId('poll-edit-button');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  /*
    저장 뒤 목록과 상세를 **둘 다** 비우지 않으면, 전역 staleTime(60초) 때문에 방금 고친 값
    대신 예전 값이 최대 1분간 그대로 보인다. 오류가 아니므로 화면은 아무 신호도 주지 않는다.
  */
  it('충돌로 상세를 다시 읽어도 열린 수정창은 원래 버전을 쓰고 다시 열면 새 값을 쓴다', async () => {
    mocks.getPollDetail.mockResolvedValueOnce({ ...POLL, version: 4 }).mockResolvedValue({ ...POLL, version: 5, pollNm: '새 제목' });
    mocks.updatePoll.mockRejectedValue({ response: { status: 409 } });
    renderClient();
    fireEvent.click(await screen.findByTestId('poll-edit-button'));
    fireEvent.change(await screen.findByTestId('poll-name-input'), { target: { value: '입력 중' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));
    expect(await screen.findByText('새 제목')).toBeInTheDocument();
    expect(screen.getByTestId('poll-name-input')).toHaveValue('입력 중');
    fireEvent.click(screen.getByTestId('poll-submit-button'));
    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(2));
    expect(mocks.updatePoll).toHaveBeenLastCalledWith(expect.objectContaining({ version: 4 }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByTestId('poll-edit-button'));
    expect(await screen.findByTestId('poll-name-input')).toHaveValue('새 제목');
  });

  it('수정 저장 뒤 목록과 이 상세를 함께 다시 읽는다', async () => {
    const { invalidate } = renderClient();

    fireEvent.click(await screen.findByTestId('poll-edit-button'));
    fireEvent.click(await screen.findByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const keys = invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
      expect(keys).toContain(JSON.stringify(['admin-polls']));
      expect(keys).toContain(JSON.stringify(['admin-survey-stats']));
      expect(keys).toContain(JSON.stringify(['polls', 'participate']));
      expect(keys).toContain(JSON.stringify(['poll-detail', 7]));
    });
  });

  /*
    대조군 — 서버는 득표를 숨길 때 null 을 보낸다(maskVoteCounts). 종전 화면은 `?? 0` 으로
    "0표" 라고 적었는데 그것은 "아무도 고르지 않았다" 는 **사실 주장**이다. 숨김을 0 으로
    뭉개면 화면이 거짓말을 한다. 기존 픽스처(pollIemCo: 3)로는 이 결함을 영영 못 잡는다.
  */
  it('득표가 숨겨진 항목을 0표라고 말하지 않는다', async () => {
    mocks.getPollDetail.mockResolvedValue({
      ...POLL,
      pollArticles: [
        { pollSn: 7, pollArtclSn: 71, pollArtclNm: '매우 만족', pollIemCo: null },
      ],
    });
    renderClient();

    expect(await screen.findByText('매우 만족')).toBeInTheDocument();
    expect(screen.getByText('집계 비공개')).toBeInTheDocument();
    expect(screen.queryByText('0표')).toBeNull();
  });

  it('삭제 확인은 결과가 함께 사라진다는 것과 폐기라는 대안을 말한다', async () => {
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '설문 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    const message = String(mocks.confirm.mock.calls[0]![0].message);
    expect(message).toContain('사내 식당 만족도');
    expect(message).toContain('투표 결과도 함께 삭제');
    expect(message).toContain('폐기');
  });

  it('확인을 취소하면 삭제하지 않는다', async () => {
    mocks.confirm.mockResolvedValue(false);
    renderClient();

    fireEvent.click(await screen.findByRole('button', { name: '설문 삭제' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.deletePoll).not.toHaveBeenCalled();
  });

  /**
   * 삭제 액션의 네 성질을 **한 테스트에서** 함께 증명한다.
   * 나눠 놓으면 각각은 통과하는데 조합이 깨질 수 있다 — 예를 들어 진행 중 재클릭이 두 번째
   * 삭제를 보내면서도 실패 안내는 정상으로 보이는 상태가 가능하다.
   */
  it('삭제 중에는 한 번만 보내고 상태를 드러내며, 실패 사유를 그대로 보여 준다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocks.deletePoll.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));

    renderClient();
    const trigger = await screen.findByRole('button', { name: '설문 삭제' });
    fireEvent.click(trigger);

    const pending = await screen.findByRole('button', { name: '삭제 중…' });
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-busy', 'true');

    fireEvent.click(pending);
    expect(mocks.deletePoll).toHaveBeenCalledTimes(1);

    rejectDelete(new Error('삭제 권한이 없습니다.'));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('삭제 권한이 없습니다.'));
    // 토스트는 사라진다 — 파괴적 액션의 실패 사유는 화면에도 남아야 한다.
    expect(await screen.findByText('삭제 권한이 없습니다.')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('삭제 권한이 없습니다.');
    // 실패했으므로 다시 시도할 수 있어야 한다.
    await waitFor(() => expect(screen.getByRole('button', { name: '설문 삭제' })).toBeEnabled());
  });

  it('읽은 뒤 다른 사람이 고쳐 삭제가 거절되면(409) 최신 내용을 다시 읽고 화면에 머문다', async () => {
    mocks.deletePoll.mockRejectedValueOnce({ response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '설문 삭제' }));

    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.'));
    await waitFor(() => expect(mocks.getPollDetail).toHaveBeenCalledTimes(2));
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('삭제에 성공하면 목록으로 돌아간다 — 사라진 설문의 상세에 머무르지 않는다', async () => {
    const { client } = renderClient();
    const keys = [['admin-polls', 2], ['admin-survey-stats', 1], ['polls', 'participate', 'list']];
    for (const key of keys) client.setQueryData(key, {});

    fireEvent.click(await screen.findByRole('button', { name: '설문 삭제' }));

    await waitFor(() => expect(mocks.deletePoll).toHaveBeenCalledWith(7, 3));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/admin/survey/hub?tab=manage'));
    for (const key of [...keys, ['poll-detail', 7]]) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(mocks.getPollDetail).toHaveBeenCalledTimes(1);
  });

  /*
   * [2026-10-01] 수정·삭제 버튼은 그 동작의 기능 권한으로 보인다.
   * 이 상세는 설문 조회 권한만으로 들어올 수 있어, 종전에는 두 버튼이 모두 보였고 누른 뒤에야 403 을 만났다.
   */
  it('수정·삭제 권한이 없으면 두 버튼을 보이지 않는다 — 득표는 그대로 읽힌다', async () => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL'];
    renderClient();

    expect(await screen.findByText('3표')).toBeInTheDocument();
    expect(screen.queryByTestId('poll-edit-button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '설문 삭제' })).not.toBeInTheDocument();
  });

  it.each(['POLL_READ', 'POLL_READ_ALL'])('%s가 빠지면 수정·삭제를 열지 않는다', async (missing) => {
    auth.permissions = auth.permissions.filter(code => code !== missing);
    renderClient();
    expect(await screen.findByText('3표')).toBeInTheDocument();
    expect(screen.queryByTestId('poll-edit-button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '설문 삭제' })).not.toBeInTheDocument();
  });

  it('권한은 동작마다 따로 본다 — 수정 권한만 있으면 삭제 버튼은 없다', async () => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'POLL_UPDATE'];
    renderClient();

    expect(await screen.findByTestId('poll-edit-button')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '설문 삭제' })).not.toBeInTheDocument();
  });
});
