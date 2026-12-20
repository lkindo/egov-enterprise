import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { advanceAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { useServerInitialData } from '../use-server-initial-data';

/**
 * 서버 첫 자료는 화면을 처음 그린 인증 세대 동안만 조회에 들어간다.
 *
 * 앞선 렌더의 옵션(첫 자료 포함)은 캐시를 비운 뒤에도 늦게 붙을 수 있다 — 조회를 다시 만들 때와 자료가 빈 조회에 옵션을 다시 붙일 때
 * 모두 TanStack Query 가 initialData 를 넣으므로, 두 경로에서 그 순간의 세대를 보는지 본다.
 */
const FIRST = { owner: 'alice', responded: true };
const pending = () => new Promise<typeof FIRST>(() => {});

describe('useServerInitialData', () => {
  it('같은 인증 세대에서는 첫 자료를 조회에 넣는다', () => {
    const { result } = renderHook(() => useServerInitialData());
    const client = new QueryClient();

    const observer = new QueryObserver(client, { queryKey: ['same'], queryFn: pending, initialData: result.current.initialData(FIRST) });

    expect(observer.getCurrentResult().data).toEqual(FIRST);
    expect(result.current.current).toBe(true);
  });

  it('세대가 바뀐 뒤에는 앞서 만든 옵션으로 조회를 다시 만들어도 첫 자료를 넣지 않는다', () => {
    const { result } = renderHook(() => useServerInitialData());
    const client = new QueryClient();
    const staleOptions = { queryKey: ['rebuilt'], queryFn: pending, initialData: result.current.initialData(FIRST) };
    new QueryObserver(client, staleOptions);

    act(() => { advanceAuthorizationRequestEpoch(); });
    client.clear();
    const observer = new QueryObserver(client, staleOptions);

    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(result.current.current).toBe(false);
  });

  it('세대가 바뀐 뒤 자료가 빈 조회에 앞서 만든 옵션이 다시 붙어도 첫 자료를 넣지 않는다', () => {
    const { result } = renderHook(() => useServerInitialData());
    const client = new QueryClient();
    const staleOptions = { queryKey: ['reattached'], queryFn: pending, initialData: result.current.initialData(FIRST) };

    act(() => { advanceAuthorizationRequestEpoch(); });
    client.clear();
    const observer = new QueryObserver(client, { queryKey: ['reattached'], queryFn: pending });
    observer.setOptions(staleOptions);

    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(client.getQueryData(['reattached'])).toBeUndefined();
  });

  it('첫 자료가 없으면 initialData 자리를 비운다', () => {
    const { result } = renderHook(() => useServerInitialData());

    expect(result.current.initialData(undefined)).toBeUndefined();
  });
});
