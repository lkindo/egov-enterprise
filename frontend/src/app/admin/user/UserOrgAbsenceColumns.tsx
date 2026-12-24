'use client';

import { Loader2, UserCheck, UserMinus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Column } from '@/app/components/ui/standard-data-table';
import { ABSENT } from '@/services/foundation/system/UserAbsenceAdminService';
import type { UserManage } from '@/types/foundation/user';
import { AbsenceDelegationDialog } from './AbsenceDelegationDialog';
import type { AbsencePending } from './useUserOrgWriteActions';
import { AbsenceStateBadge, AbsenceStatusNotice } from './UserOrgHubParts';

/*
 * 대리결재 지정은 결재(informalsanction)만 읽는다 — 결재가 빠진 구성에서는 대신 결정할 결재가 없으므로 지정 단추를 두지 않는다.
 * 결재가 있는 구성에서만 마커 블록이 남는다(재사용 투영).
 */
const APPROVAL_DELEGATION_READERS: readonly string[] = [
  /* reusable-base:informalsanction:start */
  'informalsanction',
  /* reusable-base:informalsanction:end */
];
export const approvalDelegationAvailable = APPROVAL_DELEGATION_READERS.length > 0;

export function absenceStaticColumns({ isAbsentNow, delegationOf, nameOf }: {
  isAbsentNow: (user: UserManage) => boolean | null;
  delegationOf: (user: UserManage) => { sbtAprvrId: string; absnBgngYmd: string | null; absnEndYmd: string | null } | null;
  nameOf: (esntlId: string) => string;
}): Column<UserManage>[] {
  return [
    {
      header: '직함',
      className: 'w-28 break-keep [overflow-wrap:anywhere]',
      accessor: (user: UserManage) => user.ofcpsNm || <span className="text-muted-foreground">-</span>,
    },
    {
      header: '부재 여부',
      className: 'min-w-[11rem]',
      accessor: (user: UserManage) => {
        const absent = isAbsentNow(user);
        // 결재가 빠진 구성에는 대리결재가 없다 — 남은 지정 기록이 있어도 배지에 보이지 않는다.
        const delegation = approvalDelegationAvailable ? delegationOf(user) : null;
        return (
          <AbsenceStateBadge
            isUnknown={absent === null}
            isAbsent={absent === true}
            delegation={delegation}
            delegateName={delegation ? nameOf(delegation.sbtAprvrId) : undefined}
          />
        );
      },
    },
  ];
}

export function AbsenceActionCell({
  user,
  absenceState,
  absencePending,
  onEditDelegation,
  handleToggleAbsence,
  onPeriodToday,
  handleEndAbsencePeriod,
}: {
  user: UserManage;
  absenceState: string | null;
  absencePending: AbsencePending | null;
  /** 없으면 대리결재 지정 단추를 그리지 않는다(approvalDelegationAvailable). */
  onEditDelegation?: (user: UserManage) => void;
  handleToggleAbsence: (user: UserManage) => Promise<void>;
  /** 결재로 확정된 부재 기간이 오늘을 포함한다. 복귀 처리로는 거두어지지 않아 단추를 따로 둔다. */
  onPeriodToday: boolean;
  handleEndAbsencePeriod: (user: UserManage) => Promise<void>;
}) {
  if (absenceState === null) return null;
  const pendingAction = absencePending?.esntlId === user.esntlId ? absencePending?.action : undefined;
  const isRowPending = pendingAction === 'toggle';
  const endLabel = `${user.userNm ?? user.userId} 부재 기간 끝내기`;
  const label = absenceState === ABSENT
    ? `${user.userNm ?? user.userId} 복귀 처리`
    : `${user.userNm ?? user.userId} 부재 처리`;

  return (
    <div className="flex flex-wrap justify-end gap-1">
      {onEditDelegation && (
        <Button
          variant="ghost"
          size="sm"
          disabled={absencePending !== null}
          aria-label={`${user.userNm ?? user.userId} 대리결재 지정`}
          onClick={(event) => { event.stopPropagation(); onEditDelegation(user); }}
        >
          대리결재 지정
        </Button>
      )}
      {onPeriodToday && (
        <Button
          variant="outline"
          size="sm"
          disabled={absencePending !== null}
          aria-busy={pendingAction === 'end-period' || undefined}
          aria-label={pendingAction === 'end-period' ? `${endLabel} 중` : endLabel}
          onClick={(event) => { event.stopPropagation(); void handleEndAbsencePeriod(user); }}
        >
          {pendingAction === 'end-period' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
          부재 기간 끝내기
        </Button>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={absencePending !== null}
        aria-busy={absencePending !== null && absencePending.esntlId === user.esntlId && absencePending.action === 'toggle'}
        aria-label={isRowPending ? `${label} 중` : label}
        onClick={(event) => { event.stopPropagation(); void handleToggleAbsence(user); }}
        className="gap-1.5"
      >
        {isRowPending
          ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          : (absenceState === ABSENT
              ? <UserCheck size={14} aria-hidden="true" />
              : <UserMinus size={14} aria-hidden="true" />)}
        {/* 같은 행에 상태 '부재/정상' 이 함께 있어 동사 없이 '부재' 만 쓰면 상태 표시와 구분되지 않는다. */}
        {absenceState === ABSENT ? '복귀 처리' : '부재 처리'}
      </Button>
    </div>
  );
}

export function UserOrgAbsenceBanner({
  activeTab,
  delegationTarget,
  delegation,
  delegateName,
  onCloseDelegation,
  isAbsencesError,
  absencesError,
  isLoading,
  absentOnly,
  absentCount,
  onRetry,
}: {
  activeTab: string;
  delegationTarget: UserManage | null;
  delegation: { sbtAprvrId: string; absnBgngYmd: string | null; absnEndYmd: string | null } | null;
  delegateName: string | undefined;
  onCloseDelegation: () => void;
  isAbsencesError: boolean;
  absencesError: unknown;
  isLoading: boolean;
  absentOnly: boolean;
  absentCount: number;
  onRetry: () => void;
}) {
  return (
    <>
      {delegationTarget && (
        <AbsenceDelegationDialog
          key={delegationTarget.esntlId}
          target={{ ...delegationTarget, delegation }}
          delegateName={delegateName}
          onClose={onCloseDelegation}
        />
      )}
      {activeTab === 'ABSENCES' && (
        <AbsenceStatusNotice
          isError={isAbsencesError}
          error={absencesError}
          isLoading={isLoading}
          absentOnly={absentOnly}
          absentCount={absentCount}
          onRetry={onRetry}
        />
      )}
    </>
  );
}
