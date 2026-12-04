'use client';

import { lazy, Suspense, useEffect, useId, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { Check, ChevronDown, Clock, Copy, ExternalLink, Smartphone } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { MfaEnrollment } from '@/lib/auth/mfa-bff-contract';

/*
 * 인증앱 등록 안내 — 로그인 화면의 일부라 고정 문구는 카탈로그(mfa)에서 그린다(ADR-0063).
 * QR 은 브라우저 안에서만 그린다. 등록 키가 그림 요청으로 서버나 외부에 나가지 않게 하려는 것이다.
 */

type QrCodeProps = { value: string; size: number; level: 'M'; marginSize: number; className?: string; 'aria-label': string };

function QrUnavailable() {
  const t = useTranslations('mfa');
  return <p role="status" className="rounded-[var(--radius)] border border-border p-3 text-sm">{t('qrFailed')}</p>;
}

/*
 * QR 부호화기는 등록 단계에서만 쓴다 — 로그인 첫 화면이 받는 스크립트에 싣지 않는다.
 * 그 조각을 받지 못해도 등록은 이어 갈 수 있어야 하므로, 실패를 이 자리의 안내로 바꾼다. 던지게 두면 화면 전체가 오류로 바뀌어
 * 등록 키 입력과 코드 확인까지 사라진다.
 */
const QrCode = lazy(async (): Promise<{ default: ComponentType<QrCodeProps> }> => {
  try { return { default: (await import('qrcode.react')).QRCodeSVG }; }
  catch { return { default: QrUnavailable }; }
});

/** 설치를 권하는 인증앱 예시. 제품 이름이라 번역하지 않는다. */
const AUTHENTICATOR_APPS = ['Google Authenticator', 'Microsoft Authenticator'] as const;

/** 좁은 화면은 인증앱이 같은 기기에 있는 휴대전화로 본다 — 자기 화면의 QR 은 찍을 수 없어 앱 열기와 키 복사를 앞에 둔다. */
const SAME_DEVICE_QUERY = '(max-width: 639px)';

/** 서버가 정한 유효 시간(MfaChallengePolicy.LIFETIME, 5분)보다 넉넉한 상한. 이보다 멀리 남았다고 계산되면 기기 시계가 어긋난 것이다. */
const MAX_PLAUSIBLE_REMAINING_MS = 15 * 60_000;

/** 남은 시간은 분 단위로만 보이므로 자주 다시 그릴 필요가 없다. */
const COUNTDOWN_TICK_MS = 5000;

function subscribeSameDevice(notify: () => void) {
  const media = window.matchMedia?.(SAME_DEVICE_QUERY);
  media?.addEventListener?.('change', notify);
  return () => media?.removeEventListener?.('change', notify);
}

function useSameDeviceLayout() {
  return useSyncExternalStore(subscribeSameDevice, () => window.matchMedia?.(SAME_DEVICE_QUERY)?.matches ?? false, () => false);
}

/** 복사 결과를 잠깐 보여 준다. 클립보드를 쓸 수 없는 환경(권한 거부·비보안 문맥)은 성공으로 꾸미지 않는다. */
export function useCopyFeedback() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const timer = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setState('copied'); }
    catch { setState('failed'); }
  };
  return [state, copy] as const;
}

/** 복사 결과 안내. 성공은 단추 글자가 바뀌므로 화면 낭독기에만 알리고, 실패는 직접 복사하라는 문구를 보인다. */
export function CopyStatus({ state }: { state: 'idle' | 'copied' | 'failed' }) {
  const t = useTranslations('mfa');
  return <p role="status" className={state === 'failed' ? 'text-sm text-destructive-emphasis' : 'sr-only'}>
    {state === 'copied' ? t('copied') : state === 'failed' ? t('copyFailed') : ''}
  </p>;
}

export function EnrollmentSteps({ current }: { current: 1 | 2 | 3 }) {
  const t = useTranslations('mfa');
  const labels = [t('stepPrepare'), t('stepRegister'), t('stepRecovery')];
  return <ol aria-label={t('enrollSteps')} className="flex items-center gap-2 text-sm text-muted-foreground">
    {labels.map((label, index) => {
      const step = index + 1;
      return <li key={label} aria-current={step === current ? 'step' : undefined}
        className={cn('flex items-center gap-1.5 whitespace-nowrap', index > 0 && 'grow before:h-px before:flex-1 before:bg-border',
          step === current && 'font-semibold text-foreground')}>
        <span aria-hidden="true" className={cn('grid size-6 shrink-0 place-content-center rounded-full border border-input text-xs',
          step < current && 'border-transparent bg-secondary text-primary',
          step === current && 'border-transparent bg-primary text-primary-foreground')}>
          {step < current ? <Check className="size-3.5" /> : step}
        </span>
        {/* 좁은 화면에서는 지금 단계의 이름만 보인다 — 세 이름이 한 줄에 들어가지 않는다. */}
        <span className={step === current ? undefined : 'sr-only sm:not-sr-only'}>{label}</span>
      </li>;
    })}
  </ol>;
}

