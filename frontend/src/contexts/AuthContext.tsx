'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'use-intl';
import { SITE_IDENTITY } from '@/config/site-identity';
import { contentLang } from '@/i18n/content-lang';
import { authService, type LogoutOptions, UserInfo } from '@/services/foundation/auth/authService';
import { advanceAuthorizationRequestEpoch, AUTHORIZATION_CHANGED_EVENT, markSignedIn, markSignedOut } from '@/lib/auth/authorization-state';
import { signedOutLoginPath } from '@/lib/auth/sign-out-state';
import { runBeforeSignOut, runOnSessionLost } from '@/lib/auth/before-sign-out';
import type { AuthLoginData } from '@/lib/auth/auth-bff-contract';
import type { SsoAnswer } from '@/lib/auth/sso-bff-contract';
import { LOGIN_UNAVAILABLE_MESSAGE, loginErrorMessage } from '@/lib/auth/login-error';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { announceSession, listenSession } from '@/lib/auth/session-broadcast';
import { canOpenPage } from '@/lib/auth/page-access';
import { reloadCurrentPage, reopenForAnotherAccount } from '@/lib/auth/page-reload';
import { purgeSessionListState } from '@/lib/hooks/use-session-list-state';
import { purgeAllHandoffs, setHandoffOwner } from '@/lib/navigation/target-handoff';
import {
  purgeBoardDraftStorage,
  purgePersistedBoardDraftStorage,
  resetBoardDraftStorageForUser,
  suspendBoardDraftStorage,
} from '@/lib/drafts/board-draft-storage';

/** 로그인 화면이 넘기는 자격 증명. 아이디·비밀번호 둘 다 있어야 한다(호출부는 모두 이 모양으로 넘긴다). */
interface LoginCredentials {
  id: string;
  password: string;
}

interface AuthContextType {
  user: UserInfo | null;
  loading: boolean;
  signingOut: boolean;
  mfaPending: boolean;
  login: (credentials: LoginCredentials) => Promise<AuthLoginData>;
  /** 인증 서버에서 돌아온 값으로 통합로그인을 끝낸다. 세션을 여는 절차는 비밀번호 로그인과 같다. */
  completeSsoLogin: (answer: SsoAnswer) => Promise<AuthLoginData>;
  logout: (options?: LogoutOptions) => Promise<void>;
  /** {@code afterAuthorizationChange} 는 서버가 권한 변경(버전 충돌 등)을 알린 뒤의 확인이다 — 답을 받지 못하면 이전 권한을 남기지 않는다. */
  checkAuth: (options?: AuthCheckOptions) => Promise<void>;
  enterMfaChallenge: () => void;
}

export interface AuthCheckOptions {
  afterAuthorizationChange?: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** 응답 없이 끝난 전송 실패의 axios 코드 — 연결 끊김·시간 초과다. */
const TRANSPORT_FAILURE_CODES: readonly string[] = ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED'];

/**
 * 현재 권한 조회가 답을 받지 못했는가(응답 없는 연결 끊김·시간 초과, 429, 5xx) — 세션이 끝났다는 답(401·403 등)과, 받은 답이
 * 계약에 맞지 않는 경우(응답 형식·식별자 검증 실패)와 가른다. 뒤의 둘은 신뢰할 수 없는 답이라 종전처럼 정리한다.
 *
 * 권한은 서버가 요청마다 다시 판정한다. 화면의 권한 표시는 계정·권한 변경 신호가 없는 일상 확인에서만 유지한다.
 */
export function isTransientAuthCheckFailure(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status === 429 || status >= 500) return true;
  if (status !== 0 || typeof error !== 'object' || error === null) return false;
  const { code, response } = error as { code?: unknown; response?: unknown };
  return response === undefined && typeof code === 'string' && TRANSPORT_FAILURE_CODES.includes(code);
}

/** 일시 장애 뒤 다시 묻는 간격(ms). 마지막 간격으로 회복될 때까지 계속 묻고, 포커스·온라인·권한 변경 신호가 먼저 오면 그 확인이 대신한다. */
export const TRANSIENT_AUTH_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;

