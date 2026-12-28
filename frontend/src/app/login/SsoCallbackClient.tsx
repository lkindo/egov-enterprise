'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { MfaChallengePanel } from '@/components/account/MfaChallengePanel';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useAuth } from '@/contexts/AuthContext';
import { loginErrorKind } from '@/lib/auth/login-error';
import { announceSession } from '@/lib/auth/session-broadcast';
import { ssoAnswerSchema } from '@/lib/auth/sso-bff-contract';
import { takeSsoFlow, type SsoFlow } from '@/lib/auth/sso-flow';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { ssoService } from '@/services/foundation/auth/ssoService';
import { resolveInternalRedirect } from './LoginClient';

type Step =
  | { name: 'working' }
  | { name: 'mfa'; stage: 'MFA_REQUIRED' | 'ENROLLMENT_REQUIRED'; expiresAt: string | undefined; redirect: string; next: string }
  | { name: 'linked' }
  | { name: 'failed'; reason: 'ssoFailure' | 'ssoLinkFailure' | 'ssoLinkTaken' | 'errorUnavailable' | 'errorRateLimited'; next: string };

const linkFailure = (status: number | undefined): Extract<Step, { name: 'failed' }>['reason'] => {
  if (status === 409) return 'ssoLinkTaken';
  if (status === 429) return 'errorRateLimited';
  return !status || status >= 500 ? 'errorUnavailable' : 'ssoLinkFailure';
};

/**
 * 인증 서버에서 돌아온 화면(ADR-0086). 주소의 코드를 지우고 이 탭이 하던 일을 끝낸다. 이 화면에 오는 이동에는 `Strict` 쿠키가 실리지 않아 서버가
 * 그린 첫 화면은 늘 로그인하지 않은 상태다 — 끝나면 전체 문서를 다시 받는다.
 */
export default function SsoCallbackClient() {
  const t = useTranslations('login');
  const { completeSsoLogin, logout } = useAuth();
  const started = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState<Step>({ name: 'working' });

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const returned = new URLSearchParams(window.location.search);
    window.history.replaceState(null, '', '/login');
    const flow: SsoFlow | null = takeSsoFlow();
    const answer = ssoAnswerSchema.safeParse({ code: returned.get('code'), state: returned.get('state') });

    const finishLink = async () => {
      if (!answer.success) return setStep({ name: 'failed', reason: 'ssoLinkFailure', next: '/' });
      try {
        await ssoService.completeLink(answer.data);
        setStep({ name: 'linked' });
      } catch (error) {
        setStep({ name: 'failed', reason: linkFailure(getHttpStatus(error)), next: '/' });
      }
    };
    const finishLogin = async (redirect: string) => {
      const next = redirect === '/' ? '/login' : `/login?redirect=${encodeURIComponent(redirect)}`;
      if (!answer.success) return setStep({ name: 'failed', reason: 'ssoFailure', next });
      try {
        const result = await completeSsoLogin(answer.data);
        if (result.authenticationStage === 'MFA_REQUIRED' || result.authenticationStage === 'ENROLLMENT_REQUIRED') {
          setStep({ name: 'mfa', stage: result.authenticationStage, expiresAt: result.mfaChallengeExpiresAt, redirect, next });
        } else {
          window.location.replace(redirect);
        }
      } catch (error) {
        const kind = loginErrorKind(error);
        setStep({ name: 'failed', reason: kind === 'rateLimited' ? 'errorRateLimited' : kind === 'unavailable' ? 'errorUnavailable' : 'ssoFailure', next });
      }
    };

    if (flow?.kind === 'link') void finishLink();
    else if (flow) void finishLogin(resolveInternalRedirect(flow.redirect));
    else queueMicrotask(() => setStep({ name: 'failed', reason: 'ssoFailure', next: '/login' }));
  }, [completeSsoLogin]);

  useEffect(() => {
    if (step.name === 'linked' || step.name === 'failed') heading.current?.focus();
  }, [step.name]);

  if (step.name === 'mfa') {
    return (
      <Shell title={t('ssoTitle')}>
        <MfaChallengePanel
          stage={step.stage}
          expiresAt={step.expiresAt}
          onComplete={() => {
            announceSession({ type: 'signed-in' });
            window.location.replace(step.redirect);
          }}
          onCancel={() => { void logout().finally(() => window.location.replace(step.next)); }}
        />
      </Shell>
    );
  }
  if (step.name === 'working') {
    return (
      <Shell title={t('ssoTitle')}>
        <p role="status" className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />{t('ssoWorking')}
        </p>
      </Shell>
    );
  }
  const failed = step.name === 'failed';
  return (
    <Shell title={failed ? t('ssoFailedTitle') : t('ssoLinkedTitle')} heading={heading}>
      <p role={failed ? 'alert' : 'status'} className="text-sm break-keep">{failed ? t(step.reason) : t('ssoLinked')}</p>
      <Button type="button" className="w-full" onClick={() => window.location.replace(failed ? step.next : '/')}>
        {failed && step.next !== '/' ? t('ssoBackToLogin') : t('ssoBackToWork')}
      </Button>
    </Shell>
  );
}

function Shell({ title, heading, children }: { title: string; heading?: React.Ref<HTMLHeadingElement>; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-md py-6">
      <Card>
        <CardHeader className="text-center">
          <h1 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">{title}</h1>
        </CardHeader>
        <CardContent className="space-y-5 px-8 pb-8">{children}</CardContent>
      </Card>
    </div>
  );
}
