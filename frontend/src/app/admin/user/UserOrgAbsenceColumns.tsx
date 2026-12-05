'use client';

import { Loader2, UserCheck, UserMinus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Column } from '@/app/components/ui/standard-data-table';
import { ABSENT } from '@/services/foundation/system/UserAbsenceAdminService';
import type { UserManage } from '@/types/foundation/user';
import { AbsenceDelegationDialog } from './AbsenceDelegationDialog';
import { AbsenceStateBadge, AbsenceStatusNotice } from './UserOrgHubParts';

export function absenceStaticColumns({ absenceOf, delegationOf, nameOf }: {
  absenceOf: (user: UserManage) => string | null;
  delegationOf: (user: UserManage) => { sbtAprvrId: string; absnBgngYmd: string | null; absnEndYmd: string | null } | null;
  nameOf: (esntlId: string) => string;
}): Column<UserManage>[] {
  return [
    {
      header: '직함',
      className: 'w-32',
      accessor: (user: UserManage) => user.ofcpsNm || <span className="text-muted-foreground">-</span>,
    },
    {
      header: '부재 여부',
      className: 'w-28',
      accessor: (user: UserManage) => {
        const state = absenceOf(user);
        const delegation = delegationOf(user);
        return (
          <AbsenceStateBadge
            isUnknown={state === null}
            isAbsent={state === ABSENT}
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
  absencePendingId,
  onEditDelegation,
  handleToggleAbsence,
}: {
  user: UserManage;
  absenceState: string | null;
  absencePendingId: string | null;
  onEditDelegation: (user: UserManage) => void;
  handleToggleAbsence: (user: UserManage) => Promise<void>;
}) {
  if (absenceState === null) return null;
  const isRowPending = absencePendingId !== null && absencePendingId === user.esntlId;
  const label = absenceState === ABSENT
    ? `${user.userNm ?? user.userId} 복귀 처리`
    : `${user.userNm ?? user.userId} 부재 처리`;

  return (
    <div className="flex flex-wrap justify-end gap-1">
      <Button
        variant="ghost"
        size="sm"
        disabled={absencePendingId !== null}
        aria-label={`${user.userNm ?? user.userId} 대리결재 지정`}
        onClick={(event) => { event.stopPropagation(); onEditDelegation(user); }}
      >
        대리결재 지정
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={absencePendingId !== null}
        aria-busy={absencePendingId !== null && absencePendingId === user.esntlId}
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
          absentCount={absentCount}
          onRetry={onRetry}
        />
      )}
    </>
  );
}
