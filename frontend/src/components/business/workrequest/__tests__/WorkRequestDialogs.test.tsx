import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type * as WorkRequestServiceModule from '@/services/business/workrequest/workRequestService';
import { WorkRequestAssignDialog } from '../WorkRequestAssignDialog';
import { WorkRequestFormDialog } from '../WorkRequestFormDialog';
import { WorkRequestStepDialog } from '../WorkRequestStepDialog';
import { failure, request } from './work-request-fixture';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[], getDesks: vi.fn(), create: vi.fn(), update: vi.fn(), assign: vi.fn(), transfer: vi.fn(), reject: vi.fn(), complete: vi.fn(),
  reopen: vi.fn(), upload: vi.fn(), toast: vi.fn(), confirm: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'member', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/attachment-file-list', () => ({
  AttachmentFileList: ({ onToggleClear }: { onToggleClear?: () => void }) => <button type="button" onClick={onToggleClear}>첨부 빼기</button>,
}));
vi.mock('@/app/components/ui/standard-file-uploader', () => ({
  StandardFileUploader: ({ onFilesChange }: { onFilesChange: (files: File[]) => void }) => <button type="button" onClick={() => onFilesChange([new File(['x'], 'photo.png')])}>파일 고르기</button>,
}));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { uploadFiles: mocks.upload } }));
vi.mock('@/services/business/workrequest/workRequestService', async (load) => ({ ...await load<typeof WorkRequestServiceModule>(), workRequestService: mocks }));

const DESKS = [
  { dmndCnterSn: 1, dmndCnterNm: '전산 지원', dmndCnterExpln: '자산 번호를 적어 주세요.', accepting: true, inInbox: true },
  { dmndCnterSn: 2, dmndCnterNm: '시설 관리', accepting: true, inInbox: false },
  { dmndCnterSn: 3, dmndCnterNm: '닫힌 창구', accepting: false, inInbox: true },
];
let client: QueryClient;
const show = (ui: ReactElement) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
const field = (name: RegExp) => screen.getByLabelText(name);
const type = (name: RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  mocks.permissions = ['TASK_DMND_READ', 'TASK_DMND_CREATE', 'TASK_DMND_UPDATE', 'FILE_UPLOAD'];
  mocks.getDesks.mockResolvedValue(DESKS);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

describe('요청 창', () => {
  it('요청을 받는 창구만 고르게 하고, 고른 창구의 안내글을 보인 뒤 한 번만 보낸다', async () => {
    let finish!: (sn: number) => void;
    mocks.create.mockReturnValueOnce(new Promise<number>((resolve) => { finish = resolve; }));
    mocks.upload.mockResolvedValue(55);
    const onClose = vi.fn();
    const onCreated = vi.fn();
    show(<WorkRequestFormDialog onClose={onClose} onCreated={onCreated} />);
    await screen.findByRole('option', { name: '시설 관리' });
    expect(screen.queryByRole('option', { name: '닫힌 창구' })).not.toBeInTheDocument();
    expect(screen.queryByText('자산 번호를 적어 주세요.')).not.toBeInTheDocument();

    type(/^창구/, '1');
    expect(screen.getByText('자산 번호를 적어 주세요.')).toBeInTheDocument();
    type(/^제목/, ' 노트북 ');
    type(/^내용/, '켜지지 않습니다.');
    type(/^희망일/, '2027-01-05');
    press('파일 고르기');
    const save = screen.getByRole('button', { name: '요청하기' });
    act(() => { fireEvent.click(save); fireEvent.click(save); });

    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(mocks.create).toHaveBeenCalledWith({ dmndCnterSn: 1, dmndTtl: '노트북', dmndCn: '켜지지 않습니다.', hopeYmd: '20270105', atchFileSn: 55 });
    expect(save).toBeDisabled();
    for (const name of [/^창구/, /^제목/, /^내용/, /^희망일/]) expect(field(name), '저장하는 동안 고친 내용은 함께 사라진다').toBeDisabled();
    await act(async () => finish(9));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(9);
  });

  it('빠진 항목은 보내지 않고 알려 주며, 거절되면 입력과 올린 파일을 남긴다', async () => {
    mocks.upload.mockResolvedValue(55);
    mocks.create.mockRejectedValue(failure(409, '지금은 요청을 받지 않는 창구입니다.'));
    const onClose = vi.fn();
    show(<WorkRequestFormDialog onClose={onClose} />);
    await screen.findByRole('option', { name: '시설 관리' });
    press('요청하기');
    expect(await screen.findAllByText('요청할 창구를 선택하세요.')).not.toHaveLength(0);
    expect(screen.getAllByText('제목을 입력하세요.')).not.toHaveLength(0);
    expect(mocks.create).not.toHaveBeenCalled();

    type(/^창구/, '2');
    type(/^제목/, '전등');
    type(/^내용/, '나갔습니다.');
    press('파일 고르기');
    press('요청하기');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('지금은 요청을 받지 않는 창구입니다.', 'error'));
    expect(field(/^제목/)).toHaveValue('전등');
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.getDesks).toHaveBeenCalledTimes(2));
    press('요청하기');
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it('고칠 때는 창구를 바꿀 수 없고, 읽은 버전과 지운 희망일·첨부를 그대로 보낸다', async () => {
    mocks.update.mockResolvedValue(undefined);
    const onClose = vi.fn();
    show(<WorkRequestFormDialog request={request({ hopeYmd: '20270105', atchFileSn: 41 })} onClose={onClose} />);
    expect(screen.queryByLabelText(/^창구/)).not.toBeInTheDocument();
    expect(mocks.getDesks).not.toHaveBeenCalled();
    expect(field(/^희망일/)).toHaveValue('2027-01-05');
    type(/^희망일/, '');
    press('첨부 빼기');
    press('수정 저장');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.update).toHaveBeenCalledWith(7, { dmndTtl: '노트북이 켜지지 않습니다', dmndCn: '어제부터 그렇습니다.', hopeYmd: undefined, atchFileSn: undefined, version: 3 });
  });
});

