import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectInputFiles } from '../select-input-files';

/** 브라우저의 DataTransfer 처럼, 담은 파일을 담은 순서대로 files 로 내준다. */
class FakeDataTransfer {
  private readonly added: File[] = [];
  readonly items = { add: (file: File) => { this.added.push(file); return null; } };
  get files() {
    return [...this.added] as unknown as FileList;
  }
}

function fakeInput(files: File[], value: string) {
  return { files: files as unknown as FileList, value } as unknown as HTMLInputElement;
}

function names(input: HTMLInputElement) {
  return Array.from(input.files ?? []).map((file) => file.name);
}

const a = new File(['a'], 'a.txt', { type: 'text/plain' });
const b = new File(['b'], 'b.txt', { type: 'text/plain' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('selectInputFiles', () => {
  it('DataTransfer 가 있으면 입력 선택을 목록과 같은 파일·순서로 다시 쓴다 — 이전 선택에 더하지 않는다', () => {
    vi.stubGlobal('DataTransfer', FakeDataTransfer);
    const input = fakeInput([a], 'C:\\fakepath\\a.txt');

    selectInputFiles(input, [b, a]);
    expect(names(input)).toEqual(['b.txt', 'a.txt']);
    expect(input.files?.[0]).toBe(b);
    expect(input.files?.[1]).toBe(a);

    selectInputFiles(input, [b]);
    expect(names(input)).toEqual(['b.txt']);

    selectInputFiles(input, []);
    expect(names(input)).toEqual([]);
    expect(() => selectInputFiles(null, [a])).not.toThrow();
  });

  it('DataTransfer 가 없는 실행 환경에서는 목록이 빌 때만 선택을 비우고, 아니면 그대로 둔다', () => {
    vi.stubGlobal('DataTransfer', undefined);
    const input = fakeInput([a], 'C:\\fakepath\\a.txt');

    selectInputFiles(input, [a, b]);
    expect(input.value).toBe('C:\\fakepath\\a.txt');
    expect(names(input)).toEqual(['a.txt']);

    selectInputFiles(input, []);
    expect(input.value).toBe('');
  });
});
