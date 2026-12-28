import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as MeetingServiceModule from '@/services/business/meeting/meetingService';
import { MeetingEditor } from '../MeetingEditor';
import { failure, meeting, todo } from './meeting-fixture';

const mocks = vi.hoisted(() => ({ permissions: [] as string[], update: vi.fn(), upload: vi.fn(), toast: vi.fn(), picked: {} as object }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'writer', esntlId: 'USR_1', name: '김서기', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/user-picker', () => ({
  UserPicker: ({ isOpen, onSelect }: { isOpen: boolean; onSelect: (user: object) => void }) => (isOpen ? <button type="button" onClick={() => onSelect(mocks.picked)}>사람 고르기</button> : null),
}));
vi.mock('@/app/components/ui/attachment-file-list', () => ({
  AttachmentFileList: ({ onToggleClear }: { onToggleClear?: () => void }) => <button type="button" onClick={onToggleClear}>첨부 빼기</button>,
}));
vi.mock('@/app/components/ui/standard-file-uploader', () => ({
  StandardFileUploader: ({ onFilesChange }: { onFilesChange: (files: File[]) => void }) => <button type="button" onClick={() => onFilesChange([new File(['x'], 'note.txt')])}>파일 고르기</button>,
}));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { uploadFiles: mocks.upload } }));
vi.mock('@/services/business/meeting/meetingService', async (load) => ({ ...await load<typeof MeetingServiceModule>(), meetingService: { update: mocks.update } }));

