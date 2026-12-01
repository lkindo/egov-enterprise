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

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(await screen.findByRole('option', { name: '1페이지 선택 함' })).toBeInTheDocument();
    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();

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
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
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

  it('deptJobKeys.boxesRoot 무효화 시 업무함 선택지 목록을 다시 조회한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.getDeptJobBoxes
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '초기 함', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      })
      .mockResolvedValueOnce({
        list: [{ deptTaskBoxSn: 2, deptTaskBoxNm: '새로 등록된 함', deptId: 'DEPT1', deptNm: '기획부' }],
        total: 1,
        page: 1,
        size: 100,
        totalPage: 1,
      });

    renderForm(<DeptJobForm onSubmit={vi.fn()} onCancel={vi.fn()} />, client);
    expect(await screen.findByRole('option', { name: '초기 함' })).toBeInTheDocument();

    await act(async () => {
      await client.invalidateQueries({ queryKey: deptJobKeys.boxesRoot });
    });

    expect(await screen.findByRole('option', { name: '새로 등록된 함' })).toBeInTheDocument();
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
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

  it('업무함 선택 후 제출 시 단건 사전 확인 없이 바로 onSubmit을 호출하고 비필드 403/404 처리 후에도 입력값을 보존한다', async () => {
    const handledErrors: unknown[] = [];
    const onSubmit = vi.fn()
      .mockImplementationOnce(async () => {
        // 부모 화면(DeptJobCreateClient·DeptJobDetailClient·DeptJobListSection)과 동일하게 비필드 403은 토스트 처리 후 반환
        handledErrors.push({
          response: {
            status: 403,
            data: { code: 'ACCESS_DENIED', message: '소속 부서의 업무함만 지정할 수 있습니다.' },
          },
        });
      })
      .mockResolvedValueOnce(undefined);

    renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();

    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(/업무명/), { target: { value: '서버 인가 검증 제출' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ deptTaskBoxSn: 1, deptTaskNm: '서버 인가 검증 제출' });
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
    expect(handledErrors).toHaveLength(1);
    expect(selects[1]).toHaveValue('1');
    expect(screen.getByLabelText(/업무명/)).toHaveValue('서버 인가 검증 제출');

    fireEvent.change(selects[1]!, { target: { value: '__none__' } });
    fireEvent.click(screen.getByRole('button', { name: '업무 등록' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0]!.deptTaskBoxSn).toBeUndefined();
  });

  it('첨부파일 업로드 진행 중에는 업무함 선택·검색·페이지 이동 버튼이 비활성화되고 언마운트 시 제출하지 않는다', async () => {
    mocks.permissions = ['DEPT_JOB_CREATE', 'DEPT_BOX_READ', 'FILE_UPLOAD'];
    mocks.getDeptJobBoxes.mockResolvedValue({
      list: [{ deptTaskBoxSn: 1, deptTaskBoxNm: '우리팀 업무함', deptId: 'DEPT1', deptNm: '기획부' }],
      total: 101,
      page: 1,
      size: 100,
      totalPage: 2,
    });
    let resolveUpload!: (value: number) => void;
    let resolveUnmountUpload!: (value: number) => void;
    mocks.uploadFiles
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveUpload = resolve;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveUnmountUpload = resolve;
      }));
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    const firstView = renderForm(<DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(await screen.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();

    const selects = screen.getAllByTestId('box-or-priority-select');
    fireEvent.change(selects[1]!, { target: { value: '1' } });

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
    expect(mocks.getDeptJobBox).not.toHaveBeenCalled();
    firstView.unmount();

    const onSubmitUnmount = vi.fn().mockResolvedValue(undefined);
    const unmountView = renderForm(<DeptJobForm onSubmit={onSubmitUnmount} onCancel={vi.fn()} />);
    expect(await unmountView.findByRole('option', { name: '우리팀 업무함' })).toBeInTheDocument();
    fireEvent.change(unmountView.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
    fireEvent.change(unmountView.getByLabelText(/업무명/), { target: { value: '언마운트 제출 차단' } });
    fireEvent.click(unmountView.getByRole('button', { name: '업무 등록' }));

    await waitFor(() => expect(mocks.uploadFiles).toHaveBeenCalledTimes(2));
    unmountView.unmount();
    await act(async () => {
      resolveUnmountUpload(88);
    });
    expect(onSubmitUnmount).not.toHaveBeenCalled();
  });
});
