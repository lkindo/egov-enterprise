import { type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeptJobForm } from '../DeptJobForm';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { deptJobKeys } from '@/queries/dept-job-keys';

const mocks = vi.hoisted(() => ({
  permissions: ['DEPT_JOB_CREATE', 'DEPT_BOX_READ'] as string[],
  getDeptJobBoxes: vi.fn(),
  getDeptJobBox: vi.fn(),
  searchAssignableUsers: vi.fn(),
  uploadFiles: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { role: 'ROLE_USER', permissions: mocks.permissions, authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});

vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value?: string;
    onValueChange: (value: string) => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <select
      data-testid="box-or-priority-select"
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    getDeptJobBoxes: mocks.getDeptJobBoxes,
    getDeptJobBox: mocks.getDeptJobBox,
  },
}));

vi.mock('@/services/business/user/UserSearchService', () => ({
  userSearchService: { searchAssignableUsers: mocks.searchAssignableUsers },
}));

vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: { uploadFiles: mocks.uploadFiles, getFileList: vi.fn(), downloadFile: vi.fn() },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: vi.fn(), error: mocks.toastError, success: vi.fn() }),
}));

function renderForm(ui: React.ReactElement, client?: QueryClient) {
  const queryClient = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client: queryClient,
    ...render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>),
  };
}

