import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScheduleCreateForm, type ScheduleFormValues } from '../ScheduleCreateForm';

/**
 * 수정 화면에서 기존 첨부를 둔 채 새 파일을 고르면 저장 때 새 묶음이 기존 묶음을 대신한다(일반 첨부 API 에 덧붙이는 경로가
 * 없다). 저장 전에 그 사실을 보이는지 본다 — 안내 없이 저장되면 기존 첨부가 사라진 것을 저장 뒤에야 안다.
 */
const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  cancel: vi.fn(),
  toast: vi.fn(),
  getFileList: vi.fn(),
  uploadFiles: vi.fn(),
  downloadFile: vi.fn(),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    user: { permissions: ['SCHEDULE_CREATE', 'FILE_UPLOAD', 'FILE_READ', 'FILE_DOWNLOAD'], authorizationVersion: 'v1' },
  }),
}));

vi.mock('@/app/components/ui/toast', () => ({
  useToast: () => ({ toast: mocks.toast, error: mocks.toast, success: mocks.toast }),
}));

vi.mock('@/services/foundation/file/FileService', () => ({
  fileService: {
    getFileList: mocks.getFileList,
    uploadFiles: mocks.uploadFiles,
    downloadFile: mocks.downloadFile,
  },
}));

const initialData: Partial<ScheduleFormValues> = {
  schdlNm: '첨부 있는 회의',
  schdlCn: '내용',
  schdlBgngYmd: '20260910',
  schdlEndYmd: '20260910',
  schdlPlcNm: '회의실',
  schdlSeCd: '1',
  schdlKndCd: 'B',
  schdlImprtCd: 'A',
  reptSeCd: 'N',
  atchFileSn: 55,
};

function renderEditForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ScheduleCreateForm
        mode="edit"
        initialData={initialData}
        defaultYmd="20260901"
        onSubmit={mocks.submit}
        onCancel={mocks.cancel}
      />
    </QueryClientProvider>,
  );
}

describe('ScheduleCreateForm 첨부 교체 안내', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.submit.mockResolvedValue(undefined);
    mocks.getFileList.mockResolvedValue([
      { atchFileSn: 55, fileSn: 1, fileExtsn: 'pdf', fileMg: 2048, orignlFileNm: '기존계획.pdf' },
    ]);
    mocks.uploadFiles.mockResolvedValue(900);
  });

  it('기존 첨부가 있으면 업로더를 교체로 부르고, 새 파일을 고르면 저장 전에 기존 첨부가 남지 않는다고 알린다', async () => {
    const user = userEvent.setup();
    renderEditForm();

    const existing = await screen.findByText('기존계획.pdf');
    expect(screen.getByText('새 첨부파일로 교체')).toBeInTheDocument();
    expect(screen.queryByText(/저장하면 기존 첨부는 남지 않습니다/)).not.toBeInTheDocument();
    expect(existing.closest('li')).not.toHaveClass('line-through');

    await user.upload(screen.getByLabelText('파일 첨부 선택'), new File(['x'], '새계획.pdf', { type: 'application/pdf' }));

    const notice = await screen.findByText(/새로 고른 파일로 바뀝니다\. 저장하면 기존 첨부는 남지 않습니다\./);
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('함께 두려면 기존 파일을 내려받아 다시 골라 주세요.');
    expect(existing.closest('li')).toHaveClass('line-through');
    // 내려받기는 남긴다 — 기존 파일을 함께 두려면 내려받아 다시 골라야 한다.
    expect(screen.getByRole('button', { name: /내려받기/ })).toBeInTheDocument();

    fireEvent.submit(screen.getByRole('button', { name: '일정 수정' }).closest('form')!);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({ atchFileSn: 900 });
  });

  it('새 파일이 남아 있는 동안에는 기존 첨부 유지·제거를 고를 수 없고, 새 파일을 빼면 기존 첨부를 그대로 저장한다', async () => {
    // 새 파일을 둔 채 '유지'를 누를 수 있으면 유지한 줄 알았던 기존 첨부가 저장 때 교체된다.
    const user = userEvent.setup();
    renderEditForm();

    await screen.findByText('기존계획.pdf');
    await user.upload(screen.getByLabelText('파일 첨부 선택'), new File(['x'], '새계획.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText(/저장하면 기존 첨부는 남지 않습니다/)).toHaveTextContent('바꾸지 않으려면 새로 고른 파일을 빼 주세요.');
    expect(screen.queryByRole('button', { name: /기존 첨부 제거|기존 첨부 유지/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '새계획.pdf 첨부 파일 삭제' }));

    expect(screen.queryByText(/저장하면 기존 첨부는 남지 않습니다/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /기존 첨부 제거/ })).toBeInTheDocument();
    fireEvent.submit(screen.getByRole('button', { name: '일정 수정' }).closest('form')!);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFiles).not.toHaveBeenCalled();
    expect(mocks.submit.mock.calls[0]![0]).toMatchObject({ atchFileSn: 55 });
  });

  it('기존 첨부를 제거하기로 하면 교체 안내 대신 연결 해제 안내를 보이고 업로더를 다시 첨부파일로 부른다', async () => {
    const user = userEvent.setup();
    renderEditForm();

    await screen.findByText('기존계획.pdf');
    await user.click(screen.getByRole('button', { name: /기존 첨부 제거/ }));
    expect(screen.queryByText('새 첨부파일로 교체')).not.toBeInTheDocument();
    expect(screen.getByText('첨부파일')).toBeInTheDocument();

    await user.upload(screen.getByLabelText('파일 첨부 선택'), new File(['x'], '새계획.pdf', { type: 'application/pdf' }));

    expect(screen.queryByText(/저장하면 기존 첨부는 남지 않습니다/)).not.toBeInTheDocument();
    expect(screen.getByText(/저장 시 기존 첨부가 연결 해제됩니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /기존 첨부 유지/ })).not.toBeInTheDocument();
  });
});
