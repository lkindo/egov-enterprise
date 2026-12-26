import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useFilterDraft } from '../use-filter-draft';

describe('useFilterDraft', () => {
  it('초안을 바꾸면 isDirty 가 참이 되고 resetDraft 로 복원된다', () => {
    const { result } = renderHook(
      ({ applied }) => useFilterDraft(applied),
      { initialProps: { applied: { status: 'ALL', dept: 'ALL' } } },
    );

    expect(result.current.isDirty).toBe(false);
    act(() => result.current.updateDraft({ status: 'R' }));
    expect(result.current.draft).toEqual({ status: 'R', dept: 'ALL' });
    expect(result.current.isDirty).toBe(true);

    act(() => result.current.resetDraft({ status: 'ALL', dept: 'ALL' }));
    expect(result.current.draft).toEqual({ status: 'ALL', dept: 'ALL' });
    expect(result.current.isDirty).toBe(false);
  });

  it('외부에서 일부 적용값만 바뀌면 바뀐 축만 반영하고 다른 미제출 초안을 보존한다', () => {
    const { result, rerender } = renderHook(
      ({ applied }) => useFilterDraft(applied),
      { initialProps: { applied: { status: 'ALL', dept: 'A' } } },
    );

    act(() => result.current.updateDraft({ status: 'R' }));
    rerender({ applied: { status: 'ALL', dept: 'B' } });

    expect(result.current.draft).toEqual({ status: 'R', dept: 'B' });
    expect(result.current.isDirty).toBe(true);
  });
});
