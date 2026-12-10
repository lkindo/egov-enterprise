import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectInputFiles } from '@/lib/attachments/select-input-files';
import { StandardFileUploader } from '../standard-file-uploader';

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../toast', () => ({ useToast: () => toastMocks }));
// jsdom 에는 DataTransfer 가 없어 입력 선택을 실제로 쓸 수 없다 — 업로더가 무엇을 투영하는지만 본다(실동작은 E2E).
vi.mock('@/lib/attachments/select-input-files', () => ({ selectInputFiles: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function file(name: string, type: string, bytes = 4) {
  return new File([new Uint8Array(bytes)], name, { type });
}

function input() {
  return screen.getByLabelText('파일 첨부 선택') as HTMLInputElement;
}

function dropZone() {
  const zone = input().closest('label');
  expect(zone).not.toBeNull();
  return zone as HTMLLabelElement;
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('StandardFileUploader', () => {
  it('파일명 300자는 첨부하고 301자는 자동 업로드 전에 거부한다', async () => {
    const onUpload = vi.fn().mockResolvedValue(undefined);
    const acceptedFile = file('가'.repeat(296) + '.pdf', 'application/pdf');
    const rejectedFile = file('가'.repeat(297) + '.pdf', 'application/pdf');
    render(<StandardFileUploader isAutoUpload onUpload={onUpload} />);

    fireEvent.drop(dropZone(), { dataTransfer: { files: [rejectedFile] } });
    expect(onUpload).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith('파일명은 확장자를 포함해 300자 이내로 지정해 주세요.');
    fireEvent.change(input(), { target: { files: [acceptedFile] } });
    await waitFor(() => expect(onUpload).toHaveBeenCalledExactlyOnceWith(acceptedFile, expect.any(Function)));
  });

  it('파일 입력 계약과 제한 안내를 노출하고 키보드 포커스를 제공한다', async () => {
    const user = userEvent.setup();
    render(
      <StandardFileUploader
        name="attachments"
        accept=".pdf,image/*"
        maxFiles={2}
        maxSizeMB={3}
        className="uploader-test"
      />,
    );

    expect(input()).toHaveAttribute('name', 'attachments');
    expect(input()).toHaveAttribute('accept', '.pdf,image/*');
    expect(input()).toHaveAttribute('multiple');
    expect(input()).not.toHaveClass('hidden');
    expect(screen.getByText('최대 2개 파일 / 3MB 제한')).toBeInTheDocument();
    expect(dropZone().parentElement).toHaveClass('uploader-test');

    await user.tab();
    expect(input()).toHaveFocus();
    expect(dropZone()).toHaveClass('focus-within:ring-2');
  });

  it('유효한 파일을 pending 목록에 추가하고 부모와 동기화한다', () => {
    const onFilesChange = vi.fn();
    const documentFile = file('guide.pdf', 'application/pdf');
    render(<StandardFileUploader accept=".pdf" onFilesChange={onFilesChange} />);

    fireEvent.change(input(), { target: { files: [documentFile] } });

    expect(screen.getByText('guide.pdf')).toBeInTheDocument();
    expect(screen.getByText('첨부 대기 중 (폼 제출 시 최종 업로드됨)')).toBeInTheDocument();
    expect(onFilesChange).toHaveBeenLastCalledWith([documentFile]);
    expect(toastMocks.success).toHaveBeenCalledWith('1개의 파일이 추가되었습니다.');
  });

  it.each([
    ['확장자', '.pdf', file('REPORT.PDF', '')],
    ['MIME 그룹', 'image/*', file('photo.bin', 'image/png')],
    ['정확한 MIME', 'application/pdf', file('download', 'application/pdf')],
  ])('%s accept 규칙에 맞는 드롭 파일을 허용한다', (_label, accept, acceptedFile) => {
    render(<StandardFileUploader accept={accept} />);

    fireEvent.drop(dropZone(), { dataTransfer: { files: [acceptedFile] } });

    expect(screen.getByText(acceptedFile.name)).toBeInTheDocument();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });

  it('[DIP B5 F9] accept 를 주지 않으면 서버가 받는 확장자만 받는다 — 실행 파일은 선택 단계에서 막는다', () => {
    render(<StandardFileUploader />);
    expect(input().getAttribute('accept')).toContain('.hwp');
    fireEvent.drop(dropZone(), { dataTransfer: { files: [file('setup.exe', 'application/octet-stream')] } });
    expect(toastMocks.error).toHaveBeenCalledWith('setup.exe 형식은 첨부할 수 없습니다.');
    fireEvent.drop(dropZone(), { dataTransfer: { files: [file('report.hwp', 'application/octet-stream')] } });
    expect(screen.getByText('report.hwp')).toBeInTheDocument();
  });

  it('드래그 상태를 표시하고 허용되지 않은 형식은 차단한다', () => {
    render(<StandardFileUploader accept=".pdf" />);
    const executable = file('payload.exe', 'application/octet-stream');

    fireEvent.dragOver(dropZone());
    expect(screen.getByText('여기에 파일을 놓으세요')).toBeInTheDocument();

    fireEvent.drop(dropZone(), { dataTransfer: { files: [executable] } });

    expect(screen.getByText('클릭하거나 파일을 이곳에 드래그하세요')).toBeInTheDocument();
    expect(screen.queryByText('payload.exe')).not.toBeInTheDocument();
    expect(toastMocks.error).toHaveBeenCalledWith('payload.exe 형식은 첨부할 수 없습니다.');
  });

  it('용량 제한을 넘는 파일은 차단한다', () => {
    render(<StandardFileUploader maxSizeMB={1} />);
    const oversized = file('large.pdf', 'application/pdf', 1024 * 1024 + 1);

    fireEvent.change(input(), { target: { files: [oversized] } });

    expect(screen.queryByText('large.pdf')).not.toBeInTheDocument();
    expect(toastMocks.error).toHaveBeenCalledWith('large.pdf 크기가 1MB를 초과합니다.');
  });

  it('maxFiles의 남은 슬롯만 추가하고 초과 사실을 알린다', () => {
    const onFilesChange = vi.fn();
    const files = [
      file('one.txt', 'text/plain'),
      file('two.txt', 'text/plain'),
      file('three.txt', 'text/plain'),
    ];
    render(<StandardFileUploader maxFiles={2} onFilesChange={onFilesChange} />);

    fireEvent.change(input(), { target: { files } });

    expect(screen.getByText('one.txt')).toBeInTheDocument();
    expect(screen.getByText('two.txt')).toBeInTheDocument();
    expect(screen.queryByText('three.txt')).not.toBeInTheDocument();
    expect(onFilesChange).toHaveBeenLastCalledWith(files.slice(0, 2));
    expect(toastMocks.error).toHaveBeenCalledWith('최대 2개까지 첨부할 수 있습니다.');
  });

  it('삭제 버튼으로 파일과 부모 상태를 함께 제거한다', async () => {
    const onFilesChange = vi.fn();
    const documentFile = file('remove-me.pdf', 'application/pdf');
    render(<StandardFileUploader onFilesChange={onFilesChange} />);
    fireEvent.change(input(), { target: { files: [documentFile] } });

    const removeButton = screen.getByRole('button', { name: 'remove-me.pdf 첨부 파일 삭제' });
    expect(removeButton).toHaveClass('focus-visible:opacity-100');
    await userEvent.click(removeButton);

    expect(screen.queryByText('remove-me.pdf')).not.toBeInTheDocument();
    expect(onFilesChange).toHaveBeenLastCalledWith([]);
  });

  it('실제 자동 업로드의 진행률을 0~100으로 제한하고 완료 상태로 전환한다', async () => {
    const upload = deferred<void>();
    const onUpload = vi.fn((_file: File, onProgress: (progress: number) => void) => {
      onProgress(150);
      return upload.promise;
    });
    render(<StandardFileUploader isAutoUpload onUpload={onUpload} />);

    fireEvent.change(input(), { target: { files: [file('actual.pdf', 'application/pdf')] } });

    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));
    const progress = screen.getByRole('progressbar', { name: 'actual.pdf 업로드 진행률' });
    expect(progress).toHaveAttribute('aria-valuenow', '100');
    expect(progress.firstElementChild).toHaveStyle({ width: '100%' });

    upload.resolve();
    await waitFor(() => expect(screen.getByTestId('icon-checkcircle2')).toBeInTheDocument());
  });

  it('실제 자동 업로드 실패를 오류 상태와 toast로 알린다', async () => {
    const onUpload = vi.fn().mockRejectedValue(new Error('network down'));
    render(<StandardFileUploader isAutoUpload onUpload={onUpload} />);

    fireEvent.change(input(), { target: { files: [file('failed.pdf', 'application/pdf')] } });

    await waitFor(() => expect(screen.getByTestId('icon-alertcircle')).toBeInTheDocument());
    expect(toastMocks.error).toHaveBeenCalledWith('failed.pdf 업로드에 실패했습니다.');
  });

  /*
    올리는 함수 없이 자동 모드를 켜는 것은 개발자 실수다 — 형식이 막고(@ts-expect-error 가 그 증거다), 형식 밖에서 들어와도
    올리지 않은 파일을 가짜 진행률로 '완료'라고 그리지 않는다. 파일은 대기(폼 제출 때 올림)로 남고 타이머도 만들지 않는다.
  */
  it.each([
    ['빠진', undefined],
    ['null 인', null],
  ])('업로드 함수가 %s 자동 모드는 완료로 그리지 않고 대기로 둔다', (_label, missing) => {
    vi.useFakeTimers();
    const baselineTimers = vi.getTimerCount();
    // @ts-expect-error 자동 업로드는 onUpload 가 필수다.
    render(<StandardFileUploader isAutoUpload onUpload={missing} />);

    fireEvent.change(input(), { target: { files: [file('pending.pdf', 'application/pdf')] } });
    act(() => vi.advanceTimersByTime(5000));

    expect(screen.getByText('첨부 대기 중 (폼 제출 시 최종 업로드됨)')).toBeInTheDocument();
    expect(screen.queryByTestId('icon-checkcircle2')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: 'pending.pdf 업로드 진행률' })).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(baselineTimers);
  });

  it('disabled 상태에서는 파일 선택·드롭·첨부 삭제를 모두 차단한다', () => {
    const onFilesChange = vi.fn();
    const initial = file('initial.pdf', 'application/pdf');
    const added = file('added.pdf', 'application/pdf');
    const dropped = file('dropped.pdf', 'application/pdf');

    const { rerender } = render(<StandardFileUploader onFilesChange={onFilesChange} />);
    fireEvent.change(input(), { target: { files: [initial] } });
    expect(screen.getByText('initial.pdf')).toBeInTheDocument();
    expect(onFilesChange).toHaveBeenCalledTimes(1);

    rerender(<StandardFileUploader disabled onFilesChange={onFilesChange} />);

    const deleteButton = screen.getByRole('button', { name: 'initial.pdf 첨부 파일 삭제' });
    expect(input()).toBeDisabled();
    expect(deleteButton).toBeDisabled();

    fireEvent.change(input(), { target: { files: [added] } });
    fireEvent.drop(dropZone(), { dataTransfer: { files: [dropped] } });
    fireEvent.click(deleteButton);

    expect(screen.getByText('initial.pdf')).toBeInTheDocument();
    expect(screen.queryByText('added.pdf')).not.toBeInTheDocument();
    expect(screen.queryByText('dropped.pdf')).not.toBeInTheDocument();
    expect(onFilesChange).toHaveBeenCalledTimes(1);
  });
});

