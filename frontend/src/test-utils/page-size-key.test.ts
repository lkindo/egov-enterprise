// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { expectPageSizeInQueryKey } from './page-size-key';

describe('expectPageSizeInQueryKey', () => {
  it('크기를 키에 담고 같은 크기에 같은 키를 내는 factory 만 통과한다', () => {
    expectPageSizeInQueryKey((size) => ({ queryKey: ['rows', 'list', { page: 1, size }] }));
    expect(() => expectPageSizeInQueryKey(() => ({ queryKey: ['rows', 'list', { page: 1 }] }))).toThrow(/크기가 키에 없다/);
    let calls = 0;
    expect(() => expectPageSizeInQueryKey((size) => ({ queryKey: ['rows', size, calls += 1] }))).toThrow(/같은 크기의 두 호출/);
  });
});
