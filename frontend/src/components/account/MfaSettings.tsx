'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { catalogKey } from '@/i18n/catalog';
import { contentLang } from '@/i18n/content-lang';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { z } from 'zod';
import { useAuth } from '@/contexts/AuthContext';
import { mfaService } from '@/services/foundation/auth/mfaService';
import { mfaBrowserRequests, type MfaEnrollment, type MfaStatus } from '@/lib/auth/mfa-bff-contract';
import { beginSessionTransition } from '@/lib/auth/authorization-state';
import { MfaChallengePanel, RecoveryCodes } from './MfaChallengePanel';
import { EnrollmentRequirements } from './MfaEnrollmentGuide';
import { clearTargetHandoff, useTargetHandoff } from '@/lib/navigation/target-handoff';

const managementFormSchema = z.discriminatedUnion('action', [
  mfaBrowserRequests['enrollment/start'].extend({ action: z.literal('start') }),
  mfaBrowserRequests.reauthenticate.extend({ action: z.enum(['regenerate', 'disable']) }),
  mfaBrowserRequests.reauthenticate.extend({ action: z.literal('recover'), ...mfaBrowserRequests['recovery/admin'].shape }),
]);
export function MfaSettings({ onCloseLockChange }: { onCloseLockChange?: (locked: boolean) => void }) {
  const t = useTranslations('account');
  const tMfa = useTranslations('mfa');
  const { user, logout, enterMfaChallenge } = useAuth();
  const id = useId();
  const fieldLabels = useMemo(() => ({
    password: t('oldPasswordLabel'),
    code: tMfa('appCodeLabel'),
    esntlId: t('mfaFieldTargetId'),
    verificationReference: t('mfaFieldReference'),
  }), [t, tMfa]);
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  // [2026-10-01 결정 18] 사용자 상세의 '추가 인증 복구 승인' 이 넘긴 대상. 직접 입력하기 전까지만 쓴다.
  const handedTarget = useTargetHandoff('mfa-recover-user');
  const [typedTarget, setTypedTarget] = useState<string | null>(null);
  const target = typedTarget ?? handedTarget?.id ?? '';
  const setTarget = (value: string) => { clearTargetHandoff('mfa-recover-user'); setTypedTarget(value); };
  const [reference, setReference] = useState('');
  const [enrollment, setEnrollment] = useState<MfaEnrollment>();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const submittingRef = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const validation = useManualFormValidation(managementFormSchema, { labels: fieldLabels, form: () => form.current });
  const { setFormErrors } = validation;
  useEffect(() => {
    onCloseLockChange?.(pending || !!enrollment || codes !== null);
    return () => onCloseLockChange?.(false);
  }, [pending, enrollment, codes, onCloseLockChange]);
  useEffect(() => {
    let active = true;
    mfaService.status().then(value => { if (active) setStatus(value); }).catch(() => { if (active) setFormErrors({ root: catalogKey('account.mfaStatusLoadError') }); });
    return () => { active = false; };
  }, [setFormErrors]);
  const finish = () => window.location.reload();
  const leave = async () => { await logout(); window.location.replace('/login'); };
  // 관리자가 사이트 전체 2단계 인증을 꺼 두면 서버가 등록·해제·복구 코드 재발급을 거부한다 — 남는 동작은 다른 계정의 복구 승인뿐이다.
  const siteOff = status?.siteEnabled === false;
  const canRecover = !!status?.enabled && !!user?.permissions.includes('MFA_RECOVER');
  const run = async (action: 'start' | 'regenerate' | 'disable' | 'recover') => {
    if (submittingRef.current || (siteOff && (action !== 'recover' || !canRecover))) return;
    const values = validation.validate(action === 'start' ? { action, password }
      : action === 'recover' ? { action, password, code, esntlId: target.trim(), verificationReference: reference.trim() }
        : { action, password, code });
    if (!values) return;
    submittingRef.current = true; setPending(true); validation.setFormErrors({}); setMessage('');
    try {
      if (action === 'start') {
        // 등록 시작은 서버가 처리하는 순간 일반 세션을 폐기한다. 응답 전에 다른 조회의 재발급이 실패해도 세션 만료로 다루지 않게
        //   요청 동안 표지를 세우고, 제한 세션으로 넘어간 뒤(또는 실패하면) 걷는다(lib/auth/authorization-state.ts).
        const endTransition = beginSessionTransition();
        try {
          const prepared = await mfaService.start(password);
          enterMfaChallenge();
          setEnrollment(prepared);
        } finally {
          endTransition();
        }
      }
      else {
        await mfaService.reauthenticate(password, code);
        if (action === 'regenerate') {
          const result = await mfaService.regenerate();
          if (!('recoveryCodes' in result) || !result.recoveryCodes?.length) throw new Error('Missing recovery codes');
          setCodes(result.recoveryCodes);
        } else if (action === 'disable') { await mfaService.disable(); await leave(); }
        // 화면이 읽어 둔 스위치 상태는 승인하는 사이 바뀔 수 있다 — 어느 상태에서도 맞는 문구로 안내한다.
        else { await mfaService.recoverAccount(target.trim(), reference.trim()); setTarget(''); setReference(''); setMessage(t('mfaRecoverApproved')); }
      }
    } catch (error) {
      if ((error as { response?: { status?: number } } | null)?.response?.status === 409) {
        // 관리자가 그사이 사이트 전체 설정을 바꿨다. 낡은 화면에서 다시 누르게 두지 않고 현재 상태를 읽어 화면을 맞춘다.
        const current = await mfaService.status().catch(() => null);
        if (current) setStatus(current);
        validation.setFormErrors({ root: catalogKey('account.mfaConflictError') });
      } else validation.setFormErrors({ root: catalogKey('account.mfaRequestError') });
    }
    finally { setPassword(''); setCode(''); submittingRef.current = false; setPending(false); }
  };
  if (enrollment) return <MfaChallengePanel stage="ENROLLMENT_REQUIRED" enrollment={enrollment} onComplete={finish} onCancel={() => void leave()} />;
  if (codes) return <RecoveryCodes codes={codes} onContinue={() => { setCodes(null); finish(); }} />;
  return <form ref={form} method="post" noValidate className="space-y-4" aria-busy={pending} onSubmit={event => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const action = submitter instanceof HTMLButtonElement ? submitter.value : siteOff ? 'recover' : status?.enabled ? 'regenerate' : 'start';
    if (action === 'start' || action === 'regenerate' || action === 'disable' || action === 'recover') void run(action);
  }}>
    <FormErrorSummary errors={validation.errors} labels={fieldLabels} onNavigate={validation.focusError} />
    {!status && !Object.keys(validation.errors).length && <p role="status">{t('mfaLoadingStatus')}</p>}
    {status && <>
      <p>{!status.enabled ? t('mfaStatusNotEnrolled')
        : siteOff ? t('mfaStatusPreserved', { count: status.recoveryCodesRemaining })
          : t('mfaStatusActive', { count: status.recoveryCodesRemaining })}</p>
      {siteOff && <div role="status" className="space-y-1 rounded-md border border-warning/40 bg-warning/15 px-3 py-2 text-sm">
        <p>{t('mfaSiteDisabled1')}</p>
        {status.enabled && <p>{t('mfaSiteDisabled2')}</p>}
        <p>{t('mfaSiteDisabled3')}</p>
      </div>}
      {!status.available ? <p role="status">{t('mfaUnavailable')}</p> : <>
        {status.required && <p className="text-sm">{t('mfaRequiredNotice')}</p>}
        {/* 등록을 시작하면 곧바로 유효 시간이 흐르는 등록 단계로 넘어간다 — 인증앱 준비 안내는 시작 단추 앞인 여기서 한다. */}
        {!status.enabled && !siteOff && <>
          <EnrollmentRequirements />
          <p className="text-sm text-muted-foreground">{t('mfaEnrollPreHint')}</p>
        </>}
        {(!siteOff || canRecover) && <>
        <Label htmlFor={`${id}-password`}>{t('oldPasswordLabel')}</Label>
        <Input {...validation.fieldProps('password')} id={`${id}-password`} type="password" aria-required="true" autoComplete="current-password" value={password} onChange={event => { setPassword(event.target.value); validation.clearError('password'); }} disabled={pending} />
        {validation.errors.password && <p {...validation.messageProps('password')} className="text-sm text-destructive-emphasis" />}
        </>}
        {status.enabled && (!siteOff || canRecover) && <><Label htmlFor={`${id}-code`}>{tMfa('appCodeLabel')}</Label><Input {...validation.fieldProps('code')} id={`${id}-code`} aria-required="true" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => { setCode(event.target.value); validation.clearError('code'); }} disabled={pending} />{validation.errors.code && <p {...validation.messageProps('code')} className="text-sm text-destructive-emphasis" />}</>}
        {!siteOff && <div className="flex flex-wrap gap-2">
          {!status.enabled ? <Button type="submit" value="start" disabled={pending}>{tMfa('enrollTitle')}</Button> : <>
            <Button type="submit" value="regenerate" disabled={pending}>{t('mfaRegenerateCodes')}</Button>
            {!status.required && <Button type="submit" value="disable" variant="outline" disabled={pending}>{t('mfaDisableAndLogout')}</Button>}
          </>}
        </div>}
        {status.enabled && !siteOff && <p className="text-sm">{t('mfaRegenerateWarning')}</p>}
        {!status.enabled && !siteOff && handedTarget && user?.permissions.includes('MFA_RECOVER') && (
          <p role="status" className="text-sm">
            <span lang={contentLang(handedTarget.name)}>{handedTarget.name}</span>{t('mfaEnrollBeforeRecoverPrefix')}
          </p>
        )}
        {status.enabled && user?.permissions.includes('MFA_RECOVER') && <fieldset className="space-y-3 border-t pt-4">
          <legend className="font-medium">{t('mfaRecoverLegend')}</legend>
          {typedTarget === null && handedTarget && <p className="text-sm">{t('mfaRecoverTargetPrefix')} <span lang={contentLang(handedTarget.name)} className="font-medium">{handedTarget.name}</span>{handedTarget.loginId ? ` (${handedTarget.loginId})` : ''}</p>}
          <p className="text-sm">{t('mfaRecoverPolicyHint')}</p>
          <Label htmlFor={`${id}-target`}>{t('mfaFieldTargetId')}</Label><Input {...validation.fieldProps('esntlId')} id={`${id}-target`} value={target} maxLength={20} onChange={event => { setTarget(event.target.value); validation.clearError('esntlId'); }} disabled={pending} />
          {validation.errors.esntlId && <p {...validation.messageProps('esntlId')} className="text-sm text-destructive-emphasis" />}
          <Label htmlFor={`${id}-reference`}>{t('mfaFieldReference')}</Label><Input {...validation.fieldProps('verificationReference')} id={`${id}-reference`} value={reference} maxLength={200} onChange={event => { setReference(event.target.value); validation.clearError('verificationReference'); }} disabled={pending} />
          {validation.errors.verificationReference && <p {...validation.messageProps('verificationReference')} className="text-sm text-destructive-emphasis" />}
          <Button type="submit" value="recover" variant="outline" disabled={pending}>{t('mfaRecoverSubmit')}</Button>
        </fieldset>}
      </>}
    </>}
    {message && <p role="status">{message}</p>}
  </form>;
}
