'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useWebSocket } from '@/contexts/websocket-context';
import { TrendingUp, Users, Activity } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card, CardContent } from '@/components/ui/card';

export interface RealTimeStats {
  activeUsers: number;
  visitsPerMinute: number;
  newPosts: number;
  newPostsAvailable: boolean;
  /** 그 집계 포트 구현이 이 구성에 있는지 여부. false 면 해당 기능이 빠진 구성이라 카드를 그리지 않는다. */
  newPostsProvided: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStats(body: string): RealTimeStats | null {
  try {
    const value: unknown = JSON.parse(body);
    if (!isRecord(value)) return null;
    const keys = ['activeUsers', 'visitsPerMinute', 'newPosts'] as const;
    if (!keys.every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]) && value[key] >= 0)) {
      return null;
    }
    const flagKeys = ['newPostsAvailable', 'newPostsProvided'] as const;
    if (flagKeys.some((key) => value[key] !== undefined && typeof value[key] !== 'boolean')) {
      return null;
    }
    // 기존 서버의 숫자만 있는 프레임도 읽는다. 새 서버는 조회 실패를 명시적으로 false로 보낸다.
    // provided 키가 없는 프레임(구서버)은 집계 구현이 있다고 읽는다 — 종전 화면 그대로다.
    // 전 사용자의 읽지 않은 알림 합계(alerts·alertsAvailable·alertsProvided)는 카드를 두지 않아 읽지 않는다.
    return {
      ...Object.fromEntries(keys.map((key) => [key, value[key]])),
      newPostsAvailable: value.newPostsAvailable !== false,
      newPostsProvided: value.newPostsProvided !== false,
    } as RealTimeStats;
  } catch {
    return null;
  }
}

/**
 * 업무 홈 '실시간 상태' 구역 — 통계 방송(/topic/dashboard/stats) 하나만 구독한다(개인 알림은 머리글 알림함 단일 구독).
 */
