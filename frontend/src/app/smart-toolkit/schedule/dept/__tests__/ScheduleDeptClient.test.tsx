import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SCHEDULE_LIST_ROOT, SCHEDULE_HOME_ROOT } from '../../schedule-query-keys';
import { act, fireEvent, render as renderView, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = renderView(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return {
    ...result,
    client,
    rerender: (nextUi: React.ReactElement) => result.rerender(<QueryClientProvider client={client}>{nextUi}</QueryClientProvider>),
  };
}

const harness = vi.hoisted(() => ({
  getDeptScheduleList: vi.fn(),
  getDeptSchedule: vi.fn(),
  createDeptSchedule: vi.fn(),
  updateDeptSchedule: vi.fn(),
  deleteDeptSchedule: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
  permissions: [] as string[],
  version: 'v1',
}));

// [2026-11-24] 일정 등록 단추는 등록 기능 권한이 있어야 보인다 — 기본은 권한을 쥔 주체다.
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'user-1', role: 'ROLE_USER', permissions: harness.permissions, authorizationVersion: harness.version } });
  return { useAuth: auth, useOptionalAuth: auth };
});

vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  getDeptScheduleList: harness.getDeptScheduleList,
  getDeptSchedule: harness.getDeptSchedule,
  createDeptSchedule: harness.createDeptSchedule,
  updateDeptSchedule: harness.updateDeptSchedule,
  deleteDeptSchedule: harness.deleteDeptSchedule,
}));

// 네이티브 confirm → useConfirm 모달(모듈 mock).
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => harness.confirm }));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}));

import { parseGeneratedOperationRequest } from '@/lib/api/generated-operation';
import { updateScheduleOperation } from '@/types/generated-operations';

import ScheduleDeptClient from '../ScheduleDeptClient';

/** 수정 창은 상세를 다시 읽어 연다. 기본은 목록에 있는 그 행이 그대로 온다. */
const detailFromList = async (schdlSn: number) => {
  const { list } = await harness.getDeptScheduleList.mock.results.at(-1)!.value as { list: { schdlSn: number }[] };
  return list.find((row) => row.schdlSn === schdlSn);
};