describe('DeptJobForm box assignment scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ'];
    mocks.searchAssignableUsers.mockResolvedValue([]);
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' }],
      total: 1,
      page: 1,
      size: 100,
      totalPage: 1,
    });
    mocks.getDeptJobBox.mockImplementation(async (boxSn: number) => ({
      deptTaskBoxSn: boxSn,
      deptTaskBoxNm: boxSn === 1 ? '우리팀 업무함' : `업무함 ${boxSn}`,
      deptId: 'DEPT1',
      deptNm: '기획부',
    }));
  });

  it('일반 사용자는 assignableOnly=true 로 본인 부서 업무함만 조회하고 소속 부서 제한 안내를 본다', async () => {
    renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />);

    await waitFor(() => expect(mocks.getDeptJobBoxes).toHaveBeenCalledWith(
      { page: 1, size: 100, assignableOnly: true },
      expect.objectContaining({ signal: expect.any(AbortSignal), suppressErrorToast: true }),
    ));
    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    expect(screen.getByText(/소속 부서의 업무함만 지정할 수 있습니다/)).toBeInTheDocument();
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
  });

  it('DEPT_JOB_UPDATE_ALL 권한자는 업무함에 부서명을 함께 표시하고 전체 부서 안내를 본다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_JOB_UPDATE_ALL', 'DEPT_BOX_READ'];
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [{ deptTaskBoxSn: 12, deptTaskBoxNm: '인사팀 업무함', deptId: 'DEPT_HR', deptNm: '인사부' }],
      total: 1,
      page: 1,
      size: 100,
      totalPage: 1,
    });

    renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '인사팀 업무함 (인사부)' })).toBeInTheDocument();
    expect(screen.getByText(/전체 부서의 업무함을 지정할 수 있습니다/)).toBeInTheDocument();
  });

  it('수정 모드에서 기존 업무함이 목록에 없는 타 부서 레거시 업무여도 단건 재확인 없이 보존하고 해제할 수 있다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderForm(
      <DeptJobForm
        mode="edit"
        initialData={{
          deptTaskSn: 77,
          deptTaskNm: '타 부서 레거시 업무',
          deptTaskCn: '내용',
          prrtyRnk: '2',
          deptTaskBoxSn: 99,
          deptTaskBoxNm: '재무팀 결산함',
        }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );

    expect(await screen.findByRole('option', { name: '재무팀 결산함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    expect(selects[1]).toHaveValue('99');
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 99 });

    fireEvent.change(selects[1]!, { target: { value: '__none__' } });
    expect(selects[1]).toHaveValue('__none__');
    expect(screen.getByRole('option', { name: '재무팀 결산함' })).toBeInTheDocument();

    fireEvent.change(selects[1]!, { target: { value: '99' } });
    expect(selects[1]).toHaveValue('99');
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ deptTaskBoxSn: 99 });

    fireEvent.change(selects[1]!, { target: { value: '__none__' } });
    expect(selects[1]).toHaveValue('__none__');
    fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(3));
    expect(onSubmit.mock.calls[2]![0]!.deptTaskBoxSn).toBeUndefined();
    expect(rerender).toBeDefined();
  });

  it('검색어 입력 시 1페이지로 초기화해 조회하고 페이지 이동 중에도 선택한 업무함 라벨과 값을 유지한다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    mocks.getDeptJobBoxes.mockImplementation(async ({ page, searchWrd }: { page: number; searchWrd?: string }) => {
      if (searchWrd === '기획') {
        return {
          list: [{ deptTaskBoxSn: 301, deptTaskBoxNm: '기획 검색 함', deptId: 'DEPT1', deptNm: '기획부' }],
          total: 1,
          page: 1,
          size: 100,
          totalPage: 1,
        };
      }
      if (page === 2) {
        return {
          list: [{ deptTaskBoxSn: 102, deptTaskBoxNm: '2페이지 함', deptId: 'DEPT1', deptNm: '기획부' }],
          total: 101,
          page: 2,
          size: 100,
          totalPage: 2,
        };
      }
      return {
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '1페이지 선택 함', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 101,
        page: 1,
        size: 100,
        totalPage: 2,
      };
    });
    mocks.getDeptJobBox.mockResolvedValue({
      deptTaskBoxSn: 1,
      deptTaskBoxNm: '1페이지 선택 함',
      deptId: 'DEPT1',
      deptNm: '기획부',
    });

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '1페이지 선택 함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledWith(1, expect.objectContaining({ assignableOnly: true })));

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByRole('option', { name: '2페이지 함' })).toBeInTheDocument();
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '1페이지 선택 함' })).toBeInTheDocument();
    expect(selects[1]).toHaveValue('1');

    fireEvent.change(screen.getByLabelText('업무함 검색'), { target: { value: '  기획  ' } });
    await waitFor(() => expect(mocks.getDeptJobBoxes).toHaveBeenLastCalledWith(
      { page: 1, size: 100, searchWrd: '기획', assignableOnly: true },
      expect.any(Object),
    ));
    expect(await screen.findByRole('option', { name: '기획 검색 함' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '1페이지 선택 함' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '페이지 이동 후 제출' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 1 });
  });

  it('페이지 이동 후 목록이 줄어 현재 페이지가 비면 1페이지 복구 안내를 표시하고 이동할 수 있다', async () => {
    mocks.getDeptJobBoxes
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '1페이지 함', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 101,
        page: 1,
        size: 100,
        totalPage: 2,
      })
      .mockResolvedValueOnce({
        list: [],
        total: 1,
        page: 2,
        size: 100,
        totalPage: 1,
      })
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '복구된 1페이지 함', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      });

    renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '1페이지 함' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));

    expect(await screen.findByText('현재 페이지에 표시할 업무함이 없습니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '1페이지로 이동' }));

    expect(await screen.findByRole('option', { name: '복구된 1페이지 함' })).toBeInTheDocument();
  });

  it('공유 QueryClient 재마운트 시 이전 목록·검색창을 숨기고 재조회하며 목록 503 실패 시 다시 시도를 제공한다', async () => {
    const sharedClient = createAppQueryClient();
    mocks.getDeptJobBoxes.mockResolvedValueOnce({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '예전 부서 함', deptId: 'OLD', deptNm: '예전부서' }],
      total: 101,
      page: 1,
      size: 100,
      totalPage: 2,
    });

    const firstMount = renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />, sharedClient);
    expect(await screen.findByRole('option', { name: '예전 부서 함' })).toBeInTheDocument();
    expect(screen.getByLabelText('업무함 검색')).toBeInTheDocument();
    firstMount.unmount();

    let rejectRemount!: (error: unknown) => void;
    mocks.getDeptJobBoxes
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectRemount = reject;
      }))
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 2, deptTaskBoxNm: '현재 부서 함', deptId: 'NEW', deptNm: '현재부서' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      });

    renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />, sharedClient);

    expect(screen.getByText('업무함 목록을 확인하는 중입니다…')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '예전 부서 함' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('업무함 검색')).not.toBeInTheDocument();

    await act(async () => {
      rejectRemount({ response: { status: 503 } });
    });

    expect(await screen.findByText('업무함 목록을 불러오지 못했습니다.', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '예전 부서 함' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('업무함 검색')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('option', { name: '현재 부서 함' })).toBeInTheDocument();
  });

  it('업무함 선택 시 assignableOnly=true 단건 확인을 실행하고 200 응답의 최신 업무함명으로 표시·제출한다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    mocks.getDeptJobBox.mockResolvedValue({
      deptTaskBoxSn: 1,
      deptTaskBoxNm: '갱신된 우리팀 함',
      deptId: 'DEPT1',
      deptNm: '기획부',
    });

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });

    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ signal: expect.any(AbortSignal), suppressErrorToast: true, assignableOnly: true }),
    ));
    expect(await screen.findByRole('option', { name: '갱신된 우리팀 함' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '단건 확인 성공 제출' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 1 });
  });

  it('선택한 업무함 단건 확인이 403 또는 404로 거부되면 제출을 막고 지정 안 함 전환 시 목록을 갱신해 제출을 허용한다', async () => {
    for (const status of [403, 404] as const) {
      vi.clearAllMocks();
      mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ'];
      mocks.searchAssignableUsers.mockResolvedValue([]);
      mocks.getDeptJobBoxes
        .mockResolvedValueOnce({
          list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '권한 상실 함', deptId: 'DEPT1', deptNm: '기획부' }],
          total: 1,
          page: 1,
          size: 100,
          totalPage: 1,
        })
        .mockResolvedValueOnce({
          list: [],
          total: 0,
          page: 1,
          size: 100,
          totalPage: 1,
        });
      mocks.getDeptJobBox.mockRejectedValueOnce({ response: { status } });

      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const rendered = renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

      expect(await screen.findByRole('option', { name: '권한 상실 함' })).toBeInTheDocument();
      const selects = screen.getAllByTestId('box-or-priority-select');
      fireEvent.change(selects[1]!, { target: { value: '1' } });

      expect(await screen.findByRole('button', { name: '지정 안 함으로 변경' })).toBeInTheDocument();
      expect(screen.getByText(/선택한 업무함을 지정할 수 없습니다\./)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: `거부 ${status} 차단` } });
      fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
      expect(await screen.findByRole('button', { name: /업무함.*선택한 업무함을 지정할 수 없습니다/ })).toBeInTheDocument();
      expect(onSubmit).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '지정 안 함으로 변경' }));
      expect(selects[1]).toHaveValue('__none__');
      await waitFor(() => expect(screen.queryByRole('option', { name: '권한 상실 함' })).not.toBeInTheDocument());

      fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
      expect(onSubmit.mock.calls[0]![0]!.deptTaskBoxSn).toBeUndefined();
      rendered.unmount();
    }
  });

  it('업무함 목록 503 실패 상태에서도 단건 확인이 403이면 제출을 막고 지정 안 함 전환을 제공한다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    let rejectRetry!: (error: unknown) => void;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.getDeptJobBoxes
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '이동 전 함', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      })
      .mockRejectedValueOnce({ response: { status: 503 } });
    mocks.getDeptJobBox
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectRetry = reject;
      }));

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />, client);

    expect(await screen.findByRole('option', { name: '이동 전 함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });

    const retryButton = await screen.findByRole('button', { name: '다시 확인' });
    fireEvent.click(retryButton);
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));

    await act(async () => {
      await client.invalidateQueries({ queryKey: deptJobKeys.boxesAssignable('', 1) });
    });
    expect(await screen.findByText('업무함 목록을 불러오지 못했습니다.')).toBeInTheDocument();

    await act(async () => {
      rejectRetry({ response: { status: 403 } });
    });

    expect(await screen.findByRole('button', { name: '지정 안 함으로 변경' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '503 중 403 차단' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    expect(await screen.findByRole('button', { name: /업무함.*선택한 업무함을 지정할 수 없습니다/ })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '지정 안 함으로 변경' }));
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]!.deptTaskBoxSn).toBeUndefined();
  });

  it('선택한 업무함 단건 확인이 500으로 실패하면 선택을 지우지 않고 다시 확인 결과(200/403)를 반영한다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    mocks.getDeptJobBox
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValueOnce({
        deptTaskBoxSn: 1,
        deptTaskBoxNm: '복구된 우리팀 업무함',
        deptId: 'DEPT1',
        deptNm: '기획부',
      })
      .mockRejectedValueOnce({ response: { status: 403 } });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />, client);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });

    expect(await screen.findByText('선택한 업무함의 권한을 확인하지 못했습니다.')).toBeInTheDocument();
    expect(selects[1]).toHaveValue('1');

    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 확인' })).not.toBeInTheDocument());
    expect(selects[1]).toHaveValue('1');

    await act(async () => {
      await client.invalidateQueries({ queryKey: deptJobKeys.boxesRoot });
    });

    expect(await screen.findByRole('button', { name: '지정 안 함으로 변경' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '재시도 403 전환' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    expect(await screen.findByRole('button', { name: /업무함.*선택한 업무함을 지정할 수 없습니다/ })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('업무함 1 단건 확인이 지연되는 동안 업무함 2로 전환하면 늦은 403 응답이 새 선택에 영향을 주지 않는다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    let rejectBox1Check!: (error: unknown) => void;
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [
        { deptTaskBoxSn: 1, deptTaskBoxNm: '함 A', deptId: 'DEPT1', deptNm: '기획부' },
        { deptTaskBoxSn: 2, deptTaskBoxNm: '함 B', deptId: 'DEPT1', deptNm: '기획부' },
      ],
      total: 2,
      page: 1,
      size: 100,
      totalPage: 1,
    });
    mocks.getDeptJobBox.mockImplementation((boxSn: number) => {
      if (boxSn === 1) {
        return new Promise((_resolve, reject) => {
          rejectBox1Check = reject;
        });
      }
      return Promise.resolve({
        deptTaskBoxSn: 2,
        deptTaskBoxNm: '검증 완료 함 B',
        deptId: 'DEPT1',
        deptNm: '기획부',
      });
    });

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '함 B' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledWith(1, expect.objectContaining({ assignableOnly: true })));

    fireEvent.change(selects[1]!, { target: { value: '2' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledWith(2, expect.objectContaining({ assignableOnly: true })));

    await act(async () => {
      rejectBox1Check({ response: { status: 403 } });
    });

    expect(selects[1]).toHaveValue('2');
    expect(screen.queryByRole('button', { name: '지정 안 함으로 변경' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '늦은 403 격리 제출' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 2 });
  });

  it('deptJobKeys.boxesRoot 무효화 시 선택된 업무함 단건 확인도 함께 재검증하고 403 전환 시 제출을 차단한다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.getDeptJobBox
      .mockResolvedValueOnce({
        deptTaskBoxSn: 1,
        deptTaskBoxNm: '우리팀 업무함',
        deptId: 'DEPT1',
        deptNm: '기획부',
      })
      .mockRejectedValueOnce({ response: { status: 403 } });

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />, client);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    await act(async () => {
      await client.invalidateQueries({ queryKey: deptJobKeys.boxesRoot });
    });

    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: '지정 안 함으로 변경' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: 'boxesRoot 무효화 후 403 차단' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    expect(await screen.findByRole('button', { name: /업무함.*선택한 업무함을 지정할 수 없습니다/ })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('단건 확인이 완료되기 전에 제출해도 확인 완료까지 업로드를 보류하고 403이면 차단하며 200이면 진행한다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    mocks.uploadFiles.mockResolvedValue(88);
    let rejectCheck!: (error: unknown) => void;
    let resolveCheck!: (value: { deptTaskBoxSn: number; deptTaskBoxNm: string; deptId: string; deptNm: string }) => void;
    mocks.getDeptJobBox
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectCheck = reject;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveCheck = resolve;
      }));
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    const file = new File(['abc'], 'spec.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '지연 확인 중 제출' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    expect(await screen.findByRole('button', { name: '저장 중…' })).toHaveAttribute('aria-busy', 'true');
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      rejectCheck({ response: { status: 403 } });
    });

    expect(await screen.findByRole('button', { name: /업무함.*선택한 업무함을 지정할 수 없습니다/ })).toBeInTheDocument();
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '지정 안 함으로 변경' }));
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    expect(await screen.findByRole('button', { name: '저장 중…' })).toHaveAttribute('aria-busy', 'true');
    expect(mocks.uploadFiles).not.toHaveBeenCalled();

    await act(async () => {
      resolveCheck({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' });
    });

    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 1, atchFileSn: 88 });
  });

  it('업무함 검색 입력에서 Enter 키를 눌러도 폼이 제출되지 않는다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '1페이지 함', deptId: 'DEPT1', deptNm: '기획부' }],
      total: 101,
      page: 1,
      size: 100,
      totalPage: 2,
    });

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    const searchInput = await screen.findByLabelText('업무함 검색');
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '검색 중 엔터 방지' } });
    fireEvent.change(searchInput, { target: { value: '기획' } });

    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    searchInput.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('DEPT_BOX_READ 권한이 없는 사용자는 업무함 API를 호출하지 않고 미지정으로 등록할 수 있다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE'];
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(screen.getByText('업무함 조회 권한이 없어 미지정으로만 등록할 수 있습니다.')).toBeInTheDocument();
    expect(mocks.getDeptJobBoxes).not.toHaveBeenCalled();
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '조회 권한 없는 등록' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]!.deptTaskBoxSn).toBeUndefined();
  });

  it('선택 시 200 이어도 저장 전에 권한이 회수되면 제출 시 재검증해 업로드와 저장을 차단한다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    mocks.uploadFiles.mockResolvedValue(91);
    mocks.getDeptJobBox
      .mockResolvedValueOnce({
        deptTaskBoxSn: 1,
        deptTaskBoxNm: '우리팀 업무함',
        deptId: 'DEPT1',
        deptNm: '기획부',
      })
      .mockRejectedValueOnce({ response: { status: 403 } });
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    const file = new File(['abc'], 'spec.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '저장 직전 403 전환' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: '지정 안 함으로 변경' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /업무함.*선택한 업무함을 지정할 수 없습니다/ })).toBeInTheDocument();
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('제출 확인 중 폼이 언마운트되거나 쿼리가 취소되면 업로드와 저장을 실행하지 않는다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    mocks.uploadFiles.mockResolvedValue(92);

    // 1) 언마운트 시 중단
    let resolveInFlight!: (value: { deptTaskBoxSn: number; deptTaskBoxNm: string; deptId: string; deptNm: string }) => void;
    mocks.getDeptJobBox.mockImplementationOnce(() => new Promise((resolve) => {
      resolveInFlight = resolve;
    }));
    const onSubmitUnmount = vi.fn().mockResolvedValue(undefined);
    const rendered = renderForm(<DeptJobForm onSubmit={onSubmitUnmount} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selectsUnmount = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selectsUnmount[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    const file = new File(['abc'], 'spec.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '언마운트 취소' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    rendered.unmount();
    await act(async () => {
      resolveInFlight({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' });
    });
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(onSubmitUnmount).not.toHaveBeenCalled();

    // 2) 이전 200 이후 제출 재검증 중 cancelQueries 가 호출되면 중단
    vi.clearAllMocks();
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' }],
      total: 1,
      page: 1,
      size: 100,
      totalPage: 1,
    });
    mocks.searchAssignableUsers.mockResolvedValue([]);
    mocks.getDeptJobBox
      .mockResolvedValueOnce({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' })
      .mockImplementationOnce((_boxSn, options) => new Promise((resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('CancelledError'), { name: 'CancelledError' })));
        setTimeout(() => resolve({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' }), 5000);
      }));
    const client = createAppQueryClient();
    const onSubmitCancel = vi.fn().mockResolvedValue(undefined);
    renderForm(<DeptJobForm onSubmit={onSubmitCancel} onCancel={vi.fn()} />, client);

    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    const selectsCancel = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selectsCancel[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '쿼리 취소 중단' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));

    await act(async () => {
      await client.cancelQueries({ queryKey: deptJobKeys.boxAssignableCheck(1) });
    });
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(onSubmitCancel).not.toHaveBeenCalled();
  });

  it('새 목록이 내려온 뒤 단건 재검증이 끝나기 전에는 과거 단건 캐시 이름으로 되돌리지 않는다', async () => {
    const sharedClient = createAppQueryClient();
    mocks.getDeptJobBoxes
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '예전 함 이름', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      })
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '갱신된 목록 이름', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      });

    let resolveSecondCheck!: (value: { deptTaskBoxSn: number; deptTaskBoxNm: string; deptId: string; deptNm: string }) => void;
    mocks.getDeptJobBox
      .mockResolvedValueOnce({
        deptTaskBoxSn: 1,
        deptTaskBoxNm: '예전 함 이름',
        deptId: 'DEPT1',
        deptNm: '기획부',
      })
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveSecondCheck = resolve;
      }));

    const first = renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />, sharedClient);
    expect(await screen.findByRole('option', { name: '예전 함 이름' })).toBeInTheDocument();
    const firstSelects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(firstSelects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));
    first.unmount();

    renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />, sharedClient);
    expect(await screen.findByRole('option', { name: '갱신된 목록 이름' })).toBeInTheDocument();
    const secondSelects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(secondSelects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));

    expect(screen.getByRole('option', { name: '갱신된 목록 이름' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '예전 함 이름' })).not.toBeInTheDocument();

    await act(async () => {
      resolveSecondCheck({
        deptTaskBoxSn: 1,
        deptTaskBoxNm: '최신 단건 이름',
        deptId: 'DEPT1',
        deptNm: '기획부',
      });
    });
    expect(await screen.findByRole('option', { name: '최신 단건 이름' })).toBeInTheDocument();
  });

  it('업무함 선택 시 200 이어도 제출 직전 재검증에서 503 일시 오류가 나면 업로드와 제출을 모두 차단하고 다시 확인으로 복구한다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    mocks.uploadFiles.mockResolvedValue(99);
    mocks.getDeptJobBox
      .mockResolvedValueOnce({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' })
      .mockResolvedValueOnce({ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' });

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();

    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    const file = new File(['abc'], 'spec.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '503 일시 오류 차단' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('선택한 업무함의 권한을 확인하지 못했습니다. 다시 확인 후 제출하세요.')).toBeInTheDocument();
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(3));
    await waitFor(() => {
      expect(screen.queryByText('선택한 업무함의 권한을 확인하지 못했습니다. 다시 확인 후 제출하세요.')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 1, atchFileSn: 99 });
  });

  it('첨부파일 업로드 진행 중에는 업무함 선택·검색·페이지 이동 버튼이 비활성화된다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' }],
      total: 101,
      page: 1,
      size: 100,
      totalPage: 2,
    });
    let resolveUpload!: (value: number) => void;
    mocks.uploadFiles.mockImplementationOnce(() => new Promise((resolve) => {
      resolveUpload = resolve;
    }));
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();

    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    await waitFor(() => expect(mocks.getDeptJobBox).toHaveBeenCalledTimes(1));

    const file = new File(['abc'], 'spec.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '업로드 중 잠금 확인' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(1));
    expect(selects[1]!).toBeDisabled();
    expect(screen.getByLabelText('업무함 검색')).toBeDisabled();
    expect(screen.getByRole('button', { name: '이전' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      resolveUpload(77);
    });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 1, atchFileSn: 77 });
  });
});
