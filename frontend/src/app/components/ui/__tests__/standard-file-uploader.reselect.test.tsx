import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StandardFileUploader } from '../standard-file-uploader';

/*
 * 고르는 입력과 제출할 목록의 역할 분리.
 *
 * 입력 하나가 둘을 겸하면 어느 쪽이든 어긋난다 — 고른 뒤 비우면 네이티브 폼 제출이 화면 목록보다 적어지고, 안 비우면 방금 지운
 * 파일을 다시 고를 수 없다(같은 선택에는 브라우저가 change 를 내지 않는다). 그래서 고르는 입력은 고른 직후 늘 비우고, 제출할
 * 목록은 name 을 준 폼에서만 숨긴 입력에 그대로 옮겨 쓴다. 같은 파일을 다시 골라도 이벤트가 나므로 중복은 목록에 붙일 때 거른다.
 *
 * jsdom 에는 DataTransfer 가 없어 옮겨 쓰는 일은 대역으로 보고(모듈 자체는 select-input-files.test.ts), 실제 브라우저의 선택·
 * 폼 제출 항목은 E2E(board-articles.spec.ts)가 본다.
 */
const mocks = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  selectInputFiles: vi.fn(),
}));

vi.mock('../toast', () => ({ useToast: () => mocks.toast }));
vi.mock('@/lib/attachments/select-input-files', () => ({ selectInputFiles: mocks.selectInputFiles }));

afterEach(() => {
  vi.clearAllMocks();
});

const FIXED_TIME = Date.UTC(2026, 11, 11);
function file(name: string, bytes = 4, lastModified = FIXED_TIME) {
  return new File([new Uint8Array(bytes)], name, { type: 'text/plain', lastModified });
}

const picker = () => screen.getByLabelText('파일 첨부 선택') as HTMLInputElement;
const submitInput = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[type="file"][name]');
const pick = (...files: File[]) => fireEvent.change(picker(), { target: { files } });
const remove = (name: string) => fireEvent.click(screen.getByRole('button', { name: `${name} 첨부 파일 삭제` }));
const SUFFIX = ' 첨부 파일 삭제';
const listed = () => screen.queryAllByRole('button', { name: /첨부 파일 삭제$/u })
  .map((button) => button.getAttribute('aria-label')!.slice(0, -SUFFIX.length));
/** 제출용 입력에 마지막으로 옮겨 쓴 파일 이름. */
const projected = () => (mocks.selectInputFiles.mock.lastCall?.[1] as File[] | undefined)?.map((f) => f.name);

describe('StandardFileUploader — 고르는 입력과 제출용 입력', () => {
  it('고르는 입력에는 이름이 없고, name 을 줄 때만 그 이름의 숨긴 제출용 입력을 둔다', () => {
    const plain = render(<StandardFileUploader />);
    expect(plain.container.querySelectorAll('input[type="file"]')).toHaveLength(1);
    expect(picker()).not.toHaveAttribute('name');
    plain.unmount();

    const named = render(<StandardFileUploader name="attachments" />);
    expect(named.container.querySelectorAll('input[type="file"]')).toHaveLength(2);
    expect(picker()).not.toHaveAttribute('name');
    const submit = submitInput(named.container)!;
    expect(submit).toHaveAttribute('name', 'attachments');
    expect(submit).toHaveAttribute('hidden');
    expect(submit).toHaveAttribute('multiple');
    expect(submit).not.toBe(picker());
    // 이름표는 고르는 입력 하나만 가리킨다.
    expect(screen.getAllByLabelText('파일 첨부 선택')).toHaveLength(1);
    expect(picker().closest('label')).not.toContainElement(submit);

    named.rerender(<StandardFileUploader name="attachments" disabled />);
    expect(submitInput(named.container)).toBeDisabled();
  });

  it('고른 파일을 목록으로 옮긴 뒤 고르는 입력을 비운다 — 방금 지운 파일을 다시 고를 수 있다', async () => {
    const user = userEvent.setup();
    const a = file('a.txt');
    render(<StandardFileUploader accept=".txt" />);

    await user.upload(picker(), a);
    expect(listed()).toEqual(['a.txt']);
    expect(picker().value).toBe('');
    expect(picker().files).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'a.txt 첨부 파일 삭제' }));
    expect(listed()).toEqual([]);
    await user.upload(picker(), a);
    expect(listed()).toEqual(['a.txt']);
  });

  it('목록이 바뀔 때마다 제출용 입력을 목록과 같은 파일·순서로 다시 쓴다 — 추가·삭제, 붙지 않은 선택은 건드리지 않는다', () => {
    const a = file('a.txt');
    const b = file('b.txt');
    const { container } = render(<StandardFileUploader name="files" accept=".txt" maxSizeMB={1} />);
    const submit = submitInput(container);

    pick(a);
    expect(mocks.selectInputFiles).toHaveBeenLastCalledWith(submit, [a]);
    pick(b);
    expect(mocks.selectInputFiles).toHaveBeenLastCalledWith(submit, [a, b]);
    remove('a.txt');
    expect(mocks.selectInputFiles).toHaveBeenLastCalledWith(submit, [b]);
    expect(mocks.selectInputFiles).toHaveBeenCalledTimes(3);

    // 전부 거부된 선택(형식)은 목록을 바꾸지 않으므로 제출용 입력도 그대로다.
    pick(new File(['x'], 'run.exe', { type: 'application/octet-stream' }));
    expect(listed()).toEqual(['b.txt']);
    expect(mocks.selectInputFiles).toHaveBeenCalledTimes(3);
  });
});