/** 인증앱이 따로 있어야 한다는 것과 설치할 앱 — 등록을 시작하는 자리(로그인 중 등록·계정 설정)마다 시작 단추 앞에 둔다. */
export function EnrollmentRequirements() {
  const t = useTranslations('mfa');
  const id = useId();
  return <section aria-labelledby={`${id}-need`} className="space-y-2 rounded-[var(--radius)] bg-secondary p-4 text-sm text-secondary-foreground">
    <h3 id={`${id}-need`} className="flex items-center gap-2 font-semibold"><Smartphone aria-hidden="true" className="size-4 shrink-0" />{t('needTitle')}</h3>
    <p>{t('needHelp')}</p>
    <ul aria-label={t('needApps')} className="space-y-1">
      {AUTHENTICATOR_APPS.map(app => <li key={app} className="flex items-center gap-2 font-medium">
        <Check aria-hidden="true" className="size-4 shrink-0 text-primary" />{app}
      </li>)}
    </ul>
    <p>{t('needOwnApp')}</p>
  </section>;
}

/** 로그인 중 등록을 시작하기 전 안내 — 인증앱 준비와 진행 순서. */
export function EnrollmentIntro() {
  const t = useTranslations('mfa');
  const id = useId();
  return <>
    <p className="text-sm">{t('enrollIntro')}</p>
    <EnrollmentRequirements />
    <section aria-labelledby={`${id}-order`} className="space-y-2 text-sm">
      <h3 id={`${id}-order`} className="font-semibold">{t('orderTitle')}</h3>
      <ol className="list-decimal space-y-1 pl-5">
        <li>{t('order1')}</li>
        <li>{t('order2')}</li>
        <li>{t('order3')}</li>
      </ol>
    </section>
    <p className="text-sm text-muted-foreground">{t('expiryNotice')}</p>
  </>;
}

function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="rounded-[var(--radius)] border border-border">
    <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}
      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius)] px-3 py-2 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
      {label}
      <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')} />
    </button>
    {open && <div id={id} className="px-3 pb-3">{children}</div>}
  </div>;
}

function SetupKey({ secret }: { secret: string }) {
  const t = useTranslations('mfa');
  const [copyState, copy] = useCopyFeedback();
  // 네 글자씩 끊어 읽기 쉽게 하되 간격은 여백으로만 준다 — 글자 사이에 공백 문자가 없어 선택해 복사한 값이 그대로 키다.
  const groups = secret.match(/.{1,4}/g) ?? [secret];
  return <div className="space-y-2">
    <p className="text-sm">{t('keyHelp')}</p>
    <div className="flex flex-wrap items-center gap-2">
      {/* 키 칸의 최소 폭을 정해 둔다 — 좁은 화면에서는 복사 단추가 아랫줄로 내려가고, 키가 한 글자씩 꺾이지 않는다. */}
      <div role="group" aria-label={t('enrollKey')} className="min-w-[9.5rem] flex-1 break-all rounded-[var(--radius)] bg-muted p-3 font-mono">
        {groups.map((group, index) => <span key={index} className="mr-[0.5ch] inline-block last:mr-0">{group}</span>)}
      </div>
      <Button type="button" variant="outline" onClick={() => void copy(secret)}>
        <Copy aria-hidden="true" />{copyState === 'copied' ? t('copied') : t('keyCopy')}
      </Button>
    </div>
    <CopyStatus state={copyState} />
    <p className="text-sm text-muted-foreground">{t('keyWarning')}</p>
  </div>;
}

/** otpauth 주소의 label — 인증앱 목록에 이 이름으로 나타나므로, 사용자가 맞는 계정을 등록했는지 대조할 수 있다. */
function accountLabel(otpauthUri: string): string | null {
  try { return decodeURIComponent(new URL(otpauthUri).pathname.replace(/^\/+/, '')) || null; }
  catch { return null; }
}