/*
  입력 선택은 화면 목록의 투영이다 — 목록을 바꾸는 모든 경로가 끝에 이 업로더의 입력으로 목록과 같은 파일(순서 포함)을 투영한다.
  File 은 열거 속성이 없어 깊은 비교로는 서로 다른 파일도 같다고 본다 — 파일마다 같은 객체인지 본다.
*/
describe('StandardFileUploader 입력 선택 투영', () => {
  function listedNames() {
    return screen.queryAllByRole('button', { name: / 첨부 파일 삭제$/ })
      .map((button) => button.getAttribute('aria-label')!.replace(/ 첨부 파일 삭제$/, ''));
  }

  function expectProjected(expected: File[]) {
    const [target, projected] = vi.mocked(selectInputFiles).mock.lastCall ?? [];
    expect(target).toBe(input());
    expect(projected?.map((f) => f.name)).toEqual(expected.map((f) => f.name));
    expected.forEach((f, index) => expect(projected?.[index]).toBe(f));
    expect(listedNames()).toEqual(expected.map((f) => f.name));
  }

  it('나눠 고르면 입력 선택은 이번 선택이 아니라 지금까지 붙은 목록 전체다', () => {
    const first = file('a.txt', 'text/plain');
    const second = file('b.txt', 'text/plain');
    render(<StandardFileUploader />);

    fireEvent.change(input(), { target: { files: [first] } });
    expectProjected([first]);
    fireEvent.change(input(), { target: { files: [second] } });
    expectProjected([first, second]);
  });

  it('드롭한 파일도 입력 선택에 실린다', () => {
    const selected = file('picked.txt', 'text/plain');
    const dropped = file('dropped.txt', 'text/plain');
    render(<StandardFileUploader />);

    fireEvent.change(input(), { target: { files: [selected] } });
    fireEvent.drop(dropZone(), { dataTransfer: { files: [dropped] } });

    expectProjected([selected, dropped]);
  });

  it('삭제하면 입력 선택이 남은 목록이 되고, 다 지우면 빈 선택이다', () => {
    const first = file('a.txt', 'text/plain');
    const second = file('b.txt', 'text/plain');
    const onFilesChange = vi.fn();
    render(<StandardFileUploader onFilesChange={onFilesChange} />);
    fireEvent.change(input(), { target: { files: [first, second] } });

    fireEvent.click(screen.getByRole('button', { name: 'a.txt 첨부 파일 삭제' }));
    expectProjected([second]);
    fireEvent.click(screen.getByRole('button', { name: 'b.txt 첨부 파일 삭제' }));
    expectProjected([]);
    expect(onFilesChange).toHaveBeenCalledTimes(3);
  });

  it('전부 거부된 선택은 목록을 바꾸지 않되 입력 선택을 목록으로 다시 쓴다', () => {
    const kept = file('kept.pdf', 'application/pdf');
    const onFilesChange = vi.fn();
    render(<StandardFileUploader accept=".pdf" onFilesChange={onFilesChange} />);

    fireEvent.change(input(), { target: { files: [file('first.exe', 'application/octet-stream')] } });
    expect(selectInputFiles).toHaveBeenCalledTimes(1);
    expectProjected([]);

    fireEvent.change(input(), { target: { files: [kept] } });
    vi.mocked(selectInputFiles).mockClear();
    fireEvent.change(input(), { target: { files: [file('second.exe', 'application/octet-stream')] } });

    expect(selectInputFiles).toHaveBeenCalledTimes(1);
    expectProjected([kept]);
    // 목록이 그대로인 선택은 부모에 알리지 않는다.
    expect(onFilesChange).toHaveBeenCalledTimes(1);
  });

  it('일부만 받은 선택은 받은 파일만 입력 선택에 남는다', () => {
    const accepted = file('ok.pdf', 'application/pdf');
    render(<StandardFileUploader accept=".pdf" />);

    fireEvent.change(input(), { target: { files: [accepted, file('bad.exe', 'application/octet-stream')] } });

    expectProjected([accepted]);
  });

  it('maxFiles 를 넘긴 선택은 자른 목록만 입력 선택에 남는다', () => {
    const files = [file('one.txt', 'text/plain'), file('two.txt', 'text/plain'), file('three.txt', 'text/plain')];
    render(<StandardFileUploader maxFiles={2} />);

    fireEvent.change(input(), { target: { files } });

    expectProjected(files.slice(0, 2));
  });
});
