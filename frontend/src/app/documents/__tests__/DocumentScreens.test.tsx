import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { boxView, documentDetail, failure, summary } from '@/components/business/docbox/__tests__/document-fixture';
import type * as DocumentServiceModule from '@/services/business/docbox/documentService';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import DocumentDetailClient from '../[id]/DocumentDetailClient';
import DocumentBoxClient from '../boxes/[id]/DocumentBoxClient';
import DocumentBoxesClient from '../DocumentBoxesClient';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[], leave: vi.fn(), getBoxes: vi.fn(), getBox: vi.fn(), search: vi.fn(), get: vi.fn(), createFolder: vi.fn(), renameFolder: vi.fn(), removeFolder: vi.fn(),
  discard: vi.fn(), restore: vi.fn(), purge: vi.fn(), getFileList: vi.fn(), downloadFile: vi.fn(), toast: vi.fn(), ask: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }), usePathname: () => '/documents', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/navigation/use-return-to-list', () => ({ useReturnToList: () => mocks.leave }));
vi.mock('@/app/components/patterns/page-breadcrumb-slot', () => ({ PageBreadcrumbSlot: () => null }));
vi.mock('@/contexts/AuthContext', () => {
  const auth = () => ({ user: { id: 'member', esntlId: 'USR_1', authorizationVersion: '1', permissions: mocks.permissions } });
  return { useAuth: auth, useOptionalAuth: auth };
});
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.ask }));
vi.mock('@/services/foundation/file/FileService', () => ({ fileService: { getFileList: mocks.getFileList, downloadFile: mocks.downloadFile } }));
vi.mock('@/services/business/docbox/documentService', async (load) => ({ ...await load<typeof DocumentServiceModule>(), documentService: { ...mocks, discard: mocks.discard, restore: mocks.restore, purge: mocks.purge, removeFolder: mocks.removeFolder } }));

const page = (list: object[]) => ({ list, total: list.length });
const show = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const MEMBER = ['DOC_READ', 'DOC_CREATE', 'DOC_UPDATE', 'DOC_DELETE', 'FILE_READ', 'FILE_DOWNLOAD'];

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  window.sessionStorage.clear();
  mocks.permissions = MEMBER;
  mocks.getBox.mockResolvedValue(boxView());
  mocks.search.mockResolvedValue(page([summary()]));
  mocks.get.mockResolvedValue(documentDetail());
  mocks.ask.mockResolvedValue(true);
});

describe('문서함 목록', () => {
  it('쓰기 대상이어도 문서 등록 권한이 없으면 목록과 문서함 모두 올리기를 안내하지 않는다', async () => {
    mocks.permissions = ['DOC_READ'];
    const view = boxView({ writable: true });
    mocks.getBoxes.mockResolvedValue([view.box]);
    mocks.getBox.mockResolvedValue(view);
    const list = show(<DocumentBoxesClient />);
    const row = (await screen.findByRole('link', { name: '영업' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('읽기')).toBeInTheDocument();
    expect(within(row).queryByText('읽고 올리기')).not.toBeInTheDocument();
    list.unmount();
    show(<DocumentBoxClient docBoxSn={3} />);
    await screen.findByRole('link', { name: '계약서' });
    expect(screen.queryByRole('button', { name: '문서 올리기' })).not.toBeInTheDocument();
  });

  it('볼 수 있는 문서함을 보이고, 검색하면 모든 문서함에서 찾는다', async () => {
    mocks.getBoxes.mockResolvedValue([boxView().box, { ...boxView().box, docBoxSn: 4, docBoxNm: '공용', writable: false, usedSz: 0 }, { ...boxView().box, docBoxSn: 5, docBoxNm: '옛 문서함', useYn: 'N', writable: false }]);
    show(<DocumentBoxesClient />);
    const row = (await screen.findByRole('link', { name: '영업' })).closest('tr') as HTMLElement;
    expect(screen.getByRole('link', { name: '영업' })).toHaveAttribute('href', '/documents/boxes/3');
    for (const text of ['2건', '5 MB / 1 GB', '읽고 올리기']) expect(within(row).getByText(text)).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: '공용' }).closest('tr') as HTMLElement).getByText('읽기')).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: '옛 문서함' }).closest('tr') as HTMLElement).getByText('사용 안 함')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: /문서 찾기/ }), { target: { value: ' 계약 ' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(await screen.findByRole('link', { name: '계약서' })).toHaveAttribute('href', '/documents/9');
    expect(mocks.search).toHaveBeenCalledWith({ trash: false, keyword: '계약', page: 1, size: 20 });
    expect(screen.getByRole('link', { name: '영업' })).toHaveAttribute('href', '/documents/boxes/3');
  });
});