/** 등록 키를 인증앱에 넣는 방법 — 넓은 화면은 QR 이 먼저고, 휴대전화는 앱 열기·키 복사가 먼저다. */
export function EnrollmentSetup({ enrollment }: { enrollment: MfaEnrollment }) {
  const t = useTranslations('mfa');
  const id = useId();
  const sameDevice = useSameDeviceLayout();
  const account = accountLabel(enrollment.otpauthUri);
  const qr = <figure className="flex flex-col items-center gap-2">
    {/* 어두운 테마에서도 흰 바탕에 검은 무늬로 그린다 — 색을 뒤집으면 읽지 못하는 스캐너가 있다. */}
    {/* 둘레의 흰 여백은 규격대로 네 칸을 둔다 — 어두운 바탕에서는 이 여백이 없으면 무늬의 끝을 찾지 못한다. 좁은 화면에서는 폭에 맞춰 줄인다. */}
    <Suspense fallback={<div aria-hidden="true" className="aspect-square w-[200px] max-w-full rounded-[var(--radius)] border border-border" />}>
      <QrCode value={enrollment.otpauthUri} size={200} level="M" marginSize={4} aria-label={t('qrLabel')}
        className="h-auto max-w-full rounded-[var(--radius)] border border-border" />
    </Suspense>
    {account && <figcaption className="break-all text-center text-sm text-muted-foreground">{t('accountName', { name: account })}</figcaption>}
  </figure>;
  if (sameDevice) return <div className="space-y-3">
    <h3 className="font-semibold">{t('openTitle')}</h3>
    <p className="text-sm">{t('openHelp')}</p>
    <Button asChild className="h-auto min-h-[var(--control-h)] w-full whitespace-normal"><a href={enrollment.otpauthUri}><ExternalLink aria-hidden="true" />{t('openApp')}</a></Button>
    <section aria-labelledby={`${id}-fallback`} className="space-y-2 rounded-[var(--radius)] border border-border p-3">
      <h4 id={`${id}-fallback`} className="text-sm font-semibold">{t('openFallbackTitle')}</h4>
      <SetupKey secret={enrollment.secret} />
    </section>
    <Disclosure label={t('qrToggle')}>{qr}</Disclosure>
  </div>;
  return <div className="space-y-3">
    <h3 className="font-semibold">{t('scanTitle')}</h3>
    <p className="text-sm">{t('scanHelp')}</p>
    {qr}
    <Disclosure label={t('keyToggle')}>
      <div className="space-y-3">
        <SetupKey secret={enrollment.secret} />
        {/* 화면이 넓어도 인증앱이 이 기기에 있을 수 있다(가로로 돌린 휴대전화·태블릿). */}
        <p className="text-sm">{t('sameDeviceHint')}{' '}
          <a href={enrollment.otpauthUri} className="font-medium text-primary underline underline-offset-4">{t('openApp')}</a>
        </p>
      </div>
    </Disclosure>
  </div>;
}

/**
 * 등록 화면의 남은 시간. 만료 시각은 서버 시계로 정해졌고 여기서는 이 기기 시계로 읽으므로 어림값이다 — 분 단위로만 보이고, 지난
 * 것으로 보여도 만료를 단정하지 않는다(기기 시계가 빠르면 서버에는 시간이 남아 있다). 처음부터 지났거나 유효 시간보다 훨씬 멀게
 * 계산되면 시계가 크게 어긋난 것이라 아예 표시하지 않는다. 만료 판정은 서버가 하므로 이 표시는 어떤 단추도 막지 않는다.
 * 만료 시각이 바뀌면 `key` 로 다시 만든다.
 */
export function ChallengeCountdown({ expiresAt }: { expiresAt: string }) {
  const t = useTranslations('mfa');
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const expiry = Date.parse(expiresAt);
  if (!(expiry > startedAt) || expiry - startedAt > MAX_PLAUSIBLE_REMAINING_MS) return null;
  const remainingMs = expiry - now;
  if (remainingMs <= 0) return <p role="status" className="text-sm text-muted-foreground">{t('expiredMaybe')}</p>;
  return <p className="flex items-center gap-2 text-sm text-muted-foreground">
    <Clock aria-hidden="true" className="size-4 shrink-0" />
    {remainingMs >= 60_000 ? t('remainingMinutes', { minutes: Math.round(remainingMs / 60_000) }) : t('remainingUnderMinute')}
  </p>;
}
