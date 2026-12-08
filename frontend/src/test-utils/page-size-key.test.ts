// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { expectPageSizeInQueryKey } from './page-size-key';

describe('expectPageSizeInQueryKey', () => {
  it('크기를 키에 담는 factory 는 통과한다', () => {
    expectPageSizeInQueryKey((size) => ({ queryKey: ['rows', 'list', { page: 1, size }] }));
  });

  it('크기를 받고도 키에 넣지 않는 factory 는 붉다', () => {
    expect(() => expectPageSizeInQueryKey(() => ({ queryKey: ['rows', 'list', { page: 1 }] })))
      .toThrow(/크기가 키에 없다/);
  });

  it('호출마다 키가 달라지는 factory 는 붉다', () => {
    let calls = 0;
    expect(() => expectPageSizeInQueryKey((size) => ({ queryKey: ['rows', size, calls += 1] })))
      .toThrow(/같은 크기의 두 호출/);
  });
});
