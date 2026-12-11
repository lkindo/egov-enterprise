import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StandardFileUploader } from '../standard-file-uploader';

/*
 * 고르는 입력은 고르는 일만 한다.
 *
 * 입력이 고른 파일을 쥔 채 남으면 방금 지운 파일을 다시 고를 수 없다(같은 선택에는 브라우저가 change 를 내지 않는다). 그래서 고른
 * 파일을 목록으로 옮긴 뒤 입력을 늘 비우고, 폼 제출에 쓸 목록은 onFilesChange 로 내보낸다 — 입력에 이름이 없어 네이티브 폼 제출에는
 * 실리지 않는다. 입력이 비어 있으면 이미 붙은 파일을 다시 골라도 change 가 나므로, 중복은 목록에 붙일 때 거른다.
 *
 * 같은 선택에 change 가 나지 않는 브라우저 동작은 E2E(board-articles.spec.ts, 디스크 경로 파일)가 본다.
 */
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('../toast', () => ({ useToast: () => toast }));

afterEach(() => {
  vi.clearAllMocks();
});

const FIXED_TIME = Date.UTC(2026, 11, 11);
function file(name: string, bytes = 4, lastModified = FIXED_TIME) {
  return new File([new Uint8Array(bytes)], name, { type: 'text/plain', lastModified });
}

const picker = () => screen.getByLabelText('파일 첨부 선택') as HTMLInputElement;
const pick = (...files: File[]) => fireEvent.change(picker(), { target: { files } });
const remove = (name: string) => fireEvent.click(screen.getByRole('button', { name: `${name} 첨부 파일 삭제` }));
const SUFFIX = ' 첨부 파일 삭제';
const listed = () => screen.queryAllByRole('button', { name: /첨부 파일 삭제$/u })
  .map((button) => button.getAttribute('aria-label')!.slice(0, -SUFFIX.length));
const ALREADY = (name: string) => `${name} 파일은 이미 첨부되어 있습니다.`;

describe('StandardFileUploader — 고르는 입력', () => {
  it('입력은 하나이고 이름이 없다 — 붙인 파일은 폼 제출 항목에 실리지 않고 onFilesChange 로만 나간다', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    const { container } = render(
      <form aria-label="작성">
        <input name="title" aria-label="제목" defaultValue="제목" />
        <StandardFileUploader accept=".txt" onFilesChange={onFilesChange} />
      </form>,
    );
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
    expect(picker()).not.toHaveAttribute('name');

    pick(a);

    expect(listed()).toEqual(['a.txt']);
    expect(onFilesChange).toHaveBeenLastCalledWith([a]);
    expect([...new FormData(screen.getByRole('form', { name: '작성' }) as HTMLFormElement).keys()]).toEqual(['title']);
  });

  it('고른 파일을 목록으로 옮긴 뒤 입력을 비운다 — 방금 지운 파일을 다시 고를 수 있다', async () => {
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
});

describe('StandardFileUploader — 이미 붙은 파일', () => {
  it('같은 파일을 이어서 다시 고르면 붙이지 않고 알린다 — A → B → B 는 [A, B]', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    const b = file('b.txt');
    render(<StandardFileUploader accept=".txt" onFilesChange={onFilesChange} />);

    pick(a);
    pick(b);
    pick(b);

    expect(listed()).toEqual(['a.txt', 'b.txt']);
    expect(onFilesChange).toHaveBeenCalledTimes(2);
    expect(onFilesChange).toHaveBeenLastCalledWith([a, b]);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(ALREADY('b.txt'));
    expect(toast.success).toHaveBeenCalledTimes(2);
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
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(ALREADY('a.txt'));
  });

  it('이미 붙은 파일만 고르면 목록과 부모를 건드리지 않는다', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    render(<StandardFileUploader accept=".txt" onFilesChange={onFilesChange} />);
    pick(a);
    expect(onFilesChange).toHaveBeenCalledTimes(1);

    pick(a);
    expect(listed()).toEqual(['a.txt']);
    expect(onFilesChange).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('이미 붙은 파일은 남은 칸을 쓰지 않는다 — 함께 고른 새 파일이 붙고 개수 초과를 말하지 않는다', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    const b = file('b.txt');
    render(<StandardFileUploader accept=".txt" maxFiles={2} onFilesChange={onFilesChange} />);
    pick(a);

    pick(a, b);

    expect(listed()).toEqual(['a.txt', 'b.txt']);
    expect(onFilesChange).toHaveBeenLastCalledWith([a, b]);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(ALREADY('a.txt'));
  });

  // 한 번에 놓은 묶음 안의 사본은 "이미 첨부"가 아니다 — 앞의 것이 개수 초과로 잘릴 수도 있다.
  it('한 번에 놓은 파일 안에서 겹친 것은 말없이 하나만 남기고, 앞의 것이 개수에 잘려도 이미 첨부했다고 말하지 않는다', () => {
    const a = file('a.txt');
    const b = file('b.txt');
    const zone = () => picker().closest('label')!;
    const first = render(<StandardFileUploader accept=".txt" />);
    fireEvent.drop(zone(), { dataTransfer: { files: [a, file('a.txt')] } });
    expect(listed()).toEqual(['a.txt']);
    expect(toast.error).not.toHaveBeenCalled();
    first.unmount();

    render(<StandardFileUploader accept=".txt" maxFiles={1} />);
    fireEvent.drop(zone(), { dataTransfer: { files: [a, b, file('b.txt')] } });
    expect(listed()).toEqual(['a.txt']);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('최대 1개까지 첨부할 수 있습니다.');
  });

  it('이미 붙은 파일의 사본 둘을 한 번에 놓아도 안내는 한 번만 뜨고 목록과 부모는 그대로다', () => {
    const onFilesChange = vi.fn();
    const a = file('a.txt');
    render(<StandardFileUploader accept=".txt" onFilesChange={onFilesChange} />);
    pick(a);
    expect(onFilesChange).toHaveBeenCalledTimes(1);

    fireEvent.drop(picker().closest('label')!, { dataTransfer: { files: [file('a.txt'), file('a.txt')] } });

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(ALREADY('a.txt'));
    expect(listed()).toEqual(['a.txt']);
    expect(onFilesChange).toHaveBeenCalledTimes(1);
  });
});
