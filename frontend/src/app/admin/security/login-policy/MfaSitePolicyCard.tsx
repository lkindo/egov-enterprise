'use client';

import { useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormErrorSummary } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/app/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { canPermission } from '@/lib/auth/permissions';
import { mfaBrowserRequests, type MfaSitePolicy } from '@/lib/auth/mfa-bff-contract';
import { toSeoulDisplayDateTime } from '@/lib/format-date';
import { mfaService } from '@/services/foundation/auth/mfaService';

/** 이 카드가 소유한 쿼리 키. */
const MFA_SITE_POLICY_QUERY_KEY = ['admin-mfa-site-policy'] as const;
const FIELD_LABELS = { password: '비밀번호', code: '인증앱 코드 6자리' };

/** 정책과 함께, 끄는 데 필요한 본인 인증앱 등록 여부를 읽는다 — 끌 때 본인의 인증앱 코드로 확인하기 때문이다. */
type SitePolicyView = { policy: MfaSitePolicy; ownAuthenticator: boolean };

const rejectedAsUnauthenticated = (error: unknown) =>
  typeof error === 'object' && error !== null
  && (error as { response?: { status?: number } }).response?.status === 401;

/**
 * 사이트 전체 2단계 인증 스위치. 스위치는 서버가 바꾼 뒤에만 움직인다 — 누르면 본인 확인 대화상자가 먼저 열린다.
 * 표시 판정(권한·본인 인증앱)은 안내일 뿐이고 서버가 같은 조건을 다시 집행한다.
 */
