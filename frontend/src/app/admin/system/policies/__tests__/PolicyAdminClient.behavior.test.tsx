import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PolicyAdminClient from '../PolicyAdminClient';

vi.unmock('@/components/ui/dialog');

const mocks = vi.hoisted(() => ({
  getPolicies: vi.fn(),
  getPolicy: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  toast: vi.fn(),
  permissions: ['POLICY_READ', 'POLICY_UPDATE'],
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { authorizationVersion: 'test-v1', permissions: mocks.permissions } }) }));

vi.mock('next/dynamic', () => ({
  default: () => function TestEditor({ value, onChange, ...props }: {
    value: string;
    onChange: (value: string) => void;
    className?: string;
    id?: string;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean;
    'aria-required'?: boolean;
  }) {
    return <textarea {...props} value={value} onChange={(event) => onChange(event.target.value)} />;
  },
}));
vi.mock('@/services/foundation/system/PolicyAdminService', () => ({
  policyAdminService: {
    getPolicies: (...args: unknown[]) => mocks.getPolicies(...args),
    getPolicy: (...args: unknown[]) => mocks.getPolicy(...args),
    updatePolicy: (...args: unknown[]) => mocks.update(...args),
    createPolicy: (...args: unknown[]) => mocks.create(...args),
  },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/patterns/work-list-page', () => ({
  WorkListPage: ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => (
    <main><h1>{title}</h1>{actions}{children}</main>
  ),
}));
vi.mock('@/app/components/ui/standard-data-table', () => ({
  StandardDataTable: ({ columns, data }: {
    columns: Array<{ accessor: (item: Record<string, unknown>) => ReactNode }>;
    data: Array<Record<string, unknown>>;
  }) => <div>{data.map((item, row) => columns.map((column, index) => (
    <div key={`${row}-${index}`}>{column.accessor(item)}</div>
  )))}</div>,
}));
const policy = {
  plcyTypeCd: 'PRIVACY',
  plcyTtl: '개인정보 처리방침',
  plcyCn: '<p>기존 정책 내용</p>',
  version: 0,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => { resolve = nextResolve; reject = nextReject; });
  return { promise, resolve, reject };
}

function renderClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PolicyAdminClient />
    </QueryClientProvider>,
  );
}