/**
 * 화면이 떠 있는 채 사용자가 확정됐을 때 지금 화면을 서버에서 다시 받아야 하는가. {@code shown} 은 이 문서가 마지막으로 확정한
 * 사용자다(로그아웃·세션 만료·로그인 시도 중에도 비우지 않는다 — 문서는 그 계정의 라우터 캐시를 들고 있다). 이 탭이 직접 한 로그인이
 * 확정한 사용자는 판정하지 않는다(commitUser 의 signedInHere). 공급자는 루트 레이아웃에 있어 화면 사이의 클라이언트 이동에도 남는다.
 * - 다른 계정(`account`): 페이지 접근·서버 첫 자료·서버 props·로컬 상태·라우터 캐시가 모두 이전 계정으로 정해졌다.
 * - 같은 사람의 권한 변경(`permission`): 지금 경로에 더는 들어갈 수 없을 때만 — 들어갈 수 있으면 작성 중 입력을 두고 조회만
 *   다시 한다. 판정은 라우트 게이트(proxy.ts)와 같은 함수다. 다시 받으면 게이트가 최종 판정한다.
 */
function reloadReasonForConfirmedUser(shown: UserInfo | null, next: UserInfo): 'account' | 'permission' | null {
  if (!shown) return null;
  if (shown.id !== next.id || shown.esntlId !== next.esntlId) return 'account';
  if (shown.authorizationVersion === next.authorizationVersion) return null;
  return canOpenPage(next, window.location.pathname) ? null : 'permission';
}