export function MfaSitePolicyCard() {
  const { user, logout } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const headingId = useId();
  const switchId = useId();
  const switchNoteId = useId();
  const [target, setTarget] = useState<boolean | null>(null);
  // 로그인 정책 화면의 보조 카드다 — 첫 조회의 5xx 도 화면 전체를 오류 경계로 바꾸지 않고 아래 조회 실패 안내와 '다시 불러오기'가 말한다.
  const { data, isError, refetch } = useQuery({
    queryKey: MFA_SITE_POLICY_QUERY_KEY,
    queryFn: async (): Promise<SitePolicyView> => {
      const [policy, own] = await Promise.all([mfaService.sitePolicy(), mfaService.status()]);
      return { policy, ownAuthenticator: own.enabled };
    },
    throwOnError: false,
  });

  const canChange = canPermission(user, 'LOGIN_POL_UPDATE');
  const holdsProtectedAdministration = canPermission(user, 'AUTHRT_GRANT') && canPermission(user, 'AUTHRT_ASSIGN');
  const blocked = !data ? null
    : !canChange ? '2단계 인증을 켜거나 끄려면 로그인 정책 수정 권한이 필요합니다.'
      // 보관 키 없이 켜면 등록한 계정이 로그인하지 못하고, 다시 끄는 데 필요한 인증앱 코드도 확인할 수 없다.
      : !data.policy.enabled ? (data.policy.available ? null
        : '이 서버에는 인증앱 보관 키가 설정되어 있지 않아 켤 수 없습니다. 키 없이 켜면 인증앱을 등록한 계정이 로그인하지 못합니다. 운영 관리자에게 키 설정을 요청해 주세요.')
        : !holdsProtectedAdministration ? '끄려면 권한 관리의 기능·메뉴 권한 설정과 배정 권한도 함께 있어야 합니다.'
          : !data.ownAuthenticator ? '끄려면 본인 계정에 인증앱이 등록되어 있어야 합니다. 끌 때 본인의 인증앱 코드로 확인합니다. 오른쪽 위 계정 메뉴의 ‘추가 인증 관리’에서 먼저 등록해 주세요.'
            : null;

  const applied = async (policy: MfaSitePolicy) => {
    setTarget(null);
    if (!policy.enabled) {
      queryClient.setQueryData<SitePolicyView>(MFA_SITE_POLICY_QUERY_KEY, previous => ({ policy, ownAuthenticator: previous?.ownAuthenticator ?? true }));
      toast('2단계 인증을 껐습니다. 지금부터 모든 계정이 아이디와 비밀번호만으로 로그인합니다.', 'success');
      return;
    }
    // 켠 순간부터 서버는 인증앱 확인 없이 받은 대상 세션을 거부한다. 이 세션이 그렇다면 화면에 남기지 않고 로그인으로 보낸다.
    try {
      const own = await mfaService.status();
      queryClient.setQueryData<SitePolicyView>(MFA_SITE_POLICY_QUERY_KEY, { policy, ownAuthenticator: own.enabled });
      toast('2단계 인증을 켰습니다.', 'success');
    } catch (error) {
      if (!rejectedAsUnauthenticated(error)) {
        toast('2단계 인증을 켰습니다.', 'success');
        void refetch();
        return;
      }
      toast('2단계 인증을 켰습니다. 다시 로그인해 주세요.', 'success');
      await logout();
      window.location.replace('/login');
    }
  };

  return (
    <section aria-labelledby={headingId} data-testid="mfa-site-policy" className="rounded-md border border-border bg-card p-[var(--filter-pad)]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="text-[length:var(--font-size-body)] font-semibold text-foreground">2단계 인증</h2>
        {data && (
          <span
            data-testid="mfa-site-policy-state"
            className={`inline-flex items-center rounded border px-1.5 py-0.5 text-xs font-medium text-foreground ${data.policy.enabled ? 'border-success/40 bg-success/15' : 'border-warning/40 bg-warning/15'}`}
          >
            {data.policy.enabled ? '켜짐' : '꺼짐'}
          </span>
        )}
      </div>

      {!data && !isError && <p role="status" className="mt-2 text-sm text-muted-foreground">2단계 인증 상태를 불러오는 중…</p>}
      {!data && isError && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <span>2단계 인증 상태를 불러오지 못했습니다.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>다시 불러오기</Button>
        </div>
      )}

      {data && (
        <div className="mt-3 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor={switchId} className="text-sm font-medium">2단계 인증 사용</Label>
              <p className="text-sm text-muted-foreground">
                로그인할 때 비밀번호에 더해 인증앱의 6자리 코드를 확인합니다. 끄면 모든 계정이 아이디와 비밀번호만으로 로그인합니다.
              </p>
              {blocked && <p id={switchNoteId} className="text-sm text-foreground">{blocked}</p>}
            </div>
            <Switch
              id={switchId}
              checked={data.policy.enabled}
              disabled={blocked !== null}
              aria-describedby={blocked ? switchNoteId : undefined}
              onCheckedChange={next => setTarget(next)}
            />
          </div>

          {data.policy.enabled ? <EnabledSummary policy={data.policy} /> : <DisabledSummary policy={data.policy} />}

          {data.policy.enabled && !data.policy.available && (
            <p role="status" className="text-sm text-foreground">
              이 서버에는 인증앱 등록에 필요한 보관 키가 설정되어 있지 않아, 켜져 있어도 새로 등록할 수 없습니다. 운영 관리자에게 문의해 주세요.
            </p>
          )}

          <p className="text-xs text-muted-foreground">
            {data.policy.changedAt
              ? `마지막 변경 ${toSeoulDisplayDateTime(data.policy.changedAt)}${data.policy.changedBy ? ` · ${data.policy.changedBy}` : ''} · `
              : '아직 변경한 적이 없습니다 · '}
            켜고 끌 때마다 본인 확인을 거치고 감사 기록에 남습니다.
          </p>
        </div>
      )}

      {data && target !== null && (
        <SitePolicyConfirmDialog
          target={target}
          view={data}
          onClose={() => setTarget(null)}
          onApplied={applied}
          // 충돌했다면 화면의 값은 믿을 수 없다. 읽어 둔 값을 버리고 다시 읽어, 실패하면 낡은 스위치 대신 조회 실패를 보인다.
          onConflict={() => { setTarget(null); void queryClient.resetQueries({ queryKey: MFA_SITE_POLICY_QUERY_KEY }); }}
        />
      )}
    </section>
  );
}

