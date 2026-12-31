import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type * as DocumentServiceModule from '@/services/business/docbox/documentService';
import { DocumentBoxFormDialog, documentBoxSchema } from '../DocumentBoxFormDialog';
import { DocumentBoxInfoDialog } from '../DocumentBoxInfoDialog';
import { DocumentBoxRemoveButton } from '../DocumentBoxRemoveButton';
import { DocumentEditDialog } from '../DocumentEditDialog';
import { DocumentFolderDialog } from '../DocumentFolderDialog';
import { DocumentUploadDialog } from '../DocumentUploadDialog';
import { DocumentVersionDialog } from '../DocumentVersionDialog';
import { boxView, documentDetail, failure, managedBox, pdf } from './document-fixture';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[], upload: vi.fn(), uploadVersion: vi.fn(), update: vi.fn(), createFolder: vi.fn(), renameFolder: vi.fn(), createBox: vi.fn(), updateBox: vi.fn(), removeBox: vi.fn(),
  getDeptTree: vi.fn(), toast: vi.fn(), error: vi.fn(), success: vi.fn(), ask: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'member', esntlId: 'USR_1', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast, error: mocks.error, success: mocks.success }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.ask }));
vi.mock('@/services/foundation/system/DeptAdminService', () => ({ deptAdminService: { getDeptTree: mocks.getDeptTree } }));
vi.mock('@/app/components/ui/user-picker', () => ({
  UserPicker: ({ isOpen, onSelect }: { isOpen: boolean; onSelect: (user: object) => void }) => (isOpen ? <button type="button" onClick={() => onSelect({ esntlId: 'USR_5', userNm: '이영업', deptNm: '영업부' })}>이영업 고르기</button> : null),
}));
vi.mock('@/services/business/docbox/documentService', async (load) => ({ ...await load<typeof DocumentServiceModule>(), documentService: { ...mocks, removeBox: mocks.removeBox, update: mocks.update } }));

const onClose = vi.fn();
const show = (ui: ReactElement) => render(ui, { wrapper: ({ children }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider> });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const write = (name: string | RegExp, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const pick = (file: File) => fireEvent.change(screen.getByLabelText('파일 첨부 선택'), { target: { files: [file] } });
/** 끝나지 않는 저장. 부르면 그 까닭으로 거절한다. */
const pendingUntilRefused = (mock: ReturnType<typeof vi.fn>) => {
  let refuse: (error: Error) => void = () => {};
  mock.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
  return (error: Error) => refuse(error);
};

beforeEach(() => {
  for (const mock of [...Object.values(mocks), onClose]) if (vi.isMockFunction(mock)) mock.mockReset();
  mocks.permissions = ['DOC_READ', 'DOC_CREATE', 'DOC_UPDATE', 'DOC_DELETE', 'DOC_BOX_READ', 'DOC_BOX_CREATE', 'DOC_BOX_UPDATE', 'DOC_BOX_DELETE', 'DEPT_READ', 'FILE_READ', 'FILE_DOWNLOAD'];
  mocks.getDeptTree.mockResolvedValue([{ ognzId: 'D1', ognzNm: '영업부' }, { ognzId: 'D2', ognzNm: '영업1팀', upOgnzId: 'D1' }]);
  mocks.ask.mockResolvedValue(true);
});

describe('문서 올리기', () => {
  it('파일을 골라야 올리고, 비운 제목은 파일 이름으로 채우며, 거절되면 고른 파일을 든 채 다시 올린다', async () => {
    show(<DocumentUploadDialog initialFolder={32} folders={boxView().folders} onClose={onClose} />);
    expect(screen.getByRole('combobox', { name: /올릴 폴더/ })).toHaveDisplayValue('맨 위 폴더 › 2026 › 계약');
    fireEvent.click(button('올리기'));
    expect((await screen.findAllByText(/올릴 파일을 골라 주세요/)).length).toBeGreaterThan(0);
    expect(mocks.upload).not.toHaveBeenCalled();
    const file = pdf();
    pick(file);
    await waitFor(() => expect(screen.getByRole('textbox', { name: /제목/ })).toHaveValue('새 계약서'));
    const refuse = pendingUntilRefused(mocks.upload);
    fireEvent.click(button('올리기'));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledWith({ docFldrSn: 32, docTtl: '새 계약서' }, file));
    expect(button('올리는 중…')).toBeDisabled();
    expect(button('올리는 중…')).toHaveAttribute('aria-busy', 'true');
    refuse(failure(400, '문서함의 저장 한도(1024MB)를 넘습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('저장 한도'), 'error'));
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    mocks.upload.mockResolvedValue(1);
    fireEvent.click(button('올리기'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.upload).toHaveBeenLastCalledWith({ docFldrSn: 32, docTtl: '새 계약서' }, file);
  });

  it('그사이 폴더가 지워졌으면 고른 파일을 든 채 다른 폴더를 고르게 한다', async () => {
    const { folders } = boxView();
    const view = show(<DocumentUploadDialog initialFolder={32} folders={folders} onClose={onClose} />);
    const file = pdf();
    pick(file);
    view.rerender(<DocumentUploadDialog initialFolder={32} folders={folders.slice(0, 2)} onClose={onClose} />);
    expect(screen.getByRole('combobox', { name: /올릴 폴더/ })).toHaveDisplayValue('폴더를 다시 고르세요');
    fireEvent.click(button('올리기'));
    expect((await screen.findAllByText(/그사이 지워진 폴더입니다/)).length).toBeGreaterThan(0);
    expect(mocks.upload).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: /올릴 폴더/ }), { target: { value: '31' } });
    mocks.upload.mockResolvedValue(1);
    fireEvent.click(button('올리기'));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledWith({ docFldrSn: 31, docTtl: '새 계약서' }, file));
  });
});

