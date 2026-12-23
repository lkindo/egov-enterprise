import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/business/user/deptJob/DeptJobUserService', () => ({
  deptJobUserService: { getDeptJobBoxes: vi.fn().mockResolvedValue({ list: [], total: 0 }) },
}));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn(), error: vi.fn(), success: vi.fn() }) }));

import { DeptJobForm } from '../DeptJobForm';

const onSubmit = vi.fn();
const setup = (ddlnYmd?: string | null) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DeptJobForm
        mode="edit"
        initialData={{ deptTaskSn: 7, deptTaskNm: '예산 점검', prrtyRnk: '2', ddlnYmd }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return { user: userEvent.setup(), deadline: screen.getByLabelText('마감일') as HTMLInputElement };
};
const save = () => fireEvent.click(screen.getByRole('button', { name: '수정 저장' }));

describe('업무 양식의 마감일', () => {
  beforeEach(() => { onSubmit.mockReset().mockResolvedValue(undefined); });

  it('저장된 마감일을 보이고 손대지 않은 저장은 그 값을 그대로 돌려보낸다', async () => {
    const { deadline } = setup('20261231');
    expect(deadline).toHaveValue('2026-12-31');
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ ddlnYmd: '20261231' })));
  });

  it('고른 날짜는 저장 형식으로 바꿔 보낸다', async () => {
    const { deadline } = setup(null);
    expect(screen.queryByRole('button', { name: '마감일 지우기' })).toBeNull();
    fireEvent.change(deadline, { target: { value: '2027-01-05' } });
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ ddlnYmd: '20270105' })));
  });

  it('지우면 생략이 아니라 빈 문자열을 보낸다 — 서버는 생략을 유지로 읽는다', async () => {
    const { user, deadline } = setup('20261231');
    await user.click(screen.getByRole('button', { name: '마감일 지우기' }));
    expect(deadline).toHaveValue('');
    expect(deadline).toHaveFocus();
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ ddlnYmd: '' })));
  });

  it('저장하는 동안에는 이번 저장에 실리지 않을 마감일을 받지 않는다', async () => {
    let finish!: () => void;
    onSubmit.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const { deadline } = setup('20261231');
    const clear = screen.getByRole('button', { name: '마감일 지우기' });
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(deadline).toHaveAttribute('readonly');
    expect(clear).toBeDisabled();

    await act(async () => finish());
    expect(deadline).not.toHaveAttribute('readonly');
    expect(clear).toBeEnabled();
  });

  it('연도를 치는 도중의 값을 덮어쓰지 않고, 그대로 저장하려 하면 막는다', async () => {
    const { deadline } = setup(null);
    fireEvent.change(deadline, { target: { value: '0002-01-05' } });
    expect(deadline).toHaveValue('0002-01-05');
    save();
    expect((await screen.findAllByText(/마감일은 실제로 있는 날짜로 입력해 주세요/)).length).toBeGreaterThan(0);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // 네이티브 날짜 칸은 일부 구간만 채우면 value 가 '' 이고 validity.badInput 만 참이다.
  it('일부 구간만 채운 날짜는 마감일을 지우는 저장으로 보내지 않는다', async () => {
    const { deadline } = setup('20261231');
    fireEvent.change(deadline, { target: { value: '' } });
    Object.defineProperty(deadline, 'validity', { configurable: true, value: { badInput: true } });
    save();
    expect((await screen.findAllByText(/마감일은 실제로 있는 날짜로 입력해 주세요/)).length).toBeGreaterThan(0);
    expect(onSubmit).not.toHaveBeenCalled();

    Object.defineProperty(deadline, 'validity', { configurable: true, value: { badInput: false } });
    fireEvent.change(deadline, { target: { value: '2027-01-05' } });
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ ddlnYmd: '20270105' })));
  });
});