const show = (value = meeting()) => {
  const onDone = vi.fn();
  const tree = (current: typeof value) => <QueryClientProvider client={client}><MeetingEditor meeting={value} latest={current} onDone={onDone} /></QueryClientProvider>;
  const client = new QueryClient();
  const { rerender } = render(tree(value));
  return { onDone, reread: (next: typeof value) => rerender(tree(next)) };
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const sent = () => mocks.update.mock.calls.at(-1)![1] as { version: number; attendeeIds: string[]; agendas: object[]; todos: object[]; atchFileSn: number | null };

beforeEach(() => {
  mocks.update.mockReset().mockResolvedValue(undefined);
  mocks.upload.mockReset();
  mocks.toast.mockReset();
  mocks.permissions = ['MTG_READ', 'MTG_UPDATE', 'FILE_UPLOAD'];
  mocks.picked = { esntlId: 'USR_3', userNm: '박참석', deptNm: '전산과' };
});

describe('회의록 편집기', () => {
  it('참석자·안건·할 일을 한 번에 저장하고, 안건의 순서를 바꾼 대로 보낸다', async () => {
    let finish!: () => void;
    mocks.update.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const { onDone } = show();
    press('참석자 추가');
    press('사람 고르기');
    press('안건 추가');
    type(/^안건 2 제목/, ' 인사 ');
    press('안건 2 위로');
    press('할 일 추가');
    fireEvent.change(screen.getByRole('textbox', { name: /^할 일 2/ }), { target: { value: '공지 올리기' } });
    fireEvent.change(screen.getByRole('combobox', { name: '할 일 2 담당자' }), { target: { value: 'USR_3' } });
    const save = screen.getByRole('button', { name: '저장' });
    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update).toHaveBeenCalledWith(7, {
      version: 3, mtgNm: '주간 회의', mtgYmd: '20261228', mtgBgngHm: '1000', mtgEndHm: '1100', mtgPlcNm: '3층 회의실', atchFileSn: null, attendeeIds: ['USR_2', 'USR_3'],
      agendas: [{ agndNm: '인사', agndCn: null }, { agndNm: '예산', agndCn: '원안대로 정한다.' }],
      todos: [{ mtgTodoSn: 11, todoNm: '견적 받기', picId: 'USR_2', ddlnYmd: '20270105' }, { mtgTodoSn: null, todoNm: '공지 올리기', picId: 'USR_3', ddlnYmd: null }],
    });
    expect(screen.getByLabelText(/^회의 제목/), '저장하는 동안 고친 내용은 함께 사라진다').toBeDisabled();
    expect(onDone).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('제목 없는 안건, 담당자 없는 할 일, 시작보다 이른 종료 시각은 보내지 않고 알려 준다', async () => {
    show();
    press('안건 추가');
    press('할 일 추가');
    fireEvent.change(screen.getByRole('textbox', { name: /^할 일 2/ }), { target: { value: '공지 올리기' } });
    type(/^종료 시각/, '09:00');
    press('저장');

    for (const message of ['안건 제목을 입력하세요.', '종료 시각은 시작 시각보다 늦어야 합니다.']) expect(await screen.findAllByText(new RegExp(message))).not.toHaveLength(0);
    type(/^종료 시각/, '11:00');
    type(/^안건 2 제목/, '인사');
    press('저장');
    expect(await screen.findAllByText(/할 일의 담당자를 고르세요\./)).not.toHaveLength(0);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('할 일을 맡은 참석자와 쓰는 사람 자신은 참석자 목록에서 막고 이유를 말한다', () => {
    show();
    press('이참석(총무과) 참석자에서 빼기');
    expect(mocks.toast).toHaveBeenLastCalledWith('할 일을 맡은 참석자입니다. 할 일의 담당자를 먼저 바꿔 주세요.', 'info');
    mocks.picked = { esntlId: 'USR_1', userNm: '김서기' };
    press('참석자 추가');
    press('사람 고르기');
    expect(mocks.toast).toHaveBeenLastCalledWith('회의록을 쓰는 사람은 참석자에 넣지 않아도 회의록을 봅니다.', 'info');
    expect(within(screen.getByRole('list', { name: '참석자 목록' })).getAllByRole('listitem')).toHaveLength(1);

    fireEvent.change(screen.getByRole('combobox', { name: '할 일 1 담당자' }), { target: { value: 'USR_1' } });
    press('이참석(총무과) 참석자에서 빼기');
    expect(screen.queryByRole('list', { name: '참석자 목록' })).not.toBeInTheDocument();
  });

  it('업무로 만든 할 일은 고치거나 빼지 못하고, 업무가 지워진 할 일은 다시 고친다', () => {
    show(meeting({ todos: [
      todo({ job: { present: true, deptTaskSn: 5, deptTaskSttsCd: '1' } }), todo({ mtgTodoSn: 12, todoNm: '공지 올리기', job: { present: false } }),
    ] }));
    expect(screen.getByDisplayValue('견적 받기')).toHaveAttribute('readonly');
    expect(screen.getByRole('combobox', { name: '할 일 1 담당자' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '할 일 1 빼기' })).not.toBeInTheDocument();
    expect(screen.getByText(/업무로 만들어 고칠 수 없습니다\./)).toBeInTheDocument();
    expect(screen.getByDisplayValue('공지 올리기')).not.toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: '할 일 2 빼기' })).toBeEnabled();
  });

  it('다른 화면에서 먼저 저장하면 쓴 내용은 남기고 저장을 막으며, 막기 전에 보낸 저장도 편집을 연 때의 버전이라 덮지 않는다', async () => {
    mocks.update.mockRejectedValue(failure(409, { message: '이미 바뀌었습니다.' }));
    const { onDone, reread } = show();
    type(/^회의 제목/, '내가 고친 제목');
    press('저장');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('다른 화면에서 먼저 저장했거나'), 'error'));
    expect(sent().version).toBe(3);
    expect(screen.queryByText(/^다른 화면에서 이 회의록을 저장했거나 확정했습니다\./)).not.toBeInTheDocument();

    reread(meeting({ version: 4, mtgNm: '다른 화면의 제목', mtgSttsCd: 'CFMTN', actions: [] }));
    expect(screen.getByText(/^다른 화면에서 이 회의록을 저장했거나 확정했습니다\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(screen.getByDisplayValue('내가 고친 제목')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('이름이 같은 참석자는 부서로 가르고, 계정이 지워진 사람이 맡았던 업무는 삭제된 사용자로 보인다', () => {
    show(meeting({
      attendees: [{ esntlId: 'USR_2', userNm: '이참석', ognzNm: '총무과' }, { esntlId: 'USR_4', userNm: '이참석', ognzNm: '전산과' }],
      todos: [todo({ picId: undefined, picNm: undefined, job: { present: true } })],
    }));
    expect(screen.getByRole('button', { name: '이참석(전산과) 참석자에서 빼기' })).toBeInTheDocument();
    const owner = screen.getByRole('combobox', { name: '할 일 1 담당자' });
    expect(within(owner).getAllByRole('option').map((option) => option.textContent)).toEqual(['삭제된 사용자', '김서기(나)', '이참석(총무과)', '이참석(전산과)']);
    expect(owner).toHaveDisplayValue('삭제된 사용자');
  });

  it('서버가 할 일의 칸을 짚어 거절하면 그 칸에 알려 준다', async () => {
    mocks.update.mockRejectedValue(failure(400, { errors: [{ field: 'todos[0].todoNm', message: '할 일을 다시 적어 주세요.' }] }));
    show();
    press('저장');
    await waitFor(() => expect(screen.getByDisplayValue('견적 받기')).toHaveAccessibleDescription(/할 일을 다시 적어 주세요\./));
  });

  it('첨부를 빼면 없음으로, 새로 고르면 올린 묶음으로 보내고, 올리지 못하면 저장하지 않는다', async () => {
    show(meeting({ atchFileSn: 40, attached: true }));
    press('첨부 빼기');
    press('저장');
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(sent().atchFileSn).toBeNull();

    mocks.upload.mockRejectedValueOnce(failure(500)).mockResolvedValueOnce(55);
    press('파일 고르기');
    press('저장');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('첨부파일을 올리지 못했습니다.', 'error'));
    expect(mocks.update).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());
    press('저장');
    await waitFor(() => expect(sent().atchFileSn).toBe(55));
  });
});