describe('ScheduleDeptClient 조회 실패 정직성', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    harness.getDeptScheduleList.mockResolvedValue({ list: [] });
    harness.getDeptSchedule.mockImplementation(detailFromList);
    harness.createDeptSchedule.mockResolvedValue(undefined);
    harness.confirm.mockResolvedValue(true);
    harness.deleteDeptSchedule.mockResolvedValue(undefined);
    harness.updateDeptSchedule.mockResolvedValue(undefined);
    harness.permissions = ['SCHEDULE_READ', 'SCHEDULE_CREATE', 'SCHEDULE_UPDATE', 'SCHEDULE_DELETE'];
    harness.version = 'v1';
  });

  it('SCHEDULE_READ 가 없으면 목록 API 를 호출하지 않고 권한 안내를 보인다', async () => {
    harness.permissions = [];
    render(<ScheduleDeptClient />);
    expect(await screen.findByText('부서 일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(harness.getDeptScheduleList).not.toHaveBeenCalled();
  });

  it('[2026-11-24] 등록 기능 권한이 없으면 일정 등록 단추가 없다', async () => {
    harness.permissions = ['SCHEDULE_READ'];
    render(<ScheduleDeptClient />);
    expect(await screen.findByText('등록된 부서 일정이 존재하지 않습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /일정 등록/ })).not.toBeInTheDocument();
  });

  it.each([10, 4])('페이지 탐색: 서버 페이지 크기 %s에 따라 11번째 일정에 도달하고 검색은 첫 페이지로 돌아간다', async (pageSize) => {
    const allSchedules = Array.from({ length: 11 }, (_, index) => ({
      schdlSn: index + 1, schdlNm: `부서 일정 ${index + 1}`, schdlBgngYmd: '20260927', schdlEndYmd: '20260927',
    }));
    harness.getDeptScheduleList.mockImplementation(async (params) => {
      const filtered = allSchedules.filter((schedule) => schedule.schdlNm.includes(params.schdlNm));
      return {
        list: filtered.slice((params.page - 1) * pageSize, params.page * pageSize),
        total: filtered.length, page: params.page, size: pageSize, totalPage: Math.ceil(filtered.length / pageSize),
      };
    });
    const user = userEvent.setup();
    render(<ScheduleDeptClient />);
    await screen.findByText('부서 일정 1');
    expect(screen.queryByText('부서 일정 11')).toBeNull();
    for (let page = 2; page <= Math.ceil(11 / pageSize); page++) {
      await user.click(screen.getByRole('button', { name: '다음 페이지' }));
      await screen.findByText(`부서 일정 ${(page - 1) * pageSize + 1}`);
      expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(expect.objectContaining({ page }));
    }
    expect(screen.queryByRole('columnheader', { name: '번호' })).toBeNull();
    const lastRow = screen.getByText('부서 일정 11').closest('tr')!;
    expect(within(lastRow).getByRole('link', { name: '부서 일정 11' })).toHaveAttribute('href', '/smart-toolkit/schedule/11');
    expect(screen.getByRole('button', { name: '다음 페이지' })).toHaveAttribute('aria-disabled', 'true');

    fireEvent.change(screen.getByPlaceholderText('일정명으로 검색하세요'), { target: { value: '일정 11' } });
    await user.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, schdlNm: '일정 11' })));
    expect(await screen.findByText('부서 일정 11')).toBeVisible();
    expect(screen.queryByRole('button', { name: '다음 페이지' })).toBeNull();
  });

  it('페이지 탐색: 이전 페이지의 늦은 응답이 새 검색 결과를 덮어쓰지 않는다', async () => {
    let resolveOld: (value: unknown) => void = () => undefined;
    harness.getDeptScheduleList.mockImplementation(async (params) => {
      if (params.schdlNm) return { list: [{ schdlSn: 50, schdlNm: '새 검색 결과' }], total: 1, size: 10 };
      if (params.page === 2) return new Promise((resolve) => { resolveOld = resolve; });
      return { list: [{ schdlSn: 1, schdlNm: '첫 페이지' }], total: 11, size: 10 };
    });
    const user = userEvent.setup();
    render(<ScheduleDeptClient />);
    await screen.findByText('첫 페이지');
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    fireEvent.change(screen.getByPlaceholderText('일정명으로 검색하세요'), { target: { value: '새 검색' } });
    await user.click(screen.getByRole('button', { name: '조회' }));
    await screen.findByText('새 검색 결과');
    await act(async () => resolveOld({ list: [{ schdlSn: 11, schdlNm: '늦게 온 이전 결과' }], total: 11, size: 10 }));
    expect(screen.getByText('새 검색 결과')).toBeVisible();
    expect(screen.queryByText('늦게 온 이전 결과')).toBeNull();
  });

  it('페이지 탐색: 다음 페이지 실패를 알리고 같은 페이지를 다시 조회한다', async () => {
    harness.getDeptScheduleList.mockResolvedValueOnce({ list: [{ schdlSn: 1, schdlNm: '첫 페이지' }], total: 11, size: 10 })
      .mockRejectedValueOnce(new Error('후속 페이지 장애'))
      .mockResolvedValueOnce({ list: [{ schdlSn: 11, schdlNm: '열한 번째 일정' }], total: 11, size: 10 });
    const user = userEvent.setup();
    render(<ScheduleDeptClient />);
    await screen.findByText('첫 페이지');
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('후속 페이지 장애');
    await user.click(screen.getByRole('button', { name: /다시 시도/ }));
    expect(await screen.findByText('열한 번째 일정')).toBeVisible();
    expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
  });

  it('조회 실패를 "등록된 일정 없음"으로 위장하지 않고 사유와 재시도 수단을 노출한다', async () => {
    harness.getDeptScheduleList.mockRejectedValueOnce(new Error('서버 연결에 실패했습니다.'));

    render(<ScheduleDeptClient />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(alert).toHaveTextContent('서버 연결에 실패했습니다.');
    expect(screen.getByRole('button', { name: /다시 시도/ })).toBeInTheDocument();
    // 실패가 빈 목록 문구로 표시되면 이 계약의 존재 이유가 사라진다.
    expect(screen.queryByText('등록된 부서 일정이 존재하지 않습니다.')).not.toBeInTheDocument();
  });

  // 서버 사유가 없는 전송 실패(연결 끊김·시간 초과·edge 502)에서 axios 원문을 안내처럼 보이지 않는다(server-error mustNotImply).
  it('서버 사유 없는 전송 오류는 원문 대신 다시 시도 안내를 보이고, 서버가 준 사유는 그대로 보인다', async () => {
    harness.getDeptScheduleList.mockRejectedValueOnce(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    const { unmount } = render(<ScheduleDeptClient />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(alert).toHaveTextContent('다시 시도해 주세요.');
    expect(alert).not.toHaveTextContent('Network Error');
    unmount();

    harness.getDeptScheduleList.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 503'), {
      isAxiosError: true,
      response: { status: 503, data: { message: '부서 일정 서비스를 점검하고 있습니다.' } },
    }));
    render(<ScheduleDeptClient />);

    const serverAlert = await screen.findByRole('alert');
    expect(serverAlert).toHaveTextContent('부서 일정 서비스를 점검하고 있습니다.');
    expect(serverAlert).not.toHaveTextContent('Request failed with status code');
  });

  // 403 은 기다리거나 다시 시도해도 풀리지 않는다 — 일시 장애 문구와 재시도 대신 권한 안내를 보인다(서버 사유가 있으면 그 문장).
  it('사유 본문 없는 403 은 권한 안내를 보이고 다시 시도 단추를 두지 않는다', async () => {
    harness.getDeptScheduleList.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true,
      response: { status: 403 },
    }));
    const { unmount } = render(<ScheduleDeptClient />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('조회할 권한이 없습니다.');
    expect(alert).toHaveTextContent('필요하면 시스템 관리자에게 문의해 주세요.');
    expect(alert).not.toHaveTextContent('잠시 뒤 다시 시도해 주세요.');
    expect(screen.queryByRole('button', { name: /다시 시도/ })).not.toBeInTheDocument();
    unmount();

    harness.getDeptScheduleList.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true,
      response: { status: 403, data: { message: '소속 부서의 일정만 볼 수 있습니다.' } },
    }));
    render(<ScheduleDeptClient />);

    const serverAlert = await screen.findByRole('alert');
    expect(serverAlert).toHaveTextContent('소속 부서의 일정만 볼 수 있습니다.');
    expect(screen.queryByRole('button', { name: /다시 시도/ })).not.toBeInTheDocument();
  });

  it('재시도 버튼이 실제로 재조회해 성공 데이터를 렌더한다', async () => {
    harness.getDeptScheduleList
      .mockRejectedValueOnce(new Error('일시 오류'))
      .mockResolvedValueOnce({
        list: [
          {
            schdlSn: 1, editable: true, deletable: true,
            schdlNm: '주간 부서 회의',
            schdlBgngYmd: '20260825',
            schdlEndYmd: '20260825',
            schdlPlcNm: '회의실 A',
          },
        ],
      });

    render(<ScheduleDeptClient />);
    await screen.findByRole('alert');

    await userEvent.click(screen.getByRole('button', { name: /다시 시도/ }));

    expect(await screen.findByText('주간 부서 회의')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(harness.getDeptScheduleList).toHaveBeenCalledTimes(2);
  });

  it('성공했지만 0건이면 기존 빈 목록 문구를 유지한다', async () => {
    harness.getDeptScheduleList.mockResolvedValueOnce({ list: [] });

    render(<ScheduleDeptClient />);

    expect(await screen.findByText('등록된 부서 일정이 존재하지 않습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('조회 중에는 로딩 상태를 알리고 빈 목록 문구를 미리 보이지 않는다', async () => {
    let resolveList: (value: { list: never[] }) => void = () => {};
    harness.getDeptScheduleList.mockImplementationOnce(
      () => new Promise((resolve) => { resolveList = resolve; }),
    );

    render(<ScheduleDeptClient />);

    expect(screen.getByText('부서 일정 목록 불러오는 중…')).toBeInTheDocument();
    expect(screen.queryByText('등록된 부서 일정이 존재하지 않습니다.')).not.toBeInTheDocument();

    resolveList({ list: [] });
    await waitFor(() =>
      expect(screen.queryByText('부서 일정 목록 불러오는 중…')).not.toBeInTheDocument(),
    );
  });

  it('상세 조건 기간 필터·정렬 전환·역전 차단·0건 복구 및 탭 세션 상태 복원이 동작한다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({ list: [], total: 0, size: 10, totalPage: 1 });
    const user = userEvent.setup();
    const { unmount } = render(<ScheduleDeptClient />);
    await screen.findByText('등록된 부서 일정이 존재하지 않습니다.');

    // 정렬 즉시 적용
    expect(screen.getByRole('button', { name: '시작일 빠른 순', pressed: true })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '시작일 최신 순', pressed: false }));
    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: 'schdlBgngYmd', sortDir: 'desc', page: 1 }),
    ));

    // 상세 조건 열기 → 역전 기간 차단
    await user.click(screen.getByRole('button', { name: /상세 조건/ }));
    const startInput = screen.getByLabelText('조회 시작일');
    const endInput = screen.getByLabelText('조회 종료일');
    fireEvent.change(startInput, { target: { value: '2026-09-20' } });
    fireEvent.change(endInput, { target: { value: '2026-09-10' } });
    const callsBefore = harness.getDeptScheduleList.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '조회' }));
    expect(harness.toast).toHaveBeenCalledWith('종료일은 시작일보다 빠를 수 없습니다.', 'error');
    expect(harness.getDeptScheduleList).toHaveBeenCalledTimes(callsBefore);

    // 정상 기간 조회 → 0건 복구 막대 노출
    fireEvent.change(endInput, { target: { value: '2026-09-30' } });
    await user.click(screen.getByRole('button', { name: '조회' }));
    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(
      expect.objectContaining({ startDate: '20260920', endDate: '20260930', page: 1 }),
    ));
    expect(screen.getByText('선택한 기간에 해당하는 결과가 없습니다. 기간을 넓히거나 초기화해 보세요.')).toBeInTheDocument();

    // 재마운트 시 sessionStorage 상태 복원 확인
    unmount();
    render(<ScheduleDeptClient />);
    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(
      expect.objectContaining({ startDate: '20260920', endDate: '20260930', sortBy: 'schdlBgngYmd', sortDir: 'desc' }),
    ));

    // 0건 복구 막대 기간 제한 해제
    await user.click(within(await screen.findByTestId('empty-recovery-bar')).getByRole('button', { name: '기간 제한 해제' }));
    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ startDate: expect.anything(), endDate: expect.anything() }),
    ));
  });

  it('페이지당 항목 수 변경 시 page=1 과 선택한 size 로 재조회한다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({ list: [], total: 25, size: 10, totalPage: 3 });
    const user = userEvent.setup();
    render(<ScheduleDeptClient />);
    await screen.findByText('등록된 부서 일정이 존재하지 않습니다.');

    await user.click(screen.getByRole('combobox', { name: '페이지당 항목 수' }));
    await user.click(await screen.findByRole('option', { name: '20개씩' }));

    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, size: 20 }),
    ));
  });

  // [2026-10-20] schdlImprtCd 는 일정 중요도(COM019)이지 공개 범위가 아니다. 이 화면은 중요도를 묻지 않으므로 새 일정에 값을
  //   지어 싣지 않는다 — 종전에는 늘 'A' 를 실었다. 공개 범위는 schdlSeCd('1' 부서)가 말한다.
  it('새 부서 일정에 묻지 않은 중요도 코드를 지어 싣지 않는다', async () => {
    const { client } = render(<ScheduleDeptClient />);
    const keys = [[...SCHEDULE_LIST_ROOT, 'month'], [...SCHEDULE_HOME_ROOT, 'today']];
    for (const key of keys) client.setQueryData(key, {});
    await screen.findByText('등록된 부서 일정이 존재하지 않습니다.');
    await userEvent.click(screen.getByRole('button', { name: /일정 등록/ }));
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: /일정명/ }), { target: { value: '부서 회의' } });
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '일정 등록' }));

    await waitFor(() => expect(harness.createDeptSchedule).toHaveBeenCalledTimes(1));
    const [body] = harness.createDeptSchedule.mock.calls[0] as [Record<string, unknown>];
    // 새 일정은 종일로 열리고, 종일은 두 시각을 빈 값으로 보낸다.
    expect(body).toMatchObject({ schdlNm: '부서 회의', schdlSeCd: '1', schdlBgngHm: '', schdlEndHm: '', attendeeIds: [] });
    expect(body.schdlImprtCd).toBeUndefined();
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('공유 범위를 부서로 고정하고 고르지 못하게 한다', async () => {
    render(<ScheduleDeptClient />);
    await screen.findByText('등록된 부서 일정이 존재하지 않습니다.');
    await userEvent.click(screen.getByRole('button', { name: /일정 등록/ }));

    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByRole('radio')).not.toBeInTheDocument();
    expect(dialog.getByText('부서 일정으로 저장합니다. 같은 부서원에게도 표시됩니다.')).toBeVisible();
  });

  it('저장 중 연속 클릭을 동기적으로 차단한다', async () => {
    let finishCreate: (() => void) | undefined;
    harness.createDeptSchedule.mockImplementationOnce(
      () => new Promise<void>((resolve) => { finishCreate = resolve; }),
    );
    render(<ScheduleDeptClient />);
    await screen.findByText('등록된 부서 일정이 존재하지 않습니다.');
    await userEvent.click(screen.getByRole('button', { name: /일정 등록/ }));
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: /일정명/ }), {
      target: { value: '정상 일정' },
    });
    const save = within(screen.getByRole('dialog')).getByRole('button', { name: '일정 등록' });

    fireEvent.click(save);
    fireEvent.click(save);

    await waitFor(() => expect(harness.createDeptSchedule).toHaveBeenCalledTimes(1));
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    expect(save).toHaveAccessibleName('저장 중…');
    finishCreate?.();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('삭제 중 같은 tick의 재요청을 막고 실패 후 일정 행을 보존한다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({
      list: [{
        schdlSn: 7, version: 0, editable: true, deletable: true,
        schdlNm: '보존할 일정',
        schdlCn: '본문',
        schdlBgngYmd: '20260826',
        schdlEndYmd: '20260826',
        schdlPlcNm: '회의실',
        schdlDeptId: 'D1',
        schdlSeCd: '1',
      }],
    });
    let rejectDelete!: (reason?: unknown) => void;
    const pendingDelete = new Promise<void>((_, reject) => {
      rejectDelete = reject;
    });
    harness.deleteDeptSchedule.mockReturnValue(pendingDelete);
    render(<ScheduleDeptClient />);
    const remove = await screen.findByRole('button', { name: '보존할 일정 삭제' });

    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });

    // 확인이 비동기(모달)라 sink 호출은 다음 틱이다 — 그래도 두 번째 클릭은 동기 잠금이 막아 confirm 도 sink 도 1회다.
    await waitFor(() => expect(harness.deleteDeptSchedule).toHaveBeenCalledTimes(1));
    expect(harness.deleteDeptSchedule).toHaveBeenCalledWith(7, 0);
    expect(harness.confirm).toHaveBeenCalledTimes(1);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(remove).toHaveAccessibleName('보존할 일정 삭제 중');

    rejectDelete(new Error('삭제 서버 오류'));

    await waitFor(() => expect(harness.toast).toHaveBeenCalledWith('삭제 서버 오류', 'error'));
    expect(screen.getByText('보존할 일정')).toBeInTheDocument();
    expect(remove).not.toBeDisabled();
  });

  it('삭제가 끝나기 전에는 일정 등록·수정으로 같은 레코드 흐름을 바꾸지 않는다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({
      list: [{
        schdlSn: 7, version: 1, editable: true, deletable: true,
        schdlNm: '경합 일정',
        schdlCn: '본문',
        schdlBgngYmd: '20260826',
        schdlEndYmd: '20260826',
        schdlPlcNm: '회의실',
        schdlDeptId: 'D1',
        schdlSeCd: '1',
      }],
    });
    let rejectDelete!: (reason?: unknown) => void;
    harness.deleteDeptSchedule.mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectDelete = reject;
    }));
    render(<ScheduleDeptClient />);
    const remove = await screen.findByRole('button', { name: '경합 일정 삭제' });

    fireEvent.click(remove);
    await waitFor(() => expect(harness.deleteDeptSchedule).toHaveBeenCalledTimes(1));

    const create = screen.getByRole('button', { name: /일정 등록/ });
    const edit = screen.getByRole('button', { name: '경합 일정 수정' });
    expect(create).toBeDisabled();
    expect(edit).toBeDisabled();
    fireEvent.click(create);
    fireEvent.click(edit);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await act(async () => rejectDelete(new Error('삭제 실패')));
    await waitFor(() => expect(create).toBeEnabled());
  });

  it('저장 중 취소·삭제를 막고 structured 필드 오류 뒤에도 dialog·값·summary를 보존한다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({
      list: [{
        schdlSn: 7, editable: true, deletable: true,
        schdlNm: '기존 일정',
        schdlCn: '본문',
        schdlBgngYmd: '20260826',
        schdlEndYmd: '20260826',
        schdlPlcNm: '회의실',
        schdlDeptId: 'D1',
        schdlSeCd: '1',
      }],
    });
    let rejectCreate!: (reason?: unknown) => void;
    harness.createDeptSchedule.mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectCreate = reject;
    }));
    render(<ScheduleDeptClient />);
    await screen.findByText('기존 일정');
    fireEvent.click(screen.getByRole('button', { name: /일정 등록/ }));
    const title = within(screen.getByRole('dialog')).getByRole('textbox', { name: /일정명/ });
    fireEvent.change(title, { target: { value: '보존할 신규 일정' } });
    const save = within(screen.getByRole('dialog')).getByRole('button', { name: '일정 등록' });
    const cancel = screen.getByRole('button', { name: '취소' });
    const remove = screen.getByRole('button', { name: '기존 일정 삭제', hidden: true });

    fireEvent.click(save);
    await waitFor(() => expect(harness.createDeptSchedule).toHaveBeenCalledTimes(1));
    fireEvent.click(cancel);
    fireEvent.click(remove);

    expect(cancel).toBeDisabled();
    expect(remove).toBeDisabled();
    expect(harness.deleteDeptSchedule).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeVisible();

    await act(async () => rejectCreate({
      response: { data: { errors: [{ field: 'schdlNm', message: '이미 사용 중인 일정명입니다.' }] } },
    }));

    expect(await screen.findByText('이미 사용 중인 일정명입니다.')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(title).toHaveValue('보존할 신규 일정');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent('이미 사용 중인 일정명입니다.');
    expect(cancel).toBeEnabled();
  });
});