describe('StandardFileUploader — 이미 붙은 파일', () => {
  it('같은 파일을 이어서 다시 고르면 붙이지 않고 알린다 — A → B → B 는 [A, B]', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    const b = file('b.txt');
    render(<StandardFileUploader name="files" accept=".txt" onFilesChange={onFilesChange} />);

    pick(a);
    pick(b);
    pick(b);

    expect(listed()).toEqual(['a.txt', 'b.txt']);
    expect(projected()).toEqual(['a.txt', 'b.txt']);
    expect(onFilesChange).toHaveBeenCalledTimes(2);
    expect(onFilesChange).toHaveBeenLastCalledWith([a, b]);
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith('b.txt 파일은 이미 첨부되어 있습니다.');
    expect(mocks.toast.success).toHaveBeenCalledTimes(2);
  });

  it('먼저 붙인 파일을 다시 골라도 붙이지 않고, 지운 뒤에는 다시 붙는다', () => {
    const a = file('a.txt');
    const b = file('b.txt');
    render(<StandardFileUploader accept=".txt" />);

    pick(a);
    pick(b);
    pick(a);
    expect(listed()).toEqual(['a.txt', 'b.txt']);

    remove('a.txt');
    pick(a);
    expect(listed()).toEqual(['b.txt', 'a.txt']);
  });

  it('같은 파일은 이름·크기·수정 시각으로 가른다 — 하나라도 다르면 다른 파일이고, 셋이 같으면 다른 객체여도 같은 파일이다', () => {
    render(<StandardFileUploader accept=".txt" maxFiles={10} />);

    pick(file('a.txt', 4));
    pick(file('a.txt', 5));
    pick(file('a.txt', 4, FIXED_TIME + 1000));
    expect(listed()).toEqual(['a.txt', 'a.txt', 'a.txt']);

    pick(file('a.txt', 4));
    expect(listed()).toHaveLength(3);
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith('a.txt 파일은 이미 첨부되어 있습니다.');
  });

  it('한 번에 놓은 파일 안의 중복도 하나만 붙이고, 중복은 남은 칸을 쓰지 않는다', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    const b = file('b.txt');
    render(<StandardFileUploader accept=".txt" maxFiles={2} onFilesChange={onFilesChange} />);

    fireEvent.drop(picker().closest('label')!, { dataTransfer: { files: [a, file('a.txt')] } });
    expect(listed()).toEqual(['a.txt']);

    // 남은 칸은 하나다. 이미 붙은 a 와 새 b 를 함께 고르면 b 만 붙고 개수 초과를 말하지 않는다.
    pick(a, b);
    expect(listed()).toEqual(['a.txt', 'b.txt']);
    expect(onFilesChange).toHaveBeenLastCalledWith([a, b]);
    expect(mocks.toast.error).not.toHaveBeenCalledWith('최대 2개까지 첨부할 수 있습니다.');
  });

  it('이미 붙은 파일만 고르면 목록·부모·제출용 입력을 건드리지 않는다', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    render(<StandardFileUploader name="files" accept=".txt" onFilesChange={onFilesChange} />);
    pick(a);
    expect(onFilesChange).toHaveBeenCalledTimes(1);
    expect(mocks.selectInputFiles).toHaveBeenCalledTimes(1);

    pick(a);
    expect(onFilesChange).toHaveBeenCalledTimes(1);
    expect(mocks.selectInputFiles).toHaveBeenCalledTimes(1);
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
  });
});

