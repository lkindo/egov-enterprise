import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { DeptJobSaveRequestRequestSchema } from '@/types/generated-zod';
import { deptJobKeys } from '@/queries/dept-job-keys';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  deleteDeptJob: vi.fn(),
  updateDeptJob: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  invalidateQueries: vi.fn(),
  /** push 가 불린 **그 순간**의 guard 판정을 포착한다 — 버그는 finally 가 상태를 되돌리기
   *  전, 정확히 이 시점에만 관측된다. 나중에 호출하면 activeAction 이 이미 null 이라 공허하다. */
  guardAtPush: null as null | { dirty: boolean; pending?: boolean },
  routerPush: vi.fn(),
  /** 화면이 UnsavedChangesProvider 에 등록한 guard 콜백. 아래 계약이 직접 호출해 판정한다. */
  unsavedGuard: null as null | (() => { dirty: boolean; pending?: boolean }),
  jobResponse: {} as Record<string, unknown>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.routerPush }),
  usePathname: () => '/smart-toolkit/dept-job/1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { permissions: ['DEPT_JOB_UPDATE'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
// 실제 Provider 를 렌더하지 않고 guard 콜백만 가로챈다 — 이 화면이 '지금 이동해도 되는가'로
// 무엇을 보고하는지가 계약의 대상이다.
vi.mock('@/contexts/UnsavedChangesContext', () => ({
  useUnsavedChanges: (guard: () => { dirty: boolean; pending?: boolean }) => { mocks.unsavedGuard = guard; },
}));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), error: mocks.toastError, success: mocks.toastSuccess }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    updateDeptJob: mocks.updateDeptJob,
    deleteDeptJob: mocks.deleteDeptJob,
  },
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    // [DIP B4 P5] 수정·삭제 버튼은 서버 힌트로만 그린다 — 이 계약들은 담당자 시점이다.
    data: queryKey[0] === 'dept-job-boxes'
      ? { list: [{ deptTaskBoxSn: 3, deptTaskBoxNm: '보존할 업무함' }] }
      : queryKey[0] === 'user-search' ? [] : { editable: true, deletable: true, ...mocks.jobResponse },
    isLoading: false,
    isError: false,
  }),
  useMutation: ({ mutationFn, onSuccess, onError }: any) => ({
    isPending: false,
    mutate: vi.fn(),
    mutateAsync: async (values: unknown) => {
      try {
        const result = await mutationFn(values);
        onSuccess?.(result);
        return result;
      } catch (error) {
        onError?.(error);
        throw error;
      }
    },
  }),
}));

import DeptJobDetailClient from './DeptJobDetailClient';

