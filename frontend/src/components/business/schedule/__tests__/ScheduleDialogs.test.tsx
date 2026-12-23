import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleCreateDialog } from '../ScheduleCreateDialog';
import { ScheduleEditDialog } from '../ScheduleEditor';

/** 등록 창과 수정 창의 저장 — 한 번만 보내고, 보내는 동안 잠그고, 실패하면 창과 입력을 남긴다. */
const mocks = vi.hoisted(() => ({ createDeptSchedule: vi.fn(), updateDeptSchedule: vi.fn(), toast: vi.fn(), confirm: vi.fn() }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }), useOptionalAuth: () => null }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  createDeptSchedule: mocks.createDeptSchedule,
  updateDeptSchedule: mocks.updateDeptSchedule,
  deleteDeptSchedule: vi.fn(),
  getDeptSchedule: vi.fn(),
}));

const NAME_ERROR = { response: { data: { errors: [{ field: 'schdlNm', message: '쓸 수 없는 일정명입니다.' }] } } };
const CONFLICT = Object.assign(new Error('conflict'), { isAxiosError: true, response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
const EDITING = { schdlSn: 7, version: 4, schdlSeCd: '2', schdlDeptId: 'D1', schdlNm: '회의', schdlCn: '', schdlBgngYmd: '20261224', schdlEndYmd: '20261224' };
const nameBox = () => screen.getByRole('textbox', { name: /일정명/ });

describe('일정 등록·수정 창', () => {
  beforeEach(() => vi.resetAllMocks());

  it('ScheduleCreateDialog 는 한 번만 보내고, 실패하면 창과 입력을 남긴다', async () => {
    let rejectCreate!: (reason: unknown) => void;
    mocks.createDeptSchedule.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectCreate = reject; }));
    const onClose = vi.fn();
    render(<ScheduleCreateDialog defaultYmd="20261224" onClose={onClose} onCreated={vi.fn()} />);
    fireEvent.change(nameBox(), { target: { value: '새 회의' } });
    const save = screen.getByRole('button', { name: '일정 등록' });

    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(mocks.createDeptSchedule).toHaveBeenCalledTimes(1));
    expect(mocks.createDeptSchedule).toHaveBeenCalledWith(expect.objectContaining({ schdlNm: '새 회의', schdlBgngYmd: '20261224' }));
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectCreate(NAME_ERROR));

    expect(await screen.findAllByText('쓸 수 없는 일정명입니다.')).not.toHaveLength(0);
    expect(nameBox()).toHaveValue('새 회의');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ScheduleCreateDialog 는 저장하면 묻지 않고 닫고 화면을 다시 읽는다', async () => {
    mocks.createDeptSchedule.mockResolvedValue(9);
    const onClose = vi.fn();
    const onCreated = vi.fn().mockResolvedValue(undefined);
    render(<ScheduleCreateDialog defaultYmd="20261224" onClose={onClose} onCreated={onCreated} />);
    fireEvent.change(nameBox(), { target: { value: '새 회의' } });

    fireEvent.click(screen.getByRole('button', { name: '일정 등록' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('ScheduleEditDialog 는 연 버전으로 한 번만 보내고, 먼저 바뀌었으면 화면을 다시 읽되 창과 입력을 남긴다', async () => {
    let rejectUpdate!: (reason: unknown) => void;
    mocks.updateDeptSchedule.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectUpdate = reject; }));
    const editor = { editing: EDITING, departmentOnly: false, closeEdit: vi.fn(), onChanged: vi.fn().mockResolvedValue(undefined) };
    render(<ScheduleEditDialog editor={editor} />);
    fireEvent.change(nameBox(), { target: { value: '고친 회의' } });
    const save = screen.getByRole('button', { name: '일정 수정' });

    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(mocks.updateDeptSchedule).toHaveBeenCalledTimes(1));
    expect(mocks.updateDeptSchedule).toHaveBeenCalledWith(7, expect.objectContaining({ schdlNm: '고친 회의', version: 4 }));
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectUpdate(CONFLICT));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    expect(editor.onChanged).toHaveBeenCalledTimes(1);
    expect(editor.closeEdit).not.toHaveBeenCalled();
    expect(nameBox()).toHaveValue('고친 회의');
  });
});