describe('문서함의 폴더와 문서', () => {
  it('폴더를 누르면 그 안의 문서만 읽고, 자리에서 위로 돌아온다', async () => {
    show(<DocumentBoxClient docBoxSn={3} />);
    await screen.findByRole('link', { name: '계약서' });
    expect(mocks.search).toHaveBeenLastCalledWith({ docBoxSn: 3, docFldrSn: 30, trash: false, page: 1, size: 20 });
    fireEvent.click(within(screen.getByRole('list', { name: '맨 위 폴더의 폴더' })).getByRole('button', { name: /2026/ }));
    fireEvent.click(within(await screen.findByRole('list', { name: '2026의 폴더' })).getByRole('button', { name: /계약/ }));
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ docFldrSn: 32 })));
    const path = screen.getByRole('navigation', { name: '폴더 위치' });
    expect(within(path).getByText('계약')).toHaveAttribute('aria-current', 'location');
    fireEvent.click(within(path).getByRole('button', { name: '맨 위 폴더' }));
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ docFldrSn: 30 })));
    expect(screen.queryByRole('button', { name: '폴더 삭제' })).not.toBeInTheDocument();
  });

  it('검색은 문서함 전체에서 찾고 폴더 자리를 함께 보인다', async () => {
    show(<DocumentBoxClient docBoxSn={3} />);
    await screen.findByRole('link', { name: '계약서' });
    mocks.search.mockResolvedValue(page([summary({ fldrNm: '계약' }), summary({ kpngDocSn: 10, docTtl: '안내' })]));
    fireEvent.change(screen.getByRole('textbox', { name: /문서 찾기/ }), { target: { value: '서' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(await screen.findByRole('link', { name: '안내' })).toBeInTheDocument();
    expect(mocks.search).toHaveBeenLastCalledWith({ docBoxSn: 3, trash: false, keyword: '서', page: 1, size: 20 });
    expect(screen.getAllByText('맨 위 폴더')).toHaveLength(1);
  });

  it('읽기만 되는 문서함에는 올리기·폴더·휴지통이 없고, 볼 수 없으면 있는지도 말하지 않는다', async () => {
    mocks.getBox.mockResolvedValue(boxView({ writable: false }));
    const reading = show(<DocumentBoxClient docBoxSn={3} />);
    await screen.findByRole('link', { name: '계약서' });
    for (const name of ['문서 올리기', '폴더 만들기', '휴지통']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    reading.unmount();
    mocks.getBox.mockRejectedValue(failure(404));
    show(<DocumentBoxClient docBoxSn={3} />);
    expect(await screen.findByRole('heading', { name: '문서함을 볼 수 없습니다.' })).toBeInTheDocument();
  });

  it('권한이 없으면 쓰기 대상이어도 올리거나 지우는 단추를 보이지 않는다', async () => {
    mocks.permissions = ['DOC_READ'];
    show(<DocumentBoxClient docBoxSn={3} />);
    await screen.findByRole('link', { name: '계약서' });
    for (const name of ['문서 올리기', '폴더 만들기', /내려받기/]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  });

  it('폴더 삭제는 한 번만 보내고, 끝나면 위 폴더로 가며, 거절된 까닭을 보인다', async () => {
    let reject!: (reason: unknown) => void;
    mocks.removeFolder.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    show(<DocumentBoxClient docBoxSn={3} />);
    fireEvent.click(within(await screen.findByRole('list', { name: '맨 위 폴더의 폴더' })).getByRole('button', { name: /2026/ }));
    const button = await screen.findByRole('button', { name: '폴더 삭제' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('aria-busy', 'true');
    reject(failure(409, '폴더 안에 문서나 폴더가 있습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('폴더 안에'), 'error'));
    expect(mocks.removeFolder).toHaveBeenCalledTimes(1);
    expect(mocks.removeFolder).toHaveBeenCalledWith(3, expect.objectContaining({ docFldrSn: 31, version: 2 }));
    await waitFor(() => expect(button).toBeEnabled());

    mocks.removeFolder.mockResolvedValue(undefined);
    fireEvent.click(button);
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: '폴더 위치' })).getByText('맨 위 폴더')).toHaveAttribute('aria-current', 'location'));
  });

  it('폴더나 휴지통을 바꾸는 동안 앞 목록에 되돌리기나 영구 삭제를 붙이지 않는다', async () => {
    let arrive!: (value: unknown) => void;
    mocks.search.mockImplementation(({ trash }: { trash: boolean }) => (trash ? new Promise((resolve) => { arrive = resolve; }) : Promise.resolve(page([summary()]))));
    // 앱 전체의 설정은 새 자료가 올 때까지 앞쪽을 남긴다.
    render(<QueryClientProvider client={createAppQueryClient()}><DocumentBoxClient docBoxSn={3} /></QueryClientProvider>);
    await screen.findByRole('link', { name: '계약서' });
    press('휴지통');
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ trash: true })));
    expect(screen.queryByRole('link', { name: '계약서' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /영구 삭제/ })).not.toBeInTheDocument();
    arrive(page([summary({ docTtl: '버린 것', delDt: '2026-12-28T10:00:00' })]));
    expect(await screen.findByRole('button', { name: '버린 것 영구 삭제' })).toBeInTheDocument();
  });

  it('한 쪽에 보는 수를 바꾸는 동안 앞쪽의 문서를 새 첫 쪽에 남기지 않는다', async () => {
    mocks.search.mockImplementation(({ size }: { size: number }) => (size === 20 ? Promise.resolve({ ...page([summary()]), total: 60 }) : new Promise(() => {})));
    render(<QueryClientProvider client={createAppQueryClient()}><DocumentBoxClient docBoxSn={3} /></QueryClientProvider>);
    await screen.findByRole('link', { name: '계약서' });
    fireEvent.click(screen.getByLabelText('페이지당 항목 수'));
    fireEvent.click(await screen.findByRole('option', { name: '50개씩' }));
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ size: 50, page: 1 })));
    expect(screen.queryByRole('link', { name: '계약서' })).not.toBeInTheDocument();
  });

  it('찾는 동안에는 어디에 넣을지 보이지 않으므로 폴더 만들기와 올리기를 감춘다', async () => {
    show(<DocumentBoxClient docBoxSn={3} />);
    await screen.findByRole('link', { name: '계약서' });
    expect(screen.getByRole('button', { name: '문서 올리기' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: /문서 찾기/ }), { target: { value: '서' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(screen.queryByRole('button', { name: '문서 올리기' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '폴더 만들기' })).not.toBeInTheDocument();
  });

  it('휴지통에서 되돌리기와 영구 삭제는 읽은 버전으로 한 번씩만 보낸다', async () => {
    mocks.search.mockImplementation(({ trash }: { trash: boolean }) => Promise.resolve(page([trash ? summary({ docTtl: '버린 것', delDt: '2026-12-28T10:00:00', purgeDt: '2027-01-27T10:00:00', atchFileSn: undefined }) : summary()])));
    show(<DocumentBoxClient docBoxSn={3} />);
    fireEvent.click(await screen.findByRole('button', { name: '휴지통' }));
    expect(await screen.findByText('2027-01-27 10:00')).toBeInTheDocument();
    expect(mocks.search).toHaveBeenLastCalledWith({ docBoxSn: 3, trash: true, page: 1, size: 20 });
    let reject!: (reason: unknown) => void;
    mocks.restore.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    const restore = screen.getByRole('button', { name: '버린 것 되돌리기' });
    fireEvent.click(restore);
    fireEvent.click(restore);
    await waitFor(() => expect(restore).toBeDisabled());
    expect(restore).toHaveAttribute('aria-busy', 'true');
    reject(failure(409, '이미 되돌린 문서입니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('이미 되돌린'), 'error'));
    expect(mocks.restore).toHaveBeenCalledTimes(1);
    expect(mocks.restore).toHaveBeenCalledWith(9, 1);
  });

  it('영구 삭제는 확인한 뒤 한 번만 보낸다', async () => {
    mocks.search.mockResolvedValue(page([summary({ docTtl: '버린 것', delDt: '2026-12-28T10:00:00' })]));
    show(<DocumentBoxClient docBoxSn={3} />);
    fireEvent.click(await screen.findByRole('button', { name: '휴지통' }));
    const purge = await screen.findByRole('button', { name: '버린 것 영구 삭제' });
    mocks.ask.mockResolvedValueOnce(false);
    fireEvent.click(purge);
    await waitFor(() => expect(mocks.ask).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('되돌릴 수 없습니다') })));
    await waitFor(() => expect(purge).toBeEnabled());
    let reject!: (reason: unknown) => void;
    mocks.purge.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    fireEvent.click(purge);
    fireEvent.click(purge);
    await waitFor(() => expect(mocks.purge).toHaveBeenCalledWith(9, 1));
    expect(purge).toBeDisabled();
    expect(purge).toHaveAttribute('aria-busy', 'true');
    reject(failure(409, '휴지통에 있는 문서만 영구 삭제할 수 있습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('휴지통에 있는 문서만'), 'error'));
    expect(mocks.purge).toHaveBeenCalledTimes(1);
  });
});

describe('문서 상세', () => {
  it('버전을 최근 것부터 보이고 고른 버전의 파일을 받는다', async () => {
    mocks.getFileList.mockResolvedValue([{ atchFileSn: 76, fileSn: 1 }]);
    mocks.downloadFile.mockResolvedValue(undefined);
    show(<DocumentDetailClient kpngDocSn={9} />);
    expect(await screen.findByRole('heading', { name: '계약서' })).toBeInTheDocument();
    expect(await screen.findByText('맨 위 폴더 › 2026 › 계약')).toBeInTheDocument();
    expect(screen.getByText('금액 고침')).toBeInTheDocument();
    expect(screen.getByText('삭제된 사용자')).toBeInTheDocument();
    press('버전 1 내려받기');
    await waitFor(() => expect(mocks.downloadFile).toHaveBeenCalledWith(76, 1, '계약서.pdf'));
  });

  it('지우기는 읽은 버전으로 한 번만 보내고 거절된 까닭을 보인다', async () => {
    let reject!: (reason: unknown) => void;
    mocks.discard.mockReturnValueOnce(new Promise<void>((_, refuse) => { reject = refuse; }));
    show(<DocumentDetailClient kpngDocSn={9} />);
    const button = await screen.findByRole('button', { name: '지우기' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(mocks.discard).toHaveBeenCalledWith(9, 1));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    reject(failure(409, '다른 사람이 먼저 바꿨습니다.'));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('먼저 바꿨습니다'), 'error'));
    expect(mocks.discard).toHaveBeenCalledTimes(1);
  });

  it('휴지통의 문서는 고치거나 받지 못하고, 영구 삭제하면 목록으로 떠난다', async () => {
    mocks.get.mockResolvedValue(documentDetail({ delDt: '2026-12-28T10:00:00', purgeDt: '2027-01-27T10:00:00', versions: [{ verSeq: 1, orgnlFileNm: '계약서.pdf', fileSz: 1 }] }));
    mocks.purge.mockResolvedValue(undefined);
    show(<DocumentDetailClient kpngDocSn={9} />);
    expect(await screen.findByText(/2027-01-27 10:00까지 두었다가/)).toBeInTheDocument();
    for (const name of ['새 버전 올리기', '고치기', '지우기', /내려받기/]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    press('계약서 영구 삭제');
    await waitFor(() => expect(mocks.leave).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: '계약서' })).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.purge).toHaveBeenCalledWith(9, 1));
    expect(mocks.get, '지운 문서를 다시 읽지 않는다').toHaveBeenCalledTimes(1);
  });

  it('부서를 옮겨 볼 수 없게 되면 앞서 읽은 내용을 치운다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><DocumentDetailClient kpngDocSn={9} /></QueryClientProvider>);
    await screen.findByRole('heading', { name: '계약서' });
    mocks.get.mockRejectedValue(failure(404));
    await client.invalidateQueries();
    expect(await screen.findByRole('heading', { name: '문서를 볼 수 없습니다.' })).toBeInTheDocument();
    expect(screen.queryByText('금액 고침')).not.toBeInTheDocument();
  });
});