describe('상태 바꾸기 창', () => {
  it.each([
    ['reject', '반려', '반려 사유를 입력하세요.', mocks.reject],
    ['complete', '완료', '처리한 내용을 입력하세요.', mocks.complete],
    ['reopen', '다시 열기', '다시 여는 사유를 입력하세요.', mocks.reopen],
  ] as const)('%s 는 사유가 있어야 하고 창을 열 때 본 버전을 보낸다', async (step, action, missing, send) => {
    send.mockResolvedValue(undefined);
    const onClose = vi.fn();
    const onTransferred = vi.fn();
    show(<WorkRequestStepDialog step={step} request={request()} onClose={onClose} onTransferred={onTransferred} />);
    press(action);
    expect(await screen.findAllByText(missing)).not.toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' 확인했습니다. ' } });
    press(action);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(send).toHaveBeenCalledWith(7, 3, '확인했습니다.');
    expect(onTransferred).not.toHaveBeenCalled();
  });

  it('넘길 창구에 지금 창구와 받지 않는 창구는 없고, 넘기면 상세를 떠난다', async () => {
    mocks.transfer.mockResolvedValue(undefined);
    const onTransferred = vi.fn();
    show(<WorkRequestStepDialog step="transfer" request={request()} onClose={vi.fn()} onTransferred={onTransferred} />);
    await screen.findByRole('option', { name: '시설 관리' });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    type(/^넘기는 사유/, '시설 쪽 일입니다.');
    press('넘기기');
    expect(await screen.findAllByText('넘길 창구를 선택하세요.')).not.toHaveLength(0);
    type(/^넘길 창구/, '2');
    press('넘기기');
    await waitFor(() => expect(onTransferred).toHaveBeenCalled());
    expect(mocks.transfer).toHaveBeenCalledWith(7, 3, 2, '시설 쪽 일입니다.');
  });

  it('저장하는 동안에는 적은 내용을 바꿀 수 없다', async () => {
    let finish!: () => void;
    mocks.reject.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    show(<WorkRequestStepDialog step="reject" request={request()} onClose={vi.fn()} onTransferred={vi.fn()} />);
    type(/^반려 사유/, '받지 않는 일입니다.');
    press('반려');
    await waitFor(() => expect(field(/^반려 사유/)).toBeDisabled());
    await act(async () => finish());
    expect(field(/^반려 사유/)).toBeEnabled();
  });

  it('그 사이 바뀌었으면 적은 내용을 남기고, 볼 수 없게 됐으면 닫는다', async () => {
    mocks.complete.mockRejectedValueOnce(failure(409, '다른 사용자가 먼저 수정했습니다.')).mockRejectedValueOnce(failure(404, '요청을 찾을 수 없습니다.'));
    const onClose = vi.fn();
    show(<WorkRequestStepDialog step="complete" request={request()} onClose={onClose} onTransferred={vi.fn()} />);
    type(/^처리한 내용/, '긴 처리 내용');
    press('완료');
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('다른 사용자가 먼저 수정했습니다.', 'error'));
    expect(onClose).not.toHaveBeenCalled();
    expect(field(/^처리한 내용/)).toHaveValue('긴 처리 내용');
    press('완료');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('담당자 정하기 창', () => {
  it('맡길 수 있는 사람만 고르고 읽은 버전으로 맡긴다', async () => {
    let finish!: () => void;
    mocks.assign.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const onClose = vi.fn();
    show(<WorkRequestAssignDialog request={request({ candidates: [{ picId: 'H1', picNm: '박담당', me: true }, { picId: 'H2', picNm: '이담당', me: false }] })} onClose={onClose} />);
    expect(screen.getByRole('option', { name: '박담당 (나)' })).toBeInTheDocument();
    press('맡기기');
    expect(await screen.findAllByText('담당자를 선택하세요.')).not.toHaveLength(0);
    fireEvent.change(screen.getByRole('combobox', { name: /^담당자/ }), { target: { value: 'H2' } });
    press('맡기기');
    await waitFor(() => expect(screen.getByRole('combobox', { name: /^담당자/ })).toBeDisabled());
    await act(async () => finish());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.assign).toHaveBeenCalledWith(7, 3, 'H2');
  });
});