describe('StandardFileUploader — 감싼 폼의 초기화', () => {
  function renderInForm(props: { name?: string } = {}, formProps: React.ComponentProps<'form'> = {}) {
    const onFilesChange = vi.fn();
    const view = render(
      <div>
        <form aria-label="작성" {...formProps}>
          <StandardFileUploader accept=".txt" onFilesChange={onFilesChange} {...props} />
        </form>
        <form aria-label="다른 폼" />
      </div>,
    );
    const form = screen.getByRole('form', { name: '작성' }) as HTMLFormElement;
    const otherForm = screen.getByRole('form', { name: '다른 폼' }) as HTMLFormElement;
    return { ...view, form, otherForm, onFilesChange };
  }

  it('폼이 초기화되면 목록·부모 상태·제출용 입력을 함께 비우고, 그 뒤에 고른 파일만 남는다', () => {
    const a = file('a.txt');
    const b = file('b.txt');
    const { form, container, onFilesChange } = renderInForm({ name: 'files' });
    pick(a);
    expect(listed()).toEqual(['a.txt']);

    act(() => form.reset());

    expect(listed()).toEqual([]);
    expect(onFilesChange).toHaveBeenLastCalledWith([]);
    expect(mocks.selectInputFiles).toHaveBeenLastCalledWith(submitInput(container), []);

    pick(b);
    expect(listed()).toEqual(['b.txt']);
    expect(projected()).toEqual(['b.txt']);
    expect(onFilesChange).toHaveBeenLastCalledWith([b]);
  });

  it('이름 없는 업로더와 비활성 업로더도 폼 초기화를 따른다', () => {
    const plain = renderInForm();
    pick(file('a.txt'));
    act(() => plain.form.reset());
    expect(listed()).toEqual([]);
    expect(plain.onFilesChange).toHaveBeenLastCalledWith([]);
    plain.unmount();

    const onFilesChange = vi.fn();
    const view = render(<form aria-label="작성"><StandardFileUploader accept=".txt" onFilesChange={onFilesChange} /></form>);
    pick(file('a.txt'));
    view.rerender(<form aria-label="작성"><StandardFileUploader accept=".txt" disabled onFilesChange={onFilesChange} /></form>);
    act(() => (screen.getByRole('form', { name: '작성' }) as HTMLFormElement).reset());
    expect(listed()).toEqual([]);
    expect(onFilesChange).toHaveBeenLastCalledWith([]);
  });

  it('취소된 초기화는 따르지 않는다 — 폼의 네이티브 처리기가 막든 React 처리기가 막든', () => {
    const native = renderInForm({ name: 'files' });
    native.form.addEventListener('reset', (event) => event.preventDefault());
    pick(file('a.txt'));
    act(() => native.form.reset());
    expect(listed()).toEqual(['a.txt']);
    expect(native.onFilesChange).toHaveBeenCalledTimes(1);
    native.unmount();

    const viaReact = renderInForm({ name: 'files' }, { onReset: (event) => event.preventDefault() });
    pick(file('a.txt'));
    act(() => viaReact.form.reset());
    expect(listed()).toEqual(['a.txt']);
    expect(viaReact.onFilesChange).toHaveBeenCalledTimes(1);
  });

  it('다른 폼의 초기화와, 비울 것이 없을 때의 초기화에는 부모를 부르지 않는다', () => {
    const { form, otherForm, onFilesChange } = renderInForm({ name: 'files' });

    act(() => form.reset());
    expect(onFilesChange).not.toHaveBeenCalled();

    pick(file('a.txt'));
    act(() => otherForm.reset());
    expect(listed()).toEqual(['a.txt']);
    expect(onFilesChange).toHaveBeenCalledTimes(1);
  });
});
