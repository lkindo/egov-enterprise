import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  createDeptJob: vi.fn(),
  invalidateQueries: vi.fn(),
  push: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { permissions: mocks.permissions, authorizationVersion: 'v1' }, loading: false });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: () => ({ data: { list: [] }, isFetching: false }),
}));
vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), error: mocks.toastError, success: mocks.toastSuccess }),
}));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: { createDeptJob: mocks.createDeptJob },
}));
import DeptJobCreateClient from './DeptJobCreateClient';
import { DeptJobSaveRequestRequestSchema } from '@/types/generated-zod';

describe('DeptJobCreateClient server validation ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['DEPT_JOB_CREATE'];
  });

  it('조회 전용 사용자가 등록 주소를 직접 열면 권한 안내와 목록 이동만 제공한다', () => {
    mocks.permissions = ['DEPT_JOB_READ'];
    render(<DeptJobCreateClient />);
    expect(screen.queryByRole('textbox', { name: /업무명/ })).not.toBeInTheDocument();
    expect(screen.getByText('부서 업무를 등록할 권한이 없습니다.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    expect(mocks.push).toHaveBeenCalledWith('/smart-toolkit/dept-job');
    expect(mocks.createDeptJob).not.toHaveBeenCalled();
  });

  it('DeptJobForm 제출은 부모 등록 sink를 한 번만 호출하고 pending·필드 오류 뒤 값을 보존한다', async () => {
    let rejectCreate!: (reason?: unknown) => void;
    const serverError = {
      response: { data: { errors: [{ field: 'deptTaskNm', message: '중복된 업무명입니다.' }] } },
    };
    mocks.createDeptJob.mockReturnValueOnce(new Promise<number>((_, reject) => {
      rejectCreate = reject;
    }));
    render(<DeptJobCreateClient />);
    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    fireEvent.change(taskName, { target: { value: '보존할 중복 업무' } });
    const submit = screen.getByRole('button', { name: '업무 등록' });

    act(() => {
      submit.click();
      submit.click();
    });

    await waitFor(() => expect(mocks.createDeptJob).toHaveBeenCalledTimes(1));
    expect(mocks.createDeptJob).toHaveBeenCalledWith(expect.objectContaining({
      deptTaskNm: '보존할 중복 업무',
      prrtyRnk: '2',
    }));
    expect(DeptJobSaveRequestRequestSchema.strict().safeParse(mocks.createDeptJob.mock.calls[0]?.[0]).success).toBe(true);
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');

    await act(async () => rejectCreate(serverError));

    expect(await screen.findByText('중복된 업무명입니다.')).toBeVisible();
    expect(taskName).toHaveValue('보존할 중복 업무');
    expect(submit).not.toBeDisabled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('비필드 403/404 업무함 거부 시 서버 사유를 토스트로 안내하고 입력값을 보존하며 이동하지 않는다', async () => {
    const boxDeniedError = {
      response: { status: 403, data: { code: 'ACCESS_DENIED', message: '소속 부서의 업무함만 지정할 수 있습니다.' } },
    };
    mocks.createDeptJob.mockRejectedValueOnce(boxDeniedError);

    render(<DeptJobCreateClient />);
    const taskName = screen.getByRole('textbox', { name: /업무명/ });
    fireEvent.change(taskName, { target: { value: '타 부서 업무함 거부 테스트' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(
      '소속 부서의 업무함만 지정할 수 있습니다.',
    ));
    expect(taskName).toHaveValue('타 부서 업무함 거부 테스트');
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