/*
  수정 저장 본문 계약.

  ⚠ 이 결함이 세 겹(타입·zod·생성 클라이언트)을 통과해 운영에 남은 경로가 정확히 이 파일이었다.
  종전 `handleEdit` 은 목록 행을 통째로 `setFormData(schedule)` 했고, 행에는 서버가 소유하는
  schdlSn·schdlPicId·frstRgtrId·crtDt·lastMdfrId·mdfcnDt·schdlDeptId·schdlIpAddr 가 실려 있다.
  이 8개는 전부 `updateScheduleOperation.requestForbiddenPaths` 인데,
  폼 검증 스키마가 `ScheduleDtoSchema.extend(...)` 라 그 키들이 **선언된 키**여서
  zod 가 걷어내지 않고 그대로 통과시켰고, 결국 생성 API 클라이언트의
  `assertForbiddenPathsAbsent` 가 **HTTP 요청을 보내기 전에** throw 했다.
  즉 부서 일정 수정은 구조적으로 항상 '저장 중 오류가 발생했습니다.' 로 죽어 있었다.

  그런데 기존 단위 테스트는 `updateDeptSchedule` 을 `vi.fn()` 으로 모킹해
  그 마지막 방어선을 **건너뛰었다** — 그래서 화면이 죽은 채로 green 이었다.
  같은 모킹을 유지하되(네트워크를 태울 수는 없다) **전달된 본문의 키를 검사**해 그 사각을 닫는다.
  금지 키는 테스트에 베끼지 않고 생성 계약에서 파생시킨다 — 계약이 바뀌면 이 계약도 따라가야 한다.
*/
/** 서버 `GET /schedules/dept` 가 실제로 내려주는 모양의 행(응답 전용 필드 포함). */
const SERVER_SHAPED_ROW = {
  schdlSn: 42, editable: true, deletable: true,
  schdlSeCd: '1',
  schdlNm: '부서 정기 회의',
  schdlCn: '주간 업무 보고',
  schdlBgngYmd: '20260825',
  schdlEndYmd: '20260826',
  schdlPlcNm: '회의실 A',
  // 폼이 묻지 않지만 서버 Schedule.updateAll 이 10필드를 통째로 덮어쓰므로 왕복이 필요한 코드 3종.
  schdlKndCd: '02',
  schdlImprtCd: 'B',
  reptSeCd: '1',
  // 아래는 updateScheduleOperation.requestForbiddenPaths 를 모두 담는다 — 서버 소유이며 요청에 실리면 안 된다.
  schdlPicId: 'picuser01',
  authorNm: '작성자',
  managerNm: '일정 담당자',
  schdlDeptId: 'DEPT001',
  schdlIpAddr: '10.0.0.7',
  frstRgtrId: 'writer01',
  crtDt: '2026-08-20T09:30:00Z',
  lastMdfrId: 'editor01',
  mdfcnDt: '2026-08-21T10:00:00Z',
  attendees: [{ esntlId: 'USR_A', userNm: '김참석', deptNm: '기획부', atndRspnsCd: 'ACCEPT' }],
  attendeeCount: 1,
  myAtndRspnsCd: 'ACCEPT',
  repeated: true,
  following: [],
  followingInvitations: [],
  version: 5,
};

