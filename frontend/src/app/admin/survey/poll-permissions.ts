import { canPermission } from '@/lib/auth/permissions';

/** OnlinePollService의 관리 조회 권한과 동작별 권한을 모두 갖춘 경우에만 편집 동작을 제공한다. */
export function canManagePoll(
  user: Parameters<typeof canPermission>[0],
  action: 'POLL_CREATE' | 'POLL_UPDATE' | 'POLL_DELETE',
): boolean {
  return canPermission(user, 'POLL_READ') && canPermission(user, 'POLL_READ_ALL') && canPermission(user, action);
}
