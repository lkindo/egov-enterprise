'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'use-intl';
import { z } from 'zod';
import { catalogKey } from '@/i18n/catalog';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { usePageRestored } from '@/hooks/use-page-restored';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { MFA_CODE_PATTERN } from '@/lib/auth/mfa-bff-contract';
import { rememberSsoFlow } from '@/lib/auth/sso-flow';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { ssoService } from '@/services/foundation/auth/ssoService';

const confirmSchema = (codeRequired: boolean) => z.strictObject({
  password: z.string().min(1, catalogKey('account.oldPasswordRequired')).max(64),
  code: codeRequired ? z.string().regex(MFA_CODE_PATTERN, catalogKey('mfa.appCodeInvalid')) : z.literal('').transform(() => undefined),
});

/** 내 계정에 통합로그인을 잇거나 끊는다(ADR-0086). 두 일 모두 지금 비밀번호와(2단계 인증을 쓰면) 인증앱 코드로 본인을 확인한다. */
export function SsoLinkSettings({ onCloseLockChange }: { onCloseLockChange?: (locked: boolean) => void }) {
  const t = useTranslations('account');
  const tMfa = useTranslations('mfa');
  const { logout } = useAuth();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const submittingRef = useRef(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const link = useQuery({ queryKey: ['my-sso-link'], queryFn: () => ssoService.link(), retry: false, throwOnError: false, staleTime: 0, gcTime: 0 });
  const codeRequired = link.data?.codeRequired === true;
  const labels = useMemo(() => ({ password: t('oldPasswordLabel'), code: tMfa('appCodeLabel') }), [t, tMfa]);
  const schema = useMemo(() => confirmSchema(codeRequired), [codeRequired]);
  const validation = useManualFormValidation(schema, { labels, form: () => form.current });

  const release = useCallback(() => { submittingRef.current = false; setPending(false); }, []);
  usePageRestored(release);
  useEffect(() => {
    onCloseLockChange?.(pending);
    return () => onCloseLockChange?.(false);
  }, [pending, onCloseLockChange]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || !link.data) return;
    const values = validation.validate({ password, code: codeRequired ? code : '' });
    if (!values) return;
    submittingRef.current = true;
    setPending(true);
    try {
      if (link.data.linked) {
        await ssoService.unlink(values);
        await logout({ localOnly: true });
        window.location.replace('/login');
      } else {
        const { authorizationUrl } = await ssoService.startLink(values);
        rememberSsoFlow({ kind: 'link' });
        window.location.assign(authorizationUrl);
      }
    } catch (error) {
      const status = getHttpStatus(error);
      validation.setFormErrors({ root: status !== undefined && status < 500 && status !== 429
        ? catalogKey('account.ssoConfirmError') : catalogKey('account.ssoUnavailable') });
      release();
    } finally {
      setPassword('');
      setCode('');
    }
  };

  if (link.isError) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p>{t('ssoStatusError')}</p>
        <Button type="button" variant="outline" disabled={link.isFetching} onClick={() => { void link.refetch(); }}>{t('ssoRetry')}</Button>
      </div>
    );
  }
  if (!link.data) return <p role="status" className="text-sm text-muted-foreground">{t('ssoLoading')}</p>;

  const { linked, linkedAt } = link.data;
  return (
    <form ref={form} method="post" noValidate className="space-y-4" aria-busy={pending} onSubmit={(event) => { void handleSubmit(event); }}>
      <FormErrorSummary errors={validation.errors} labels={labels} onNavigate={validation.focusError} />
      <p className="text-sm">{linked ? t('ssoLinkedSince', { date: linkedAt ? toSeoulDisplayDateTime(linkedAt).slice(0, 16) : '' }) : t('ssoNotLinked')}</p>
      <p className="text-sm text-muted-foreground">{linked ? t('ssoUnlinkGuide') : t('ssoLinkGuide')}</p>
      <div className="space-y-2">
        <Label htmlFor={`${id}-password`}>{t('oldPasswordLabel')}</Label>
        <Input {...validation.fieldProps('password')} id={`${id}-password`} type="password" aria-required="true" autoComplete="current-password" maxLength={64}
          value={password} disabled={pending} onChange={(event) => { setPassword(event.target.value); validation.clearError('password'); }} />
        {validation.errors.password && <p {...validation.messageProps('password')} className="text-sm text-destructive-emphasis" />}
      </div>
      {codeRequired && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-code`}>{tMfa('appCodeLabel')}</Label>
          <Input {...validation.fieldProps('code')} id={`${id}-code`} aria-required="true" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            value={code} disabled={pending} onChange={(event) => { setCode(event.target.value); validation.clearError('code'); }} />
          {validation.errors.code && <p {...validation.messageProps('code')} className="text-sm text-destructive-emphasis" />}
        </div>
      )}
      <Button type="submit" variant={linked ? 'destructive' : 'default'} disabled={pending} aria-busy={pending || undefined}>
        {pending ? t('ssoPending') : linked ? t('ssoUnlink') : t('ssoLink')}
      </Button>
    </form>
  );
}
