'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';
import { getAuthorizationRequestEpoch, subscribeAuthorizationEpochChange } from '@/lib/auth/authorization-state';
import { isSamePrincipal, type InitialDataPrincipal } from '@/lib/auth/initial-data-principal';
import type { UserInfo } from '@/services/foundation/auth/authService';

export interface ServerInitialData {
  /** 첫 자료와 함께 온 서버 상태(실패 사유 등)를 지금 화면에 써도 되는가. */
  readonly current: boolean;
  /** 조회의 initialData 자리에 넘길 값을 만든다. 돌려준 함수는 조회가 그 값을 쓰려는 순간의 인증 세대를 본다. */
  readonly initialData: <T>(data: T | undefined) => (() => T | undefined) | undefined;
}

/**
 * 서버 컴포넌트가 준 첫 자료를, 그것을 계산한 계정·권한이 지금 사용자이고 화면을 처음 그린 인증 세대가 이어지는 동안만 쓴다.
 *
 * 첫 자료는 그 요청의 계정·권한으로 서버가 계산한 것이다. 계정·권한이 바뀌거나 로그인·로그아웃하면 AuthContext 가 인증 세대를
 * 올리고 조회 캐시를 비우지만, 화면은 마운트된 채 남는다. 두 가지로 막는다.
 * - 세대: TanStack Query 는 조회를 캐시에 다시 만들 때와 자료가 빈 조회에 옵션을 다시 붙일 때 initialData 를 넣는데, 앞선 렌더의
 *   효과가 캐시를 비운 뒤에 늦게 돌면 그 렌더의 옵션이 붙는다. 렌더 때 정한 값으로는 막지 못하므로 첫 자료를 함수로 넘겨 그 순간의
 *   세대를 본다.
 * - 주체(`origin`): 화면이 오류 경계에서 다시 마운트되거나 첫 자료가 계정 전환 뒤에 도착하면 화면은 바뀐 세대를 처음 세대로
 *   기억한다. 그래서 서버가 계산한 주체를 지금 사용자와 비교한다. 서버가 주체를 확인하지 못했으면(null) 쓰지 않는다.
 *   `undefined` 는 주체를 넘기지 않은 호출이라 세대만 본다.
 */
export function useServerInitialData(
  origin: InitialDataPrincipal | null | undefined,
  user: UserInfo | null,
): ServerInitialData {
  const [initialEpoch] = useState(getAuthorizationRequestEpoch);
  // 서버에는 세대가 없다(undefined). 하이드레이션 렌더도 브라우저의 세대를 읽어야 첫 렌더와 같은 판정이 나므로 서버 스냅숏 자리에도
  //   같은 읽기 함수를 둔다.
  const epoch = useSyncExternalStore(subscribeAuthorizationEpochChange, getAuthorizationRequestEpoch, getAuthorizationRequestEpoch);
  const originMatches = origin === undefined || isSamePrincipal(origin, user);
  const initialData = useCallback(
    <T,>(data: T | undefined) => (data === undefined || !originMatches
      ? undefined
      : () => (getAuthorizationRequestEpoch() === initialEpoch ? data : undefined)),
    [initialEpoch, originMatches],
  );
  return { current: epoch === initialEpoch && originMatches, initialData };
}