describe('PolicyAdminClient validation behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPolicies.mockResolvedValue([policy]);
    mocks.getPolicy.mockResolvedValue({ ...policy, mdfcnDt: '2026-11-28T09:00:00', lastMdfrId: 'admin01' });
    mocks.permissions = ['POLICY_READ', 'POLICY_UPDATE'];
    mocks.create.mockResolvedValue(undefined);
    mocks.update.mockResolvedValue(undefined);
  });

  it('빈 목록에서 유형 코드·제목·내용으로 첫 정책을 등록하고 다시 조회한다', async () => {
    mocks.getPolicies.mockResolvedValueOnce([]).mockResolvedValueOnce([policy]);
    renderClient();
    await waitFor(() => expect(mocks.getPolicies).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '새 정책 등록' }));
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 유형 코드/ }), { target: { value: 'PRIVACY' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 제목/ }), { target: { value: policy.plcyTtl } });
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 내용/ }), { target: { value: policy.plcyCn } });
    fireEvent.click(screen.getByRole('button', { name: '정책 등록하기' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith('PRIVACY', {
      plcyTtl: policy.plcyTtl, plcyCn: policy.plcyCn,
    }));
    expect(mocks.update).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: '개인정보 처리방침 정책 수정' })).toBeVisible();
  });

  it('저장 후 새 목록이 보이면 늦은 최초 조회가 그 목록을 덮어쓰지 않는다', async () => {
    const initialRequest = deferred<Array<typeof policy>>();
    const savedPolicy = { ...policy, plcyTtl: '저장된 최신 정책', plcyCn: '<p>저장된 최신 본문</p>' };
    mocks.getPolicies.mockReturnValueOnce(initialRequest.promise).mockResolvedValueOnce([savedPolicy]);
    renderClient();
    await waitFor(() => expect(mocks.getPolicies).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '새 정책 등록' }));
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 유형 코드/ }), { target: { value: 'PRIVACY' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 제목/ }), { target: { value: savedPolicy.plcyTtl } });
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 내용/ }), { target: { value: savedPolicy.plcyCn } });
    fireEvent.click(screen.getByRole('button', { name: '정책 등록하기' }));
    await waitFor(() => expect(mocks.getPolicies).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: '저장된 최신 정책 정책 수정' })).toBeVisible();

    await act(async () => { initialRequest.resolve([policy]); });

    expect(screen.getByRole('button', { name: '저장된 최신 정책 정책 수정' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '개인정보 처리방침 정책 수정' })).toBeNull();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('화면을 떠난 뒤 이전 정책 조회가 실패해도 오류 알림을 띄우지 않는다', async () => {
    const request = deferred<Array<typeof policy>>();
    mocks.getPolicies.mockReturnValueOnce(request.promise);
    const view = renderClient();
    await waitFor(() => expect(mocks.getPolicies).toHaveBeenCalledTimes(1));

    view.unmount();
    await act(async () => { request.reject(new Error('late failure')); });

    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('새 유형의 형식 오류를 막고 중복 응답 뒤 입력을 보존한다', async () => {
    mocks.getPolicies.mockResolvedValue([]);
    mocks.create.mockRejectedValueOnce(new Error('duplicate'));
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '새 정책 등록' }));
    const code = screen.getByRole('textbox', { name: /^정책 유형 코드/ });
    fireEvent.change(code, { target: { value: 'privacy' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 제목/ }), { target: { value: '새 정책' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 내용/ }), { target: { value: '본문' } });
    fireEvent.click(screen.getByRole('button', { name: '정책 등록하기' }));
    expect(await screen.findByText('정책 유형 코드는 영대문자·숫자·밑줄만 사용할 수 있습니다.')).toBeVisible();
    expect(mocks.create).not.toHaveBeenCalled();
    fireEvent.change(code, { target: { value: 'PRIVACY' } });
    fireEvent.click(screen.getByRole('button', { name: '정책 등록하기' }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(code).toHaveValue('PRIVACY');
    expect(screen.getByRole('textbox', { name: /^정책 제목/ })).toHaveValue('새 정책');
    expect(screen.getByRole('button', { name: '정책 등록하기' })).toBeEnabled();
  });

  it('정책 읽기 권한만 있으면 상세 조회만 보이고 생성·수정 동작을 표시하지 않는다', async () => {
    mocks.permissions = ['POLICY_READ'];
    renderClient();
    expect(await screen.findByText('PRIVACY')).toBeVisible();
    expect(screen.getByRole('button', { name: '개인정보 처리방침 정책 상세' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '새 정책 등록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '개인정보 처리방침 정책 수정' })).toBeNull();
  });

  it('정책 상세의 내용과 변경 이력을 읽고 닫으면 상세 버튼으로 돌아간다', async () => {
    mocks.getPolicy.mockResolvedValueOnce({
      ...policy,
      plcyCn: '<p>상세 미리보기 본문</p><style>body{display:none}</style><a href="https://evil.test" style="position:fixed;inset:0">위장</a><form><input name="pw"></form><script>alert(1)</script>',
      mdfcnDt: '2026-11-28T09:00:00',
      lastMdfrId: 'admin01',
    });
    renderClient();
    const opener = await screen.findByRole('button', { name: '개인정보 처리방침 정책 상세' });
    opener.focus();
    fireEvent.click(opener);

    await waitFor(() => expect(mocks.getPolicy).toHaveBeenCalledWith('PRIVACY'));
    expect(await screen.findByText('버전: 0')).toBeVisible();
    expect(screen.getByText('최종 변경: 2026-11-28 09:00')).toBeVisible();
    expect(screen.getByText('수정자: admin01')).toBeVisible();
    expect(screen.getByText('상세 미리보기 본문')).toBeVisible();
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('script')).toBeNull();
    expect(dialog.querySelector('style')).toBeNull();
    expect(dialog.querySelector('form')).toBeNull();
    expect(dialog.querySelector('input[name="pw"]')).toBeNull();
    expect(screen.getByRole('link', { name: '위장' })).not.toHaveAttribute('style');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('invalid 수정 요청을 write하지 않고 summary와 첫 필드로 연결한다', async () => {
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '개인정보 처리방침 정책 수정' }));
    const title = screen.getByRole('textbox', { name: /^정책 제목/ });
    fireEvent.change(title, { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: '변경 사항 반영하기' }));

    expect(await screen.findByText('정책 제목을 입력해 주세요.')).toBeVisible();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(title).toHaveAttribute('aria-required', 'true');
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelector('[data-form-error-summary="true"]')).toHaveTextContent(/입력 오류/);
    await waitFor(() => expect(title).toHaveFocus());
  });

  it('structured server field 오류를 inline으로 표시하고 수정값과 모달을 보존한다', async () => {
    const message = '정책 제목이 현재 버전과 충돌합니다.';
    mocks.update.mockRejectedValueOnce({
      response: { data: { errors: [{ field: 'plcyTtl', message }] } },
    });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '개인정보 처리방침 정책 수정' }));
    const title = screen.getByRole('textbox', { name: /^정책 제목/ });
    fireEvent.change(title, { target: { value: '사용자가 수정한 정책 제목' } });

    fireEvent.click(screen.getByRole('button', { name: '변경 사항 반영하기' }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(title).toHaveValue('사용자가 수정한 정책 제목');
    expect(title).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByRole('button', { name: '변경 사항 반영하기' })).toBeInTheDocument();
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('[2026-11-25 V2_155] 수정은 연 정책의 버전을 함께 보내고, 동시 수정 거절(409)은 서버 안내를 그대로 보이고 목록을 다시 읽는다', async () => {
    mocks.getPolicies.mockResolvedValue([{ ...policy, version: 4 }]);
    const conflict = '다른 사용자가 먼저 수정했습니다. 저장하지 않았으니 최신 내용을 다시 불러온 뒤 고쳐 주세요.';
    mocks.update.mockRejectedValueOnce({ response: { status: 409, data: { success: false, message: conflict } } });
    renderClient();
    fireEvent.click(await screen.findByRole('button', { name: '개인정보 처리방침 정책 수정' }));
    fireEvent.change(screen.getByRole('textbox', { name: /^정책 제목/ }), { target: { value: '고친 제목' } });
    const listReads = mocks.getPolicies.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: '변경 사항 반영하기' }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('PRIVACY',
      expect.objectContaining({ plcyTtl: '고친 제목', version: 4 })));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(conflict, 'error'));
    // 목록을 다시 읽는다 — 창을 닫고 다시 열면 지금 버전으로 고칠 수 있다.
    await waitFor(() => expect(mocks.getPolicies.mock.calls.length).toBe(listReads + 1));
    expect(screen.getByRole('textbox', { name: /^정책 제목/ })).toHaveValue('고친 제목');
  });
});
