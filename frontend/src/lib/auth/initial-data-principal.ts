import type { UserInfo } from '@/services/foundation/auth/authService';

/**
 * 서버 컴포넌트가 첫 자료를 계산할 때 쓴 계정·권한. 화면은 지금 로그인한 사용자와 같을 때만 그 첫 자료를 쓴다.
 *
 * 인증 세대만으로는 첫 자료가 누구의 것인지 알 수 없다 — 화면이 오류 경계에서 다시 마운트되거나 첫 자료가 계정 전환 뒤에
 * 도착하면, 화면은 바뀐 세대를 처음 세대로 기억한다. 그래서 서버가 계산한 주체를 첫 자료와 함께 넘긴다.
 */
export interface InitialDataPrincipal {
  readonly id: string;
  readonly esntlId?: string;
  readonly authorizationVersion: string;
}

/** 서버 사용자에서 첫 자료의 주체를 뽑는다. 클라이언트로 직렬화되므로 식별에 필요한 값만 담는다. 로그인하지 않았으면 null. */
export function initialDataPrincipalOf(user: UserInfo | null): InitialDataPrincipal | null {
  if (!user) return null;
  return {
    id: user.id,
    ...(user.esntlId ? { esntlId: user.esntlId } : {}),
    authorizationVersion: user.authorizationVersion,
  };
}

/**
 * 첫 자료의 주체가 지금 사용자와 같은가. 비교하는 값은 AuthContext 가 캐시를 비우는 기준(식별자·권한 버전)과 같다.
 * 서버 주체가 null 이면 같지 않다고 본다 — 서버가 사용자를 읽지 못한 요청(사용자 조회만 실패)도 null 이라, 첫 자료가 로그인하지
 * 않은 상태로 계산됐는지 알 수 없다. 이 주체를 쓰는 화면은 로그인해야 첫 자료가 차므로 버려도 잃는 것이 없다.
 */
export function isSamePrincipal(
  origin: InitialDataPrincipal | null,
  user: Pick<UserInfo, 'id' | 'esntlId' | 'authorizationVersion'> | null,
): boolean {
  if (!origin || !user) return false;
  return origin.id === user.id
    && (origin.esntlId ?? undefined) === (user.esntlId ?? undefined)
    && origin.authorizationVersion === user.authorizationVersion;
}