export function AuthProvider({ 
  children,
  initialUser = null
}: { 
  children: React.ReactNode;
  initialUser?: UserInfo | null;
}) {
  const [user, setUser] = useState<UserInfo | null>(initialUser);
  const [loading, setLoading] = useState(!initialUser);
  const [signingOut, setSigningOut] = useState(false);
  const [isMfaPending, setMfaPending] = useState(false);
  /** 다른 계정으로 다시 여는 중 — 문서가 바뀔 때까지 앱 화면을 내려 둔다(되돌리지 않는다). */
  const [reopening, setReopening] = useState(false);
  const queryClient = useQueryClient();
  const currentUser = useRef(initialUser);
  /** 이 문서가 마지막으로 확정한 사용자 — 다른 탭의 로그인 확인이나 세션 만료로 사용자가 잠시 비어도 남는다. */
  const shownUser = useRef(initialUser);
  /**
   * 다른 탭이 로그인해 사용자를 확인하는 중인가와, 그때 이 탭에 있던 사용자. 확인 전에 사용자를 비우므로 그 사이 다른 탭이 로그아웃하면
   * 이것으로 사용자가 있던 탭인지, 새 쿠키로 받은 자료가 있을 수 있는지 안다.
   */
  const signInCheck = useRef<{ from: UserInfo | null } | null>(null);
  const requestEpoch = useRef(0);
  const inFlightCheck = useRef<{ promise: Promise<void>; afterChange: boolean } | null>(null);
  /**
   * 이 탭이 직접 하는 로그인과 그 세대, 그리고 로그인이 끝나면(성공·실패·추가 인증 대기) 풀리는 약속 — 그동안의 일상 확인은 새로
   * 시작하지 않고 이것을 기다린다. 다른 신호·로그아웃이 세대를 넘긴 로그인은 결과를 버리므로 기다리지 않는다.
   */
  const directLogin = useRef<{ epoch: number; settled: Promise<void> } | null>(null);
  const mfaPending = useRef(false);
  /**
   * 이 탭의 로그아웃이 끝나며 보낸 알림 가운데 아직 이 탭에 닿지 않은 수 — 그 알림은 다음 이벤트 차례에 이 탭의 수신기에도 닿는다. 그 사이
   * 시작된 일상 확인은 알림이 거두고(로그아웃 응답을 받지 못해 세션이 남았으면 이전 사용자를 돌려준다), 그 사이 시작한 로그인은 알림이
   * 밀어내지 않게 로그인이 이 수를 비운다.
   */
  const ownSignOutNotices = useRef(0);
  // 다른 탭이 계정을 바꾸면 서로 다른 로그아웃이 겹칠 수 있다. 모두 끝나야 이 탭의 로그인 응답을 뒤늦게 지울 요청이 없다.
  const pendingSignOuts = useRef<{ run: Promise<void>; userId: string | null }[]>([]);
  // 로그아웃 응답을 받지 못하면 쿠키가 남아 있을 수 있다. 새 로그인 신호 전에는 창 복귀로 이전 계정을 복원하지 않는다.
  const awaitingSignIn = useRef(false);
  const otherTabSignIns = useRef(0);
  const checkAuthRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const transientRetry = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempt: number }>({ timer: null, attempt: 0 });
  const clearTransientRetry = useCallback(() => {
    if (transientRetry.current.timer) clearTimeout(transientRetry.current.timer);
    transientRetry.current = { timer: null, attempt: 0 };
  }, []);
  const scheduleTransientRetry = useCallback(() => {
    const retry = transientRetry.current;
    if (retry.timer) return;
    const delay = TRANSIENT_AUTH_RETRY_DELAYS_MS[Math.min(retry.attempt, TRANSIENT_AUTH_RETRY_DELAYS_MS.length - 1)];
    retry.attempt += 1;
    retry.timer = setTimeout(() => {
      retry.timer = null;
      void checkAuthRef.current();
    }, delay);
  }, []);
  const invalidateAuthCheck = useCallback(() => {
    ++requestEpoch.current;
    inFlightCheck.current = null;
    clearTransientRetry();
  }, [clearTransientRetry]);

  /** {@code signedInHere} 는 이 탭이 직접 한 로그인이 확정한 사용자다 — 로그인 화면이 스스로 전체 문서를 다시 받으므로 다시 열지 않는다. */
  const commitUser = useCallback((nextUser: UserInfo | null, options?: { signedInHere?: boolean; interruptedReissue?: boolean }) => {
    const previous = currentUser.current;
    const identityChanged = previous?.id !== nextUser?.id || previous?.esntlId !== nextUser?.esntlId;
    const authorizationChanged = previous?.authorizationVersion !== nextUser?.authorizationVersion;
    if (identityChanged || authorizationChanged) {
      advanceAuthorizationRequestEpoch();
      // Cancel before removal so an old request cannot repopulate the next account's cache.
      void queryClient.cancelQueries();
      queryClient.clear();
    }
    if (identityChanged || !nextUser) {
      if (nextUser) resetBoardDraftStorageForUser(nextUser);
      else if (!options?.interruptedReissue) purgeBoardDraftStorage();
      else if (previous) suspendBoardDraftStorage(previous);
      // 목록 조건(검색어 포함)도 사용자 귀속이다 — 다음 사용자가 이어받지 않게 함께 지운다.
      purgeSessionListState();
      // 화면 사이 대상 인계도 이전 계정이 고른 것이다 — 다시 연 화면이 그 대상으로 조회하지 않게 새 계정이 둔 것만 남긴다. 계정을 모르던
      //   문서가 같은 계정을 확정할 때는 그 계정의 정상 인계가 남는다.
      purgeAllHandoffs(nextUser);
    }
    if (nextUser) {
      markSignedIn();
      signInCheck.current = null;
      const reason = options?.signedInHere ? null : reloadReasonForConfirmedUser(shownUser.current, nextUser);
      shownUser.current = nextUser;
      // 다시 열기 전에 앱 화면을 내린다(page-reload). 동기로 내려야 옮기기 전에 화면이 등록한 나가기 확인·이탈 확인이 풀린다.
      if (reason === 'account') reopenForAnotherAccount(() => flushSync(() => setReopening(true)));
      // 로그아웃을 마무리하는 중이면 로그아웃이 화면을 옮긴다 — 지금 다시 받으면 로그아웃 요청을 보내기 전에 문서가 바뀐다. 다른 탭의
      // 로그인을 확인하느라 사용자가 빈 동안 시작한 로그아웃은 누구의 것인지 모르므로 시작한 사람을 가리지 않는다.
      else if (reason === 'permission' && !pendingSignOuts.current.length) reloadCurrentPage();
    }
    // [2026-10-21] 첫 화면 직후 재조회가 같은 사용자를 새 객체로 넣으면 context 가 바뀐다. 그때 스트리밍 공개를 기다리는
    //   셸 경계가 있으면 React 가 그 경계를 브라우저에서 다시 그리고 서버 사본이 잠시 숨은 채 남는다 — 내용이 같으면 두지 않는다.
    if (previous === nextUser || (previous && nextUser && JSON.stringify(previous) === JSON.stringify(nextUser))) return;
    currentUser.current = nextUser;
    setUser(nextUser);
  }, [queryClient]);

  // 재발급도 권한을 다시 확인한다. 일시 장애 때 기존 권한은 버리고 초안만 다음 확인까지 격리한다.
  const runAuthCheck = useCallback((reason: 'routine' | 'change' | 'reissue'): Promise<void> => {
    if (typeof window === 'undefined') return Promise.resolve();
    if (mfaPending.current || awaitingSignIn.current) return Promise.resolve();
    if (inFlightCheck.current) return inFlightCheck.current.promise;
    // 이 탭의 직접 로그인이 진행 중이면 일상 확인(창 복귀·온라인·화면 표시·재시도)은 새로 시작하지 않고 그 결과를 기다린다 — 새로
    //   시작하면 로그인이 밀려나 세션이 생겼는데도 실패 문구를 그리고 로그인 화면이 이동하지 않는다. 다른 탭의 로그인·로그아웃과 권한
    //   변경 신호 뒤의 확인은 그대로 로그인을 밀어낸다 — 그 신호가 로그인보다 새 사실이다. 이미 밀려난 로그인은 결과를 버리므로 기다리면
    //   그 사이의 확인(신호 뒤 재시도 포함)이 사라진다 — 지금 세대의 로그인만 기다린다.
    const pendingLogin = directLogin.current;
    if (reason === 'routine' && pendingLogin && pendingLogin.epoch === requestEpoch.current) return pendingLogin.settled;
    const epoch = ++requestEpoch.current;
    const pending = (async () => {
      try {
        const userData = await authService.getCurrentUser();
        if (epoch === requestEpoch.current) {
          clearTransientRetry();
          commitUser(userData ?? null);
        }
      } catch (error) {
        if (epoch !== requestEpoch.current) return;
        if (isTransientAuthCheckFailure(error)) {
          // 답을 받지 못한 것은 세션이 끝났다는 답이 아니다 — 회복될 때까지 다시 묻는다. 일상 확인은 지금 상태와 작성 중 입력을 둔다.
          //   신호 뒤의 확인은 이전 사용자를 남기지 않되, 다시 묻지 않으면 다음 창 복귀까지 로그아웃된 모습으로 남는다.
          if (reason !== 'routine') commitUser(null, { interruptedReissue: reason === 'reissue' });
          scheduleTransientRetry();
          return;
        }
        // A rejected current-authority response must not preserve old grants.
        clearTransientRetry();
        commitUser(null);
      } finally {
        if (epoch === requestEpoch.current) setLoading(false);
      }
    })();
    inFlightCheck.current = { promise: pending, afterChange: reason === 'change' };
    void pending.finally(() => {
      if (inFlightCheck.current?.promise === pending) inFlightCheck.current = null;
    });
    return pending;
  }, [clearTransientRetry, commitUser, scheduleTransientRetry]);

  const checkAuth = useCallback((options?: AuthCheckOptions): Promise<void> => {
    if (!options?.afterAuthorizationChange) return runAuthCheck('routine');
    // 진행 중인 일상 확인이 이 확인을 대신하지 않게 먼저 무효화한다.
    invalidateAuthCheck();
    return runAuthCheck('change');
  }, [invalidateAuthCheck, runAuthCheck]);

  useEffect(() => {
    checkAuthRef.current = () => runAuthCheck('routine');
  }, [runAuthCheck]);

  // 화면 사이 인계는 둔 계정을 싣고 지금 계정의 것만 받는다(target-handoff) — 이 문서가 확정한 사용자를 알린다.
  useEffect(() => {
    setHandoffOwner(user);
  }, [user]);
  useEffect(() => () => setHandoffOwner(null), []);

  const enterMfaChallenge = useCallback(() => {
    // Enrollment revokes the ordinary session. Stop polling/WS and discard delayed auth checks.
    mfaPending.current = true;
    setMfaPending(true);
    markSignedOut();
    invalidateAuthCheck();
    commitUser(null);
    setLoading(false);
  }, [commitUser, invalidateAuthCheck]);

  const signInWith = useCallback(async (request: () => Promise<AuthLoginData>) => {
    if (pendingSignOuts.current.length) throw new Error(LOGIN_UNAVAILABLE_MESSAGE);
    mfaPending.current = false;
    setMfaPending(false);
    // 표시하던 사용자(shownUser)는 비우지 않는다 — 이 시도가 실패하거나 추가 인증에서 멈추면 문서는 여전히 이전 계정의 것이고, 시도 중에
    //   다른 탭의 계정이 먼저 확정돼도 그 판정은 이전 계정과 비교해야 한다. 이 시도가 확정한 사용자만 아래에서 다시 열기를 건너뛴다.
    signInCheck.current = null;
    // 아직 닿지 않은 이 탭의 로그아웃 알림은 이 로그인보다 먼저 끝난 로그아웃의 것이다 — 닿아도 이 로그인을 밀어내지 않게 버린다.
    ownSignOutNotices.current = 0;
    advanceAuthorizationRequestEpoch();
    const epoch = ++requestEpoch.current;
    inFlightCheck.current = null;
    clearTransientRetry();
    let settleDirectLogin = () => {};
    const attempt = { epoch, settled: new Promise<void>((resolve) => { settleDirectLogin = resolve; }) };
    directLogin.current = attempt;
    setLoading(true);
    commitUser(null);
    try {
      // Next.js Route Handler 로그인 호출 (토큰은 쿠키로 설정됨)
      const result = await request();
      if (epoch !== requestEpoch.current) throw new Error('Superseded authentication attempt');
      awaitingSignIn.current = false;
      // 공유 세션 쿠키가 이 응답으로 바뀌었다 — 다른 탭이 이전 계정 상태로 남지 않게 현재 사용자 확인보다 먼저 알린다(결정 17).
      announceSession({ type: 'signed-in' });
      if (result.authenticationStage === 'MFA_REQUIRED' || result.authenticationStage === 'ENROLLMENT_REQUIRED') {
        enterMfaChallenge();
        return result;
      }

      // 전역 상태 업데이트
      const userData = await authService.getCurrentUser();
      if (epoch !== requestEpoch.current) throw new Error('Superseded authentication attempt');
      // 이 탭이 직접 고른 계정이다 — 로그인 화면이 끝나고 스스로 전체 문서를 다시 받으므로 다른 계정 확정으로 보고 다시 열지 않는다.
      commitUser(userData, { signedInHere: true });
      return result;
    } catch (error) {
      // 요청 제한·서비스 장애만 따로 말하고 나머지는 같은 문구다(DIP D2).
      throw new Error(loginErrorMessage(error));
    } finally {
      if (directLogin.current === attempt) directLogin.current = null;
      settleDirectLogin();
      if (epoch === requestEpoch.current) setLoading(false);
    }
  }, [clearTransientRetry, commitUser, enterMfaChallenge]);

  // 백엔드 기대 필드명 변환: id -> userId
  const login = useCallback((credentials: LoginCredentials) => signInWith(() => authService.login({ userId: credentials.id, password: credentials.password })), [signInWith]);
  const completeSsoLogin = useCallback((answer: SsoAnswer) => signInWith(() => authService.completeSsoLogin(answer)), [signInWith]);

  /**
   * 세션이 끝났을 때의 정리 — 이 탭의 로그아웃이 끝날 때와 다른 탭의 로그아웃 알림을 받았을 때 같다. 그 전에 시작된 확인은 아직 끝나지 않은
   * 세션으로 이전 사용자를 돌려줄 수 있으므로 거두고, 이미 확정했으면 다시 비워 로그인 화면으로 보낸다.
   */
  const settleSignedOut = useCallback((reason?: 'replaced') => {
    // 지금 사용자가 없어도 진행 중인 확인이 이전 사용자를 되살리지 않게 먼저 무효화한다.
    invalidateAuthCheck();
    // 세션은 이미 끝났다 — 사용자 재확인이 먼저 실패해 사용자가 비었어도 보낼 수 없는 대기 일을 거두고 다시 로그인할 때 볼 안내를 남긴다
    //   (Codex 2차 검토). 요청 차단 표지는 사용자가 있던 탭에만 세운다 — 익명 화면의 공개 조회를 막지 않는다.
    runOnSessionLost();
    // 다른 탭의 로그인을 확인하던 중이면 사용자는 이미 비어 있고, 그 사이 화면의 조회는 그 탭이 받은 쿠키로 나갔다. 사용자를 비울 때
    //   캐시를 비웠으므로 그 뒤에 받은 자료는 지금 캐시에만 있다.
    const pendingSignIn = signInCheck.current;
    signInCheck.current = null;
    const fetchedWithOtherSession = () => {
      advanceAuthorizationRequestEpoch();
      void queryClient.cancelQueries();
      queryClient.clear();
    };
    if (!currentUser.current && !pendingSignIn?.from) {
      purgeBoardDraftStorage();
      if (pendingSignIn) fetchedWithOtherSession();
      setLoading(false);
      return;
    }
    markSignedOut(reason);
    advanceAuthorizationRequestEpoch();
    commitUser(null);
    if (pendingSignIn) fetchedWithOtherSession();
    window.location.replace(signedOutLoginPath());
  }, [commitUser, invalidateAuthCheck, queryClient]);

  const signOut = useCallback(async (options?: LogoutOptions) => {
    // 로그아웃 표지를 세우기 전에 등록된 일을 끝낸다 — 결재함의 되돌리기 대기 중 승인처럼 화면이 사라지며
    //   보내던 요청이 아래 markSignedOut 에 막혀 조용히 사라지지 않게 한다. 상한을 넘기면 남은 일은 결과를 모른다고 안내를 남긴다.
    const { timedOut } = await runBeforeSignOut();
    if (timedOut) runOnSessionLost();
    mfaPending.current = false;
    setMfaPending(false);
    // 캐시를 비우기 전에 막는다 — 비운 순간 다시 렌더되는 화면의 조회가 여기서 취소된다(DIP B4).
    markSignedOut(options?.reason);
    advanceAuthorizationRequestEpoch();
    ++requestEpoch.current;
    inFlightCheck.current = null;
    clearTransientRetry();
    signInCheck.current = null;
    commitUser(null);
    setLoading(false);
    const signInsAtRequest = otherTabSignIns.current;
    try {
      // Next.js Route Handler 로그아웃 호출 (쿠키 만료 처리 포함)
      if (options?.localOnly) {
        await authService.logout(options);
      } else {
        await authService.logout();
      }
    } catch {
      // 요청 도중 다른 탭이 로그인했다면 그 확인이 끝났는지와 무관하게 다음 창 복귀에서 새 계정을 확인할 수 있어야 한다.
      if (otherTabSignIns.current === signInsAtRequest) awaitingSignIn.current = true;
    } finally {
      // 게시글 본문은 사용자 귀속 데이터다. 원격 로그아웃 성공 여부와 무관하게 현재 브라우저의
      // scoped/legacy 초안을 함께 지워 다음 로그인 사용자가 복원하지 못하게 한다.
      purgeBoardDraftStorage();
      purgeSessionListState();
      // 로그아웃 요청 중에 시작된 확인(창 복귀 등)은 그때 아직 끝나지 않은 세션으로 이전 사용자를 돌려줄 수 있다 — 로그아웃이 끝나는 지금
      //   거둔다. 이 탭이 보낸 알림을 받을 때만 하면 알림이 없는 브라우저에서는 하지 못한다.
      settleSignedOut(options?.reason);
      ownSignOutNotices.current += 1;
      announceSession(options?.reason === 'replaced' ? { type: 'signed-out', reason: 'replaced' } : { type: 'signed-out' });
    }
  }, [clearTransientRetry, commitUser, settleSignedOut]);

  /** 겹친 로그아웃(만료 감시·수동 클릭)은 같은 정리를 기다린다 — 둘째가 첫째가 보내는 중인 승인을 추월해 세션을 먼저 닫지 않는다. */
  const logout = useCallback(async (options?: LogoutOptions) => {
    const userId = currentUser.current?.id ?? null;
    const latest = pendingSignOuts.current.at(-1);
    if (latest && latest.userId === userId) return latest.run;
    const run = signOut(options);
    const entry = { run, userId };
    pendingSignOuts.current.push(entry);
    setSigningOut(true);
    try {
      await run;
    } finally {
      pendingSignOuts.current = pendingSignOuts.current.filter(pending => pending !== entry);
      if (!pendingSignOuts.current.length) setSigningOut(false);
    }
  }, [signOut]);

  useEffect(() => {
    // 구 키는 owner를 판별할 수 없어 어느 계정에도 안전하게 귀속할 수 없다. 복원하지 않고 제거한다.
    purgePersistedBoardDraftStorage();
    void checkAuth();
    const refreshAuthorization = () => {
      if (document.visibilityState !== 'hidden') void checkAuth();
    };
    const authorizationChanged = (event?: Event) => {
      // 권한 변경을 확인하던 요청이 재발급을 일으켜도 그 확인의 폐기 조건을 유지한다.
      const reissued = event instanceof CustomEvent && event.detail === 'session-reissued';
      const afterChange = inFlightCheck.current?.afterChange;
      invalidateAuthCheck();
      void runAuthCheck(reissued && !afterChange ? 'reissue' : 'change');
    };
    // [2026-10-01 결정 17] 다른 탭의 로그인·로그아웃을 따른다. 로그아웃은 '만료' 안내 없이 로그인 화면으로 보낸다 —
    //   사용자가 직접 한 일이다. 다시 로그인했으면 서버에 현재 사용자를 다시 묻는다.
    const stopListening = listenSession((message, sentByThisDocument) => {
      if (message.type === 'signed-in') {
        // 이 탭의 로그인이 보낸 알림이다 — 로그인이 스스로 사용자를 확인한다. 다른 탭의 로그인처럼 확인을 새로 시작하면 진행 중인 로그인이
        //   밀려나 실패한다(맞는 자격에도 로그인 오류를 그리고 전체 문서를 다시 받지 않는다).
        if (sentByThisDocument) return;
        otherTabSignIns.current += 1;
        awaitingSignIn.current = false;
        if (mfaPending.current) {
          invalidateAuthCheck();
          advanceAuthorizationRequestEpoch();
          return;
        }
        // 다른 탭에서 새 세션으로 로그인했으므로 /auth/me 재확인 전에도 이전 계정의 예약 쓰기·확인창·캐시가 새 쿠키로 전송되지 않게 즉시 차단한다.
        setLoading(true);
        signInCheck.current = { from: signInCheck.current?.from ?? currentUser.current };
        if (currentUser.current) commitUser(null);
        else {
          purgeBoardDraftStorage();
          advanceAuthorizationRequestEpoch();
        }
        authorizationChanged();
        return;
      }
      // 이 탭의 로그아웃은 끝날 때 스스로 정리했다(signOut). 그 알림은 그 뒤 닿기 전까지 시작된 확인을 다시 거두되, 그 사이 시작한 로그인은
      //   밀어내지 않는다(로그인이 남은 수를 비운다).
      if (sentByThisDocument) {
        if (ownSignOutNotices.current === 0) return;
        ownSignOutNotices.current -= 1;
      }
      settleSignedOut(message.reason);
    });
    window.addEventListener('focus', refreshAuthorization);
    window.addEventListener('online', refreshAuthorization);
    window.addEventListener(AUTHORIZATION_CHANGED_EVENT, authorizationChanged);
    document.addEventListener('visibilitychange', refreshAuthorization);
    return () => {
      stopListening();
      invalidateAuthCheck();
      window.removeEventListener('focus', refreshAuthorization);
      window.removeEventListener('online', refreshAuthorization);
      window.removeEventListener(AUTHORIZATION_CHANGED_EVENT, authorizationChanged);
      document.removeEventListener('visibilitychange', refreshAuthorization);
    };
  }, [checkAuth, commitUser, invalidateAuthCheck, runAuthCheck, settleSignedOut]);

  // 값이 바뀔 때만 새 객체다 — 이 공급자는 앱 전체를 감싸므로 바뀌지 않은 값으로 아래 경계를 깨우지 않는다.
  const value = useMemo(
    () => ({ user, loading, signingOut, mfaPending: isMfaPending, login, completeSsoLogin, logout, checkAuth, enterMfaChallenge }),
    [user, loading, signingOut, isMfaPending, login, completeSsoLogin, logout, checkAuth, enterMfaChallenge],
  );

  return (
    <AuthContext.Provider value={value}>
      {reopening ? <AccountReopenNotice /> : children}
    </AuthContext.Provider>
  );
}

/** 다른 계정으로 다시 여는 동안 앱 화면 대신 그린다 — 문서가 바뀔 때까지 잠깐 보인다. 최상위 로딩 화면(layout.tsx)과 같은 제목 구조를 둔다. */
function AccountReopenNotice() {
  const t = useTranslations('shell');
  return (
    <main className="flex min-h-screen items-center justify-center">
      <div>
        <h1 className="sr-only" lang={contentLang(SITE_IDENTITY.siteAccessibleName)}>{SITE_IDENTITY.siteAccessibleName}</h1>
        <p role="status" aria-live="polite" className="text-lg font-bold text-primary">{t('reopeningForAnotherAccount')}</p>
      </div>
    </main>
  );
}

/**
 * 공급자 밖에서는 undefined 를 돌려준다 — 권한에 따라 부가 기능만 켜고 끄는 곳(예: 수신자 피커의 부서 탭)이 쓴다.
 * 인증이 필요한 화면은 여전히 {@link useAuth} 로 공급자 부재를 오류로 드러낸다.
 */
export const useOptionalAuth = () => useContext(AuthContext);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
