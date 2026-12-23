/**
 * 설문 수정 모달 — **전체 치환 왕복** 계약(§A3-1 이행 후속).
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * `PUT /api/v1/polls/{pollSn}` 은 부분 수정이 아니라 **전체 치환**이다
 * (`OnlinePollManage#update` 가 여섯 필드를 조건 없이 대입한다). 그래서 화면이 묻지 않은
 * 필드를 함께 실어 보내지 않으면 **저장하는 순간 조용히 지워지거나 뒤집힌다.**
 *
 * 가장 위험한 것이 `pollDsuseYn` 이다 — 진행 중인 투표를 멈추는 유일한 되돌릴 수 있는
 * 수단이고(서버 `OnlinePollService#vote` 가 'Y' 면 거부한다), 이 값을 왕복시키지 않으면
 * **폐기해 둔 설문이 제목 오타 하나 고치는 김에 다시 열린다.** 오류가 아니므로 아무 신호도 없다.
 *
 * 같은 함정을 이 저장소는 이미 네 번 만났다(외부인사 · 설문 · 내 프로필 ·
 * 메모보고). 그때마다 "바꾸지 않은 필드가 기존 값 그대로 실려 가는가" 를 계약으로 고정해
 * 왔고, 이 파일이 여론조사 축의 그 계약이다.
 *
 * ⚠ 존재 단언으로는 못 잡는다 — 컨트롤이 화면에 있어도 값이 payload 에 안 실리면 결과는 같다.
 *   그래서 전부 **전송된 payload** 를 본다.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SurveyFormDialog, type SurveyFormInitialValues } from '../SurveyFormDialog';

const mocks = vi.hoisted(() => ({
  createPoll: vi.fn(),
  updatePoll: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock('@/services/business/user/poll/PollUserService', () => ({
  createPoll: mocks.createPoll,
  pollUserService: { updatePoll: mocks.updatePoll },
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
// 저장 버튼은 모드의 기능 권한으로 보인다 — 기본은 등록·수정 권한을 가진 관리자이고, 표시 판정 테스트만 권한을 줄인다.
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { permissions: auth.permissions, authorizationVersion: 'v1' } }) }));
/* Radix Select 는 jsdom 에서 포인터 이벤트를 요구한다 — 렌더 형태만 남기고 상호작용은 보지 않는다. */
vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectTrigger: ({ children, ...props }: React.ComponentProps<'button'>) => (
    <button type="button" {...props}>{children}</button>
  ),
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

/** 폐기(Y)돼 있고 기간·유형이 모두 채워진 설문 — 왕복이 깨지면 전부 사라지거나 뒤집힌다. */
const RETIRED: SurveyFormInitialValues = {
  pollNm: '사내 식당 만족도',
  pollKndCd: '002',
  pollDsuseYn: 'Y',
  beginDate: new Date(2026, 7, 1),
  endDate: new Date(2026, 7, 31),
  version: 3,
};

function renderEdit(initialValues: SurveyFormInitialValues = RETIRED, onClose: () => void = () => {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SurveyFormDialog
        isOpen
        mode="edit"
        pollSn={7}
        initialValues={initialValues}
        onClose={onClose}
        onSaved={() => {}}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'POLL_CREATE', 'POLL_UPDATE'];
  mocks.updatePoll.mockResolvedValue(undefined);
  mocks.createPoll.mockResolvedValue(undefined);
  mocks.confirm.mockResolvedValue(true);
});

