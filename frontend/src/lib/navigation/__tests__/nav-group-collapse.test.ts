import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'egov.nav-collapsed-groups.v1';

/** 새로 연 화면처럼 모듈의 기억을 비우고 읽는다. */
async function openPage(menuNo: number) {
  vi.resetModules();
  const { useNavGroupCollapsed } = await import('../nav-group-collapse');
  return renderHook(() => useNavGroupCollapsed(menuNo));
}

describe('접어 둔 메뉴 묶음의 기억', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('접은 묶음만 다음에 연 화면에서도 접혀 있다', async () => {
    const first = await openPage(1070000);
    expect(first.result.current[0]).toBe(false);
    act(() => first.result.current[1](true));
    expect(first.result.current[0]).toBe(true);

    expect((await openPage(1070000)).result.current[0]).toBe(true);
    expect((await openPage(1080000)).result.current[0]).toBe(false);
  });

  it('기억이 깨졌거나 저장할 수 없어도 펼친 채로 시작하고 접기는 동작한다', async () => {
    window.localStorage.setItem(KEY, '{깨진 값');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const page = await openPage(1070000);
    expect(page.result.current[0]).toBe(false);
    act(() => page.result.current[1](true));
    expect(page.result.current[0]).toBe(true);
  });
});
