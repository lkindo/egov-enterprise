'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { useTranslations } from 'use-intl';
import type { IMessage } from '@stomp/stompjs';
import { executeGeneratedOperation } from '@/lib/api/generated-api-client';
import { useWebSocket } from '@/contexts/websocket-context';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { useToast } from '@/app/components/ui/toast';
import {
  deleteNotificationOperation,
  getNotificationsOperation,
  getUnreadCountOperation,
  markAllAsReadOperation,
  markAsReadOperation,
} from '@/types/generated-operations';
import { announceNotificationsChanged, subscribeNotificationsChanged } from '@/lib/notifications/notification-sync';
import {
  DEFAULT_NOTIFICATION_WINDOW_SIZE,
  QUIET,
  compareNotificationsNewestFirst,
  deduplicateNotifications,
  normalizeNotification,
  overlayLocalChanges,
  rememberNotificationId,
  type Notification,
  type PendingReadMutation,
  type RevisionedNotification,
} from '@/lib/notifications/notification-reconciler';

export { normalizeNotification, type Notification };

export function useNotifications() {
  const t = useTranslations('shell');
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  /** 조회 실패 사유. null 이면 정상. UI 는 이것을 '알림 없음' 과 반드시 구분해 표시해야 한다. */
  const [error, setError] = useState<string | null>(null);
  /**
   * 조회가 결과(성공·실패)를 낸 사용자. 현재 사용자의 첫 조회가 끝나기 전의 빈 목록은 '알림 없음' 이
   * 아니라 '불러오는 중' 이다.
   */
  const [settledOwnerId, setSettledOwnerId] = useState<string | null>(null);
  /** 오류 토스트 중복 억제 — 60초 폴링이라 매 실패마다 띄우면 화면이 잠긴다. */
  const errorNotifiedRef = useRef(false);
  const { client: wsClient, isConnected } = useWebSocket();
  const { user } = useAuth();
  const { toast } = useToast();
  // 인증만으로 알림 권한을 가정하지 않는다. 권한 철회도 사용자 전환과 같은 lifecycle로 폐기한다.
  const userId = canPermission(user, 'NOTI_READ') ? user?.id ?? null : null;

  // 비동기 REST snapshot보다 나중에 일어난 로컬 사실(WS·읽음)을 잃지 않기 위한 barrier 상태.
  const notificationsRef = useRef<Notification[]>([]);
  const unreadCountRef = useRef(0);
  const localRevisionRef = useRef(0);
  const liveUpsertsRef = useRef(new Map<number, RevisionedNotification>());
  const readRevisionsRef = useRef(new Map<number, number>());
  const pendingReadMutationsRef = useRef(new Map<number, PendingReadMutation>());
  const recentNotificationIdsRef = useRef(new Map<number, true>());
  const visibleWindowSizeRef = useRef(DEFAULT_NOTIFICATION_WINDOW_SIZE);
  const latestRequestRef = useRef(0);
  const lifecycleGenerationRef = useRef(0);
  const ownerIdRef = useRef<string | null>(userId);
  const wsDisconnectedRef = useRef(false);

  const replaceNotifications = useCallback((next: Notification[]) => {
    const visible = deduplicateNotifications(next)
      .sort(compareNotificationsNewestFirst)
      .slice(0, visibleWindowSizeRef.current);
    const visibleIds = new Set(visible.map(notification => notification.notiSn));
    for (const id of liveUpsertsRef.current.keys()) {
      if (!visibleIds.has(id)) liveUpsertsRef.current.delete(id);
    }
    for (const id of readRevisionsRef.current.keys()) {
      if (!visibleIds.has(id)) readRevisionsRef.current.delete(id);
    }
    notificationsRef.current = visible;
    setNotifications(visible);
  }, []);

  const replaceUnreadCount = useCallback((next: number) => {
    const safe = Math.max(0, next);
    unreadCountRef.current = safe;
    setUnreadCount(safe);
  }, []);

  const reportFetchError = useCallback((message: string) => {
    setError(message);
    if (!errorNotifiedRef.current) {
      errorNotifiedRef.current = true;
      toast(message, 'error');
    }
  }, [toast]);

  const fetchNotifications = useCallback(async () => {
    if (!userId || ownerIdRef.current !== userId) return;

    const requestId = ++latestRequestRef.current;
    const lifecycleGeneration = lifecycleGenerationRef.current;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const barrierRevision = localRevisionRef.current;
      const [listResult, countResult] = await Promise.allSettled([
        executeGeneratedOperation(getNotificationsOperation, { query: {}, config: QUIET }),
        executeGeneratedOperation(getUnreadCountOperation, { config: QUIET }),
      ]);

      if (requestId !== latestRequestRef.current
          || lifecycleGeneration !== lifecycleGenerationRef.current
          || ownerIdRef.current !== userId) {
        return;
      }
      setSettledOwnerId(userId);

      if (listResult.status === 'rejected') {
        reportFetchError(t('notifHookFetchError'));
        return;
      }

      const candidates = Array.isArray(listResult.value.list) ? listResult.value.list : null;
      const parsed: Notification[] = [];
      let invalidPayload = candidates === null;
      for (const candidate of candidates ?? []) {
        const item = normalizeNotification(candidate);
        if (!item) {
          invalidPayload = true;
          break;
        }
        parsed.push(item);
      }
      if (invalidPayload) {
        reportFetchError(t('notifHookInvalidFormat'));
        return;
      }

      const responseSize = listResult.value.size;
      if (typeof responseSize === 'number' && Number.isSafeInteger(responseSize) && responseSize > 0) {
        visibleWindowSizeRef.current = responseSize;
      }

      errorNotifiedRef.current = false;
      setError(null);

      const currentRevision = localRevisionRef.current;
      const concurrentLocalChange = currentRevision !== barrierRevision;
      const deduplicated = deduplicateNotifications(parsed);
      const snapshotById = new Map(deduplicated.map(item => [item.notiSn, item]));

      for (const id of liveUpsertsRef.current.keys()) {
        if (snapshotById.has(id)) liveUpsertsRef.current.delete(id);
      }
      for (const id of readRevisionsRef.current.keys()) {
        if (snapshotById.get(id)?.readYn === 'Y') readRevisionsRef.current.delete(id);
      }

      const reconciled = overlayLocalChanges(
        deduplicated,
        liveUpsertsRef.current,
        readRevisionsRef.current,
      );
      replaceNotifications(reconciled);
      for (const notification of notificationsRef.current) {
        rememberNotificationId(
          recentNotificationIdsRef.current,
          notification.notiSn,
          visibleWindowSizeRef.current,
        );
      }

      if (countResult.status === 'fulfilled'
          && !concurrentLocalChange
          && pendingReadMutationsRef.current.size === 0) {
        replaceUnreadCount(countResult.value);
      }

      if (!concurrentLocalChange) {
        return;
      }
    }
  }, [replaceNotifications, replaceUnreadCount, reportFetchError, t, userId]);

  const handleNewNotification = useCallback((message: IMessage) => {
    let decoded: unknown;
    try {
      decoded = JSON.parse(message.body) as unknown;
    } catch {
      return;
    }
    const newNotif = normalizeNotification(decoded);
    if (!newNotif) {
      return;
    }

    if (!rememberNotificationId(
      recentNotificationIdsRef.current,
      newNotif.notiSn,
      visibleWindowSizeRef.current,
    )) return;

    const revision = ++localRevisionRef.current;
    liveUpsertsRef.current.set(newNotif.notiSn, { revision, notification: newNotif });
    replaceNotifications([
      newNotif,
      ...notificationsRef.current.filter(item => item.notiSn !== newNotif.notiSn),
    ]);
    if (newNotif.readYn === 'N') {
      replaceUnreadCount(unreadCountRef.current + 1);
    }

    toast(newNotif.notiTtlNm || t('notifHookNewArrived'), 'success');
    announceNotificationsChanged('header');
  }, [replaceNotifications, replaceUnreadCount, t, toast]);

  // 사용자 경계가 바뀌면 이전 사용자의 화면 상태와 delayed request를 함께 폐기한다.
  useLayoutEffect(() => {
    if (ownerIdRef.current === userId) return;
    ownerIdRef.current = userId;
    lifecycleGenerationRef.current += 1;
    latestRequestRef.current += 1;
    localRevisionRef.current = 0;
    liveUpsertsRef.current.clear();
    readRevisionsRef.current.clear();
    pendingReadMutationsRef.current.clear();
    recentNotificationIdsRef.current.clear();
    visibleWindowSizeRef.current = DEFAULT_NOTIFICATION_WINDOW_SIZE;
    errorNotifiedRef.current = false;
    wsDisconnectedRef.current = false;
    replaceNotifications([]);
    replaceUnreadCount(0);
    setError(null);
    setSettledOwnerId(null);
  }, [replaceNotifications, replaceUnreadCount, userId]);

  const beginReadMutations = (ids: number[], generation: number) => {
    for (const id of ids) {
      const pending = pendingReadMutationsRef.current.get(id);
      if (pending?.generation === generation) {
        pending.requests += 1;
        pending.wasUnread ||= notificationsRef.current.some(
          notification => notification.notiSn === id && notification.readYn === 'N',
        );
      } else {
        pendingReadMutationsRef.current.set(id, {
          generation,
          requests: 1,
          wasUnread: notificationsRef.current.some(
            notification => notification.notiSn === id && notification.readYn === 'N',
          ),
          countAccounted: false,
        });
      }
    }
  };

  const finishReadMutations = (ids: number[], generation: number) => {
    for (const id of ids) {
      const pending = pendingReadMutationsRef.current.get(id);
      if (!pending || pending.generation !== generation) continue;
      pending.requests -= 1;
      if (pending.requests === 0) pendingReadMutationsRef.current.delete(id);
    }
  };

  const accountReadMutation = (id: number, generation: number): boolean => {
    const pending = pendingReadMutationsRef.current.get(id);
    if (!pending || pending.generation !== generation || pending.countAccounted) return false;
    pending.countAccounted = true;
    return pending.wasUnread;
  };

  // REST 초기 조회·폴링·탭 가시성·센터 변경 이벤트는 WS 재연결과 분리한다.
  useEffect(() => {
    const generation = ++lifecycleGenerationRef.current;
    latestRequestRef.current += 1;
    if (!userId) return;

    queueMicrotask(() => {
      if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
        void fetchNotifications();
      }
    });
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const interval = setInterval(() => {
      if (!isHidden()) void fetchNotifications();
    }, 60000);
    const handleVisibility = () => {
      if (!isHidden() && generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
        void fetchNotifications();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    const unsubscribeCenter = subscribeNotificationsChanged('header', () => {
      if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
        void fetchNotifications();
      }
    });

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribeCenter();
      if (generation === lifecycleGenerationRef.current) {
        lifecycleGenerationRef.current += 1;
        latestRequestRef.current += 1;
      }
    };
  }, [fetchNotifications, userId]);

  useEffect(() => {
    if (!userId || !wsClient || !isConnected) {
      if (userId) wsDisconnectedRef.current = true;
      return;
    }
    const generation = lifecycleGenerationRef.current;
    const isReconnect = wsDisconnectedRef.current;
    wsDisconnectedRef.current = false;
    let userSub: { unsubscribe: () => void } | null = null;
    // Spring user destination은 Principal에 바인딩된다. 경로에 user.id를 넣지 않는다.
    try {
      userSub = wsClient.subscribe('/user/queue/notifications', message => {
        if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
          handleNewNotification(message);
        }
      });
      if (isReconnect) {
        // 끊긴 동안 놓친 알림만 단발성으로 보충하고 60초 폴링 주기는 초기화하지 않는다.
        queueMicrotask(() => {
          if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
            void fetchNotifications();
          }
        });
      }
    } catch {
      userSub = null;
      wsDisconnectedRef.current = true;
    }

    return () => {
      try {
        userSub?.unsubscribe();
      } catch {
        // 이미 끊어진 broker에서 unsubscribe가 실패해도 정리 흐름을 막지 않는다.
      }
    };
  }, [wsClient, isConnected, userId, handleNewNotification, fetchNotifications]);

  const markAsRead = async (id: number) => {
    if (!userId || ownerIdRef.current !== userId) return;
    const generation = lifecycleGenerationRef.current;
    beginReadMutations([id], generation);
    try {
      await executeGeneratedOperation(markAsReadOperation, { path: { notiSn: id } });
      if (generation !== lifecycleGenerationRef.current || ownerIdRef.current !== userId) return;

      const decrementUnreadCount = accountReadMutation(id, generation);
      const revision = ++localRevisionRef.current;
      readRevisionsRef.current.set(id, revision);
      replaceNotifications(notificationsRef.current.map(
        n => n.notiSn === id ? { ...n, readYn: 'Y' } : n,
      ));
      if (decrementUnreadCount) replaceUnreadCount(unreadCountRef.current - 1);
      announceNotificationsChanged('header');
    } catch {
      if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
        toast(t('notifHookMarkReadFailed'), 'error');
      }
    } finally {
      finishReadMutations([id], generation);
    }
  };

  /** 본인 알림 단건만 삭제한다. */
  const removeNotification = async (id: number) => {
    if (!userId || ownerIdRef.current !== userId) return;
    const generation = lifecycleGenerationRef.current;
    const target = notificationsRef.current.find(n => n.notiSn === id);
    const wasUnread = target?.readYn === 'N';

    try {
      await executeGeneratedOperation(deleteNotificationOperation, { path: { notiSn: id } });
      if (generation !== lifecycleGenerationRef.current || ownerIdRef.current !== userId) return;

      replaceNotifications(notificationsRef.current.filter(n => n.notiSn !== id));
      if (wasUnread) replaceUnreadCount(Math.max(0, unreadCountRef.current - 1));
      announceNotificationsChanged('header');
    } catch {
      if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
        toast(t('notifHookDeleteFailed'), 'error');
      }
    }
  };

  /** 받은 알림을 모두 읽음 처리한다. */
  const markAllAsRead = async () => {
    if (!userId || ownerIdRef.current !== userId) return;
    const unreadIds = notificationsRef.current.filter(n => n.readYn === 'N').map(n => n.notiSn);
    if (unreadIds.length === 0 && unreadCountRef.current === 0) return;
    const generation = lifecycleGenerationRef.current;
    beginReadMutations(unreadIds, generation);
    let reconcile = false;

    try {
      const updated = await executeGeneratedOperation(markAllAsReadOperation, {});
      if (generation !== lifecycleGenerationRef.current || ownerIdRef.current !== userId) return;
      reconcile = true;
      if (unreadIds.length > 0) {
        const captured = new Set(unreadIds);
        const revision = ++localRevisionRef.current;
        for (const id of unreadIds) readRevisionsRef.current.set(id, revision);
        replaceNotifications(notificationsRef.current.map(
          n => captured.has(n.notiSn) ? { ...n, readYn: 'Y' } : n,
        ));
      }
      const count = typeof updated === 'number' && Number.isSafeInteger(updated) && updated >= 0 ? updated : null;
      toast(count === null ? t('notifHookMarkAllDoneNull') : t('notifHookMarkAllDoneCount', { count }), 'success');
      announceNotificationsChanged('header');
    } catch {
      if (generation === lifecycleGenerationRef.current && ownerIdRef.current === userId) {
        reconcile = true;
        toast(t('notifHookMarkAllFailed'), 'error');
      }
    } finally {
      finishReadMutations(unreadIds, generation);
      if (reconcile
          && generation === lifecycleGenerationRef.current
          && ownerIdRef.current === userId) {
        void fetchNotifications();
      }
    }
  };

  return {
    notifications,
    unreadCount,
    error,
    /** 현재 사용자의 첫 조회가 아직 끝나지 않았다. 로그인하지 않았으면 false 다. */
    isLoading: userId !== null && settledOwnerId !== userId,
    markAsRead,
    markAllAsRead,
    removeNotification,
    refresh: fetchNotifications,
  };
}
