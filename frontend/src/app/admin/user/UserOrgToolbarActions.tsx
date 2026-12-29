'use client';

import { useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, LayoutGrid, RefreshCcw, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { userOrgKeys } from '@/queries/user-org-keys';
import type { UserOrgTab } from './user-org-prefetch';

export function UserOrgHeaderAction({
  isDeptTab,
  activeTab,
  canCreateDept,
  canCreateUser,
  isSaving,
  onCreateDept,
  onCreateUser,
  onBulkRegister,
}: {
  isDeptTab: boolean;
  activeTab: UserOrgTab;
  canCreateDept: boolean;
  canCreateUser: boolean;
  isSaving: boolean;
  onCreateDept: () => void;
  onCreateUser: () => void;
  onBulkRegister: (target: 'user' | 'dept') => void;
}) {
  const bulkButton = (target: 'user' | 'dept') => (
    <Button type="button" variant="outline" onClick={() => onBulkRegister(target)} disabled={isSaving} className="gap-2">
      <FileSpreadsheet size={16} aria-hidden="true" /> 엑셀 등록
    </Button>
  );
  if (isDeptTab) {
    return canCreateDept ? (
      <div className="flex flex-wrap gap-2">
        {bulkButton('dept')}
        <Button type="button" onClick={onCreateDept} disabled={isSaving} className="gap-2">
          <LayoutGrid size={16} aria-hidden="true" /> 부서 등록
        </Button>
      </div>
    ) : null;
  }
  return activeTab === 'USERS' && canCreateUser ? (
    <div className="flex flex-wrap gap-2">
      {bulkButton('user')}
      <Button type="button" onClick={onCreateUser} disabled={isSaving} className="gap-2">
        <UserPlus size={16} aria-hidden="true" /> 사용자 등록
      </Button>
    </div>
  ) : null;
}

/**
 * 사용자·조직 허브 결과 툴바의 보조 동작 — 보고 있는 구간과 새로고침(2026-10-18 허브 분해 때 UserOrgHubClient 에서 옮겼다 —
 * 마크업·문구 그대로).
 */
export function UserOrgToolbarActions({ rowRange, refreshing }: {
  /** 현재 페이지가 보여주는 구간. 총 건수가 0 이거나 모르면 null 이다. */
  rowRange: { from: number; to: number } | null;
  refreshing: boolean;
}) {
  const queryClient = useQueryClient();
  return (
    <>
    {/* 표 하단의 'N–M번째' 는 StandardDataTable 이 pagination.totalCount 를 받을 때만 그리는데,
        총 건수는 셸 툴바가 단독 소유해야 해서(이중 표기 금지) 표에 넘기지 않는다. 그 결과 사라지는
        "지금 몇 번째를 보고 있는가" 를 여기서 직접 말한다. */}
    {rowRange && (
      <span className="text-[length:var(--font-size-body)] text-muted-foreground tabular-nums">
        {rowRange.from.toLocaleString()}–{rowRange.to.toLocaleString()}번째
      </span>
    )}
    <Button
      type="button"
      variant="outline"
      size="sm"
      // 무인자 invalidateQueries() 는 메뉴·알림 등 이 화면과 무관한 캐시까지
      // 전부 재요청시킨다 — 이 화면이 쓰는 키(사용자·부서·부서 소속 인원)로 좁힌다(감사 P2).
      onClick={() => {
        queryClient.invalidateQueries({ queryKey: userOrgKeys.users.all });
        queryClient.invalidateQueries({ queryKey: userOrgKeys.depts.all });
        queryClient.invalidateQueries({ queryKey: userOrgKeys.deptMembers.all });
      }}
      className="gap-1.5"
    >
      <RefreshCcw size={14} aria-hidden="true" className={cn(refreshing && 'animate-spin')} />
      새로고침
    </Button>
    </>
  );
}
