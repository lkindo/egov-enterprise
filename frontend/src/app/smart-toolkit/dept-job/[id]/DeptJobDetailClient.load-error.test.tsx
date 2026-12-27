import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 상세를 불러오지 못한 이유를 나눠 말한다 — 일시적 실패를 '삭제됨'으로 보이면 사용자가 다시 시도하지 않는다. */
const mocks = vi.hoisted(() => ({ getDeptJob: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => '/smart-toolkit/dept-job/1',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/services/business/user/MenuService', () => ({ menuService: { getHeadMenus: async () => [] } }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { permissions: ['DEPT_JOB_UPDATE'], authorizationVersion: 'v1' } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/contexts/UnsavedChangesContext', () => ({ useUnsavedChanges: () => {} }));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn(), error: vi.fn(), success: vi.fn() }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => vi.fn() }));
vi.mock('@/app/components/ui/user-picker', () => ({ UserPicker: () => null }));
vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: { getDeptJob: mocks.getDeptJob, updateDeptJob: vi.fn(), deleteDeptJob: vi.fn(), reassignDeptJob: vi.fn() },
}));

import DeptJobDetailClient from './DeptJobDetailClient';

function renderDetail() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DeptJobDetailClient deptTaskSn={7} />
    </QueryClientProvider>,
  );
}

describe('DeptJobDetailClient load failure', () => {
  beforeEach(() => vi.clearAllMocks());

  it('404 는 찾을 수 없다고 말하고 다시 시도를 권하지 않는다', async () => {
    mocks.getDeptJob.mockRejectedValue({ response: { status: 404 } });
    renderDetail();
    expect(await screen.findByRole('heading', { name: /업무를 찾을 수 없습니다/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
  });

  it('403 은 권한이 없다고 말한다', async () => {
    mocks.getDeptJob.mockRejectedValue({ response: { status: 403 } });
    renderDetail();
    expect(await screen.findByRole('heading', { name: '이 업무를 볼 권한이 없습니다.' })).toBeInTheDocument();
    expect(screen.queryByText(/찾을 수 없습니다/)).toBeNull();
  });

  it('연결 실패·서버 오류는 삭제됐다고 말하지 않고 다시 불러오기를 준다', async () => {
    mocks.getDeptJob
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ deptTaskSn: 7, deptTaskNm: '다시 불러온 업무', editable: false, deletable: false, reassignable: false, version: 1 });
    renderDetail();

    expect(await screen.findByRole('heading', { name: /업무를 불러오지 못했습니다/ })).toBeInTheDocument();
    expect(screen.queryByText(/찾을 수 없습니다/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.getByText('다시 불러온 업무')).toBeInTheDocument());
    expect(mocks.getDeptJob).toHaveBeenCalledTimes(2);
  });
});
