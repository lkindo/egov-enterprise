import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { advanceAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { initialDataPrincipalOf } from '@/lib/auth/initial-data-principal';
import type { UserInfo } from '@/services/foundation/auth/authService';
import { useServerInitialData } from '../use-server-initial-data';

/**
 * 서버 첫 자료는 그것을 계산한 계정·권한이 지금 사용자이고, 화면을 처음 그린 인증 세대가 이어지는 동안만 조회에 들어간다.
 *
 * 앞선 렌더의 옵션(첫 자료 포함)은 캐시를 비운 뒤에도 늦게 붙을 수 있다 — 조회를 다시 만들 때와 자료가 빈 조회에 옵션을 다시 붙일 때
 * 모두 TanStack Query 가 initialData 를 넣으므로, 두 경로에서 그 순간의 세대를 보는지 본다. 화면이 다시 마운트되거나 첫 자료가 계정
 * 전환 뒤에 도착하면 세대로는 가릴 수 없어 주체를 비교한다.
 */
const FIRST = { owner: 'alice', responded: true };
const pending = () => new Promise<typeof FIRST>(() => {});

const ALICE: UserInfo = { id: 'alice', esntlId: 'USR_A', name: '앨리스', groups: [], permissions: [], authorizationVersion: 'v1' };
const BOB: UserInfo = { id: 'bob', esntlId: 'USR_B', name: '밥', groups: [], permissions: [], authorizationVersion: 'v1' };
const ALICE_ORIGIN = initialDataPrincipalOf(ALICE);

describe('useServerInitialData', () => {
  it('같은 주체·같은 인증 세대에서는 첫 자료를 조회에 넣는다', () => {
    const { result } = renderHook(() => useServerInitialData(ALICE_ORIGIN, ALICE));
    const client = new QueryClient();

    const observer = new QueryObserver(client, { queryKey: ['same'], queryFn: pending, initialData: result.current.initialData(FIRST) });

    expect(observer.getCurrentResult().data).toEqual(FIRST);
    expect(result.current.current).toBe(true);
  });

  it('세대가 바뀐 뒤에는 앞서 만든 옵션으로 조회를 다시 만들어도 첫 자료를 넣지 않는다', () => {
    const { result } = renderHook(() => useServerInitialData(ALICE_ORIGIN, ALICE));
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
    const { result } = renderHook(() => useServerInitialData(ALICE_ORIGIN, ALICE));
    const client = new QueryClient();
    const staleOptions = { queryKey: ['reattached'], queryFn: pending, initialData: result.current.initialData(FIRST) };

    act(() => { advanceAuthorizationRequestEpoch(); });
    client.clear();
    const observer = new QueryObserver(client, { queryKey: ['reattached'], queryFn: pending });
    observer.setOptions(staleOptions);

    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(client.getQueryData(['reattached'])).toBeUndefined();
  });

  it('첫 자료를 계산한 계정이 지금 사용자와 다르면 처음 그릴 때부터 쓰지 않는다(다시 마운트·계정 전환 뒤 도착)', () => {
    // 세대는 전환 뒤의 것을 처음 세대로 기억한다 — 세대로는 가릴 수 없는 경우다.
    act(() => { advanceAuthorizationRequestEpoch(); });
    const { result } = renderHook(() => useServerInitialData(ALICE_ORIGIN, BOB));
    const client = new QueryClient();

    const observer = new QueryObserver(client, { queryKey: ['remounted'], queryFn: pending, initialData: result.current.initialData(FIRST) });

    expect(observer.getCurrentResult().data).toBeUndefined();
    expect(result.current.current).toBe(false);
  });

  it('같은 계정이라도 권한 버전이 다르면 첫 자료를 쓰지 않는다', () => {
    const { result } = renderHook(() => useServerInitialData(ALICE_ORIGIN, { ...ALICE, authorizationVersion: 'v2' }));

    expect(result.current.initialData(FIRST)).toBeUndefined();
    expect(result.current.current).toBe(false);
  });

  it('서버가 주체를 확인하지 못한 첫 자료(null)는 화면 사용자가 누구든 쓰지 않는다', () => {
    // 사용자 조회만 실패한 요청도 null 이다 — 첫 자료는 다른 계정의 인증으로 계산됐을 수 있다.
    const unknownToNobody = renderHook(() => useServerInitialData(null, null));
    const unknownToAlice = renderHook(() => useServerInitialData(null, ALICE));
    const aliceToNobody = renderHook(() => useServerInitialData(ALICE_ORIGIN, null));

    expect(unknownToNobody.result.current.initialData(FIRST)).toBeUndefined();
    expect(unknownToNobody.result.current.current).toBe(false);
    expect(unknownToAlice.result.current.initialData(FIRST)).toBeUndefined();
    expect(aliceToNobody.result.current.initialData(FIRST)).toBeUndefined();
  });

  it('첫 자료가 없으면 initialData 자리를 비운다', () => {
    const { result } = renderHook(() => useServerInitialData(ALICE_ORIGIN, ALICE));

    expect(result.current.initialData(undefined)).toBeUndefined();
  });
});