describe('설문 수정 모달 — 전체 치환 왕복', () => {
  const choices = [
    { pollSn: 7, pollArtclSn: 71, pollArtclNm: '첫째', pollIemCo: 0 },
    { pollSn: 7, pollArtclSn: 72, pollArtclNm: '둘째', pollIemCo: 0 },
  ];

  it('첫 응답 전에는 항목 번호를 보존하고 이름만 보내며 집계는 보내지 않는다', async () => {
    renderEdit({ ...RETIRED, pollArticles: choices });
    fireEvent.change(screen.getByLabelText('선택지 2'), { target: { value: '둘째 수정' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));
    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.updatePoll.mock.calls[0]![0]).toMatchObject({ pollSn: 7, version: 3 });
    expect(mocks.updatePoll.mock.calls[0]![0].pollArticles).toEqual([
      { pollArtclSn: 71, pollArtclNm: '첫째' },
      { pollArtclSn: 72, pollArtclNm: '둘째 수정' },
    ]);
  });

  it.each([1, null, undefined])('득표가 있거나 확인할 수 없으면 선택지를 잠근다 (%s)', async (pollIemCo) => {
    renderEdit({ ...RETIRED, pollArticles: [{ ...choices[0]!, pollIemCo }, choices[1]!] });
    expect(screen.queryByLabelText('선택지 2')).toBeNull();
    fireEvent.click(screen.getByTestId('poll-submit-button'));
    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.updatePoll.mock.calls[0]![0]).not.toHaveProperty('pollArticles');
  });

  it('빈 이름이나 중복 이름은 저장하지 않는다', () => {
    renderEdit({ ...RETIRED, pollArticles: choices });
    for (const value of [' ', ' 첫째 ']) {
      fireEvent.change(screen.getByLabelText('선택지 2'), { target: { value } });
      fireEvent.click(screen.getByTestId('poll-submit-button'));
      expect(mocks.updatePoll).not.toHaveBeenCalled();
    }
    expect(screen.getByRole('alert')).toHaveTextContent('선택지 이름이 중복됩니다.');
  });

  it('선택지 추가 직후에는 즉시 오류 알림을 띄우지 않고 blur 또는 제출 시 표시한다', () => {
    renderEdit({ ...RETIRED, pollArticles: choices });
    fireEvent.click(screen.getByRole('button', { name: '선택지 추가' }));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(screen.getByLabelText('선택지 3'));
    expect(screen.getByRole('alert')).toHaveTextContent('빈 선택지를 채우거나 삭제해 주세요.');
  });

  it('설문명만 고쳐도 폐기 상태가 그대로 실려 간다 — 조용히 다시 열리면 안 된다', async () => {
    renderEdit();

    fireEvent.change(screen.getByTestId('poll-name-input'), { target: { value: '사내 식당 만족도(2차)' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    const payload = mocks.updatePoll.mock.calls[0]![0];
    expect(payload.pollNm).toBe('사내 식당 만족도(2차)');
    // 이 한 줄이 이 파일의 존재 이유다.
    expect(payload.pollDsuseYn).toBe('Y');
  });

  it('묻지 않은 나머지 필드도 기존 값 그대로 실려 간다', async () => {
    renderEdit();

    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    const payload = mocks.updatePoll.mock.calls[0]![0];
    expect(payload).toMatchObject({
      pollSn: 7,
      pollNm: '사내 식당 만족도',
      pollKndCd: '002',
      pollDsuseYn: 'Y',
      // 저장 포맷은 'yyyyMMdd' 8자다 — varchar(8)/@Size(max = 8) 이라 10자는 400 이다.
      pollBgngYmd: '20260801',
      pollEndYmd: '20260831',
      version: 3,
    });
  });

  it('설문 유형을 payload 에 싣는다 — 종전 등록 화면의 컨트롤이 이행에서 빠져 001 로 굳었었다', async () => {
    renderEdit({ ...RETIRED, pollKndCd: '002' });

    expect(screen.getByLabelText('설문 유형')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.updatePoll.mock.calls[0]![0].pollKndCd).toBe('002');
  });

  it('등록 모드에는 진행 상태를 묻지 않는다 — 새 설문을 폐기로 만드는 것은 의미가 없다', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SurveyFormDialog isOpen mode="create" onClose={() => {}} onSaved={() => {}} />
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText('설문 유형')).toBeInTheDocument();
    expect(screen.queryByLabelText('진행 상태')).toBeNull();
  });

  it('받은 기간이 날짜 칸에 뜨고, 고친 날짜는 yyyyMMdd 로 실려 간다', async () => {
    renderEdit();

    const start = screen.getByLabelText(/^시작일/);
    const end = screen.getByLabelText(/^종료일/);
    expect(start).toHaveAttribute('type', 'date');
    expect(start).toHaveValue('2026-08-01');
    expect(end).toHaveValue('2026-08-31');

    fireEvent.change(start, { target: { value: '2026-09-01' } });
    fireEvent.change(end, { target: { value: '2026-09-30' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    await waitFor(() => expect(mocks.updatePoll).toHaveBeenCalledTimes(1));
    expect(mocks.updatePoll.mock.calls[0]![0]).toMatchObject({ pollBgngYmd: '20260901', pollEndYmd: '20260930' });
  });

  it('날짜를 비우면 보내지 않고 그 칸으로 초점을 옮긴다', async () => {
    renderEdit();

    const start = screen.getByLabelText(/^시작일/);
    fireEvent.change(start, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('poll-submit-button'));

    expect(await screen.findByText('날짜를 선택해 주세요.')).toBeInTheDocument();
    expect(mocks.updatePoll).not.toHaveBeenCalled();
    expect(start).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(start).toHaveFocus());
  });

  it('열자마자 취소하면 묻지 않고 닫는다 — 받은 기간을 미저장 입력으로 잡지 않는다', () => {
    const onClose = vi.fn();
    renderEdit(RETIRED, onClose);

    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('날짜만 바꿔도 닫기 전에 묻는다', async () => {
    renderEdit(RETIRED, vi.fn());

    fireEvent.change(screen.getByLabelText(/^시작일/), { target: { value: '2026-08-02' } });
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
  });

  // 네이티브 날짜 칸은 일부 구간만 채우면 value 가 '' 이고 validity.badInput 만 참이다 — 값 비교로는 손대지 않은 칸과 같다.
  it('빈 날짜 칸에 일부 구간만 입력한 채 닫으면 묻고, 구간을 다 지우면 묻지 않고 닫는다', async () => {
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SurveyFormDialog isOpen mode="create" onClose={onClose} onSaved={() => {}} />
      </QueryClientProvider>,
    );
    const start = screen.getByLabelText(/^시작일/);
    expect(start).toHaveValue('');

    Object.defineProperty(start, 'validity', { configurable: true, value: { badInput: true } });
    fireEvent.keyUp(start);
    mocks.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();

    Object.defineProperty(start, 'validity', { configurable: true, value: { badInput: false } });
    fireEvent.keyUp(start);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
  });
});

/*
 * [2026-10-01] 이 모달은 두 화면이 서로 다른 모드로 연다(목록은 등록, 상세는 수정). 여는 버튼은 각 화면이 가리고,
 * 저장 버튼은 모달이 모드의 권한으로 보인다 — 등록 권한이 수정 저장을, 수정 권한이 등록 저장을 열지 않는다.
 */
describe('설문 모달 — 저장 버튼은 모드의 권한으로 보인다', () => {
  it.each(['POLL_READ', 'POLL_READ_ALL'])('%s가 없으면 수정 모달에서 Enter로 저장할 수 없다', (missing) => {
    auth.permissions = auth.permissions.filter(code => code !== missing);
    renderEdit();
    fireEvent.submit(screen.getByTestId('poll-name-input').closest('form')!);
    expect(mocks.updatePoll).not.toHaveBeenCalled();
    expect(screen.queryByTestId('poll-submit-button')).not.toBeInTheDocument();
  });

  it('수정 권한이 없으면 수정 모드에 저장 버튼 대신 사유를 보이고, Enter 제출도 보내지 않는다', async () => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'POLL_CREATE'];
    renderEdit();

    expect(screen.queryByTestId('poll-submit-button')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('설문을 수정할 권한이 없습니다.');

    fireEvent.submit(screen.getByTestId('poll-name-input').closest('form')!);
    await Promise.resolve();
    expect(mocks.updatePoll).not.toHaveBeenCalled();
  });

  it('등록 권한이 없으면 등록 모드에 저장 버튼 대신 사유를 보인다', () => {
    auth.permissions = ['POLL_READ', 'POLL_READ_ALL', 'POLL_UPDATE'];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SurveyFormDialog isOpen mode="create" onClose={() => {}} onSaved={() => {}} />
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId('poll-submit-button')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('설문을 등록할 권한이 없습니다.');
  });
});
