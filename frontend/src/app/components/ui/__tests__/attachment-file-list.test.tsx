import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient } from '@/lib/query/list-query-defaults';
import { AttachmentFileList } from '../attachment-file-list';

const mocks = vi.hoisted(() => ({
  permissions: ['FILE_READ', 'FILE_DOWNLOAD'] as string[],
  getFileList: vi.fn(),
  downloadFile: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    user: { role: 'ROLE_USER', permissions: mocks.permissions, authorizationVersion: 'v1' },
  }),
}));

vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: {
    getFileList: mocks.getFileList,
    downloadFile: mocks.downloadFile,
  },
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('AttachmentFileList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permissions = ['FILE_READ', 'FILE_DOWNLOAD'];
    mocks.getFileList.mockResolvedValue([
      { atchFileSn: 55, fileSn: 1, fileExtsn: 'pdf', fileMg: 2048, orignlFileNm: '업무계획.pdf' },
    ]);
    mocks.downloadFile.mockResolvedValue(undefined);
  });

  it('FILE_READ 와 FILE_DOWNLOAD 권한이 있으면 파일 목록과 내려받기 단추를 그리고 내려받기를 호출한다', async () => {
    renderWithQuery(<AttachmentFileList atchFileSn={55} />);

    expect(await screen.findByText('업무계획.pdf')).toBeInTheDocument();
    const downloadButton = screen.getByRole('button', { name: /내려받기/ });
    fireEvent.click(downloadButton);

    await waitFor(() => expect(mocks.downloadFile).toHaveBeenCalledWith(55, 1, '업무계획.pdf'));
  });

  it('FILE_READ 만 있고 FILE_DOWNLOAD 권한이 없으면 파일 이름만 보이고 내려받기 단추는 숨긴다', async () => {
    mocks.permissions = ['FILE_READ'];
    renderWithQuery(<AttachmentFileList atchFileSn={55} />);

    expect(await screen.findByText('업무계획.pdf')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /내려받기/ })).toBeNull();
  });

  it('FILE_READ 권한이 없으면 목록 API 를 호출하지 않고 권한 안내를 표시한다', () => {
    mocks.permissions = ['FILE_DOWNLOAD'];
    renderWithQuery(<AttachmentFileList atchFileSn={55} />);

    expect(mocks.getFileList).not.toHaveBeenCalled();
    expect(screen.getByText('첨부파일 목록을 볼 수 있는 권한이 없습니다.')).toBeInTheDocument();
  });

  it('목록 조회 실패 시 오류 안내와 다시 시도 단추를 표시하고 재조회를 수행한다', async () => {
    mocks.getFileList
      .mockRejectedValueOnce(new Error('403'))
      .mockResolvedValueOnce([
        { atchFileSn: 55, fileSn: 1, fileExtsn: 'pdf', fileMg: 2048, orignlFileNm: '업무계획.pdf' },
      ]);
    renderWithQuery(<AttachmentFileList atchFileSn={55} />);

    expect(await screen.findByText('첨부파일 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('업무계획.pdf')).toBeInTheDocument();
  });

  it('목록을 받아 그리면 같은 묶음을 조회한 다른 화면의 실패를 함께 보이지 않는다', async () => {
    mocks.getFileList.mockRejectedValue(new Error('503'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AttachmentFileList atchFileSn={55} title="조회하는 화면" />
        <AttachmentFileList atchFileSn={55} title="받은 화면" files={[{ fileSn: 1, fileName: '실적표.xlsx', fileSize: 2048 }]} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('실적표.xlsx')).toBeInTheDocument();
    expect(await screen.findAllByText('첨부파일 목록을 불러오지 못했습니다.')).toHaveLength(1);
  });

  it('첫 목록 조회가 5xx 로 실패해도 앱 기본의 오류 경계로 올리지 않고 인라인 실패와 다시 시도를 둔다', async () => {
    mocks.getFileList.mockRejectedValueOnce(Object.assign(new Error('HTTP 503'), { response: { status: 503 } }));
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <AttachmentFileList atchFileSn={55} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('첨부파일 목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('목록 조회 응답이 배열이 아니어도 예외 없이 비표시로 방어한다', async () => {
    mocks.getFileList.mockResolvedValueOnce({ editable: true } as unknown as []);
    const { container } = renderWithQuery(<AttachmentFileList atchFileSn={42} />);

    await waitFor(() => {
      expect(mocks.getFileList).toHaveBeenCalled();
      expect(container.firstChild).toBeNull();
    });
  });

  it('내려받기 실패 시 error 메서드가 없는 toast 목업에서도 안전하게 오류를 알린다', async () => {
    mocks.downloadFile.mockRejectedValueOnce(new Error('network fail'));
    renderWithQuery(<AttachmentFileList atchFileSn={55} />);

    const downloadButton = await screen.findByRole('button', { name: /내려받기/ });
    fireEvent.click(downloadButton);

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith('첨부파일을 내려받지 못했습니다.', 'error'),
    );
  });

  it('편집 모드에서 기존 첨부 제거·유지 토글을 호출한다', async () => {
    const onToggleClear = vi.fn();
    const { rerender } = renderWithQuery(
      <AttachmentFileList atchFileSn={55} clearable cleared={false} onToggleClear={onToggleClear} />,
    );

    expect(await screen.findByText('업무계획.pdf')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /기존 첨부 제거/ }));
    expect(onToggleClear).toHaveBeenCalledTimes(1);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={client}>
        <AttachmentFileList atchFileSn={55} clearable cleared onToggleClear={onToggleClear} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: /기존 첨부 유지/ })).toBeInTheDocument();
  });

  it('새 파일이 기존 묶음을 대신하면 기존 파일에 취소선을 긋고 저장 전에 남지 않는다고 알리되 내려받기는 남긴다', async () => {
    renderWithQuery(<AttachmentFileList atchFileSn={55} clearable replacing onToggleClear={vi.fn()} />);

    const file = await screen.findByText('업무계획.pdf');
    expect(file).toHaveClass('line-through');
    // 내려받기 단추가 같은 행에 있어 행 전체를 흐리게 하면 글자 대비가 기준(4.5:1) 아래로 떨어진다.
    expect(file.closest('li')).not.toHaveClass('opacity-50');
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('새로 고른 파일로 바뀝니다. 저장하면 기존 첨부는 남지 않습니다.');
    expect(notice).toHaveTextContent('함께 두려면 기존 파일을 내려받아 다시 골라 주세요.');
    expect(notice).toHaveTextContent('바꾸지 않으려면 새로 고른 파일을 빼 주세요.');
    expect(screen.getByRole('button', { name: /내려받기/ })).toBeInTheDocument();
    // 새 파일이 남아 있으면 무엇을 골라도 저장 결과는 교체다 — '유지'를 누를 수 있게 두면 유지된 줄 안다.
    expect(screen.queryByRole('button', { name: /기존 첨부 제거|기존 첨부 유지/ })).not.toBeInTheDocument();
  });

  it('내려받기 권한이 없으면 교체 안내에 내려받아 다시 고르라는 말을 붙이지 않는다', async () => {
    mocks.permissions = ['FILE_READ'];
    renderWithQuery(<AttachmentFileList atchFileSn={55} clearable replacing onToggleClear={vi.fn()} />);

    await screen.findByText('업무계획.pdf');
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('저장하면 기존 첨부는 남지 않습니다.');
    expect(notice).not.toHaveTextContent('내려받아');
  });

  it('기존 첨부를 제거하기로 했으면 교체 안내를 겹쳐 보이지 않는다', async () => {
    renderWithQuery(<AttachmentFileList atchFileSn={55} clearable cleared replacing onToggleClear={vi.fn()} />);

    await screen.findByText('업무계획.pdf');
    expect(screen.queryByText(/저장하면 기존 첨부는 남지 않습니다/)).not.toBeInTheDocument();
    expect(screen.getByText(/저장 시 기존 첨부가 연결 해제됩니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /기존 첨부 유지/ })).not.toBeInTheDocument();
  });
});
