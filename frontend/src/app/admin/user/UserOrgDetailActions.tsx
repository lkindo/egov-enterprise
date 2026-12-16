'use client';

import { KeyRound, LockOpen, LogOut, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

/*
 * 사용자·조직 허브 상세 패널의 동작 단추.
 *
 * 삭제(쓰기)는 허브가 소유하고 handleDeleteDept·handleDeleteUser 로 넘긴다. locked 는 허브의 쓰기 잠금(진행 중인 쓰기가 하나라도
 * 있다)이고, deleteBusy·unlockBusy·forceLogoutBusy 는 그 쓰기가 이 동작인가다 — 진행 중인 쓰기가 있으면 막고, 이 동작이면 aria-busy 다.
 * 폼 검증 census 가 넘겨받은 처리기와 단추의 disabled·aria-busy 를 이 이름으로 잇는다(요소 하나가 넘기는 쓰기 처리기는 하나이고,
 * 처리 중 표시는 그 동작만의 것이어야 한다).
 */

export function DeptDetailActions({ canUpdateDept, canDeleteDept, locked, deleteBusy, onOpenEdit, handleDeleteDept }: {
  canUpdateDept: boolean;
  canDeleteDept: boolean;
  /** 진행 중인 쓰기가 있거나(허브의 쓰기 잠금) 조직도를 다시 읽지 못해 상세의 버전이 낡았을 수 있다. */
  locked: boolean;
  /** 진행 중인 쓰기가 부서 삭제다. */
  deleteBusy: boolean;
  onOpenEdit: () => void;
  handleDeleteDept: () => Promise<void>;
}) {
  return (
    <>
      {canUpdateDept && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="정보 수정"
          disabled={locked}
          onClick={onOpenEdit}
          className="gap-1.5"
        >
          <Pencil size={14} aria-hidden="true" /> 정보 수정
        </Button>
      )}
      {canDeleteDept && (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={handleDeleteDept}
          disabled={locked || deleteBusy}
          aria-busy={deleteBusy || undefined}
          className="gap-1.5"
        >
          <Trash2 size={14} aria-hidden="true" />
          {deleteBusy ? '부서 삭제 중…' : '부서 삭제'}
        </Button>
      )}
    </>
  );
}

export function UserEditAction({
  locked,
  detailLoaded,
  onOpenEdit,
}: {
  /** 진행 중인 쓰기가 있다(허브의 쓰기 잠금). */
  locked: boolean;
  /** 상세 레코드가 왔다. 목록 행은 휴대전화·이메일을 가려서 싣으므로, 상세가 오기 전에는 수정을 열지 않는다. */
  detailLoaded: boolean;
  onOpenEdit: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label="정보 수정"
      disabled={locked || !detailLoaded}
      onClick={onOpenEdit}
      className="gap-1.5"
    >
      <Pencil size={14} aria-hidden="true" /> 정보 수정
    </Button>
  );
}

export function UserUnlockAction({
  locked,
  unlockBusy,
  onUnlock,
}: {
  locked: boolean;
  unlockBusy: boolean;
  onUnlock: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={onUnlock}
      disabled={locked || unlockBusy}
      aria-busy={unlockBusy || undefined}
      className="shrink-0 gap-1.5"
    >
      <LockOpen size={14} aria-hidden="true" /> 잠금 해제
    </Button>
  );
}

export function UserSecurityActions({
  canResetPassword,
  canForceLogout,
  locked,
  forceLogoutBusy,
  onOpenPasswordReset,
  onForceLogout,
}: {
  canResetPassword: boolean;
  /** 계정 상태를 바꿀 권한이 있다 — 강제 로그아웃(V2_153)도 같은 권한이다. */
  canForceLogout: boolean;
  locked: boolean;
  forceLogoutBusy: boolean;
  onOpenPasswordReset: () => void;
  onForceLogout: () => void;
}) {
  if (!canResetPassword && !canForceLogout) return null;
  return (
    <>
      {canResetPassword && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenPasswordReset}
          disabled={locked}
          className="flex-1 gap-1.5"
        >
          <KeyRound size={14} aria-hidden="true" /> 비밀번호 초기화
        </Button>
      )}
      {canForceLogout && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onForceLogout}
          disabled={locked || forceLogoutBusy}
          aria-busy={forceLogoutBusy || undefined}
          className="flex-1 gap-1.5"
        >
          <LogOut size={14} aria-hidden="true" /> 강제 로그아웃
        </Button>
      )}
    </>
  );
}

export function UserDeleteAction({
  locked,
  deleteBusy,
  handleDeleteUser,
}: {
  locked: boolean;
  deleteBusy: boolean;
  handleDeleteUser: () => Promise<void>;
}) {
  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      onClick={handleDeleteUser}
      disabled={locked || deleteBusy}
      aria-busy={deleteBusy || undefined}
      className="gap-1.5"
    >
      <Trash2 size={14} aria-hidden="true" />
      {/* 실제 동작은 계정 삭제다. '접근 차단'은 무엇을 하는지 오인시킨다. */}
      {deleteBusy ? '사용자 삭제 중…' : '사용자 삭제'}
    </Button>
  );
}
