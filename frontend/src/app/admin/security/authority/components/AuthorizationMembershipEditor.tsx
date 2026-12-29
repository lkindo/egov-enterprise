'use client';

import { useId, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { canPermission } from '@/lib/auth/permissions';
import { notifyAuthorizationChanged } from '@/lib/auth/authorization-state';
import { AUTHORIZATION_REASON_REQUIRED, hasAuthorizationReason, type AuthorizationGroupSummary, type AuthorizationMembership } from '@/lib/auth/authorization-management-contract';
import { assignedEndDates, END_DATE_PROBLEM, endDateFromInput, PARTIAL_END_DATE, partialDateInput } from '@/lib/auth/authorization-term';
import { authorizationAdminService } from '@/services/foundation/system/AuthorizationAdminService';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { AuthorizationEndDateField, AuthorizationReasonField } from '@/components/admin/authorization/AuthorizationChangeFields';
import { AuthorizationEffectivePermissions } from './AuthorizationEffectivePermissions';
import { UserMenuPreviewDialog } from './UserMenuPreviewDialog';

export function AuthorizationMembershipEditor({ snapshot, groups, refreshing, readFailed, onRefresh, onReloadSnapshot, userName, onFixMenu }: {
  snapshot: AuthorizationMembership; groups: AuthorizationGroupSummary[];
  refreshing: boolean;
  /** 마지막 다시 읽기가 실패했다 — 든 배정이 최신인지 알 수 없어 저장을 잠근다. 편집기는 남아 고른 그룹을 지킨다. */
  readFailed: boolean;
  onRefresh: () => Promise<unknown>;
  /**
   * 이 사용자의 배정만 다시 읽는다(409 뒤). 권한 조회 전체를 무효화하지 않는다 — 응답이 그룹 탭이나 다른 화면으로 옮긴 뒤에 오면
   * 그때 열린 그룹 상세·카탈로그가 다시 읽히고, 그 조회가 실패하면 저장하지 않은 그룹 초안이 내려간다.
   */
  onReloadSnapshot: () => Promise<unknown>;
  /** 메뉴 미리보기 제목에 쓰는 사용자 이름. */
  userName?: string;
  /** 메뉴 미리보기의 '고치기' — 고칠 그룹의 화면별 권한 줄로 간다(허브 안 상태 전환). */
  onFixMenu?: (groupCode: string, menuCode: string) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [baseline, setBaseline] = useState(snapshot);
  /** 고른 그룹과 저마다의 종료일(날짜 칸의 값, 없으면 빈 글). */
  const [selection, setSelection] = useState(() => assignedEndDates(snapshot));
  const [reason, setReason] = useState('');
  /** 종료일을 고쳐야 하는 그룹. */
  const [badEndDate, setBadEndDate] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const pendingRef = useRef(false);
  const sectionRef = useRef<HTMLElement>(null);
  const problemId = useId();
  const currentBaseline = baseline.version === snapshot.version;
  const complete = baseline.complete === true && baseline.version.length > 0 && baseline.groups.every((code) => groups.some((group) => group.code === code));
  const writable = canPermission(user, 'AUTHRT_ASSIGN') && currentBaseline && complete && !pending && !refreshing && !readFailed && !saved;
  const before = assignedEndDates(baseline);
  const added = [...selection.keys()].filter((code) => !before.has(code)).length;
  const removed = [...before.keys()].filter((code) => !selection.has(code)).length;
  const extended = [...selection].filter(([code, end]) => before.has(code) && before.get(code) !== end).length;
  const dirty = added + removed + extended > 0;
  const reasonReady = hasAuthorizationReason(reason);
  const navigate = useUnsavedChanges(() => ({ dirty: dirty && !saved, pending: pendingRef.current }));
  const save = async () => {
    if (!writable || !dirty || !reasonReady || pendingRef.current) return;
    const partial = partialDateInput(sectionRef.current);
    if (partial) { toast(PARTIAL_END_DATE, 'error'); partial.focus(); return; }
    setBadEndDate(null);
    const assignments: { code: string; endYmd: string }[] = [];
    for (const code of [...selection.keys()].sort()) {
      const endYmd = endDateFromInput(selection.get(code) ?? '');
      if (endYmd === undefined) {
        setBadEndDate(code);
        [...(sectionRef.current?.querySelectorAll<HTMLInputElement>('[data-end-date-group]') ?? [])].find((input) => input.dataset.endDateGroup === code)?.focus();
        return;
      }
      assignments.push({ code, endYmd: endYmd ?? '' });
    }
    pendingRef.current = true;
    setPending(true);
    try {
      await authorizationAdminService.saveUserGroups(baseline.userId, { assignments, reason: reason.trim(), version: baseline.version, complete: true });
      setSaved(true);
      toast('사용자의 권한 그룹을 저장했습니다.', 'success');
      notifyAuthorizationChanged();
      await onRefresh();
    } catch (error) {
      toast(extractErrorMessage(error, '사용자 그룹을 저장하지 못했습니다. 최신 정보를 확인해 주세요.'), 'error');
      // 409 는 다른 관리자가 먼저 바꾼 것이다 — 배정을 다시 읽으면 기준 버전이 바뀌어 저장이 막히고 '최신 정보 적용' 안내가 보인다.
      //   다시 읽기가 끝날 때까지 잠금을 쥔다. 먼저 풀면 그 사이 누른 저장이 옛 버전을 또 보낸다.
      if (isConflictError(error)) await onReloadSnapshot().catch(() => undefined);
    }
    finally { pendingRef.current = false; setPending(false); }
  };
  const reload = () => {
    if (pending || refreshing) return;
    setBaseline(snapshot); setSelection(assignedEndDates(snapshot)); setReason(''); setBadEndDate(null); setSaved(false);
  };
  return (
    <section ref={sectionRef} aria-label="사용자 권한 그룹 배정" className="space-y-4 rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">사용자 권한 그룹</h3><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => setPreviewOpen(true)}>메뉴 미리보기</Button><Button type="button" variant="outline" disabled={pending || refreshing} onClick={() => void navigate(reload)}>선택 취소 · 최신 정보 적용</Button></div></div>
      <p className="text-sm text-muted-foreground">여러 그룹을 함께 배정할 수 있으며 기능권한을 합산합니다. 사용자 분류 그룹과는 별도입니다. 종료일을 적으면 그 날까지만 쓸 수 있고, 비우면 끝나는 날이 없습니다.</p>
      {(!currentBaseline || saved) && <p role="status">배정 정보가 변경되었습니다. 최신 정보를 적용한 뒤 다시 편집하세요.</p>}
      {readFailed && <p role="status">배정을 다시 불러오지 못해 저장을 잠갔습니다. 위의 &apos;새로 조회&apos;로 다시 시도하세요.</p>}
      {!complete && <p role="alert">전체 그룹 정보를 확인하지 못해 저장할 수 없습니다. 다시 조회해 주세요.</p>}
      <ul aria-label="배정 가능한 권한 그룹" className="space-y-3">
        {groups.filter((group) => group.code !== 'ROLE_ANONYMOUS' || baseline.groups.includes(group.code)).map((group) => <li key={group.code} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"><label className="flex items-center gap-3"><Checkbox checked={selection.has(group.code)} disabled={!writable || (group.code === 'ROLE_ANONYMOUS' && !selection.has(group.code))}
          onCheckedChange={() => { if (!writable || (group.code === 'ROLE_ANONYMOUS' && !selection.has(group.code))) return; setBadEndDate((bad) => (bad === group.code ? null : bad)); setSelection((previous) => { const next = new Map(previous); if (next.has(group.code)) next.delete(group.code); else next.set(group.code, before.get(group.code) ?? ''); return next; }); }} /><span>{group.name}<span className="ml-2 text-xs text-muted-foreground">{group.code}</span></span></label>
          {selection.has(group.code) && group.code !== 'ROLE_ANONYMOUS' && <div>
            <AuthorizationEndDateField aria-label={`${group.name}(${group.code}) 종료일`} data-end-date-group={group.code} disabled={!writable} value={selection.get(group.code) ?? ''}
              aria-invalid={badEndDate === group.code || undefined} aria-describedby={badEndDate === group.code ? `${problemId}-end-date` : undefined}
              onValueChange={(end) => { setBadEndDate(null); setSelection((previous) => (previous.has(group.code) ? new Map(previous).set(group.code, end) : previous)); }} />
            {badEndDate === group.code && <p id={`${problemId}-end-date`} role="alert" className="text-sm text-destructive-emphasis">{END_DATE_PROBLEM}</p>}
          </div>}</li>)}
      </ul>
      {baseline.groups.includes('ROLE_ANONYMOUS') && <p className="text-sm text-muted-foreground">공개 메뉴 그룹은 로그인 사용자에게 새로 배정할 수 없습니다. 기존 배정은 해제할 수 있습니다.</p>}
      {dirty && <p role="status" className="text-sm text-muted-foreground">저장 시 그룹 추가 {added}개 · 회수 {removed}개 · 종료일 변경 {extended}개. 다른 그룹도 같은 기능을 제공하면 해당 기능권한은 유지됩니다.</p>}
      <AuthorizationEffectivePermissions snapshot={baseline} current={currentBaseline && complete && !saved && !refreshing && !readFailed} />
      {canPermission(user, 'AUTHRT_ASSIGN') && <div className="flex flex-wrap items-center gap-3">
        {dirty && <AuthorizationReasonField className="flex-[1_1_18rem]" disabled={!writable} value={reason} onValueChange={setReason} />}
        <Button type="button" disabled={!writable || !dirty || !reasonReady} aria-busy={pending} onClick={() => void save()}>{pending ? '저장 중…' : '사용자 그룹 저장'}</Button>
        {writable && dirty && !reasonReady && <span className="text-xs text-muted-foreground">{AUTHORIZATION_REASON_REQUIRED}</span>}
      </div>}
      {previewOpen && <UserMenuPreviewDialog userName={userName ?? snapshot.userId} groupCodes={[...selection.keys()].sort()} groups={groups}
        onClose={() => setPreviewOpen(false)} onFixMenu={onFixMenu ? (groupCode, menuCode) => { setPreviewOpen(false); onFixMenu(groupCode, menuCode); } : undefined} />}
    </section>
  );
}
