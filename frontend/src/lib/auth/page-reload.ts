import { loginReturnPath } from '@/lib/auth/login-return-path';

/*
 * 지금 화면을 서버에서 다시 받는다. 화면이 떠 있는 채 다른 계정이 확정됐거나, 같은 사람이 지금 화면에 들어갈 권한을 잃었을 때
 * AuthContext 가 부른다.
 *
 * 화면이 들고 있는 것은 처음 그린 계정·권한으로 정해졌다 — 페이지 접근 판정(proxy.ts), 서버 첫 자료와 서버 props, 화면의 로컬
 * 상태, 라우터 캐시. 조회 캐시만 비워서는 이것들이 다음 계정에게 남으므로 문서를 다시 받아 모두 새 계정·권한으로 다시 정한다.
 * 시험이 대신할 수 있게 따로 둔다.
 */

/** 같은 사람이 지금 자리를 다시 받는다 — 주소를 그대로 둔다. */
export function reloadCurrentPage(): void {
  window.location.reload();
}

/**
 * 다른 계정으로 지금 자리를 다시 연다. 경로와 자리를 가리키는 구조 키만 넘긴다 — 검색어 같은 자유 입력은 이전 계정이 넣은
 * 것이라 새 계정의 요청으로 다시 보내지 않는다(계정이 바뀌면 목록 조건을 지우는 것과 같은 경계다).
 *
 * 옮기기 전에 {@code takeDownApp} 으로 앱 화면을 내린다 — 나가기 확인·이탈 확인은 화면이 등록하므로, 화면이 남아 있으면 사용자가
 * 머물기를 골라 이전 계정의 화면이 새 계정의 세션으로 남는다. 이전 계정이 저장하지 않은 입력은 버린다.
 */
export function reopenForAnotherAccount(takeDownApp: () => void): void {
  takeDownApp();
  window.location.replace(loginReturnPath(window.location.pathname, window.location.search));
}
