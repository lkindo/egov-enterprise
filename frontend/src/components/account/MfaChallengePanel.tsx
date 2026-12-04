'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { z } from 'zod';
import { mfaService } from '@/services/foundation/auth/mfaService';
import { type AuthLoginData } from '@/lib/auth/auth-bff-contract';
import { MFA_CODE_PATTERN, MFA_RECOVERY_CODE_PATTERN, type MfaEnrollment } from '@/lib/auth/mfa-bff-contract';
import { catalogKey } from '@/i18n/catalog';
import { cn } from '@/lib/utils';
import { ChallengeCountdown, CopyStatus, EnrollmentIntro, EnrollmentSetup, EnrollmentSteps, useCopyFeedback } from './MfaEnrollmentGuide';

/*
 * [2026-11-26 ADR-0063] 추가 인증은 로그인 화면의 일부라 번역을 마친 화면이다 — 고정 문구는 카탈로그(mfa)에서 그린다. 코드 형식은
 * BFF 요청 계약(mfa-bff-contract)과 같은 패턴을 쓰고, 화면의 안내 문구만 카탈로그 키로 둔다.
 */
const appCodeSchema = z.string().regex(MFA_CODE_PATTERN, catalogKey('mfa.appCodeInvalid'));
const recoveryCodeSchema = z.string().trim().regex(MFA_RECOVERY_CODE_PATTERN, catalogKey('mfa.recoveryCodeInvalid'));

const RECOVERY_CODES_FILE = 'recovery-codes.txt';

/** 등록 흐름의 단추 문구는 길다(번역하면 더 길다) — 좁은 화면에서 잘리지 않게 줄을 바꾸고 높이를 내용에 맞춘다. */
const WRAPPING_BUTTON = 'h-auto min-h-[var(--control-h)] whitespace-normal';

