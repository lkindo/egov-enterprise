import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleCreateDialog } from '../ScheduleCreateDialog';
import { ScheduleDeleteDialog, ScheduleEditDialog } from '../ScheduleEditor';

/** 등록 창과 수정 창의 저장 — 한 번만 보내고, 보내는 동안 잠그고, 실패하면 창과 입력을 남긴다. */
const mocks = vi.hoisted(() => ({
  createDeptSchedule: vi.fn(), updateDeptSchedule: vi.fn(), updateFollowing: vi.fn(), deleteDeptSchedule: vi.fn(), deleteFollowing: vi.fn(),
  toast: vi.fn(), confirm: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }), useOptionalAuth: () => null }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/services/business/schedule/deptScheduleService', () => ({
  createDeptSchedule: mocks.createDeptSchedule,
  updateDeptSchedule: mocks.updateDeptSchedule,
  updateFollowingDeptSchedules: mocks.updateFollowing,
  deleteDeptSchedule: mocks.deleteDeptSchedule,
  deleteFollowingDeptSchedules: mocks.deleteFollowing,
  getDeptSchedule: vi.fn(),
}));

const NAME_ERROR = { response: { data: { errors: [{ field: 'schdlNm', message: '쓸 수 없는 일정명입니다.' }] } } };
const CONFLICT = Object.assign(new Error('conflict'), { isAxiosError: true, response: { status: 409, data: { message: '다른 사용자가 먼저 수정했습니다.' } } });
const EDITING = { schdlSn: 7, version: 4, schdlSeCd: '2', schdlDeptId: 'D1', schdlNm: '회의', schdlCn: '', schdlBgngYmd: '20261224', schdlEndYmd: '20261224' };
const ALIKE = { schdlSn: 8, version: 0, schdlBgngYmd: '20261231', schdlBgngHm: '1400', sameContents: true };
const DIFFERENT = { schdlSn: 9, version: 2, schdlBgngYmd: '20270107', sameContents: false };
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

  it('ScheduleEditDialog 는 내용이 같은 이후 회차만 함께 고치고, 다른 회차는 남긴다고 알린다', async () => {
    mocks.updateFollowing.mockResolvedValue(undefined);
    const editor = { editing: { ...EDITING, following: [ALIKE, DIFFERENT] }, departmentOnly: false, closeEdit: vi.fn(), onChanged: vi.fn().mockResolvedValue(undefined) };
    render(<ScheduleEditDialog editor={editor} />);
    expect(screen.getByRole('radio', { name: '이 일정만' })).toBeChecked();
    expect(screen.getByText(/2026-12-31 \(목\)\. .*내용이 다른 1건은 바꾸지 않습니다/)).toBeVisible();

    fireEvent.click(screen.getByRole('radio', { name: '내용이 같은 이후 일정 1건도 함께' }));
    fireEvent.change(nameBox(), { target: { value: '고친 회의' } });
    fireEvent.click(screen.getByRole('button', { name: '일정 수정' }));

    await waitFor(() => expect(mocks.updateFollowing).toHaveBeenCalledWith(7, expect.objectContaining({ schdlNm: '고친 회의', version: 4 }), [ALIKE]));
    expect(mocks.updateDeptSchedule).not.toHaveBeenCalled();
    await waitFor(() => expect(editor.closeEdit).toHaveBeenCalledTimes(1));
  });

  it('ScheduleEditDialog 는 함께 고칠 회차가 없으면 묻지 않는다', () => {
    const editor = { editing: { ...EDITING, following: [DIFFERENT] }, departmentOnly: false, closeEdit: vi.fn(), onChanged: vi.fn() };
    render(<ScheduleEditDialog editor={editor} />);
    expect(screen.queryByRole('radio', { name: '이 일정만' })).not.toBeInTheDocument();
  });

  it('ScheduleDeleteDialog 는 지울 날짜를 모두 보이고 한 번만 지우며, 실패하면 창을 남긴다', async () => {
    let rejectDelete!: (reason: unknown) => void;
    mocks.deleteFollowing.mockReturnValueOnce(new Promise<void>((_, reject) => { rejectDelete = reject; }));
    const editor = { removing: { ...EDITING, following: [ALIKE, DIFFERENT] }, closeRemove: vi.fn(), onChanged: vi.fn(), onDeleted: vi.fn().mockResolvedValue(undefined) };
    render(<ScheduleDeleteDialog editor={editor} />);
    expect(screen.queryByRole('list', { name: '삭제할 일정' })).not.toBeInTheDocument();
    expect(screen.getByText(/'회의' 2026-12-24 \(목\) 종일 일정을 삭제합니다/), '이 일정만 지울 때도 언제인지 보인다').toBeVisible();

    fireEvent.click(screen.getByRole('radio', { name: '이후 일정 2건도 함께' }));
    expect(within(screen.getByRole('list', { name: '삭제할 일정' })).getAllByRole('listitem').map((item) => item.textContent))
      .toEqual(['2026-12-24 (목) 종일', '2026-12-31 (목) 14:00', '2027-01-07 (목) 종일 · 내용이 다름']);
    const remove = screen.getByRole('button', { name: '3건 삭제' });
    act(() => { fireEvent.click(remove); fireEvent.click(remove); });

    expect(mocks.deleteFollowing).toHaveBeenCalledTimes(1);
    expect(mocks.deleteFollowing).toHaveBeenCalledWith(7, 4, [ALIKE, DIFFERENT]);
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    await act(async () => rejectDelete(new Error('일정 삭제 서버 오류')));
    expect(mocks.toast).toHaveBeenCalledWith('일정 삭제 서버 오류', 'error');
    expect(editor.closeRemove).not.toHaveBeenCalled();
    expect(remove).toBeEnabled();

    fireEvent.click(screen.getByRole('radio', { name: '이 일정만' }));
    mocks.deleteDeptSchedule.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(editor.onDeleted).toHaveBeenCalledTimes(1));
    expect(mocks.deleteDeptSchedule).toHaveBeenCalledWith(7, 4);
  });

  it.each([
    ['수정', ScheduleEditDialog, 'editing'], ['삭제', ScheduleDeleteDialog, 'removing'],
  ] as const)('%s 창이 저절로 닫혔다가 다른 일정으로 열리면 이 일정만으로 시작한다', (_, Dialog, slot) => {
    const editor = { editing: null, removing: null, departmentOnly: false, closeEdit: vi.fn(), closeRemove: vi.fn(), onChanged: vi.fn(), onDeleted: vi.fn() };
    const first = { ...EDITING, following: [ALIKE] };
    const { rerender } = render(<Dialog editor={{ ...editor, [slot]: first }} />);
    fireEvent.click(screen.getAllByRole('radio')[1]!);
    expect(screen.getAllByRole('radio')[1]).toBeChecked();

    rerender(<Dialog editor={editor} />);
    rerender(<Dialog editor={{ ...editor, [slot]: { ...first, schdlSn: 70 } }} />);

    expect(screen.getByRole('radio', { name: '이 일정만' })).toBeChecked();
  });

  it('함께 바꾸는 선택지는 무엇이 바뀌는지를 설명으로 읽어 준다', () => {
    const editor = { editing: { ...EDITING, following: [ALIKE, DIFFERENT] }, departmentOnly: false, closeEdit: vi.fn(), onChanged: vi.fn() };
    render(<ScheduleEditDialog editor={editor} />);
    expect(screen.getByRole('radio', { name: '내용이 같은 이후 일정 1건도 함께' })).toHaveAccessibleDescription(/내용이 다른 1건은 바꾸지 않습니다/);
  });

  it('ScheduleDeleteDialog 는 보여 준 회차가 그 사이 바뀌었으면 닫고 다시 읽게 한다', async () => {
    mocks.deleteFollowing.mockRejectedValue(CONFLICT);
    const editor = { removing: { ...EDITING, following: [ALIKE] }, closeRemove: vi.fn(), onChanged: vi.fn().mockResolvedValue(undefined), onDeleted: vi.fn() };
    render(<ScheduleDeleteDialog editor={editor} />);
    fireEvent.click(screen.getByRole('radio', { name: '이후 일정 1건도 함께' }));
    fireEvent.click(screen.getByRole('button', { name: '2건 삭제' }));

    await waitFor(() => expect(editor.onChanged).toHaveBeenCalledTimes(1));
    expect(editor.closeRemove).toHaveBeenCalledTimes(1);
    expect(editor.onDeleted).not.toHaveBeenCalled();
  });
});
