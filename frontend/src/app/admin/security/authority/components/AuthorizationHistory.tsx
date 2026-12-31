'use client';

import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { authorizationAdminService, type AuthorizationHistoryFilters } from '@/services/foundation/system/AuthorizationAdminService';
import type { authorizationHistoryPageSchema } from '@/lib/auth/authorization-management-contract';
import type { z } from 'zod';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { WORK_FILL_REGION_CLASS } from '@/app/components/patterns/work-fill';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PagePagination } from '@/components/common/PagePagination';
import { cn } from '@/lib/utils';
import { toDisplayYmd } from '@/lib/format-date';
import { PermissionScrollRegion } from './PermissionScrollRegion';
import { authorizationKeys } from '@/queries/authorization-keys';

const PAGE_SIZE = 20;
/**
 * 업무 표 행 토큰(카탈로그 §4) — 편집기 '변경 이력' 탭과 같은 행 높이를 쓴다(work-screen-grammar-contract WORK_TABLE_TOKEN_OWNERS).
 */
const CELL_PAD = 'px-[var(--work-cell-px)] py-[var(--work-cell-py)]';
const HISTORY_COLUMNS = ['시각', '대상', '변경', '그룹·사용자', '권한·필드', '변경 전 → 후', '처리자', '사유'] as const;

/**
 * 서버가 싣는 이름을 앞에 두고 사용자 고유 ID 는 괄호로 남긴다 — 사용자가 삭제돼 이름이 없으면 식별자만 보인다.
 */
export function personLabel(name: string | null, id: string) {
  return name ? `${name} (${id})` : id;
}

/*
 * 원시 코드(GROUP_GRANT·ADD 등)를 사람이 읽는 말로 바꾼다. 모르는 코드는 원문으로 남겨 새 코드가 생겨도 사라지지 않게 한다.
 */
const TARGET_LABEL: Record<string, string> = { GROUP: '그룹', GROUP_GRANT: '그룹 권한', USER_GROUP: '사용자 배정' };
const CHANGE_LABEL: Record<string, string> = { ADD: '추가', REMOVE: '제거', UPDATE: '변경' };
const GRANT_TYPE_LABEL: Record<string, string> = { OPERATION: '기능 권한', NAVIGATION: '메뉴' };
const FIELD_LABEL: Record<string, string> = { authrt_nm: '그룹 이름', authrt_expln: '그룹 설명', authrt_end_ymd: '종료일' };
const label = (table: Record<string, string>, code: string | null | undefined) => (code ? table[code] ?? code : '');
export function formatChangedAt(value: string) {
  return value ? value.substring(0, 19).replace('T', ' ') : '—';
}

/** 처리자. 사람이 아니라 예약 실행이 바꾼 기록에는 처리자가 없다. */
export function actorLabel(change: Pick<AuthorizationChange, 'actorId' | 'actorNm'>): string {
  return change.actorId ? personLabel(change.actorNm, change.actorId) : '시스템';
}
/** 바뀐 값. 종료일은 날짜로 보이고, 비어 있으면 끝나는 날이 없다는 뜻이다. */
function changeValue(change: AuthorizationChange, value: string | null): string {
  return change.field === 'authrt_end_ymd' ? toDisplayYmd(value, '없음') : value ?? '—';
}

type AuthorizationChange = z.infer<typeof authorizationHistoryPageSchema>['list'][number];

/**
 * 변경 한 줄을 사람이 읽는 문장으로 바꾼다(예: '그룹 권한 추가: 기능 권한 BOARD_READ'). 모르는 코드는 원문으로 남긴다.
 */
export function describeChange(change: AuthorizationChange): string {
  const subject = change.targetType === 'USER_GROUP' && change.userId ? personLabel(change.userNm, change.userId)
    : change.grantCode ? `${label(GRANT_TYPE_LABEL, change.grantType)} ${change.grantCode}`.trim()
      : change.field ? label(FIELD_LABEL, change.field) : '';
  const values = change.changeType === 'UPDATE' && change.field
    ? ` (${change.targetType === 'USER_GROUP' ? `${label(FIELD_LABEL, change.field)} ` : ''}${changeValue(change, change.before)} → ${changeValue(change, change.after)})` : '';
  return `${label(TARGET_LABEL, change.targetType)} ${label(CHANGE_LABEL, change.changeType)}${subject ? `: ${subject}` : ''}${values}`;
}

/**
 * 권한 관리 허브의 '변경 이력' 영역 — 조건으로 권한 변경 이력을 찾는다(AUTHRT_AUDIT).
 * `fill` 이면 업무면 fill 셸(카탈로그 §4) 안에서 머리·조건·쪽 넘김은 제 높이를 쓰고 표 상자만 안쪽에서 스크롤한다.
 * 표 상자는 키보드 스크롤을 위해 이름 있는 스크롤 영역(PermissionScrollRegion)을 쓴다(WCAG 2.1.1).
 */
