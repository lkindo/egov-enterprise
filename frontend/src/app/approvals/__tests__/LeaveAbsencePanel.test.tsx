import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalKeys } from '@/queries/approval-query-options';
import { LeaveAbsencePanel } from '../LeaveAbsencePanel';

const mocks = vi.hoisted(() => ({ endLeaveAbsence: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/user/approval/ApprovalUserService', () => ({ approvalUserService: mocks }));

const { endLeaveAbsence } = mocks;

function show() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  render(<QueryClientProvider client={client}><LeaveAbsencePanel ifmlAtrzSn={41} disabled={false} /></QueryClientProvider>);
  return invalidate;
}
const button = () => screen.getByRole('button', { name: '부재 표시 거두기' });

describe('휴가의 부재 표시', () => {
  beforeEach(() => { for (const mock of Object.values(mocks)) mock.mockReset(); });

  it('남는 것을 먼저 말하고, 확인한 뒤에만 한 번 거둔다', async () => {
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    endLeaveAbsence.mockResolvedValue(undefined);
    const invalidate = show();

    fireEvent.click(button());
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
    expect(mocks.confirm.mock.calls[0]![0].message).toMatch(/되돌릴 수 없습니다.*결재 문서.*대리결재 지정은 바뀌지 않습니다/);
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(endLeaveAbsence).not.toHaveBeenCalled();

    fireEvent.click(button());
    fireEvent.click(button());
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('부재 표시를 거두었습니다.', 'success'));
    expect(endLeaveAbsence).toHaveBeenCalledTimes(1);
    expect(endLeaveAbsence).toHaveBeenCalledWith(41);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: approvalKeys.detail(41) });
  });

  it('거두는 동안 다시 누르지 못하고, 관리자가 먼저 끝내 거절되면 까닭을 알리고 문서를 다시 읽는다', async () => {
    mocks.confirm.mockResolvedValue(true);
    let answer = () => {};
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    endLeaveAbsence.mockImplementation(() => answered.then(() => Promise.reject(refusal)));
    const refusal = { response: { status: 409, data: { code: 'C014', message: '거둘 부재 표시가 없습니다. 화면을 새로고침해 주세요.' } } };
    const invalidate = show();
    fireEvent.click(button());
    const busy = await screen.findByRole('button', { name: '거두는 중…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    answer();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('거둘 부재 표시가 없습니다'), 'error'));
    expect(endLeaveAbsence).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: approvalKeys.detail(41) });
  });
});
