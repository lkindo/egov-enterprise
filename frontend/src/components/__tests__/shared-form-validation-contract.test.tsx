import { useState, type ReactElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationGroupForm } from '@/app/admin/security/authority/components/AuthorizationGroupForm';
import { DepartmentForm } from '@/components/admin/user/DepartmentForm';
import { UserManageForm } from '@/components/admin/user/UserManageForm';
import { DeptJobForm } from '@/components/business/deptJob/DeptJobForm';
import { ReportCreateForm, reportFormSchema } from '@/components/business/report/ReportCreateForm';
import { WorkReportDtoRequestSchema } from '@/types/generated-zod';

// [2026-10-04 프로그램 목록 퇴역] ProgramForm 과 ProgramAdminService 를 걷어 그 공용 폼 계약 사례도 함께 걷었다(대상 소멸).
const mocks = vi.hoisted(() => ({
  getDeptJobBoxes: vi.fn(),
  searchAssignableUsers: vi.fn(),
}));

vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: {
    getDeptJobBoxes: (...args: unknown[]) => mocks.getDeptJobBoxes(...args),
  },
}));

vi.mock('@/services/business/user/UserSearchService', () => ({
  userSearchService: {
    searchAssignableUsers: (...args: unknown[]) => mocks.searchAssignableUsers(...args),
  },
}));