export function RealTimeDashboard() {
  const t = useTranslations('home');
  const locale = useLocale();
  const { client, isConnected } = useWebSocket();
  // 연결마다 집계하는 서버가 다를 수 있다. 같은 클라이언트가 재연결할 때도 끊긴 시점에 이전 값을 버린다.
  const [sample, setSample] = useState<{ source: typeof client; stats: RealTimeStats } | null>(null);
  if (sample && sample.source !== client) setSample(null);
  const stats = sample?.stats;
  // 첫 연결을 기다리는 중인지, 연결됐다가 끊겼는지 구분한다.
  const [hasConnected, setHasConnected] = useState(isConnected);
  if (isConnected && !hasConnected) setHasConnected(true);
  const connectionLabel = isConnected ? t('realtimeConnected') : hasConnected ? t('realtimeDisconnected') : t('realtimeConnecting');

  useEffect(() => {
    if (!client || !isConnected) return;

    // 실시간 통계 구독 (인증 사용자 전용). 연결 상태 확인과 SUBSCRIBE 사이에 서버가 소켓을 닫을 수 있다 — 그때 stompjs 는 던진다.
    // 머리글 알림(use-notifications.ts)과 같이 구독을 건너뛰고, 다시 연결되면 연결 상태가 바뀌어 이 effect 가 다시 구독한다.
    let active = true;
    let statsSubscription: { unsubscribe: () => void } | null = null;
    try {
      statsSubscription = client.subscribe('/topic/dashboard/stats', (message) => {
        if (!active) return;
        const data = parseStats(message.body);
        if (data) setSample({ source: client, stats: data });
      });
    } catch {
      statsSubscription = null;
    }

    return () => {
      active = false;
      statsSubscription?.unsubscribe();
    };
  }, [client, isConnected]);

  // 그 집계를 하는 기능(게시판)이 빠진 구성이면 카드를 그리지 않는다(첫 프레임 전에는 '—' 유지).
  const showNewPosts = !stats || stats.newPostsProvided;
  const statColumns = STAT_COLUMNS[2 + Number(showNewPosts)];

  return (
    <div className="space-y-4">
      {/* 연결 상태와 집계 실패는 각각 별도 위치에 표시한다(대기 문구는 연결 후 첫 통계 수신 전만). */}
      <div className="flex items-center gap-2">
        <div className={cn(
          "w-2 h-2 rounded-full",
          // palette-frozen: bg-green-500 bg-gray-300 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
          isConnected ? "bg-green-500 animate-pulse" : "bg-gray-300"
        )} />
        <span className="text-sm font-bold text-muted-foreground" role="status" aria-live="polite">
          {connectionLabel}
        </span>
        {isConnected && !stats && (
          <span className="text-sm text-muted-foreground">{t('realtimeWaitingStats')}</span>
        )}
      </div>

      {/* 실시간 통계 카드 */}
      <div className={cn('grid grid-cols-1 md:grid-cols-2 gap-4', statColumns)}>
        {/*
          서버(RealTimeDashboardService)는 단일 인스턴스 메모리 값(단순 브로커)을 보내며, visitsPerMinute 는
          최근 60초 이동 구간이 아니라 1분마다 0으로 초기화되는 새 연결 수다(다중 인스턴스 합산·고유 사용자 수 아님).
        */}
        <RealTimeStatCard
          title={t('realtimeSessionsTitle')}
          description={t('realtimeSessionsDesc')}
          value={stats?.activeUsers ?? null}
          locale={locale}
          icon={<Users size={20} />}
          trend={t('realtimeSessionsTrend')}
          color="blue"
        />
        <RealTimeStatCard
          title={t('realtimeVisitsTitle')}
          description={t('realtimeVisitsDesc')}
          value={stats?.visitsPerMinute ?? null}
          locale={locale}
          icon={<TrendingUp size={20} />}
          trend={t('realtimeVisitsTrend')}
          color="green"
        />
        {showNewPosts && (
          // [ADR-0040 결정 3] 작성일 기준 등록 건수다 — 예약 게시를 집행해도 '지금 보이는 글' 이 아니라는 사실을 이름이 말한다.
          <RealTimeStatCard
            title={t('realtimePostsTitle')}
            description={t('realtimePostsDesc')}
            value={stats?.newPostsAvailable ? stats.newPosts : null}
            locale={locale}
            icon={<Activity size={20} />}
            trend={t('realtimePostsTrend')}
            unavailableMessage={stats && !stats.newPostsAvailable ? t('realtimePostsUnavailable') : undefined}
            color="purple"
          />
        )}
      </div>
    </div>
  );
}

/** 보이는 통계 카드 수 → 넓은 화면의 열 수(빈 열을 남기지 않는다). Tailwind 가 찾도록 클래스는 리터럴로 둔다. */
const STAT_COLUMNS: Record<number, string> = { 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3' };

const statColorClasses = {
    blue: 'bg-hub-blue/10 text-hub-blue',
    green: 'bg-success/10 text-success-emphasis',
    purple: 'bg-hub-purple/10 text-hub-purple',
} as const;

interface RealTimeStatCardProps {
  title: string;
  description?: string;
  value: number | null;
  locale: string;
  icon: ReactNode;
  trend?: string;
  unavailableMessage?: string;
  color?: keyof typeof statColorClasses;
}

function RealTimeStatCard({ title, description, value, locale, icon, trend, unavailableMessage, color = 'blue' }: RealTimeStatCardProps) {

  return (
    <Card className="py-0">
      <CardContent className="p-6">
        <div className="flex justify-between items-start mb-4">
          <div className={cn("p-3 rounded-lg", statColorClasses[color])}>
            {icon}
          </div>
          {trend && (
            <span className="text-xs font-bold text-muted-foreground bg-muted px-2 py-1 rounded">
              {trend}
            </span>
          )}
        </div>
        <p className="text-2xl font-bold text-foreground">{value === null ? '—' : value.toLocaleString(locale === 'en' ? 'en-US' : 'ko-KR')}</p>
        <p className="text-xs font-bold text-muted-foreground tracking-tight mt-1">
          {title}
        </p>
        {description && <p className="text-xs text-muted-foreground mt-1">{description}</p>}
        {unavailableMessage && <p className="text-xs text-destructive-emphasis mt-1">{unavailableMessage}</p>}
      </CardContent>
    </Card>
  );
}
