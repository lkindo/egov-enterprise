'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UserManage } from '@/types/foundation/user';
import {
  ABSENT,
  PRESENT,
  userAbsenceAdminService,
  type UserAbsence,
} from '@/services/foundation/system/UserAbsenceAdminService';
import { userOrgKeys } from '@/queries/user-org-keys';

/** 사용자 목록에 표시되는 esntlId에 한해 부재 상태와 대리결재 정보를 조회한다. */
export function useUserOrgAbsences(enabled: boolean, users: readonly UserManage[]) {
  const userIds = useMemo(() => {
    const ids = users.flatMap(user => user.esntlId ? [user.esntlId] : []);
    return [...new Set(ids)].sort();
  }, [users]);

  const {
    data: absenceRecords,
    isLoading: isAbsencesLoading,
    isError: isAbsencesError,
    error: absencesError,
    refetch: refetchAbsences,
  } = useQuery({
    queryKey: [...userOrgKeys.absences.all, userIds],
    queryFn: () => userAbsenceAdminService.getAbsences(userIds),
    enabled: enabled && userIds.length > 0,
  });

  const absenceByEsntlId = useMemo(() => {
    const map = new Map<string, UserAbsence>();
    for (const record of absenceRecords ?? []) {
      if (record?.userId) map.set(record.userId, record);
    }
    return map;
  }, [absenceRecords]);

  /**
   * 조회가 실패했으면 '전원 정상' 이라고 말하지 않는다 — 모르는 것과 정상인 것은 다르다.
   * [2026-11-07] 결과가 아직 없을 때(첫 조회 중·재시도 대기)도 같다. 종전에는 실패만 걸러, 조회가 끝나기 전 모든 행이
   * '정상' 이고 '부재 처리' 단추가 켜져 있었다.
   */
  const absenceOf = (user: UserManage): string | null => {
    if (isAbsencesError || absenceRecords === undefined) return null;
    if (!user?.esntlId) return null;
    return absenceByEsntlId.get(user.esntlId)?.userAbsnYn === ABSENT ? ABSENT : PRESENT;
  };

  /** [V2_151] 부재 기간·대리결재자 — 부재 중이고 대리결재자가 있을 때만 있다. 조회 전·실패면 모른다(null). */
  const delegationOf = (user: UserManage) => {
    if (isAbsencesError || absenceRecords === undefined || !user?.esntlId) return null;
    const record = absenceByEsntlId.get(user.esntlId);
    return record && record.userAbsnYn === ABSENT && record.sbtAprvrId
      ? { sbtAprvrId: record.sbtAprvrId, absnBgngYmd: record.absnBgngYmd ?? null, absnEndYmd: record.absnEndYmd ?? null }
      : null;
  };

  return { isAbsencesLoading, isAbsencesError, absencesError, refetchAbsences, absenceOf, delegationOf };
}
