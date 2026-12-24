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

/**
 * 사용자 목록에 표시되는 esntlId에 한해 부재 상태와 대리결재 정보를 조회한다. 부재는 둘로 생긴다 — 관리자가 적은 부재({@code absenceOf})와
 * 결재로 확정된 부재 기간({@code onPeriodToday}). 거두는 방법이 달라 따로 돌려주고, 지금 부재인지는 {@code isAbsentNow} 가 합쳐 말한다.
 * 결재가 없는 구성({@code periodsAvailable} 이 거짓)에는 확정된 기간이 생기지 않으므로 묻지 않는다.
 */
export function useUserOrgAbsences(enabled: boolean, users: readonly UserManage[], periodsAvailable: boolean) {
  const userIds = useMemo(() => {
    const ids = users.flatMap(user => user.esntlId ? [user.esntlId] : []);
    return [...new Set(ids)].sort();
  }, [users]);

  const {
    data: absenceRecords,
    isLoading: isRecordsLoading,
    isError: isRecordsError,
    error: recordsError,
    refetch: refetchRecords,
  } = useQuery({
    queryKey: [...userOrgKeys.absences.all, userIds],
    queryFn: () => userAbsenceAdminService.getAbsences(userIds),
    enabled: enabled && userIds.length > 0,
  });
  const periodsToday = useQuery({
    queryKey: [...userOrgKeys.absences.all, 'periods-today', userIds],
    queryFn: () => userAbsenceAdminService.getAbsentToday(userIds),
    enabled: enabled && periodsAvailable && userIds.length > 0,
    // 이 조회만 실패하면 관리자가 적은 부재는 그대로 다룰 수 있다. 오류 화면으로 바꾸지 않고 부재 탭 안에서 알린다.
    throwOnError: false,
  });
  const isAbsencesLoading = isRecordsLoading || periodsToday.isLoading;
  const isAbsencesError = isRecordsError || periodsToday.isError;
  const absencesError = recordsError ?? periodsToday.error;
  const refetchAbsences = () => Promise.all([refetchRecords(), ...(periodsAvailable ? [periodsToday.refetch()] : [])]);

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
    if (isRecordsError || absenceRecords === undefined) return null;
    if (!user?.esntlId) return null;
    return absenceByEsntlId.get(user.esntlId)?.userAbsnYn === ABSENT ? ABSENT : PRESENT;
  };

  /** [V2_151] 부재 기간·대리결재자 — 부재 중이고 대리결재자가 있을 때만 있다. 조회 전·실패면 모른다(null). */
  const delegationOf = (user: UserManage) => {
    if (isRecordsError || absenceRecords === undefined || !user?.esntlId) return null;
    const record = absenceByEsntlId.get(user.esntlId);
    return record && record.userAbsnYn === ABSENT && record.sbtAprvrId
      ? { sbtAprvrId: record.sbtAprvrId, absnBgngYmd: record.absnBgngYmd ?? null, absnEndYmd: record.absnEndYmd ?? null }
      : null;
  };

  /** 결재로 확정된 부재 기간이 오늘을 포함하는가. 모르면 null 이다. */
  const onPeriodToday = (user: UserManage): boolean | null => {
    if (!periodsAvailable) return false;
    if (periodsToday.isError || periodsToday.data === undefined || !user?.esntlId) return null;
    return periodsToday.data.userIds.includes(user.esntlId);
  };

  /** 지금 부재인가. 한쪽만 알아도 부재면 부재다. 아니라고 하려면 둘 다 알아야 한다. */
  const isAbsentNow = (user: UserManage): boolean | null => {
    const recorded = absenceOf(user);
    const period = onPeriodToday(user);
    if (recorded === ABSENT || period) return true;
    return recorded === null || period === null ? null : false;
  };

  return { periodsSeenYmd: periodsToday.data?.ymd, onPeriodToday, isAbsentNow, isAbsencesLoading, isAbsencesError, absencesError, refetchAbsences, absenceOf, delegationOf };
}
