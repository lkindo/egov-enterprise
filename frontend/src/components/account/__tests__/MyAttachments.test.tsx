import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MyAttachments } from '../MyAttachments';

const mocks = vi.hoisted(() => ({
  read: vi.fn(), remove: vi.fn(), confirm: vi.fn(), toast: vi.fn(),
  permissions: ['FILE_READ', 'FILE_DELETE'],
}));
vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: { getMyAttachmentUsage: mocks.read, reclaimUnusedFile: mocks.remove },
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'fixture', authorizationVersion: '1', permissions: mocks.permissions } }),
}));
vi.mock('@/app/components/ui/confirm-modal', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('@/app/components/ui/toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MyAttachments /></QueryClientProvider>);
  return userEvent.setup();
}

const usage = {
  usedBytes: 2048, limitBytes: 1024 * 1024,
  page: 1, size: 10, total: 2, totalPage: 1, list: [
    { sizeBytes: 1024 }, { detailId: 'unused', originalName: 'draft.txt', sizeBytes: 1024 },
  ],
};

describe('내 첨부 사용량', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.permissions = ['FILE_READ', 'FILE_DELETE'];
    mocks.read.mockResolvedValue(usage);
  });

  it('미사용 파일만 확인 후 삭제하고 사용량을 다시 읽는다', async () => {
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const user = show();
    expect(await screen.findByText('draft.txt')).toBeVisible();
    expect(screen.getByText(/2.0 KB/)).toBeVisible();
    expect(screen.getByText('업무에 연결됨')).toBeVisible();
    const button = screen.getByRole('button', { name: /draft.txt/ });
    await user.click(button);
    expect(mocks.remove).not.toHaveBeenCalled();
    mocks.read.mockResolvedValue({ ...usage, usedBytes: 1024, total: 1, list: [usage.list[0]] });
    await user.click(button);
    await waitFor(() => expect(screen.queryByText('draft.txt')).toBeNull());
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('unused');
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it('조회 실패를 빈 목록과 구분하고 삭제 권한이 없으면 회수 버튼을 숨긴다', async () => {
    mocks.permissions = ['FILE_READ'];
    mocks.read.mockRejectedValueOnce(new Error('offline'));
    const user = show();
    await user.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText('draft.txt')).toBeVisible();
    expect(screen.queryByRole('button', { name: /draft.txt/ })).toBeNull();
  });

  it('삭제가 거부되면 재전송하지 않고 최신 목록을 읽는다', async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.remove.mockRejectedValue(new Error('linked'));
    const user = show();
    await user.click(await screen.findByRole('button', { name: /draft.txt/ }));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
  });
});
