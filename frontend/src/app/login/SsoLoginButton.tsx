'use client';

import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useLeavePage } from '@/hooks/use-leave-page';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { contentLang } from '@/i18n/content-lang';
import { rememberSsoFlow } from '@/lib/auth/sso-flow';
import { getHttpStatus } from '@/lib/query/list-query-defaults';
import { ssoService } from '@/services/foundation/auth/ssoService';

/** 인증 서버로 옮겨 가는 단추(ADR-0086). 돌아온 뒤의 처리는 `SsoCallbackClient` 가 한다. */
export function SsoLoginButton({ label, redirect, disabled, onBusyChange }: {
  label: string; redirect: string; disabled: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const t = useTranslations('login');
  const starting = useSingleFlight();
  const [leaving, leave] = useLeavePage();
  const [failed, setFailed] = useState<'errorRateLimited' | 'errorUnavailable' | null>(null);
  const busy = starting.pending || leaving;
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);

  const handleStart = () => starting.run(async () => {
    setFailed(null);
    try {
      const { authorizationUrl } = await ssoService.startLogin();
      rememberSsoFlow({ kind: 'login', redirect });
      leave(authorizationUrl);
    } catch (error) {
      setFailed(getHttpStatus(error) === 429 ? 'errorRateLimited' : 'errorUnavailable');
    }
  });

  return (
    <div className="mt-4 space-y-2 border-t border-border pt-4">
      <Button type="button" variant="outline" className="w-full gap-2" disabled={disabled || busy} aria-busy={busy || undefined} aria-describedby="sso-hint"
        onClick={() => { void handleStart(); }}>
        <KeyRound aria-hidden="true" className="size-4" />
        {busy ? t('ssoStarting') : <span lang={contentLang(label)}>{label}</span>}
      </Button>
      {failed && <p role="alert" className="text-xs font-bold text-destructive-emphasis">{t(failed)}</p>}
      <p id="sso-hint" className="text-xs text-muted-foreground break-keep">{t('ssoHint')}</p>
    </div>
  );
}
