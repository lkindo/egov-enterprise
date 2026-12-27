/** 현재 문서의 요청 차단과 로그인 이동이 같은 종료 상태를 본다. 새 로그인이나 문서 전환 뒤에는 남기지 않는다. */
let signedOut: boolean | 'replaced' = false;

export function markSignedOut(reason?: 'replaced'): void {
  if (typeof window !== 'undefined') signedOut = reason ?? true;
}

export function markSignedIn(): void {
  signedOut = false;
}

export function isSignedOut(): boolean {
  return typeof window !== 'undefined' && signedOut !== false;
}

/** 로그인으로 이동하는 도중 홈이 다시 그려져도 서버가 확인한 종료 사유가 사라지지 않게 한다. */
export function signedOutLoginPath(): '/login' | '/login?expired=replaced' {
  return signedOut === 'replaced' ? '/login?expired=replaced' : '/login';
}