function Count({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums text-foreground">{value.toLocaleString()}명</dd>
      {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}

function EnabledSummary({ policy }: { policy: MfaSitePolicy }) {
  return (
    <>
      <dl className="grid gap-2 text-sm sm:grid-cols-2" aria-label="적용 대상">
        {policy.protectedRequired ? (
          <>
            <div>
              <dt className="font-medium text-foreground">필수 · 보호 권한을 가진 관리자 계정</dt>
              <dd className="text-muted-foreground">비밀번호 변경·기능 권한 설정·권한 배정 권한이 있는 계정은 인증앱을 등록해야 로그인할 수 있습니다.</dd>
            </div>
            <div>
              <dt className="font-medium text-foreground">선택 · 그 밖의 계정</dt>
              <dd className="text-muted-foreground">계정 메뉴의 ‘추가 인증 관리’에서 스스로 등록할 수 있고, 등록한 계정은 로그인할 때 코드를 확인합니다.</dd>
            </div>
          </>
        ) : (
          <div>
            <dt className="font-medium text-foreground">선택 · 모든 계정</dt>
            <dd className="text-muted-foreground">계정 메뉴의 ‘추가 인증 관리’에서 스스로 등록한 계정만 로그인할 때 코드를 확인합니다. 이 서버는 관리자 계정에 등록을 강제하지 않도록 배포되어 있습니다.</dd>
          </div>
        )}
      </dl>
      <dl className="grid gap-2 sm:grid-cols-3">
        {policy.protectedRequired && <Count label="필수 대상 계정" value={policy.requiredAccounts} />}
        <Count label="인증앱을 등록한 계정" value={policy.enrolledAccounts} />
        {policy.protectedRequired && (
          <Count
            label="필수인데 아직 등록하지 않은 계정"
            value={policy.requiredNotEnrolled}
            note={policy.requiredNotEnrolled > 0 ? '다음 로그인 때 등록 화면이 먼저 나옵니다.' : undefined}
          />
        )}
      </dl>
    </>
  );
}

function DisabledSummary({ policy }: { policy: MfaSitePolicy }) {
  return (
    <>
      <p role="status" className="rounded-md border border-warning/40 bg-warning/15 px-3 py-2 text-sm text-foreground">
        지금은 모든 계정이 아이디와 비밀번호만으로 로그인합니다. 필요한 작업이 끝나면 다시 켜 주세요.
      </p>
      <dl className="grid gap-2 sm:grid-cols-3">
        <Count label="보존 중인 인증앱 등록" value={policy.enrolledAccounts} note="다시 켜면 바로 적용됩니다." />
      </dl>
    </>
  );
}

function SitePolicyConfirmDialog({ target, view, onClose, onApplied, onConflict }: {
  target: boolean;
  view: SitePolicyView;
  onClose: () => void;
  onApplied: (policy: MfaSitePolicy) => Promise<void>;
  onConflict: () => void;
}) {
  const id = useId();
  const { toast } = useToast();
  const form = useRef<HTMLFormElement>(null);
  const submittingRef = useRef(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const validation = useManualFormValidation(mfaBrowserRequests['site-policy'], { labels: FIELD_LABELS, form: () => form.current });
  const { policy } = view;
  // 사고성 닫기(Esc·배경·X)가 입력한 본인 확인 값을 말없이 버리지 않게 한다. '취소'는 명시적 폐기라 묻지 않는다.
  const requestClose = useDirtyCloseGuard(password !== '' || code !== '', onClose);

  const submit = async () => {
    if (submittingRef.current) return;
    const values = validation.validate(target ? { enabled: true, password } : { enabled: false, password, code });
    if (!values) return;
    submittingRef.current = true; setPending(true); validation.setFormErrors({});
    try {
      await onApplied(await mfaService.changeSitePolicy(values));
    } catch (error) {
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      if (status === 409) {
        toast('다른 변경과 겹쳐 2단계 인증 설정을 바꾸지 못했습니다. 현재 상태를 다시 확인해 주세요.', 'info');
        onConflict();
        return;
      }
      validation.setFormErrors({
        root: status === 403 ? '이 설정을 바꿀 권한이 없습니다.'
          : status === 401 ? (target
            ? '본인 확인에 실패했습니다. 비밀번호를 확인해 주세요. 계속 실패하면 다시 로그인해 주세요.'
            : '본인 확인에 실패했습니다. 비밀번호와 인증앱의 새 코드를 확인해 주세요. 계속 실패하면 다시 로그인해 주세요.')
            : '요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.',
      });
      setPassword(''); setCode('');
    } finally { submittingRef.current = false; setPending(false); }
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) requestClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{target ? '2단계 인증을 켜시겠습니까?' : '2단계 인증을 끄시겠습니까?'}</DialogTitle>
          <DialogDescription>{target ? '켜는 즉시 다음과 같이 바뀝니다.' : '끄는 즉시 다음과 같이 바뀝니다.'}</DialogDescription>
        </DialogHeader>
        <form ref={form} method="post" noValidate className="space-y-4" aria-busy={pending} onSubmit={event => { event.preventDefault(); void submit(); }}>
          <FormErrorSummary errors={validation.errors} labels={FIELD_LABELS} onNavigate={validation.focusError} />
          {target ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
              <li>{policy.protectedRequired ? '필수 대상 계정과 인증앱을 등록한 계정은' : '인증앱을 등록한 계정은'} 로그인할 때 6자리 코드를 입력합니다.</li>
              <li>꺼져 있는 동안 비밀번호만으로 로그인한 대상 계정은 다시 로그인해야 합니다. 본인이 그렇게 로그인했다면 켠 직후 로그인 화면으로 이동합니다.</li>
              {policy.protectedRequired && policy.requiredNotEnrolled > 0 && (
                <li>아직 등록하지 않은 필수 대상 계정 {policy.requiredNotEnrolled.toLocaleString()}명은 다음 로그인 때 인증앱 등록 화면이 먼저 나옵니다.</li>
              )}
              {policy.protectedRequired && !view.ownAuthenticator && (
                <li>본인 계정이 필수 대상인데 인증앱이 아직 없다면, 켠 뒤 다시 로그인하면서 등록하게 됩니다. 인증앱을 먼저 준비해 두세요.</li>
              )}
            </ul>
          ) : (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm text-foreground">
                <li>모든 계정이 아이디와 비밀번호만으로 로그인합니다. 관리자 계정도 포함됩니다.</li>
                <li>각 계정이 등록한 인증앱과 복구 코드는 지워지지 않습니다. 다시 켜면 그대로 씁니다.</li>
                <li>꺼져 있는 동안에는 인증앱 등록·해제와 복구 코드 재발급을 할 수 없습니다.</li>
              </ul>
              <p className="rounded-md border border-warning/40 bg-warning/15 px-3 py-2 text-sm text-foreground">
                비밀번호가 유출되면 계정이 바로 도용될 수 있습니다. 시험·점검처럼 꼭 필요한 동안에만 꺼 두세요.
              </p>
            </>
          )}
          <fieldset className="space-y-2 border-t border-border pt-4">
            <legend className="text-sm font-medium text-foreground">본인 확인</legend>
            <Label htmlFor={`${id}-password`}>비밀번호</Label>
            <Input
              {...validation.fieldProps('password')}
              id={`${id}-password`}
              type="password"
              aria-required="true"
              autoComplete="current-password"
              value={password}
              disabled={pending}
              onChange={event => { setPassword(event.target.value); validation.clearError('password'); }}
            />
            {validation.errors.password && <p {...validation.messageProps('password')} className="text-sm text-destructive-emphasis" />}
            {target ? (
              <p className="text-sm text-muted-foreground">꺼져 있는 동안에는 인증앱 코드를 묻지 않으므로 비밀번호로만 확인합니다.</p>
            ) : (
              <>
                <Label htmlFor={`${id}-code`}>인증앱 코드 6자리</Label>
                <Input
                  {...validation.fieldProps('code')}
                  id={`${id}-code`}
                  aria-required="true"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  disabled={pending}
                  onChange={event => { setCode(event.target.value); validation.clearError('code'); }}
                />
                {validation.errors.code && <p {...validation.messageProps('code')} className="text-sm text-destructive-emphasis" />}
              </>
            )}
            <p className="text-xs text-muted-foreground">변경한 사람과 시각이 감사 기록에 남습니다.</p>
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>취소</Button>
            <Button type="submit" variant={target ? 'default' : 'destructive'} disabled={pending}>
              {target ? '2단계 인증 켜기' : '2단계 인증 끄기'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