function saveTextFile(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  // 내려받기가 주소를 읽은 뒤에 해제한다 — 누른 직후 해제하면 저장이 실패하는 브라우저가 있다.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 복구 코드는 이 화면에서만 볼 수 있다. 보관했다고 확인해야 다음으로 넘어가게 해, 읽지 않고 지나쳐 계정을 잃는 일을 줄인다.
 * `enrolled` 는 인증앱 등록 흐름의 마지막 단계일 때다 — 복구 코드 재발급에서는 등록 단계와 완료 안내를 그리지 않는다.
 */
export function RecoveryCodes({ codes, onContinue, enrolled = false }: { codes: string[]; onContinue: () => void; enrolled?: boolean }) {
  const t = useTranslations('mfa');
  const id = useId();
  const [kept, setKept] = useState(false);
  const [copyState, copy] = useCopyFeedback();
  // 앞 단계에서 누른 단추가 사라지므로 제목으로 초점을 옮긴다 — 초점이 문서 처음으로 돌아가 이 화면을 지나치지 않게 한다.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return <section className="space-y-4" aria-label={t('recoveryRegion')}>
    {enrolled && <>
      <EnrollmentSteps current={3} />
      <p role="status" className="flex items-center gap-2 rounded-[var(--radius)] bg-success/15 p-3 text-sm font-medium">
        <Check aria-hidden="true" className="size-4 shrink-0" />{t('enrollDone')}
      </p>
    </>}
    <h2 ref={heading} tabIndex={-1} className="font-semibold">{t('recoveryTitle')}</h2>
    <p className="text-sm">{t('recoveryHelp')}</p>
    <ul className="grid grid-cols-1 gap-2 rounded-[var(--radius)] bg-muted p-3 font-mono text-sm sm:grid-cols-2" aria-label={t('recoveryList')}>
      {codes.map(code => <li key={code} className="break-all">{code}</li>)}
    </ul>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={() => void copy(codes.join('\n'))}>
        <Copy aria-hidden="true" />{copyState === 'copied' ? t('copied') : t('recoveryCopy')}
      </Button>
      <Button type="button" variant="outline" onClick={() => saveTextFile(RECOVERY_CODES_FILE, `${codes.join('\n')}\n`)}>
        <Download aria-hidden="true" />{t('recoverySave')}
      </Button>
    </div>
    <CopyStatus state={copyState} />
    <div className="flex items-start gap-2">
      <Checkbox id={`${id}-kept`} className="mt-0.5" checked={kept} onCheckedChange={value => setKept(value === true)} />
      <Label htmlFor={`${id}-kept`} className="text-sm font-normal">{t('recoveryKept')}</Label>
    </div>
    <Button className={cn(WRAPPING_BUTTON, 'max-w-full', enrolled && 'w-full')} onClick={onContinue} disabled={!kept}>
      {kept ? t('recoveryContinue') : t('recoveryKeepFirst')}
    </Button>
  </section>;
}

export function MfaChallengePanel({ stage: initialStage, enrollment: initialEnrollment, expiresAt: initialExpiresAt, onComplete, onCancel }: {
  stage: 'MFA_REQUIRED' | 'ENROLLMENT_REQUIRED'; enrollment?: MfaEnrollment;
  /** 이 추가 인증 도전의 만료 시각(로그인 응답의 mfaChallengeExpiresAt). 등록 화면의 남은 시간 표시에만 쓴다. */
  expiresAt?: string;
  onComplete: () => void; onCancel: () => void;
}) {
  const t = useTranslations('mfa');
  const id = useId();
  const [stage, setStage] = useState(initialStage);
  const [enrollment, setEnrollment] = useState(initialEnrollment);
  const [expiresAt, setExpiresAt] = useState(initialEnrollment?.expiresAt ?? initialExpiresAt);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const submittingRef = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const enrolling = stage === 'ENROLLMENT_REQUIRED';
  const codeLabel = recoveryMode ? t('recoveryCodeLabel') : t('appCodeLabel');
  const challengeFormSchema = z.strictObject({ code: recoveryMode ? recoveryCodeSchema : appCodeSchema });
  const validation = useManualFormValidation(challengeFormSchema, {
    labels: { code: codeLabel }, focusTargets: { code: () => input.current },
  });
  // 단계가 바뀌면 그 단계의 제목으로 초점을 옮긴다 — 등록 준비를 마쳐 누른 단추가 사라질 때도 초점을 잃지 않는다.
  const prepared = enrollment !== undefined;
  useEffect(() => { heading.current?.focus(); }, [stage, prepared]);
  const accept = (result: AuthLoginData) => {
    setCode('');
    if (result.authenticationStage === 'ENROLLMENT_REQUIRED' || result.authenticationStage === 'MFA_REQUIRED') {
      setStage(result.authenticationStage); setEnrollment(undefined); setExpiresAt(result.mfaChallengeExpiresAt); setRecoveryMode(false); return;
    }
    setEnrollment(undefined);
    if ('recoveryCodes' in result && result.recoveryCodes?.length) setCodes(result.recoveryCodes); else onComplete();
  };
  const run = async (operation: () => Promise<void>) => {
    if (submittingRef.current) return;
    submittingRef.current = true; setPending(true); validation.setFormErrors({});
    try { await operation(); }
    catch (error) {
      // 409 는 입력 탓이 아니다 — 관리자가 그사이 사이트 전체 설정을 바꿔 이 도전을 마칠 수 없다. 다시 입력하게 두지 않고 다시 로그인하도록 안내한다.
      const settingChanged = (error as { response?: { status?: number } } | null)?.response?.status === 409;
      validation.setFormErrors({ root: catalogKey(settingChanged ? 'mfa.settingChanged' : 'mfa.failure') });
    }
    finally { submittingRef.current = false; setPending(false); }
  };
  if (codes) return <RecoveryCodes enrolled codes={codes} onContinue={() => { setCodes(null); onComplete(); }} />;
  return <section className="space-y-4" aria-label={t('region')} aria-busy={pending}>
    {enrolling ? <EnrollmentSteps current={enrollment ? 2 : 1} /> : <p className="text-sm">{t('cancelWarning')}</p>}
    <h2 ref={heading} tabIndex={-1} className="font-semibold">{enrolling ? t('enrollTitle') : t('region')}</h2>
    {enrolling && !enrollment ? <>
      <EnrollmentIntro />
      {expiresAt && <ChallengeCountdown key={expiresAt} expiresAt={expiresAt} />}
      <Button className={cn(WRAPPING_BUTTON, 'w-full')} disabled={pending} onClick={() => void run(async () => {
        const next = await mfaService.prepare();
        setEnrollment(next); setExpiresAt(next.expiresAt);
      })}>{t('enrollPrepare')}</Button>
    </> : <form method="post" noValidate className="space-y-4" onSubmit={event => {
      event.preventDefault();
      const values = validation.validate({ code });
      if (!values) return;
      void run(async () => accept(enrolling ? await mfaService.confirm(values.code) : await mfaService.verify(recoveryMode ? { recoveryCode: values.code } : { code: values.code })));
    }}>
      {enrollment && <EnrollmentSetup enrollment={enrollment} />}
      {enrollment && <h3 className="font-semibold">{t('codeTitle')}</h3>}
      <Label htmlFor={`${id}-code`}>{codeLabel}</Label>
      <Input ref={input} {...validation.fieldProps('code')} aria-required="true" id={`${id}-code`} value={code} onChange={event => { setCode(event.target.value); validation.clearError('code'); }}
        autoComplete="one-time-code" inputMode={recoveryMode ? 'text' : 'numeric'} maxLength={recoveryMode ? 22 : 6}
        disabled={pending} />
      {validation.errors.code && <p {...validation.messageProps('code')} className="text-sm text-destructive-emphasis">{validation.errors.code}</p>}
      {enrollment && <p className="text-sm text-muted-foreground">{t('codeHelp')}</p>}
      {enrolling && expiresAt && <ChallengeCountdown key={expiresAt} expiresAt={expiresAt} />}
      <Button type="submit" className={enrolling ? cn(WRAPPING_BUTTON, 'w-full') : undefined} disabled={pending}>{pending ? t('checking') : enrolling ? t('confirmEnroll') : t('verify')}</Button>
      {stage === 'MFA_REQUIRED' && <Button type="button" variant="ghost" disabled={pending} onClick={() => { setRecoveryMode(!recoveryMode); setCode(''); validation.setFormErrors({}); }}>{recoveryMode ? t('useApp') : t('useRecovery')}</Button>}
    </form>}
    <FormErrorSummary errors={validation.errors} labels={{ code: codeLabel }} onNavigate={validation.focusError} />
    <Button variant="outline" className={enrolling ? cn(WRAPPING_BUTTON, 'w-full') : undefined} disabled={pending} onClick={onCancel}>{t('cancel')}</Button>
    {enrolling && <p className="text-sm text-muted-foreground">{t('cancelWarning')}</p>}
  </section>;
}