describe('DeptJobDetailClient server validation ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.guardAtPush = null;
    mocks.routerPush.mockImplementation(() => { mocks.guardAtPush = mocks.unsavedGuard?.() ?? null; });
    mocks.jobResponse = { deptTaskSn: 7, deptTaskNm: '기존 업무', deptTaskCn: '작성 중인 내용', version: 5 };
    mocks.confirm.mockResolvedValue(true);
    mocks.deleteDeptJob.mockResolvedValue(undefined);
    mocks.updateDeptJob.mockResolvedValue(undefined);
  });

  it('[DIP B4 P5] 서버 힌트가 닫혀 있으면 수정·삭제 버튼을 그리지 않는다 — 같은 부서 동료는 볼 수만 있다', () => {
    mocks.jobResponse = { deptTaskSn: 7, deptTaskNm: '동료의 업무', editable: false, deletable: false };
    render(<DeptJobDetailClient deptTaskSn={7} />);

    expect(screen.getByText('동료의 업무')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /수정/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /삭제/ })).not.toBeInTheDocument();
  });

  it('DeptJobForm 제출은 부모 수정 sink를 한 번만 호출하고 pending·필드 오류 뒤 편집 값을 보존한다', async () => {
    let rejectUpdate!: (reason?: unknown) => void;
    const serverError = {
      response: { data: { errors: [{ field: 'deptTaskNm', message: '중복된 업무명입니다.' }] } },
    };
    mocks.updateDeptJob.mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectUpdate = reject;
    }));
    render(<DeptJobDetailClient deptTaskSn={7} />);
    fireEvent.click(screen.getByRole('button', { name: /수정/ }));
    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    fireEvent.change(taskName, { target: { value: '보존할 중복 업무' } });
    const submit = screen.getByRole('button', { name: '수정 저장' });

    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(mocks.updateDeptJob).toHaveBeenCalledTimes(1));
    expect(mocks.updateDeptJob).toHaveBeenCalledWith(7, expect.objectContaining({
      deptTaskNm: '보존할 중복 업무',
    }));
    expect(mocks.deleteDeptJob).not.toHaveBeenCalled();
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled();

    await act(async () => rejectUpdate(serverError));

    expect(await screen.findByText('중복된 업무명입니다.')).toBeVisible();
    expect(taskName).toHaveValue('보존할 중복 업무');
    expect(submit).not.toBeDisabled();
    expect(mocks.toastError).not.toHaveBeenCalledWith(expect.any(String));
  });

  it('일반 수정 오류(403/404 업무함 거부 포함)는 서버 사유를 토스트로 안내하고 기본 안내 폴백·편집 값 유지를 보장한다', async () => {
    const boxDeniedError = {
      response: { status: 403, data: { code: 'ACCESS_DENIED', message: '소속 부서의 업무함만 지정할 수 있습니다.' } },
    };
    const transportError = { isAxiosError: true, message: 'Network Error' };
    mocks.updateDeptJob
      .mockRejectedValueOnce(boxDeniedError)
      .mockRejectedValueOnce(transportError);
    render(<DeptJobDetailClient deptTaskSn={7} />);
    fireEvent.click(screen.getByRole('button', { name: /수정/ }));
    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    fireEvent.change(taskName, { target: { value: '일반 오류 보존 업무' } });

    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      '소속 부서의 업무함만 지정할 수 있습니다.',
    ));
    expect(taskName).toHaveValue('일반 오류 보존 업무');
    expect(screen.getByRole('button', { name: '수정 저장' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      '수정에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.',
    ));
    expect(taskName).toHaveValue('일반 오류 보존 업무');
  });

  it('[2026-10-18] 수정은 시작할 때 읽은 버전을 보내고, 409 면 서버 사유를 보이며 입력을 남기고 상세를 다시 읽는다', async () => {
    const conflict = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    mocks.jobResponse = { deptTaskSn: 7, deptTaskNm: '함께 고치는 업무', version: 6 };
    mocks.updateDeptJob.mockRejectedValueOnce({ response: { status: 409, data: { message: conflict } } });
    render(<DeptJobDetailClient deptTaskSn={7} />);
    fireEvent.click(screen.getByRole('button', { name: /수정/ }));
    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    fireEvent.change(taskName, { target: { value: '내가 고친 업무' } });

    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateDeptJob).toHaveBeenCalledWith(7, expect.objectContaining({
      deptTaskNm: '내가 고친 업무',
      version: 6,
    })));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(conflict));
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['dept-job', 7] });
    expect(taskName).toHaveValue('내가 고친 업무');
  });

  it('nullable 응답을 빈 폼 값으로 정규화하고 서버 소유 필드 없이 수정한다', async () => {
    mocks.jobResponse = {
      deptTaskSn: 7,
      deptTaskBoxSn: null,
      deptTaskBoxNm: null,
      deptId: null,
      deptNm: null,
      deptTaskNm: null,
      deptTaskCn: null,
      picId: null,
      picNm: null,
      prrtyRnk: null,
      atchFileSn: null,
      frstRgtrId: null,
      crtDt: null,
      lastMdfrId: null,
      mdfcnDt: null,
    };
    render(<DeptJobDetailClient deptTaskSn={7} />);
    fireEvent.click(screen.getByRole('button', { name: /수정/ }));

    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    expect(taskName).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /업무 내용/ })).toHaveValue('');

    fireEvent.change(taskName, { target: { value: '정규화된 업무' } });
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

    await waitFor(() => expect(mocks.updateDeptJob).toHaveBeenCalledWith(7, {
      deptTaskBoxSn: undefined,
      deptTaskNm: '정규화된 업무',
      deptTaskCn: '',
      picId: undefined,
      prrtyRnk: '2',
      atchFileSn: undefined,
      ddlnYmd: '',
    }));
    const submitted = mocks.updateDeptJob.mock.calls[0]?.[1];
    expect(DeptJobSaveRequestRequestSchema.strict().safeParse(submitted).success).toBe(true);
    expect(submitted).not.toHaveProperty('deptTaskSn');
    expect(submitted).not.toHaveProperty('deptTaskBoxNm');
    expect(submitted).not.toHaveProperty('picNm');
    expect(submitted).not.toHaveProperty('frstRgtrId');
  });

  it.each(['01', '4', ''])('기존 비정규 우선순위 %j는 직접 정정하기 전까지 저장하지 않는다', async (priority) => {
    mocks.jobResponse = { deptTaskSn: 7, deptTaskNm: '기존 업무', deptTaskCn: '보존할 내용', prrtyRnk: priority, deptTaskBoxSn: 3, picId: 'USER01', atchFileSn: 42, version: 8 };
    render(<DeptJobDetailClient deptTaskSn={7} />);
    fireEvent.click(screen.getByRole('button', { name: /수정/ }));
    expect(screen.getByText(/저장된 우선순위가 올바르지 않습니다/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: /우선 순위/ })).toHaveAccessibleDescription(new RegExp(`저장된 값: ${JSON.stringify(priority)}`));
    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    fireEvent.change(taskName, { target: { value: '다른 필드만 수정' } });
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: /우선 순위/ })).toHaveAttribute('aria-invalid', 'true'));
    expect(mocks.updateDeptJob).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('combobox', { name: /우선 순위/ }));
    await userEvent.click(await screen.findByRole('option', { name: /높음/ }));
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(mocks.updateDeptJob).toHaveBeenCalledTimes(1));
    const submitted = mocks.updateDeptJob.mock.calls[0]?.[1];
    expect(submitted).toMatchObject({ deptTaskNm: '다른 필드만 수정', deptTaskCn: '보존할 내용', deptTaskBoxSn: 3, picId: 'USER01', atchFileSn: 42, prrtyRnk: '1', version: 8 });
    expect(DeptJobSaveRequestRequestSchema.strict().safeParse(submitted).success).toBe(true);
    expect(submitted).not.toHaveProperty('deptTaskSn');
  });

  it('삭제는 confirm 전에 동기 선점하고 실패 후 상세 화면과 재시도 상태를 유지한다', async () => {
    let rejectDelete!: (reason?: unknown) => void;
    mocks.deleteDeptJob.mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectDelete = reject;
    }));
    render(<DeptJobDetailClient deptTaskSn={7} />);
    const remove = screen.getByRole('button', { name: /삭제$/ });

    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.deleteDeptJob).toHaveBeenCalledTimes(1));
    expect(mocks.updateDeptJob).not.toHaveBeenCalled();
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(remove).toHaveAccessibleName('업무 삭제 중');
    expect(screen.getByRole('button', { name: /수정$/ })).toBeDisabled();

    rejectDelete(new Error('Network Error'));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      '삭제에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.',
    ));
    expect(screen.getByText('기존 업무')).toBeInTheDocument();
    expect(remove).not.toBeDisabled();
    expect(remove).not.toHaveAttribute('aria-busy');
  });

  /*
    [회귀] 삭제 성공 뒤의 목록 복귀가 **자기 미저장 가드에 막히던** 결함.

    UnsavedChangesProvider 의 navigate() 는 pending 인 guard 가 하나라도 있으면 이동을
    취소하고 '저장 중입니다…' 토스트만 띄운다. 그런데 삭제 성공 콜백이 router.push 를
    부르는 시점에는 activeAction 이 아직 'delete' 다(해제는 finally). 그래서 가드를 처음
    달았을 때 화면이 삭제된 업무에 그대로 머물렀다.

    ⚠ 이 결함을 단위 테스트가 놓친 이유: 종전 mock 은 useRouter 를 매번 새 vi.fn() 으로 주고
    Provider 를 렌더하지 않아 **보호 라우터 경로 자체가 없었다**. e2e 25 가 잡았다.
    그래서 여기서는 guard 콜백을 가로채 '완료 후에는 pending 을 보고하지 않는다' 를 고정한다.
  */
  it('삭제가 성공하면 목록으로 이동하고, 그 이동을 막을 pending 을 더는 보고하지 않는다', async () => {
    render(<DeptJobDetailClient deptTaskSn={7} />);
    expect(mocks.unsavedGuard, '화면이 미저장 가드를 등록해야 한다').not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /삭제/ }));

    await waitFor(() => expect(mocks.deleteDeptJob).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith('/smart-toolkit/dept-job'));
    // 핵심: **push 가 불린 그 순간** pending 이 서 있으면 Provider 가 이동을 취소한다.
    expect(mocks.guardAtPush, 'push 시점의 guard 판정을 포착하지 못했다').not.toBeNull();
    expect(mocks.guardAtPush!.pending, '완료 후 pending 이 서 있으면 목록 복귀가 막힌다').toBe(false);
    expect(mocks.guardAtPush!.dirty).toBe(false);
  });

  it('확인창을 연 뒤 상세가 다시 읽혀도 처음 본 버전으로 지우고, 그 사이 바뀐 업무면 이유를 알리고 다시 읽는다', async () => {
    let confirmDelete!: (ok: boolean) => void;
    mocks.confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => { confirmDelete = resolve; }));
    mocks.deleteDeptJob.mockRejectedValueOnce({ response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
    const view = render(<DeptJobDetailClient deptTaskSn={7} />);
    fireEvent.click(screen.getByRole('button', { name: /삭제/ }));

    mocks.jobResponse = { ...mocks.jobResponse, version: 6 };
    view.rerender(<DeptJobDetailClient deptTaskSn={7} />);
    await act(async () => confirmDelete(true));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('다른 사용자가 먼저 바꿔 삭제하지 않았습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.'));
    expect(mocks.deleteDeptJob).toHaveBeenCalledExactlyOnceWith(7, 5);
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: deptJobKeys.detail(7) });
    expect(mocks.routerPush).not.toHaveBeenCalled();
  });

  it('삭제가 실패하면 이동하지 않고 화면을 유지한다', async () => {
    mocks.deleteDeptJob.mockRejectedValueOnce(new Error('Network Error'));
    render(<DeptJobDetailClient deptTaskSn={7} />);

    fireEvent.click(screen.getByRole('button', { name: /삭제/ }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      '삭제에 실패했습니다. 권한이 없거나 이미 삭제된 업무일 수 있습니다.',
    ));
    expect(mocks.routerPush).not.toHaveBeenCalledWith('/smart-toolkit/dept-job');
  });
});
