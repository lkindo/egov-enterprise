'use client';

import React, { useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { User, Lock, LogIn, Loader2, MonitorSmartphone, ShieldCheck, Zap } from "lucide-react";

import { loginErrorKind, type LoginErrorKind } from '@/lib/auth/login-error';
import { useTranslations } from 'use-intl';
import { LocaleSwitcher } from '@/app/components/layout/LocaleSwitcher';
import { restorableQuery } from '@/lib/auth/login-return-path';
import { SITE_IDENTITY } from '@/config/site-identity';
import { contentLang } from '@/i18n/content-lang';
import { FormErrorSummary } from '@/components/ui/form-error-summary';
import { PasswordReveal } from '@/components/ui/password-reveal';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { MfaChallengePanel } from '@/components/account/MfaChallengePanel';
import { loginFormSchema } from './login-form-validation';
import { SsoLoginButton } from './SsoLoginButton';
import { announceSession } from '@/lib/auth/session-broadcast';
import {
    serverSignOutNoticesSnapshot,
    signOutNoticesSnapshot,
    subscribeSignOutNotices,
} from '@/lib/auth/before-sign-out';

/**
 * 로그인 후 기본 착지 — 요청된 redirect 가 없거나 안전하지 않을 때의 안전한 목적지다.
 *
 * ⚠ [2026-09-12] 종전 값 `/admin/work-hub` 는 **파생 제품의 로그인 착지부터 404** 였다 — 그때 워크허브는 demo pack
 *   소유라 core·collaboration 프로필에서 제거되는데, `generated-permissions` 에는 항목이 남아 프록시가
 *   통과시키고 Next 가 404 를 냈다(아무것도 실패하지 않으므로 조용했다). 업무 허브 분해 W1(2026-10-12) 뒤 나의 업무는
 *   core 라 모든 구성에 남지만, 착지는 그대로 업무 홈이다.
 *
 * `/` 는 모든 프로필에 남고, **프록시가 이미 권한 부족 시 보내는 곳**이며(proxy.ts 의 /admin 게이트),
 * 의미도 업무 홈이다. 즉 제품이 이미 안전 착지로 쓰는 값과 같아진다.
 */
const DEFAULT_POST_LOGIN_PATH = '/';
const REDIRECT_VALIDATION_ORIGIN = 'https://internal.invalid';

export function resolveInternalRedirect(rawRedirect: string | null): string {
    if (
        !rawRedirect
        || !rawRedirect.startsWith('/')
        || /[\\\u0000-\u001f\u007f]/.test(rawRedirect)
        || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(rawRedirect)
    ) {
        return DEFAULT_POST_LOGIN_PATH;
    }

    try {
        const parsed = new URL(rawRedirect, REDIRECT_VALIDATION_ORIGIN);
        if (
            parsed.origin !== REDIRECT_VALIDATION_ORIGIN
            || parsed.protocol !== 'https:'
            || parsed.username
            || parsed.password
        ) {
            return DEFAULT_POST_LOGIN_PATH;
        }

        const canonicalPath = parsed.pathname;
        if (parsed.pathname.startsWith('//')) return DEFAULT_POST_LOGIN_PATH;

        // Dot-segment normalization can turn an apparently local path into a protocol-relative
        // string (for example "/a/..//host"). Validate the exact value handed to navigation again.
        const navigationTarget = new URL(canonicalPath, REDIRECT_VALIDATION_ORIGIN);
        if (navigationTarget.origin !== REDIRECT_VALIDATION_ORIGIN) return DEFAULT_POST_LOGIN_PATH;

        // [2026-10-01 결정 17] 자리를 가리키는 구조 키(게시판·글·탭·쪽)만 되살린다. 자유 입력은 넘기지 않는다.
        return `${canonicalPath}${restorableQuery(parsed.searchParams)}`;
    } catch {
        return DEFAULT_POST_LOGIN_PATH;
    }
}

function LoginContent({ ssoLabel }: { ssoLabel: string | null }) {
    const [id, setId] = useState('');
    const [password, setPassword] = useState('');
    // [2026-11-26 ADR-0063] 로그인 화면은 번역을 마친 화면이다 — 고정 문구는 모두 카탈로그(login)에서 그린다.
    const t = useTranslations('login');
    const tRoot = useTranslations();
    const loginFormLabels = React.useMemo(() => ({ userId: t('userIdLabel'), password: t('passwordLabel') }), [t]);
    const [error, setError] = useState<LoginErrorKind | ''>('');
    const [mfaStage, setMfaStage] = useState<'MFA_REQUIRED' | 'ENROLLMENT_REQUIRED' | null>(null);
    const [mfaExpiresAt, setMfaExpiresAt] = useState<string>();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [authStep, setAuthStep] = useState(0); // 0: Idle, 1: Connecting, 2: Finalizing
    const submittingRef = React.useRef(false);
    const { login, logout, user, loading, signingOut } = useAuth();
    const router = useRouter();
    const loginRootRef = React.useRef<HTMLDivElement>(null);
    const progressRef = React.useRef<HTMLDivElement>(null);

    const searchParams = useSearchParams();
    // URL parser가 제거하는 제어문자까지 먼저 거부한 뒤, 고정된 검증 origin으로 파싱해
    // 동일 출처의 canonical pathname만 이동 지점에 전달한다. 원래 query 중 자리를 가리키는 구조 키만
    // 형식을 맞춰 되살리고(결정 17), 자유 입력값과 fragment 는 인증 경계를 넘기지 않는다.
    const redirectUrl = resolveInternalRedirect(searchParams.get('redirect'));

    // [PD-UX-002 Q4] 세션이 끊겨 튕겨 나왔다는 사실을 화면이 말한다.
    //   종전에는 `?expired=true` 를 **쓰기만 하고 아무도 읽지 않았다** — 저장소 전체에서 producer 7곳
    //   (API 401 처리기·만료 경고 모달·서버 컴포넌트 리다이렉트 5)인데 consumer 0 이었다.
    //   같은 URL 의 `redirect` 는 바로 위에서 읽으므로, 사용자는 원래 자리로 되돌아가긴 해도
    //   **왜 갑자기 로그인 화면인지는 듣지 못했다.** 작업 중 튕긴 사용자에게 가장 먼저 필요한 정보다.
    //   값 비교는 'true' / 'replaced' 정확 일치다 — 존재만 보면 `?expired=false` 도 만료로 읽힌다.
    const expiredParam = searchParams.get('expired');
    const sessionReplaced = expiredParam === 'replaced';
    const sessionExpired = expiredParam === 'true' || sessionReplaced;
    // [2026-11-25 품질 평가] 세션이 끝나며 보내지 못했거나 결과를 모르는 일(결재 대기 승인)의 안내 — 이 탭이 남긴 것을 한 번 읽는다.
    //   서버 렌더와 하이드레이션은 빈 목록이고, 그 뒤 브라우저가 한 번 꺼낸 목록을 같은 화면 동안 그대로 보인다.
    const storedSignOutNotices = React.useSyncExternalStore(subscribeSignOutNotices, signOutNoticesSnapshot, serverSignOutNoticesSnapshot);
    // 카탈로그에 없는 키(다른 판이 남긴 안내·조작된 저장소 값)는 보이지 않는다 — 빈 상태 영역도 만들지 않는다.
    const signOutNotices = React.useMemo(() => storedSignOutNotices.filter((notice) => tRoot.has(notice.key)), [storedSignOutNotices, tRoot]);

    // 통합로그인으로 옮겨 가는 동안에는 비밀번호 로그인을 보내지 않는다. 늦게 온 응답이 앞의 흐름을 끊는다.
    const [ssoBusy, setSsoBusy] = React.useState(false);

    // 이번 제출로 인증된 것인지(=세션 경계), 이미 인증된 상태로 이 페이지를 방문한 것인지 구분한다.
    // 두 경우는 필요한 이동 방식이 다르다(아래 각 주석 참조). ref 이므로 렌더를 유발하지 않는다.
    const justLoggedIn = React.useRef(false);

    // [W1-24] 로그인 실패 시 포커스를 되돌릴 대상. 실패해도 포커스가 '로그인' 버튼에 머물러 있어서
    //   키보드·스크린리더 사용자는 오류 위치도 재입력 위치도 알 수 없었다.
    const idInputRef = React.useRef<HTMLInputElement>(null);
    const restoreIdFocusAfterFailureRef = React.useRef(false);
    const validation = useManualFormValidation(loginFormSchema, {
        labels: loginFormLabels,
        focusTargets: { userId: () => idInputRef.current },
    });

    React.useEffect(() => { idInputRef.current?.focus(); }, []);

    React.useEffect(() => {
        if (isSubmitting) progressRef.current?.focus();
    }, [isSubmitting, authStep]);

    React.useEffect(() => {
        if (!isSubmitting && error && restoreIdFocusAfterFailureRef.current) {
            restoreIdFocusAfterFailureRef.current = false;
            idInputRef.current?.focus();
        }
    }, [error, isSubmitting]);

    // [소프트 전환] 이미 인증된 상태로 로그인 페이지에 온 경우의 자동 이동.
    // 이때는 루트 레이아웃이 이미 토큰을 가진 채 렌더되어 메뉴도 적재된 상태이므로 소프트 전환으로 충분하다.
    // ⚠ 리다이렉트 발사 지점은 이 곳과 handleSubmit 성공부 단 두 곳이며, justLoggedIn 으로 상호 배타적이다.
    //   과거에는 두 지점이 동시에(useEffect 즉시 + handleSubmit 1300ms 뒤 replace+refresh) 발사되어,
    //   첫 전환이 안착하기 전에 refresh() 가 그 페이로드를 무효화해 "로그인 인증 중" 오버레이에 영구
    //   고착됐다(전환 3초 지연 시 40초+ 고착 / 200ms 지연 시 정상 — 대조 재현으로 확정).
    React.useEffect(() => {
        if (!loading && !signingOut && user && !justLoggedIn.current) {
            router.replace(redirectUrl);
        }
    }, [user, loading, signingOut, router, redirectUrl]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (submittingRef.current || signingOut || ssoBusy) return;
        setError('');
        const validated = validation.validate({ userId: id, password });
        if (!validated) return;

        submittingRef.current = true;
        restoreIdFocusAfterFailureRef.current = false;
        setIsSubmitting(true);
        setAuthStep(1);
        // login() 이 user 를 세팅하는 순간 위 useEffect 가 소프트 전환을 발사하는 것을 막는다(경합 차단).
        justLoggedIn.current = true;

        try {
            const result = await login({ id: validated.userId, password: validated.password });
            if (result?.authenticationStage === 'MFA_REQUIRED' || result?.authenticationStage === 'ENROLLMENT_REQUIRED') {
                setPassword(''); setMfaStage(result.authenticationStage); setMfaExpiresAt(result.mfaChallengeExpiresAt);
                setIsSubmitting(false); submittingRef.current = false; setAuthStep(0); return;
            }

            // 인증 성공 → "인증 완료 / 업무 환경 동기화" 단계 표시.
            // (기존에는 setAuthStep(2) 호출이 저장소 어디에도 없어 이 분기가 도달 불가능한 死코드였다.)
            setAuthStep(2);

            // [하드 전환] 세션 경계에서는 반드시 전체 문서를 다시 받는다. router.replace 로는 안 된다.
            // 루트 레이아웃(app/layout.tsx)이 서버에서 cookies() 로 accessToken 을 읽어 GNB·사이드바 메뉴를
            // prefetch 하는데, 클라이언트 소프트 전환은 레이아웃을 재실행하지 않는다. 그 결과 로그인 직전
            // (비인증) 시점에 만들어진 "빈 메뉴"가 그대로 남아 상단/사이드 메뉴가 통째로 사라진다.
            // (실측: 소프트 전환 직후 header+aside 링크 3개 → F5 후 22개.)
            // 과거 이 갱신은 router.refresh() 가 대신했으나, 두 번째 replace 와 동시 발사되어 진행 중이던
            // 전환을 무효화시키는 무한 "인증중" 고착의 원인이었다. 하드 전환은 그 부작용 없이 목적을 이룬다.
            window.location.replace(redirectUrl);
        } catch (loginError) {
            submittingRef.current = false;
            justLoggedIn.current = false;
            restoreIdFocusAfterFailureRef.current = true;
            setError(loginErrorKind(loginError));
            setIsSubmitting(false);
            setAuthStep(0);
            // 포커스는 위 effect에서 form의 inert 제거가 DOM에 커밋된 뒤 복원한다.
        }
    };

    // 진입 초점은 아이디 칸이라 처음부터 있는 안내(status)는 낭독되지 않을 수 있다 — 설명으로 잇는다.
    //   검증 오류 연결과 함께 두어야 하므로 둘을 합친다(어느 한쪽이 덮지 않게).
    const userIdDescribedBy = [
        validation.fieldProps('userId')['aria-describedby'],
        sessionExpired && !error ? 'login-session-notice' : undefined,
        signOutNotices.length > 0 ? 'login-sign-out-notices' : undefined,
    ].filter(Boolean).join(' ') || undefined;

    return (
        <div
            ref={loginRootRef}
            aria-labelledby="login-title"
            tabIndex={-1}
            className="w-full py-6"
        >
            {/* Background Overlay from previous design style */}


            {/* [2026-11-14] 로그인 카드·제목·입력 칸은 진입 애니메이션 없이 서버가 그린 그대로 보인다. 종전에는 투명(opacity 0)에서
                시작해 하이드레이션·애니메이션이 끝나야 보였다 — 같은 기계 Lighthouse 관측값에서 첫 그림 316ms 뒤 제목(LCP)이 649ms 에
                나타났고, 바꾼 뒤에는 첫 그림과 같은 419ms 다. (Lighthouse 모의 LCP 14초대는 이것이 아니라 첫 그림 전에 받기 시작하는
                2MB 글꼴이 정한다.) 제출 중 표시처럼 사용자 동작 뒤의 애니메이션은 그대로 둔다. */}
            <div className="relative z-10 mx-auto w-full max-w-md">
                <Card
                    data-login-card
                    aria-busy={isSubmitting}
                    className="relative overflow-hidden"
                >

                    {/* Advanced Loading Overlay (Functionality Ported) */}
                    {isSubmitting && (
                        <div
                            ref={progressRef}
                            role="status"
                            aria-live="polite"
                            aria-atomic="true"
                            tabIndex={-1}
                            className="absolute inset-0 z-50 bg-surface-inverse/80 backdrop-blur-md flex flex-col items-center justify-center p-8 text-center"
                        >
                            <div className="w-20 h-11 bg-card rounded-lg shadow-2xl flex items-center justify-center mb-6">
                                {authStep === 1 ? (
                                    <Loader2 className="w-10 h-10 text-primary animate-spin" />
                                ) : (
                                    // palette-frozen: text-emerald-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
                                    <ShieldCheck className="w-10 h-10 text-emerald-500" />
                                )}
                            </div>

                            <div className="space-y-2">
                                <p className="text-xl font-bold text-surface-inverse-foreground">
                                    {authStep === 1 ? t('authenticating') : t('authenticated')}
                                </p>
                                <p className="text-surface-inverse-muted text-sm">
                                    {authStep === 1 ? t('verifying') : t('redirecting')}
                                </p>
                            </div>
                        </div>
                    )}

                    <CardHeader className="relative space-y-2 text-center has-[[role=group]]:pt-10">
                        {/* 제출 중 덮개 아래로 초점이 들어가지 않도록 선택기만 잠근다. h1은 루트의 접근 가능한 이름이다. */}
                        <LocaleSwitcher className="absolute right-4 top-4" inert={isSubmitting} />
                        <div className="w-12 h-12 bg-primary/10 rounded-[var(--radius-hub-item)] mx-auto flex items-center justify-center mb-2">
                            <Zap className="text-primary w-6 h-6 fill-primary" />
                        </div>
                        {/* 사이트 이름은 배포 설정 값이다(번역하지 않는다) — 한국어 이름이면 그 부분의 언어를 밝힌다(WCAG 3.1.2). */}
                        <h1 id="login-title" lang={contentLang(SITE_IDENTITY.siteShortName)} className="text-2xl font-bold tracking-tight text-foreground">
                            {SITE_IDENTITY.siteShortName}
                        </h1>
                        {/* 제목 아래 설명 문구를 두지 않는다. 종전 문구는 검증되지 않은 제품
                            포지셔닝이었고(화면 용어 원장 content-login), 사이트 소개 한 줄은 프로필에 따라 참이 아닌 기능을
                            말할 수 있어(core 프로필에는 협업 pack 이 없다) 로그인 카드로 옮기지 않는다.
                            ⚠ 제거한 문구를 이 주석에 인용하지 않는다 — 원장 검증기는 주석을 거르지 않고 부재를 검사한다. */}
                    </CardHeader>

                    {/* [2026-09-23 ZAP 10024] method 를 생략하면 HTML 기본값이 GET 이라, 하이드레이션 전에
                        제출되면 아이디·비밀번호가 주소창·history·Referer·접근 로그에 그대로 실린다
                        (주간 스캔이 그 URL 을 실제로 만들어 냈다). handleSubmit 이 preventDefault 하므로
                        하이드레이션 뒤 동작은 변하지 않고, 그 전 제출은 URL 에 값을 남기지 않는다. */}
                    {mfaStage ? <CardContent className="px-8 pb-8"><MfaChallengePanel stage={mfaStage} expiresAt={mfaExpiresAt}
                        onComplete={() => {
                            // 추가 인증을 마친 이 응답으로 공유 세션이 바뀌었다 — 다른 탭이 이전 계정 상태로 남지 않게 알린다(결정 17).
                            announceSession({ type: 'signed-in' });
                            window.location.replace(redirectUrl);
                        }}
                        onCancel={() => { void logout().finally(() => { setMfaStage(null); justLoggedIn.current = false; }); }}
                    /></CardContent> : <form
                        noValidate
                        method="post"
                        onSubmit={handleSubmit}
                        inert={isSubmitting ? true : undefined}
                        aria-hidden={isSubmitting ? 'true' : undefined}
                    >
                        <CardContent className="space-y-5 px-8">
                            {/* 만료 안내는 이번 제출의 오류가 아니라 '여기 온 이유' 다. 그래서 폼 맨 위에 두고,
                                제출 오류(아래 login-error)가 생기면 더 구체적인 그쪽이 이기도록 감춘다.
                                role="status"(polite) 인 이유: 페이지 진입과 함께 이미 있는 정보라
                                assertive 로 사용자의 첫 탐색을 끊을 필요가 없다. */}
                            {sessionExpired && !error && (
                                <div
                                    id="login-session-notice"
                                    role="status"
                                    data-testid="login-session-expired"
                                    className={sessionReplaced
                                        ? 'flex items-start gap-2 rounded-[var(--radius-hub-item)] border border-warning/40 bg-warning/10 p-3 text-sm text-foreground break-keep'
                                        : 'text-sm text-center text-secondary-foreground bg-muted/40 p-3 rounded-[var(--radius-hub-item)] border border-border'}
                                >
                                    {sessionReplaced ? (
                                        <>
                                            <MonitorSmartphone aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                                            <div>
                                                <strong className="block font-semibold">{t('sessionReplacedTitle')}</strong>
                                                <p className="mt-1">{t('sessionReplaced')}</p>
                                            </div>
                                        </>
                                    ) : t('sessionExpired')}
                                </div>
                            )}

                            {signOutNotices.length > 0 && (
                                <div
                                    id="login-sign-out-notices"
                                    role="status"
                                    data-testid="login-sign-out-notices"
                                    className="text-sm text-secondary-foreground bg-muted/40 p-3 rounded-[var(--radius-hub-item)] border border-border space-y-1"
                                >
                                    {signOutNotices.map((notice) => <p key={notice.key}>{tRoot(notice.key, notice.values)}</p>)}
                                </div>
                            )}

                            <FormErrorSummary
                                data-testid="login-validation-summary"
                                errors={validation.errors}
                                labels={loginFormLabels}
                                onNavigate={validation.focusError}
                            />
                            <div className="space-y-2">
                                <Label htmlFor="id" className="text-xs">
                                    {t('userIdLabel')}
                                </Label>
                                <div className="relative group">
                                    <User className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground group-focus-within:text-primary transition-colors" />
                                    <Input
                                        id="id"
                                        maxLength={20}
                                        aria-required="true"
                                        {...validation.fieldProps('userId')}
                                        // 펼침 뒤에 둔다 — 검증 오류 연결과 안내 연결을 합친 값이 펼침의 값을 대신한다.
                                        aria-describedby={userIdDescribedBy}
                                        ref={idInputRef}
                                        placeholder={t('userIdPlaceholder')}
                                        value={id}
                                        onChange={(e) => {
                                            setId(e.target.value);
                                            setError('');
                                            validation.clearError('userId');
                                        }}
                                        // 입력값은 l·1·I 를 가르려고 고정폭으로 두되, 한국어 자리표시자는 고정폭 글꼴에 한글이 없어 본문 글꼴로 그린다.
                                        className="pl-12 font-mono placeholder:font-sans text-sm"
                                        autoComplete="username"
                                    />
                                </div>
                                {validation.errors.userId ? (
                                    <p {...validation.messageProps('userId')} className="text-xs font-bold text-destructive-emphasis" />
                                ) : null}
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="password" className="text-xs">
                                    {t('passwordLabel')}
                                </Label>
                                <div className="relative group">
                                    <Lock className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground group-focus-within:text-primary transition-colors" />
                                    <PasswordReveal showLabel={t('showPassword')} hideLabel={t('hidePassword')}>
                                        {(type) => (
                                            <Input
                                                id="password"
                                                aria-required="true"
                                                {...validation.fieldProps('password')}
                                                type={type}
                                                placeholder={t('passwordPlaceholder')}
                                                value={password}
                                                onChange={(e) => {
                                                    setPassword(e.target.value);
                                                    setError('');
                                                    validation.clearError('password');
                                                }}
                                                className="pl-12 pr-12 font-mono placeholder:font-sans"
                                                autoComplete="current-password"
                                            />
                                        )}
                                    </PasswordReveal>
                                </div>
                                {validation.errors.password ? (
                                    <p {...validation.messageProps('password')} className="text-xs font-bold text-destructive-emphasis" />
                                ) : null}
                            </div>

                            {/* [W1-24] 동작하지 않던 컨트롤 2종 제거.
                                · '로그인 상태 유지' 체크박스 — checked/onCheckedChange/name 이 전무해 값을 읽는 곳이
                                  하나도 없었다(전수 grep: 소비처 0, e2e 참조 0). 실제로 동작시키려면 리프레시 토큰
                                  수명 정책을 바꿔야 하는데, 그것은 절대 만료 유지 결정과 충돌한다.
                                · '비밀번호를 잊으셨나요?' — 재설정 라우트도 백엔드 엔드포인트도 저장소에 없다
                                  (전수 검색 히트 1건 = 이 문자열 자신). 게다가 type 이 없어 form 안에서 submit 로
                                  동작했다 — 클릭하면 진짜 로그인 시도가 발사돼 로그인 로그를 오염시키고
                                  계정 잠금 카운터를 소모했다. 동작하지 않는 컨트롤은 사용자에게 거짓말을 한다. */}

                            {error && (
                                <div
                                    // [W1-24] role="alert" 는 aria-live="assertive" 를 함의한다.
                                    //   이 블록은 error 가 false→true 로 바뀌며 노드가 새로 삽입되는 구조라,
                                    //   라이브 리전이 없으면 보조기술에 어떤 알림도 가지 않는다
                                    //   (시각 사용자만 animate-shake 로 인지했다).
                                    role="alert"
                                    data-testid="login-error"
                                    className="text-xs font-bold text-destructive-emphasis text-center bg-destructive/5 p-4 rounded-[var(--radius-hub-item)] border border-destructive/20 animate-shake"
                                >
                                    {t('errorPrefix')} {t(error === 'rateLimited' ? 'errorRateLimited' : error === 'unavailable' ? 'errorUnavailable' : 'errorFailure')}
                                </div>
                            )}
                        </CardContent>

                        <CardFooter className="px-8 pb-10 pt-2">
                            <div className="w-full">
                                <Button
                                    // 다크에서는 surface-inverse 가 카드(card)와 같은 값이라 단추 면이 사라진다 — 다크만 primary 면으로 둔다.
                                    className="w-full rounded-[var(--radius-hub-item)] bg-surface-inverse hover:bg-primary text-surface-inverse-foreground hover:text-primary-foreground dark:bg-primary dark:text-primary-foreground font-bold text-xs tracking-tight transition-colors flex items-center justify-center gap-3"
                                    type="submit"
                                    disabled={isSubmitting || signingOut || ssoBusy}
                                >
                                    <LogIn className="h-4 w-4" />
                                    {t('submit')}
                                </Button>
                                {signingOut && <p role="status" className="mt-2 text-sm">{t('signingOut')}</p>}
                                {ssoLabel && <SsoLoginButton label={ssoLabel} redirect={redirectUrl} disabled={isSubmitting || signingOut} onBusyChange={setSsoBusy} />}
                            </div>
                        </CardFooter>
                    </form>}
                </Card>

            </div>
        </div>
    );
}

/** @param ssoLabel 통합로그인 단추의 이름. 쓰지 않는 배포면 null 이다(ADR-0086) */
export default function LoginClient({ ssoLabel = null }: { ssoLabel?: string | null }) {
    const t = useTranslations('login');
    return (
        <Suspense fallback={
            <div className="flex min-h-64 items-center justify-center">
                <h1 className="sr-only">{t('loadingTitle')}</h1>
                <p role="status">{t('loadingStatus')}</p>
            </div>
        }>
            <LoginContent ssoLabel={ssoLabel} />
        </Suspense>
    );
}
