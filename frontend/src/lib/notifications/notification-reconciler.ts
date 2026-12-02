import { normalizeInternalRoute } from '@/lib/navigation/internal-route';

export interface Notification {
  notiSn: number;
  notiTtlNm: string;
  notiCn: string;
  notiDt: string;
  /** 서버 첫 페이지 정렬 기준. 화면 표시용 notiDt와 분리해 reconcile 순서를 보존한다. */
  crtDt?: string | null;
  readYn: 'Y' | 'N';
  type?: 'SECURITY' | 'SYSTEM' | 'ACTIVITY' | 'INFO';
  /** 알림을 눌렀을 때 갈 내부 경로. 목적지가 없거나 신뢰할 수 없으면 null. */
  linkUrl?: string | null;
}

export type NotificationKind = NonNullable<Notification['type']>;
const NOTIFICATION_KINDS = new Set<NotificationKind>(['SECURITY', 'SYSTEM', 'ACTIVITY', 'INFO']);
export const DEFAULT_NOTIFICATION_WINDOW_SIZE = 10;
/** 이 훅이 실패를 직접 알리는 조회의 요청 설정 — 전역 실패 토스트를 띄우지 않는다. */
export const QUIET = { suppressErrorToast: true } as const;
export const RECENT_ID_WINDOW_PAGES = 10;

export interface RevisionedNotification {
  revision: number;
  notification: Notification;
}

export interface PendingReadMutation {
  generation: number;
  requests: number;
  wasUnread: boolean;
  countAccounted: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * REST/WS 외부 입력을 화면 상태에 넣기 전에 최소 계약으로 정규화한다.
 * 같은 개인 큐를 구독하는 업무 홈 실시간 패널도 이 정규화를 쓴다 — 서버 DTO 해석을 한 곳에 둔다.
 */
export function normalizeNotification(value: unknown): Notification | null {
  if (!isRecord(value)) return null;
  const notiSn = typeof value.notiSn === 'number'
    && Number.isSafeInteger(value.notiSn)
    && value.notiSn > 0 ? value.notiSn : 0;
  const notiTtlNm = typeof value.notiTtlNm === 'string' ? value.notiTtlNm : '';
  const notiCn = typeof value.notiCn === 'string' ? value.notiCn : '';
  if (!notiSn || !notiTtlNm) return null;

  const inferredType: NotificationKind = notiTtlNm.includes('보안')
    ? 'SECURITY'
    : notiTtlNm.includes('시스템') ? 'SYSTEM' : 'ACTIVITY';
  const suppliedType = typeof value.type === 'string' ? value.type as NotificationKind : null;
  const type = suppliedType && NOTIFICATION_KINDS.has(suppliedType) ? suppliedType : inferredType;
  const createdAt = typeof value.crtDt === 'string' ? value.crtDt : null;
  const dateCandidate = typeof value.notiDt === 'string' && value.notiDt.trim()
    ? value.notiDt
    : createdAt;

  // 목적지는 내부 경로로 검증한 뒤에만 싣는다(열린 리다이렉트·javascript: 스킴 차단).
  const linkUrl = typeof value.linkUrl === 'string' ? normalizeInternalRoute(value.linkUrl) : null;

  return {
    notiSn,
    notiTtlNm,
    notiCn,
    notiDt: dateCandidate || '',
    crtDt: createdAt,
    readYn: value.readYn === 'Y' ? 'Y' : 'N',
    type,
    linkUrl,
  };
}

/** REST 한 페이지 안의 중복 ID는 첫(최신 정렬) 항목 하나만 보존한다. */
export function deduplicateNotifications(items: Notification[]): Notification[] {
  const seen = new Set<number>();
  return items.filter(item => {
    if (seen.has(item.notiSn)) return false;
    seen.add(item.notiSn);
    return true;
  });
}

/** 서버의 ORDER BY crtDt DESC, notiSn DESC와 같은 first-page 순서를 재현한다. */
export function compareNotificationsNewestFirst(left: Notification, right: Notification): number {
  if (!left.crtDt || !right.crtDt) return 0;
  // LocalDateTime ISO 문자열을 숫자로 바꾸면 PostgreSQL microsecond를 millisecond로 절단한다.
  if (left.crtDt !== right.crtDt) return left.crtDt > right.crtDt ? -1 : 1;
  return right.notiSn - left.notiSn;
}

/** 중복 STOMP 억제 이력은 최근 여러 페이지로 제한해 장기 mount에서도 메모리가 누적되지 않게 한다. */
export function rememberNotificationId(
  recentIds: Map<number, true>,
  id: number,
  pageSize: number,
): boolean {
  if (recentIds.has(id)) return false;
  recentIds.set(id, true);
  const limit = Math.max(DEFAULT_NOTIFICATION_WINDOW_SIZE, pageSize) * RECENT_ID_WINDOW_PAGES;
  while (recentIds.size > limit) {
    const oldest = recentIds.keys().next().value;
    if (oldest === undefined) break;
    recentIds.delete(oldest);
  }
  return true;
}

/** 조회 시작 뒤 도착한 WS/읽음 변경을 오래 걸린 REST snapshot 위에 다시 적용한다. */
export function overlayLocalChanges(
  snapshot: Notification[],
  liveUpserts: Map<number, RevisionedNotification>,
  readRevisions: Map<number, number>,
): Notification[] {
  let merged = deduplicateNotifications(snapshot);
  const pendingUpserts = [...liveUpserts.values()]
    .sort((left, right) => left.revision - right.revision);

  for (const { notification } of pendingUpserts) {
    merged = [notification, ...merged.filter(item => item.notiSn !== notification.notiSn)];
  }

  return merged.map(item => (
    readRevisions.has(item.notiSn)
      ? { ...item, readYn: 'Y' as const }
      : item
  )).sort(compareNotificationsNewestFirst);
}