describe('이미 지워진 폴더', () => {
  it('목록이 아직 새로워지지 않았어도 서버가 없다고 하면 파일을 든 채 폴더를 다시 고르게 한다', async () => {
    mocks.upload.mockRejectedValueOnce(failure(404, '문서를 찾을 수 없습니다.'));
    show(<DocumentUploadDialog initialFolder={32} folders={boxView().folders} onClose={onClose} />);
    const file = pdf();
    pick(file);
    fireEvent.click(button('올리기'));
    expect((await screen.findAllByText(/그사이 지워진 폴더입니다/)).length).toBeGreaterThan(0);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: /올릴 폴더/ }), { target: { value: '31' } });
    mocks.upload.mockResolvedValue(1);
    fireEvent.click(button('올리기'));
    await waitFor(() => expect(mocks.upload).toHaveBeenLastCalledWith({ docFldrSn: 31, docTtl: '새 계약서' }, file));
  });
});

describe('새 버전 올리기', () => {
  it('다른 사람이 마지막 버전을 올렸으면 이어서 올리게 하지 않는다', () => {
    const opened = documentDetail({ verSeq: 49 });
    const view = show(<DocumentVersionDialog document={opened} onClose={onClose} />);
    view.rerender(<DocumentVersionDialog document={{ ...opened, version: 2, verSeq: 50 }} onClose={onClose} />);
    expect(screen.getByText(/버전은 50개까지 올릴 수 있습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '확인했으니 이어서 올리기' })).not.toBeInTheDocument();
    expect(button('올리기')).toBeDisabled();
  });


  it('그사이 다른 사람이 올렸으면 누가 언제 올렸는지 보이고, 확인한 뒤 고른 파일을 그대로 이어서 올린다', async () => {
    const opened = documentDetail();
    const view = show(<DocumentVersionDialog document={opened} onClose={onClose} />);
    const file = pdf();
    pick(file);
    write(/바뀐 점/, ' 별첨 추가 ');
    const refuse = pendingUntilRefused(mocks.uploadVersion);
    fireEvent.click(button('올리기'));
    await waitFor(() => expect(mocks.uploadVersion).toHaveBeenCalledWith(9, { version: 1, chgCn: '별첨 추가' }, file));
    expect(button('올리는 중…')).toBeDisabled();
    expect(button('올리는 중…')).toHaveAttribute('aria-busy', 'true');
    refuse(failure(409, '다른 사람이 먼저 바꿨습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('먼저 바꿨습니다'), 'error'));
    expect(mocks.uploadVersion).toHaveBeenCalledTimes(1);

    const newer = { verSeq: 3, orgnlFileNm: '계약서3.pdf', fileSz: 1, atchFileSn: 78, uploaderNm: '박법무', uploadedDt: '2026-12-28T10:30:00' };
    view.rerender(<DocumentVersionDialog document={{ ...opened, version: 2, verSeq: 3, versions: [newer, ...opened.versions] }} onClose={onClose} />);
    const notice = screen.getByText(/박법무님이 2026-12-28 10:30에 새 버전\(3\)을 올렸습니다/).closest('[role=alert]') as HTMLElement;
    expect(within(notice).getByRole('button', { name: '버전 3 내려받기' })).toBeInTheDocument();
    expect(button('올리기')).toBeDisabled();
    fireEvent.click(button('확인했으니 이어서 올리기'));
    mocks.uploadVersion.mockResolvedValue(4);
    fireEvent.click(button('올리기'));
    await waitFor(() => expect(mocks.uploadVersion).toHaveBeenLastCalledWith(9, { version: 2, chgCn: '별첨 추가' }, file));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('문서와 폴더 고치기', () => {
  it('제목·설명·폴더를 읽은 버전으로 저장하고, 그사이 바뀌었으면 저장하지 못한다', async () => {
    const opened = documentDetail();
    const view = show(<DocumentEditDialog document={opened} folders={boxView().folders} onClose={onClose} />);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['맨 위 폴더', '맨 위 폴더 › 2026', '맨 위 폴더 › 2026 › 계약']);
    write(/제목/, '최종 계약서');
    fireEvent.change(screen.getByRole('combobox', { name: /폴더/ }), { target: { value: '31' } });
    const refuse = pendingUntilRefused(mocks.update);
    fireEvent.click(button('저장'));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(9, { docTtl: '최종 계약서', docCn: '본문', docFldrSn: 31, version: 1 }));
    expect(button('저장 중…')).toBeDisabled();
    expect(button('저장 중…')).toHaveAttribute('aria-busy', 'true');
    refuse(failure(409, '다른 사람이 먼저 바꿨습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('먼저 바꿨습니다'), 'error'));
    expect(mocks.update).toHaveBeenCalledTimes(1);
    view.rerender(<DocumentEditDialog document={{ ...opened, version: 2 }} folders={boxView().folders} onClose={onClose} />);
    expect(screen.getByText(/그사이 문서가 바뀌었습니다/)).toHaveAttribute('role', 'alert');
    expect(button('저장')).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /제목/ })).toHaveValue('최종 계약서');
  });

  it('폴더는 지금 폴더 안에 만들고, 겹친 이름은 고칠 수 있게 창을 남긴다', async () => {
    const [root, year] = boxView().folders;
    const creating = show(<DocumentFolderDialog docBoxSn={3} parent={root!} onClose={onClose} />);
    fireEvent.click(button('만들기'));
    expect((await screen.findAllByText(/폴더 이름을 입력하세요/)).length).toBeGreaterThan(0);
    write(/폴더 이름/, ' 2027 ');
    const refuse = pendingUntilRefused(mocks.createFolder);
    fireEvent.click(button('만들기'));
    await waitFor(() => expect(mocks.createFolder).toHaveBeenCalledWith(3, 30, '2027'));
    expect(button('저장 중…')).toBeDisabled();
    expect(button('저장 중…')).toHaveAttribute('aria-busy', 'true');
    refuse(failure(400, '같은 이름의 폴더가 있습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('같은 이름'), 'error'));
    expect(mocks.createFolder).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    creating.unmount();

    mocks.renameFolder.mockResolvedValue(undefined);
    show(<DocumentFolderDialog docBoxSn={3} parent={root!} renaming={year} onClose={onClose} />);
    write(/폴더 이름/, '2026년');
    fireEvent.click(button('이름 바꾸기'));
    await waitFor(() => expect(mocks.renameFolder).toHaveBeenCalledWith(3, expect.objectContaining({ docFldrSn: 31, version: 2 }), '2026년'));
  });
});

describe('문서함 관리', () => {
  it('부서와 사람을 넣고 할 수 있는 일을 골라 등록한다', async () => {
    show(<DocumentBoxFormDialog onClose={onClose} />);
    write(/문서함 이름/, '영업 자료');
    fireEvent.click(button('전 직원에게 읽기 열기'));
    fireEvent.click(button('등록'));
    expect((await screen.findAllByText(/문서를 올릴 대상을 하나 이상 정하세요/)).length).toBeGreaterThan(0);
    await screen.findByRole('option', { name: /영업1팀/ });
    fireEvent.change(screen.getByRole('combobox', { name: '부서' }), { target: { value: 'D2' } });
    fireEvent.click(button('부서 추가'));
    fireEvent.click(button('사람 추가'));
    fireEvent.click(button('이영업 고르기'));
    const list = screen.getByRole('list', { name: '볼 대상 목록' });
    expect(within(list).getAllByRole('listitem').map((item) => item.firstChild?.textContent)).toEqual(['전 직원', '영업1팀', '이영업 (영업부)']);
    expect(screen.queryByRole('button', { name: '전 직원에게 읽기 열기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /영업1팀/ })).not.toBeInTheDocument();
    fireEvent.click(button('전 직원 빼기'));
    const refuse = pendingUntilRefused(mocks.createBox);
    fireEvent.click(button('등록'));
    await waitFor(() => expect(mocks.createBox).toHaveBeenCalledWith({
      docBoxNm: '영업 자료', useYn: 'Y', limSz: 1024 ** 3,
      targets: [{ trgtSeCd: 'DEPT', targetId: 'D2', writes: true }, { trgtSeCd: 'USER', targetId: 'USR_5', writes: false }],
    }));
    expect(button('저장 중…')).toBeDisabled();
    expect(button('저장 중…')).toHaveAttribute('aria-busy', 'true');
    refuse(failure(409, '같은 이름의 문서함이 있습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('같은 이름'), 'error'));
    expect(mocks.createBox).toHaveBeenCalledTimes(1);
  });

  it('수정은 읽은 버전을 함께 보내고, 대상의 권한만 바꿀 수도 있다', async () => {
    mocks.updateBox.mockResolvedValue(undefined);
    show(<DocumentBoxFormDialog box={managedBox()} onClose={onClose} />);
    fireEvent.change(screen.getByRole('combobox', { name: '박법무 (법무부) 할 수 있는 일' }), { target: { value: 'WRITE' } });
    write(/저장 한도/, '2048');
    fireEvent.click(button('수정 저장'));
    await waitFor(() => expect(mocks.updateBox).toHaveBeenCalledWith(3, expect.objectContaining({
      version: 4, limSz: 2 * 1024 ** 3, targets: [{ trgtSeCd: 'DEPT', targetId: 'D1', writes: true }, { trgtSeCd: 'USER', targetId: 'USR_9', writes: true }],
    })));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it.each([1_572_864, 1_234_567, 107_374_182_399])('한도 %s바이트는 실제 값으로 보이고, 이름만 고치면 그대로 남는다', async (limSz) => {
    mocks.updateBox.mockResolvedValue(undefined);
    show(<DocumentBoxFormDialog box={managedBox({ limSz })} onClose={onClose} />);
    expect(screen.getByRole('textbox', { name: /저장 한도/ })).toHaveValue(String(limSz / 1024 ** 2));
    write(/문서함 이름/, '영업 자료');
    fireEvent.click(button('수정 저장'));
    await waitFor(() => expect(mocks.updateBox).toHaveBeenCalledWith(3, expect.objectContaining({ docBoxNm: '영업 자료', limSz })));
  });

  it('MB 로 떨어지지 않던 한도를 가까운 MB 로 다시 정하면 적은 값으로 바뀐다', async () => {
    mocks.updateBox.mockResolvedValue(undefined);
    show(<DocumentBoxFormDialog box={managedBox({ limSz: 1_572_864 })} onClose={onClose} />);
    write(/저장 한도/, '2');
    fireEvent.click(button('수정 저장'));
    await waitFor(() => expect(mocks.updateBox).toHaveBeenCalledWith(3, expect.objectContaining({ limSz: 2 * 1024 ** 2 })));
  });

  it('이름과 부서가 같은 두 사람은 번호로 가른다', () => {
    const same = (esntlId: string) => ({ trgtSeCd: 'USER' as const, esntlId, userNm: '김영업', ognzNm: '영업부', writes: true });
    show(<DocumentBoxFormDialog box={managedBox({ targets: [same('USR_1'), same('USR_2')] })} onClose={onClose} />);
    for (const id of ['USR_1', 'USR_2']) {
      expect(button(`김영업 (영업부) [${id}] 빼기`)).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: `김영업 (영업부) [${id}] 할 수 있는 일` })).toBeInTheDocument();
    }
    cleanup();
    show(<DocumentBoxInfoDialog box={managedBox({ targets: [same('USR_1'), same('USR_2')] })} onClose={onClose} />);
    expect(within(screen.getByRole('list', { name: '볼 대상 목록' })).getAllByRole('listitem').map((item) => item.textContent))
      .toEqual(['김영업 (영업부) [USR_1] · 읽고 올리기', '김영업 (영업부) [USR_2] · 읽고 올리기']);
  });

  it('문서함 삭제는 한 번만 보내고, 문서가 남아 거절되면 까닭을 보인 채 창을 남긴다', async () => {
    let reject!: (reason: unknown) => void;
    mocks.removeBox.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    const onRemoved = vi.fn();
    show(<DocumentBoxRemoveButton box={managedBox()} onRemoved={onRemoved} />);
    const remove = button('문서함 삭제');
    fireEvent.click(remove);
    fireEvent.click(remove);
    await waitFor(() => expect(mocks.removeBox).toHaveBeenCalledWith(3, 4));
    expect(remove).toBeDisabled();
    expect(remove).toHaveAttribute('aria-busy', 'true');
    expect(mocks.removeBox).toHaveBeenCalledTimes(1);
    reject(failure(409, '문서나 휴지통에 남은 문서가 있어 지울 수 없습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('휴지통에 남은'), 'error'));
    expect(onRemoved).not.toHaveBeenCalled();
    await waitFor(() => expect(remove).toBeEnabled());

    mocks.removeBox.mockResolvedValueOnce(undefined);
    fireEvent.click(remove);
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
  });

  it('부서 조회 권한이 없으면 부서를 고르는 칸 대신 까닭을 보인다', () => {
    mocks.permissions = ['DOC_BOX_CREATE'];
    show(<DocumentBoxFormDialog onClose={onClose} />);
    expect(screen.queryByRole('combobox', { name: '부서' })).not.toBeInTheDocument();
    expect(screen.getByText('부서를 넣으려면 부서 조회 권한이 필요합니다.')).toBeInTheDocument();
    expect(mocks.getDeptTree).not.toHaveBeenCalled();
  });

  it.each([['0', false], ['1', true], ['102400', true], ['102401', false], ['1.5', true], ['0.5', false], ['1.', false], ['-1', false]])('저장 한도 %s MB', (limitMb, accepted) => {
    expect(documentBoxSchema.shape.limitMb.safeParse(limitMb).success).toBe(accepted);
  });

  it('서버 필드 오류 limSz 는 limitMb 입력칸 오류로 연결된다', async () => {
    mocks.updateBox.mockRejectedValueOnce({
      response: { status: 400, data: { errors: [{ field: 'limSz', message: '한도가 허용 범위를 벗어났습니다.' }] } },
    });
    show(<DocumentBoxFormDialog box={managedBox()} onClose={onClose} />);
    fireEvent.click(button('수정 저장'));
    expect(await screen.findAllByText('한도가 허용 범위를 벗어났습니다.')).not.toHaveLength(0);
    expect(screen.getByRole('textbox', { name: /저장 한도/ })).toHaveAttribute('aria-invalid', 'true');

    mocks.updateBox.mockRejectedValueOnce(Object.assign(new Error('직접 필드 한도 오류'), { field: 'limSz' }));
    fireEvent.click(button('수정 저장'));
    expect(await screen.findAllByText('직접 필드 한도 오류')).not.toHaveLength(0);
    expect(screen.getByRole('textbox', { name: /저장 한도/ })).toHaveAttribute('aria-invalid', 'true');
  });
});