export function AuthorizationHistory({ initialUserId = '', fill = false }: { initialUserId?: string; fill?: boolean } = {}) {
  const { user } = useAuth();
  const headingId = useId();
  const canAudit = canPermission(user, 'AUTHRT_AUDIT');
  const scope = authorizationKeys.scope(user?.id, user?.authorizationVersion);
  const [historyPage, setHistoryPage] = useState(1);
  // 사용자 상세에서 넘어오면 그 사람의 로그인 ID 로 조건을 채워 연다(대상 인계).
  const [historyInput, setHistoryInput] = useState({ groupCode: '', userId: initialUserId, actorId: '', fromDate: '', toDate: '' });
  const [historyFilters, setHistoryFilters] = useState<AuthorizationHistoryFilters>(initialUserId ? { userId: initialUserId } : {});
  const [historyFilterError, setHistoryFilterError] = useState('');
  const history = useQuery({ queryKey: [...scope, 'history', historyPage, historyFilters], queryFn: () => authorizationAdminService.getHistory(historyPage, PAGE_SIZE, historyFilters), enabled: canAudit, retry: false });
  if (!canAudit) return null;
  const rows = history.data?.list ?? [];
  return (
    <section aria-labelledby={headingId} className={cn('flex flex-col gap-3', fill && WORK_FILL_REGION_CLASS)}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={headingId} className="font-semibold">권한 변경 이력</h2>
        <p className="text-sm text-muted-foreground">추가·제거 및 변경 전후 값을 보여 줍니다.</p>
      </div>
      {history.error && <p role="alert">{extractErrorMessage(history.error, '이력을 불러오지 못했습니다.')}</p>}
      <form role="search" aria-label="권한 변경 이력 검색" className="grid items-end gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6" onSubmit={(event) => {
        event.preventDefault();
        if (historyInput.fromDate && historyInput.toDate && historyInput.fromDate > historyInput.toDate) { setHistoryFilterError('시작일은 종료일보다 늦을 수 없습니다.'); return; }
        setHistoryFilterError(''); setHistoryPage(1);
        setHistoryFilters(Object.fromEntries(Object.entries(historyInput).map(([key, value]): [string, string] => [key, value.trim()]).filter(([, value]) => value.length > 0)));
      }}>
        <label className="space-y-1 text-sm">그룹 코드<Input maxLength={20} value={historyInput.groupCode} onChange={(event) => setHistoryInput((current) => ({ ...current, groupCode: event.target.value }))} /></label>
        <label className="space-y-1 text-sm">대상 사용자 로그인 ID<Input maxLength={20} value={historyInput.userId} onChange={(event) => setHistoryInput((current) => ({ ...current, userId: event.target.value }))} /></label>
        <label className="space-y-1 text-sm">변경자 로그인 ID<Input maxLength={20} value={historyInput.actorId} onChange={(event) => setHistoryInput((current) => ({ ...current, actorId: event.target.value }))} /></label>
        <label className="space-y-1 text-sm">시작일<Input type="date" value={historyInput.fromDate} onChange={(event) => setHistoryInput((current) => ({ ...current, fromDate: event.target.value }))} /></label>
        <label className="space-y-1 text-sm">종료일<Input type="date" value={historyInput.toDate} onChange={(event) => setHistoryInput((current) => ({ ...current, toDate: event.target.value }))} /></label>
        <Button type="submit">이력 조회</Button>
        {historyFilterError && <p role="alert" className="text-sm text-destructive-emphasis sm:col-span-full">{historyFilterError}</p>}
      </form>
      {history.isPending && <p role="status">변경 이력을 불러오는 중입니다…</p>}
      {rows.length > 0 && (
        <PermissionScrollRegion label="권한 변경 이력 스크롤 영역" fill={fill} scrollPaddingClassName="scroll-pt-8">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">권한 변경 이력</caption>
            <thead className="sticky top-0 z-10 bg-muted"><tr>{HISTORY_COLUMNS.map((title) => <th key={title} scope="col" className={`whitespace-nowrap text-xs font-semibold ${CELL_PAD}`}>{title}</th>)}</tr></thead>
            <tbody>{rows.map((change) => (
              <tr key={change.id} className="border-t border-border">
                <td className={`whitespace-nowrap tabular-nums ${CELL_PAD}`}>{formatChangedAt(change.createdAt)}</td>
                <td className={`whitespace-nowrap ${CELL_PAD}`}>{label(TARGET_LABEL, change.targetType)}</td>
                <td className={`whitespace-nowrap ${CELL_PAD}`}>{label(CHANGE_LABEL, change.changeType)}</td>
                {/* 짧은 사실은 낱말 안에서 꺾지 않는다(break-keep) — 폭이 부족하면 낱말 경계에서만 줄을 바꾼다. */}
                <td className={`break-keep ${CELL_PAD}`}>{change.group || change.userId ? (
                  <>
                    {change.group && <span>{change.group}</span>}
                    {change.group && change.userId && <span aria-hidden="true" className="text-muted-foreground"> · </span>}
                    {change.userId && <span>{personLabel(change.userNm, change.userId)}</span>}
                  </>
                ) : '—'}</td>
                <td className={`break-keep ${CELL_PAD}`}>{change.grantType ? `${label(GRANT_TYPE_LABEL, change.grantType)} ` : ''}{change.grantCode ?? (change.field ? label(FIELD_LABEL, change.field) : '—')}</td>
                <td className={`max-w-sm whitespace-pre-wrap break-words ${CELL_PAD}`}>{changeValue(change, change.before)} → {changeValue(change, change.after)}</td>
                <td className={`break-keep ${CELL_PAD}`}>{actorLabel(change)}</td>
                <td className={`max-w-xs break-words ${CELL_PAD}`}>{change.reason || '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </PermissionScrollRegion>
      )}
      {/* 조건을 적용한 0건은 이력이 아예 없다는 뜻이 아니다 — 적용한 조건이 있으면 조건에 맞는 이력이 없다고 말한다. */}
      {history.isSuccess && rows.length === 0 && <p role="status">{Object.keys(historyFilters).length > 0 ? '조회 조건에 맞는 변경 이력이 없습니다.' : '변경 이력이 없습니다.'}</p>}
      <PagePagination total={history.data?.total ?? 0} page={historyPage} size={PAGE_SIZE} onPageChange={setHistoryPage} />
    </section>
  );
}