function renderWithClient(node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<void>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

it('사용자 등록에서 유효한 아이디를 사전 조회하고 이전 입력의 응답은 표시하지 않는다', async () => {
  const pending = deferred();
  const checkLoginId = vi.fn<(value: string) => Promise<boolean>>()
    .mockReturnValueOnce(pending.promise.then(() => true))
    .mockResolvedValueOnce(true);
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const user = userEvent.setup();
  renderWithClient(<UserManageForm mode="create" departments={[]} onSubmit={onSubmit} onCancel={vi.fn()} onCheckLoginId={checkLoginId} />);

  const input = screen.getByLabelText(/사용자 아이디/);
  const check = screen.getByRole('button', { name: '중복 확인' });
  expect(check).toBeDisabled();
  await user.type(input, 'current_user');
  await user.click(check);
  expect(checkLoginId).toHaveBeenCalledWith('current_user');
  await user.clear(input);
  await user.type(input, 'another_user');
  await act(async () => { pending.resolve(); });
  expect(screen.queryByText('이미 등록된 아이디입니다.')).not.toBeInTheDocument();

  await user.click(check);
  expect(await screen.findByText('이미 등록된 아이디입니다.')).toBeInTheDocument();
  expect(checkLoginId).toHaveBeenLastCalledWith('another_user');
  expect(onSubmit).not.toHaveBeenCalled();
});

type ContractCase = {
  name: string;
  render: (submit: () => Promise<void>) => ReactElement;
  submitName: RegExp;
  firstFieldName: RegExp;
  maxLength?: string;
  prepareValid?: () => void;
  renderValid: (submit: () => Promise<void>) => ReactElement;
  serverField: string;
  serverFieldName: RegExp;
};

const cases: ContractCase[] = [
  {
    name: 'AuthorizationGroupForm',
    render: (onSubmit) => <AuthorizationGroupForm creating initial={{ code: '', name: '', description: '' }} externalBusy={false} onSubmit={onSubmit} />,
    submitName: /그룹 등록/,
    firstFieldName: /그룹 코드/,
    maxLength: '20',
    renderValid: (onSubmit) => (
      <AuthorizationGroupForm
        creating
        initial={{ code: 'ROLE_TEST', name: '테스트 그룹', description: '' }}
        onSubmit={onSubmit}
        externalBusy={false}
      />
    ),
    serverField: 'name',
    serverFieldName: /그룹명/,
  },
  {
    name: 'DepartmentForm',
    render: (onSubmit) => <DepartmentForm mode="create" onSubmit={onSubmit} onCancel={vi.fn()} />,
    submitName: /부서 등록/,
    firstFieldName: /부서 명칭/,
    maxLength: '200',
    renderValid: (onSubmit) => (
      <DepartmentForm
        mode="create"
        initialData={{ ognzNm: '테스트 부서' }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    ),
    serverField: 'ognzNm',
    serverFieldName: /부서 명칭/,
  },
  {
    name: 'UserManageForm',
    render: (onSubmit) => (
      <UserManageForm mode="create" departments={[]} onSubmit={onSubmit} onCancel={vi.fn()} />
    ),
    submitName: /신규 등록|정보 수정/,
    firstFieldName: /사용자 아이디/,
    maxLength: '20',
    renderValid: (onSubmit) => (
      <UserManageForm
        mode="edit"
        initialData={{ userId: 'user_01', userNm: '테스트 사용자' }}
        departments={[]}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    ),
    serverField: 'userNm',
    serverFieldName: /사용자 성함/,
  },
  {
    name: 'DeptJobForm',
    render: (onSubmit) => <DeptJobForm onSubmit={onSubmit} onCancel={vi.fn()} />,
    submitName: /업무 등록/,
    firstFieldName: /업무명/,
    maxLength: '100',
    renderValid: (onSubmit) => (
      <DeptJobForm initialData={{ deptTaskNm: '테스트 업무' }} onSubmit={onSubmit} onCancel={vi.fn()} />
    ),
    serverField: 'deptTaskNm',
    serverFieldName: /업무명/,
  },
  {
    name: 'ReportCreateForm',
    render: (onSubmit) => (
      <ReportCreateForm defaultYmd="20260826" onSubmit={onSubmit} onCancel={vi.fn()} />
    ),
    submitName: /보고 등록/,
    firstFieldName: /보고 제목/,
    maxLength: '100',
    renderValid: (onSubmit) => (
      <ReportCreateForm
        defaultYmd="20260826"
        initialData={{ rptTtl: '테스트 보고' }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    ),
    serverField: 'rptTtl',
    serverFieldName: /보고 제목/,
  },
];

describe('shared useAppForm visual validation contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDeptJobBoxes.mockResolvedValue({ list: [] });
    mocks.searchAssignableUsers.mockResolvedValue([]);
  });

  it('ReportCreateForm은 업무보고 제목의 물리 100자 상한을 넘기지 않는다', () => {
    expect(reportFormSchema.safeParse({ rptTtl: '가'.repeat(100), rptYmd: '20260826' }).success).toBe(true);
    expect(reportFormSchema.safeParse({ rptTtl: '가'.repeat(101), rptYmd: '20260826' }).success).toBe(false);
  });

  it('업무보고 등록 시 보고 일자를 비우면 저장할 수 없다', () => {
    expect(reportFormSchema.safeParse({ rptTtl: '보고', rptYmd: '' }).success).toBe(false);
  });

  it('보고 일자가 없는 업무보고를 고칠 때 오늘 날짜를 임의로 넣지 않는다', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderWithClient(
      <ReportCreateForm defaultYmd="20260826" mode="edit" initialData={{ rptTtl: '보고', rptYmd: null }}
        onSubmit={onSubmit} onCancel={vi.fn()} />,
    );
    expect(screen.getByLabelText(/보고 일자/)).toHaveValue('');
    await userEvent.setup().click(screen.getByRole('button', { name: /수정 저장/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0].rptYmd).toBeFalsy();
    expect(reportFormSchema.safeParse({ rptTtl: '보고', rptYmd: '20260229' }).success).toBe(false);
  });

  it('ReportCreateForm은 생성 계약과 함께 보고 내용 4,000자 상한을 지킨다', () => {
    const atLimit = { rptTtl: '보고', rptYmd: '20260826', rptCn: '가'.repeat(4000) };
    const overLimit = { ...atLimit, rptCn: '가'.repeat(4001) };
    expect(WorkReportDtoRequestSchema.safeParse(atLimit).success).toBe(true);
    expect(WorkReportDtoRequestSchema.safeParse(overLimit).success).toBe(false);
    expect(reportFormSchema.safeParse(atLimit).success).toBe(true);
    expect(reportFormSchema.safeParse(overLimit).success).toBe(false);

    renderWithClient(
      <ReportCreateForm defaultYmd="20260826" onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.getByRole('textbox', { name: /보고 내용/ })).toHaveAttribute('maxlength', '4000');
  });

  it.each(cases)('$name: invalid submit은 write 없이 시각 summary와 첫 field로 연결된다', async (entry) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderWithClient(entry.render(onSubmit));
    const firstField = screen.getByRole('textbox', { name: entry.firstFieldName });
    const submit = screen.getByRole('button', { name: entry.submitName });

    await user.click(submit);

    await waitFor(() => expect(firstField).toHaveFocus());
    expect(firstField).toHaveAttribute('aria-required', 'true');
    expect(firstField).toHaveAttribute('aria-invalid', 'true');
    if (entry.maxLength) expect(firstField).toHaveAttribute('maxlength', entry.maxLength);
    const summary = document.querySelector('[data-form-error-summary="true"]');
    expect(summary).toHaveTextContent(/입력 오류/);
    expect(summary?.querySelector('button')).not.toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each(cases)('$name: server field 오류를 inline summary와 해당 field로 연결한다', async (entry) => {
    const user = userEvent.setup();
    const message = `${entry.name} 서버 필드 오류`;
    const error = {
      response: { data: { errors: [{ field: entry.serverField, message }] } },
    };
    const onSubmit = vi.fn().mockRejectedValue(error);
    renderWithClient(entry.renderValid(onSubmit));
    entry.prepareValid?.();
    const target = screen.getByRole('textbox', { name: entry.serverFieldName });

    await user.click(screen.getByRole('button', { name: entry.submitName }));

    expect(await screen.findByText(message)).toBeVisible();
    await waitFor(() => expect(target).toHaveFocus());
    expect(target).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('[data-form-error-summary="true"] button')).not.toBeNull();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each(cases)(
    '$name: 저장 중 같은 tick의 중복 submit을 한 번만 전송하고 버튼을 잠근다',
    async (entry) => {
      const pending = deferred();
      const onSubmit = vi.fn().mockReturnValue(pending.promise);
      renderWithClient(entry.renderValid(onSubmit));
      const submit = screen.getByRole('button', { name: entry.submitName });
      const form = submit.closest('form');
      expect(form).not.toBeNull();

      act(() => {
        fireEvent.submit(form!);
        fireEvent.submit(form!);
      });

      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
      expect(submit).toBeDisabled();

      await act(async () => pending.resolve());
      await waitFor(() => expect(submit).not.toBeDisabled());
    },
  );

  it.each([
    {
      name: 'DepartmentForm',
      render: (onSubmit: () => Promise<void>, onCancel: () => void) => (
        <DepartmentForm
          mode="create"
          initialData={{ ognzNm: '보존할 부서' }}
          onSubmit={onSubmit}
          onCancel={onCancel}
          externalBusy
        />
      ),
      submitName: /부서 등록/,
    },
    {
      name: 'UserManageForm',
      render: (onSubmit: () => Promise<void>, onCancel: () => void) => (
        <UserManageForm
          mode="edit"
          initialData={{ userId: 'user_01', userNm: '보존할 사용자' }}
          departments={[]}
          onSubmit={onSubmit}
          onCancel={onCancel}
          externalBusy
        />
      ),
      submitName: /정보 수정/,
    },
  ])('$name: externalBusy는 submit/cancel을 막되 비개시 submit을 busy로 표시하지 않는다', async (entry) => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    renderWithClient(entry.render(onSubmit, onCancel));
    const submit = screen.getByRole('button', { name: entry.submitName });
    const cancel = screen.getByRole('button', { name: '취소' });

    expect(submit).toBeDisabled();
    expect(submit).not.toHaveAttribute('aria-busy');
    expect(cancel).toBeDisabled();
    fireEvent.submit(submit.closest('form')!);
    submit.click();
    cancel.click();

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'DepartmentForm',
      field: 'ognzNm',
      message: '이미 사용 중인 부서명입니다.',
      value: '보존할 부서',
      fieldName: /부서 명칭/,
      submitName: /부서 등록/,
      pendingName: '부서 등록 중…',
      render: (onSubmit: () => Promise<void>, onCancel: () => void) => (
        <DepartmentForm
          mode="create"
          initialData={{ ognzNm: '보존할 부서' }}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      ),
    },
    {
      name: 'UserManageForm',
      field: 'userNm',
      message: '이미 사용 중인 사용자명입니다.',
      value: '보존할 사용자',
      fieldName: /사용자 성함/,
      submitName: /정보 수정/,
      pendingName: '사용자 수정 중…',
      render: (onSubmit: () => Promise<void>, onCancel: () => void) => (
        <UserManageForm
          mode="edit"
          initialData={{ userId: 'user_01', userNm: '보존할 사용자' }}
          departments={[]}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      ),
    },
  ])('$name: deferred structured field 오류 뒤 입력값·summary·cancel을 보존한다', async (entry) => {
    const pending = deferred();
    const onSubmit = vi.fn().mockReturnValue(pending.promise);
    const onCancel = vi.fn();
    renderWithClient(<section role="dialog">{entry.render(onSubmit, onCancel)}</section>);
    const field = screen.getByRole('textbox', { name: entry.fieldName });
    const submit = screen.getByRole('button', { name: entry.submitName });
    const cancel = screen.getByRole('button', { name: '취소' });

    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    // [2026-11-15] 대기 라벨은 대상을 밝힌다(대상 없는 '처리 중…' 은 lint 가 막는다).
    expect(screen.getByRole('button', { name: new RegExp(entry.pendingName) })).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toBeDisabled();

    await act(async () => pending.reject({
      response: { data: { errors: [{ field: entry.field, message: entry.message }] } },
    }));

    expect(await screen.findByText(entry.message)).toBeVisible();
    expect(field).toHaveValue(entry.value);
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(entry.message);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(cancel).toBeEnabled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  /*
   * 저장 중 잠금(isPending)이 풀리는 커밋보다 초점 시도가 먼저 와도 서버 오류 칸으로 가야 한다. jsdom 의 requestAnimationFrame 은
   * 약 16ms 뒤에 돌아 잠금 해제 커밋이 늘 먼저이므로, 동기로 당겨야 잠금만 걸고 커밋 뒤 재적용이 없는 구현이 붉어진다.
   * 부모는 UserOrgHubClient 처럼 저장 중 isPending 을 켜고, 필드 오류를 다시 던지기 전에 finally 에서 끈다.
   */
  it('UserManageForm: 잠금이 풀리는 커밋 전에 초점을 시도해도 서버 필드 오류 칸으로 간다', async () => {
    const pending = deferred();
    function PendingUserForm() {
      const [isPending, setIsPending] = useState(false);
      return (
        <UserManageForm
          mode="edit"
          initialData={{ userId: 'user_01', userNm: '보존할 사용자' }}
          departments={[]}
          isPending={isPending}
          onSubmit={async () => {
            setIsPending(true);
            try {
              await pending.promise;
            } finally {
              setIsPending(false);
            }
          }}
          onCancel={vi.fn()}
        />
      );
    }
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(performance.now());
      return 0;
    });
    try {
      renderWithClient(<PendingUserForm />);
      const field = screen.getByRole('textbox', { name: /사용자 성함/ });

      fireEvent.click(screen.getByRole('button', { name: /정보 수정/ }));
      expect(await screen.findByRole('button', { name: /사용자 수정 중/ })).toHaveAttribute('aria-busy', 'true');

      // act 로 감싸지 않는다 — act 는 잠금 해제를 초점 시도보다 먼저 밀어 넣어 이 경합을 지운다.
      pending.reject({
        response: { data: { errors: [{ field: 'userNm', message: '이미 사용 중인 사용자명입니다.' }] } },
      });

      expect(await screen.findByText('이미 사용 중인 사용자명입니다.')).toBeVisible();
      await waitFor(() => expect(field).toHaveFocus());
    } finally {
      raf.mockRestore();
    }
  });
});