/** 생성 계약이 선언한 금지 경로의 최상위 키. 하드코딩하면 계약 변경을 놓친다. */
const FORBIDDEN_REQUEST_KEYS = updateScheduleOperation.requestForbiddenPaths.map((path) => path[0]);

describe('ScheduleDeptClient 수정 본문 계약', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    harness.permissions = ['SCHEDULE_READ', 'SCHEDULE_UPDATE'];
    harness.version = 'v1';
    harness.getDeptScheduleList.mockResolvedValue({ list: [SERVER_SHAPED_ROW] });
    harness.getDeptSchedule.mockImplementation(detailFromList);
    harness.createDeptSchedule.mockResolvedValue(undefined);
    harness.updateDeptSchedule.mockResolvedValue(undefined);
    harness.deleteDeptSchedule.mockResolvedValue(undefined);
    harness.confirm.mockResolvedValue(true);
  });

  /** 목록 행의 수정 액션으로 폼을 열고 일정명만 고쳐 저장한 뒤, 전달된 본문을 돌려준다. */
  const editAndSave = async (): Promise<[number, Record<string, unknown>]> => {
    render(<ScheduleDeptClient />);
    await screen.findByText('부서 정기 회의');
    await userEvent.click(screen.getByRole('button', { name: '부서 정기 회의 수정' }));
    fireEvent.change(within(await screen.findByRole('dialog')).getByRole('textbox', { name: /일정명/ }), {
      target: { value: '부서 정기 회의(수정)' },
    });

    await userEvent.click(screen.getByRole('button', { name: '일정 수정' }));

    await waitFor(() => expect(harness.updateDeptSchedule).toHaveBeenCalledTimes(1));
    return harness.updateDeptSchedule.mock.calls[0] as [number, Record<string, unknown>];
  };

  it('목록 행으로 연 수정 폼의 저장 본문에 생성 계약이 금지한 서버 소유 필드가 하나도 없다', async () => {
    const [schdlSn, body] = await editAndSave();

    expect(schdlSn).toBe(42);
    // 파생이 비어 버리면(계약 오독·생성기 변경) 이 테스트가 조용히 무의미해진다.
    expect(FORBIDDEN_REQUEST_KEYS.length).toBeGreaterThan(0);
    // 픽스처가 금지 키를 실제로 품고 있어야 "안 실렸다"가 증거가 된다.
    // 생성 계약에 금지 키가 추가되면 여기가 먼저 red 가 되어 픽스처 갱신을 강제한다.
    for (const key of FORBIDDEN_REQUEST_KEYS) {
      expect(Object.hasOwn(SERVER_SHAPED_ROW, key!)).toBe(true);
    }

    expect(Object.keys(body).filter((key) => FORBIDDEN_REQUEST_KEYS.includes(key))).toEqual([]);
    // 모킹이 건너뛴 진짜 방어선을 직접 태운다 — 실제 클라이언트가 요청 전에 걸던 검사다.
    expect(() => parseGeneratedOperationRequest(updateScheduleOperation, body)).not.toThrow();
  });

  it('상세를 다시 읽어 열고 그 버전과 참석자로 저장한다', async () => {
    harness.getDeptSchedule.mockResolvedValue({
      ...SERVER_SHAPED_ROW, version: 9, schdlBgngHm: '0930', schdlEndHm: '1000', bfhdNotiSeCd: 'MIN10',
      attendees: [...SERVER_SHAPED_ROW.attendees, { esntlId: 'USR_B', userNm: '이참석', atndRspnsCd: 'WAIT' }],
    });

    const [, body] = await editAndSave();

    expect(harness.getDeptSchedule).toHaveBeenCalledWith(42);
    expect(body).toMatchObject({
      version: 9, schdlBgngHm: '0930', schdlEndHm: '1000', bfhdNotiSeCd: 'MIN10', attendeeIds: ['USR_A', 'USR_B'],
    });
  });

  // 다른 탭에서 개인 일정으로 바꾼 것을 부서로 고정된 창에서 저장하면 그 내용이 다시 부서에 공개된다.
  it.each([
    ['부서 공유가 아니게 된', { schdlSeCd: '2' }, '부서 공유가 아닌 일정으로 바뀌어 여기에서 고칠 수 없습니다. 목록을 새로 불러왔습니다.'],
    ['고칠 수 없게 된', { editable: false }, '이 일정을 고칠 권한이 없습니다. 목록을 새로 불러왔습니다.'],
  ])('%s 일정은 수정 창을 열지 않고 목록을 다시 읽는다', async (_label, changed, message) => {
    harness.getDeptSchedule.mockResolvedValue({ ...SERVER_SHAPED_ROW, ...changed });
    render(<ScheduleDeptClient />);
    await screen.findByText('부서 정기 회의');
    await userEvent.click(screen.getByRole('button', { name: '부서 정기 회의 수정' }));

    await waitFor(() => expect(harness.toast).toHaveBeenCalledWith(message, 'error'));
    await waitFor(() => expect(harness.getDeptScheduleList).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('상세를 읽지 못하면 수정 창을 열지 않고 이유를 알린다', async () => {
    harness.getDeptSchedule.mockRejectedValue(Object.assign(new Error('Request failed'), { isAxiosError: true, response: { status: 503 } }));
    render(<ScheduleDeptClient />);
    await screen.findByText('부서 정기 회의');
    await userEvent.click(screen.getByRole('button', { name: '부서 정기 회의 수정' }));

    await waitFor(() => expect(harness.toast).toHaveBeenCalledWith('일정을 불러오지 못해 수정 창을 열지 않았습니다. 잠시 뒤 다시 시도해 주세요.', 'error'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '부서 정기 회의 수정' })).toBeEnabled();
  });

  // 종료일은 서버에서 비어 있을 수 있는데 이 폼에서는 필수다 — 빈 칸으로 열면 이름만 고쳐도 저장이 막힌다.
  it('종료일이 없는 일정은 시작일을 종료일로 채워 열어 그대로 저장할 수 있다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({ list: [{ ...SERVER_SHAPED_ROW, schdlEndYmd: null }] });

    const [, body] = await editAndSave();

    expect(body.schdlEndYmd).toBe('20260825');
  });

  it('폼이 묻지 않는 코드 3종을 기존 값 그대로 왕복시켜 전체 치환에서 지워지지 않게 한다', async () => {
    const [, body] = await editAndSave();

    // 서버 PUT 은 부분 수정이 아니다(Schedule.updateAll 이 10필드를 덮어쓴다).
    // 폼이 묻지 않는 이 3개를 빼고 보내면 null 로 지워진다 — 금지 키 제거를
    // '폼 필드만 남기기'로 구현하면 정확히 그 회귀가 난다.
    expect(body).toMatchObject({
      schdlKndCd: '02',
      schdlImprtCd: 'B',
      reptSeCd: '1',
    });
    // 편집한 값과 기존 값이 함께 실려야 한다(왕복이 편집을 덮어쓰면 안 된다).
    expect(body).toMatchObject({
      schdlNm: '부서 정기 회의(수정)',
      schdlCn: '주간 업무 보고',
      schdlBgngYmd: '20260825',
      schdlEndYmd: '20260826',
      schdlPlcNm: '회의실 A',
      schdlSeCd: '1',
    });
  });

  it('저장된 중요도가 비어 있으면 수정할 때도 비워 둔다 — \'A\' 로 채우지 않는다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({ list: [{ ...SERVER_SHAPED_ROW, schdlImprtCd: null }] });
    const [, body] = await editAndSave();

    expect(body.schdlImprtCd).toBeUndefined();
    expect(body).toMatchObject({ schdlKndCd: '02', reptSeCd: '1' });
  });

  // [2026-11-10] 이 화면의 등록 폼은 종류·반복 코드를 묻지 않아 서버에 null 로 남는다. 종전에는 그 null 을 폼에 그대로 실어
  //   검증이 '입력값이 올바르지 않습니다' 로 막았다 — 이 화면에서 만든 일정을 이 화면에서 고칠 수 없었다(격리 E2E 가 찾았다).
  it('종류·반복 코드가 비어 있는 일정도 수정할 수 있고, 비어 있으면 비워 둔다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({
      list: [{ ...SERVER_SHAPED_ROW, schdlKndCd: null, reptSeCd: null, schdlImprtCd: null }],
    });
    const [schdlSn, body] = await editAndSave();

    expect(schdlSn).toBe(42);
    expect(body.schdlKndCd).toBeUndefined();
    expect(body.reptSeCd).toBeUndefined();
    expect(body.schdlImprtCd).toBeUndefined();
    expect(body).toMatchObject({ schdlNm: '부서 정기 회의(수정)', schdlSeCd: '1' });
    expect(() => parseGeneratedOperationRequest(updateScheduleOperation, body)).not.toThrow();
  });

  it('수정 창이 열린 상태에서 SCHEDULE_READ 가 회수되면 목록과 수정 창을 즉시 닫는다', async () => {
    harness.getDeptScheduleList.mockResolvedValue({ list: [SERVER_SHAPED_ROW] });
    const view = render(<ScheduleDeptClient />);
    await screen.findByText('부서 정기 회의');
    await userEvent.click(screen.getByRole('button', { name: '부서 정기 회의 수정' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: /일정명/ })).toHaveValue('부서 정기 회의');

    harness.permissions = [];
    harness.version = 'v2';
    view.rerender(<ScheduleDeptClient />);

    expect(await screen.findByText('부서 일정 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('부서 정기 회의')).not.toBeInTheDocument();
  });

  it('SCHEDULE_READ 를 유지한 채 권한 버전만 바뀌면 기존 목록을 비우고 다시 조회한다', async () => {
    harness.getDeptScheduleList
      .mockResolvedValueOnce({ list: [SERVER_SHAPED_ROW] })
      .mockResolvedValueOnce({ list: [{ ...SERVER_SHAPED_ROW, schdlSn: 99, schdlNm: '갱신된 부서 일정' }] });
    const view = render(<ScheduleDeptClient />);
    expect(await screen.findByText('부서 정기 회의')).toBeInTheDocument();

    harness.version = 'v2';
    view.rerender(<ScheduleDeptClient />);

    expect(await screen.findByText('갱신된 부서 일정')).toBeInTheDocument();
    expect(screen.queryByText('부서 정기 회의')).not.toBeInTheDocument();
    expect(harness.getDeptScheduleList).toHaveBeenCalledTimes(2);
  });

  it('2페이지가 비어 총 1페이지로 줄면 1페이지로 자동 복귀한다', async () => {
    window.sessionStorage.setItem(
      'egov.list-session.v1:schedule-dept-list',
      JSON.stringify({ schdlNm: '', startDate: '', endDate: '', sortDir: 'asc', page: 2, pageUnit: 10 }),
    );
    harness.getDeptScheduleList.mockImplementation(({ page }: { page: number }) => Promise.resolve(
      page === 2
        ? { list: [], total: 1, size: 10, totalPage: 1 }
        : { list: [SERVER_SHAPED_ROW], total: 1, size: 10, totalPage: 1 },
    ));
    render(<ScheduleDeptClient />);
    expect(await screen.findByText('부서 정기 회의')).toBeInTheDocument();
    expect(harness.getDeptScheduleList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });
});
