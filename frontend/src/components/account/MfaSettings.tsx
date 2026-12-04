'use client';

import { useEffect, useId, useRef, useState } from 'react';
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
const fieldLabels = { password: '현재 비밀번호', code: '인증앱 코드', esntlId: '대상 계정 고유 ID', verificationReference: '본인 확인 승인 참조번호' };

export function MfaSettings({ onCloseLockChange }: { onCloseLockChange?: (locked: boolean) => void }) {
  const { user, logout, enterMfaChallenge } = useAuth();
  const id = useId();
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
    mfaService.status().then(value => { if (active) setStatus(value); }).catch(() => { if (active) setFormErrors({ root: '추가 인증 상태를 불러오지 못했습니다. 잠시 후 다시 열어 주세요.' }); });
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
        else { await mfaService.recoverAccount(target.trim(), reference.trim()); setTarget(''); setReference(''); setMessage('복구를 승인했습니다. 대상 사용자는 다음 로그인에서 인증앱을 다시 등록해야 합니다. 2단계 인증이 꺼져 있는 동안에는 다시 켜진 뒤의 로그인부터 등록합니다.'); }
      }
    } catch (error) {
      if ((error as { response?: { status?: number } } | null)?.response?.status === 409) {
        // 관리자가 그사이 사이트 전체 설정을 바꿨다. 낡은 화면에서 다시 누르게 두지 않고 현재 상태를 읽어 화면을 맞춘다.
        const current = await mfaService.status().catch(() => null);
        if (current) setStatus(current);
        validation.setFormErrors({ root: '2단계 인증 설정이 방금 바뀌어 요청을 처리하지 못했습니다. 현재 상태를 확인해 주세요.' });
      } else validation.setFormErrors({ root: '요청을 완료하지 못했습니다. 현재 비밀번호·새 인증앱 코드와 권한을 확인해 주세요.' });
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
    {!status && !Object.keys(validation.errors).length && <p role="status">추가 인증 상태를 불러오는 중…</p>}
    {status && <>
      <p>{!status.enabled ? '인증앱을 아직 등록하지 않았습니다.'
        : siteOff ? `인증앱 등록됨 · 보존 중 · 남은 복구 코드 ${status.recoveryCodesRemaining}개`
          : `인증앱 사용 중 · 남은 복구 코드 ${status.recoveryCodesRemaining}개`}</p>
      {siteOff && <div role="status" className="space-y-1 rounded-md border border-warning/40 bg-warning/15 px-3 py-2 text-sm">
        <p>관리자가 2단계 인증을 꺼 두었습니다. 지금은 로그인할 때 인증앱 코드를 묻지 않습니다.</p>
        {status.enabled && <p>다시 켜지면 로그인할 때 인증앱 코드를 입력해야 합니다. 휴대전화의 인증앱에서 이 계정을 지우지 마세요.</p>}
        <p>꺼져 있는 동안에는 인증앱 등록·해제와 복구 코드 재발급을 할 수 없습니다.</p>
      </div>}
      {!status.available ? <p role="status">추가 인증을 사용할 준비가 되지 않았습니다. 운영 관리자에게 문의해 주세요.</p> : <>
        {status.required && <p className="text-sm">이 계정은 추가 인증이 필수이며 해제할 수 없습니다.</p>}
        {/* 등록을 시작하면 곧바로 유효 시간이 흐르는 등록 단계로 넘어간다 — 인증앱 준비 안내는 시작 단추 앞인 여기서 한다. */}
        {!status.enabled && !siteOff && <>
          <EnrollmentRequirements />
          <p className="text-sm text-muted-foreground">인증앱을 준비한 뒤 등록을 시작해 주세요. 시작하면 정해진 시간 안에 등록을 마쳐야 하며, 취소하거나 시간이 지나면 다시 로그인해야 합니다.</p>
        </>}
        {(!siteOff || canRecover) && <>
        <Label htmlFor={`${id}-password`}>현재 비밀번호</Label>
        <Input {...validation.fieldProps('password')} id={`${id}-password`} type="password" aria-required="true" autoComplete="current-password" value={password} onChange={event => { setPassword(event.target.value); validation.clearError('password'); }} disabled={pending} />
        {validation.errors.password && <p {...validation.messageProps('password')} className="text-sm text-destructive-emphasis" />}
        </>}
        {status.enabled && (!siteOff || canRecover) && <><Label htmlFor={`${id}-code`}>인증앱 코드</Label><Input {...validation.fieldProps('code')} id={`${id}-code`} aria-required="true" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={event => { setCode(event.target.value); validation.clearError('code'); }} disabled={pending} />{validation.errors.code && <p {...validation.messageProps('code')} className="text-sm text-destructive-emphasis" />}</>}
        {!siteOff && <div className="flex flex-wrap gap-2">
          {!status.enabled ? <Button type="submit" value="start" disabled={pending}>인증앱 등록</Button> : <>
            <Button type="submit" value="regenerate" disabled={pending}>복구 코드 재발급</Button>
            {!status.required && <Button type="submit" value="disable" variant="outline" disabled={pending}>추가 인증 해제 후 로그아웃</Button>}
          </>}
        </div>}
        {status.enabled && !siteOff && <p className="text-sm">재발급하면 기존 복구 코드는 폐기됩니다. 각 작업에는 새 인증앱 코드가 필요합니다.</p>}
        {!status.enabled && !siteOff && handedTarget && user?.permissions.includes('MFA_RECOVER') && <p role="status" className="text-sm">{handedTarget.name}님의 복구를 승인하려면 먼저 본인 인증앱을 등록하세요. 승인에는 본인의 새 인증앱 코드가 필요합니다.</p>}
        {status.enabled && user?.permissions.includes('MFA_RECOVER') && <fieldset className="space-y-3 border-t pt-4">
          <legend className="font-medium">분실 계정 복구 승인</legend>
          {typedTarget === null && handedTarget && <p className="text-sm">대상: <span className="font-medium">{handedTarget.name}</span>{handedTarget.loginId ? ` (${handedTarget.loginId})` : ''}</p>}
          <p className="text-sm">별도 절차로 본인 확인을 마친 계정만 승인하세요. 신분증이나 개인정보 원문은 입력하지 마세요. 승인 시 대상의 기존 세션과 인증앱이 폐기됩니다.</p>
          <Label htmlFor={`${id}-target`}>대상 계정 고유 ID</Label><Input {...validation.fieldProps('esntlId')} id={`${id}-target`} value={target} maxLength={20} onChange={event => { setTarget(event.target.value); validation.clearError('esntlId'); }} disabled={pending} />
          {validation.errors.esntlId && <p {...validation.messageProps('esntlId')} className="text-sm text-destructive-emphasis" />}
          <Label htmlFor={`${id}-reference`}>본인 확인 승인 참조번호</Label><Input {...validation.fieldProps('verificationReference')} id={`${id}-reference`} value={reference} maxLength={200} onChange={event => { setReference(event.target.value); validation.clearError('verificationReference'); }} disabled={pending} />
          {validation.errors.verificationReference && <p {...validation.messageProps('verificationReference')} className="text-sm text-destructive-emphasis" />}
          <Button type="submit" value="recover" variant="outline" disabled={pending}>본인 확인 완료 계정 복구 승인</Button>
        </fieldset>}
      </>}
    </>}
    {message && <p role="status">{message}</p>}
  </form>;
}
