'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { StandardTabs, TabPanel, standardTabId } from '@/app/components/ui/standard-tabs';
import { LayoutGrid, BarChart3, Users, Layers, Activity, AlertTriangle, RefreshCcw, ListChecks, LayoutTemplate, Vote } from "lucide-react";
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

// Services
import { surveyAdminService } from '@/services/foundation/system/SurveyAdminService';
import { statsAdminService } from '@/services/foundation/system/StatsAdminService';

// Components
import SurveyManageClient from '../manage/SurveyManageClient';
import SurveyStatsClient from '../stats/SurveyStatsClient';
import SurveyQuestionsPanel from '../components/SurveyQuestionsPanel';
import SurveyTemplatesPanel from '../components/SurveyTemplatesPanel';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { canOpenPage } from '@/lib/auth/page-access';
import { parseSurveyTab, type SurveyTab } from './survey-hub-tabs';
import { surveyKeys } from '@/queries/survey-keys';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 탭 하나만 읽는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const HUB_PARAM_KEYS = ['tab'] as const;

// 허브 탭 정의(survey-hub-tabs.ts 의 SURVEY_TABS) — 아래 TabsList/TabsContent 와 1:1 로 유지한다.
//
// [2026-08-06] questions / templates / respondents 세 탭을 실제 화면으로 되살렸다.
// 위 안내가 지시한 절차를 그대로 따랐다 — SURVEY_TABS 에 키 추가, TabTrigger·TabsContent 추가,
// V2_42 로 해당 메뉴 행(2010300·2010400·2010500)의 use_yn 을 'Y' 로 복원.
// 껍데기 카드는 만들지 않았다. 세 탭 모두 백엔드 CRUD 가 이미 존재했고 화면만 없었다.
//
// settings('시스템 연동') 탭은 여전히 없다 — 대응 백엔드가 없어 만들 것이 없다.
// items('항목관리', 구 메뉴 2010600)도 탭으로 두지 않는다: 항목은 문항 하위 자원이라
// 소속 문항 없이 의미가 없고, 문항 관리 탭 안에서 함께 다루는 것이 도메인에 맞다.
/*
  [2026-09-08 PD-SRVY-001 결정] 응답자 탭을 걷었다 — tb_srvy_rspdnt 는 개인정보를 담는데
  응답 결과와 ID 로 연결되지 않고 행을 만드는 경로가 없어 **항상 빈 목록**이었다.
*/
// 탭 목록과 `?tab=` 해석은 survey-hub-tabs.ts 에 있다(탭 목적지 계약이 메뉴·별칭과 대조한다).

const TAB_TITLE: Record<SurveyTab, string> = { manage: '여론조사 관리', questions: '설문지·문항 관리', templates: '설문 템플릿 관리', stats: '여론조사 통계' };
const TAB_DESCRIPTION: Record<SurveyTab, string> = {
  manage: '여론조사를 조회하고 등록합니다. 기본 응답은 네 단계 만족도 응답이며 등록 후 첫 응답 전까지 상세 화면에서 변경할 수 있습니다. 문항을 직접 구성하려면 설문지·문항 관리를 이용하세요.',
  questions: '템플릿을 선택해 설문지를 만든 뒤 문항과 선택 항목을 구성합니다.',
  templates: '문항형 설문지에서 사용할 템플릿을 관리합니다.',
  stats: '여론조사 응답 수와 기간별 상태를 확인합니다. 문항형 설문 결과는 아래 진행 순서의 결과 확인에서 조회하세요.',
};

/**
 * `/statistics/summary` 응답은 서비스 계층에서 `Record<string, unknown>` 으로 온다.
 * 캐스팅(`as any`)으로 덮지 않고 런타임에서 숫자만 통과시킨다.
 * 값이 없으면 0 이 아니라 `null` 을 돌려, "조회 실패/미제공"과 "실제 0건"을 화면에서 구분한다.
 */
function toCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const SURVEY_HUB_TAB_ITEMS = [
  { id: 'manage', label: '여론조사 관리', icon: <LayoutGrid size={16} /> },
  { id: 'questions', label: '설문지·문항', icon: <ListChecks size={16} /> },
  { id: 'templates', label: '템플릿', icon: <LayoutTemplate size={16} /> },
  { id: 'stats', label: '결과 통계', icon: <BarChart3 size={16} /> },
] as const;
const SURVEY_HUB_ID_PREFIX = 'survey-hub';
const SURVEY_HUB_PANEL_ID = 'survey-hub-panel';

export function SurveyHubClient() {
  // 투표 관리는 설문과 권한이 다르다(POLL_READ_ALL) — 라우트 게이트와 같은 판정으로만 길을 보인다(DIP B4 P1).
  const { user } = useAuth();
  const canReadSurveys = canPermission(user, 'SURVEY_READ_ALL');
  const canReadPolls = canPermission(user, 'POLL_READ');
  const canReadResponses = canPermission(user, 'SURVEY_RSP_READ');
  const canReadStats = canPermission(user, 'STATS_ADMIN_READ');
  const canOpenPolls = canOpenPage(user, '/admin/survey/polls');
  const router = useRouter();
  const searchParams = useSearchParams();
  // 여론조사와 통계는 투표 목록을, 설문지와 템플릿은 관리용 설문 API를 읽는다.
  const tabs = SURVEY_HUB_TAB_ITEMS.filter(({ id }) =>
    id === 'manage' || id === 'stats' ? canReadPolls : canReadSurveys);
  const requested = parseSurveyTab(searchParams.get('tab'));
  const currentTab = tabs.find(({ id }) => id === requested)?.id ?? tabs[0]?.id;

  // 1. Data Fetching — 실패를 '0건'으로 위장하지 않도록 isError/refetch 까지 구조분해한다(P1-1).
  const {
    data: surveyData,
    isLoading: isSurveyLoading,
    isError: surveyFailed,
    refetch: refetchSurveys,
  } = useQuery({
    queryKey: surveyKeys.adminSurveysSummary(),
    enabled: canReadSurveys,
    queryFn: () => surveyAdminService.getSurveyList({ page: 1, size: 1 }),
  });

  const {
    data: statsData,
    isLoading: isStatsLoading,
    isError: statsFailed,
    refetch: refetchStats,
  } = useQuery({
    queryKey: ['admin-stats-summary'],
    enabled: canReadStats && tabs.length > 0,
    queryFn: () => statsAdminService.getSummary(),
  });

  const totalSurveys = toCount(surveyData?.total);
  const totalUsers = toCount(statsData?.totalUsers);
  const todayConnects = toCount(statsData?.todayConnects);

  const isSurveyError = canReadSurveys && surveyFailed;
  const isStatsError = canReadStats && statsFailed;
  const hasError = isSurveyError || isStatsError;
  const isLoading = (canReadSurveys && isSurveyLoading) || (canReadStats && isStatsLoading);

  const retryFailed = () => {
    if (isSurveyError) void refetchSurveys();
    if (isStatsError) void refetchStats();
  };

  // 탭은 URL 파생값이다(P1-7). replace 를 쓰는 이유: 탭 전환마다 히스토리가 쌓이면
  // 뒤로가기가 탭 왕복에 갇힌다. 공유·새로고침 복원은 replace 로도 그대로 동작한다.
  const onTabChange = (value: string) => {
    const params = pickAllowedParams(searchParams, HUB_PARAM_KEYS);
    params.set('tab', value);
    router.replace(`/admin/survey/hub?${params.toString()}`, { scroll: false });
  };

  if (!currentTab) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold tracking-tight">설문 관리</h1>
        {canReadResponses
          ? <Link className="text-primary underline" href="/survey/response">설문 응답 관리</Link>
          : <p>조회할 수 있는 설문 관리 항목이 없습니다.</p>}
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      {/* 여론조사 등록은 관리 탭의 목록 모달에서만 연다. 관리 경로는 이 허브로 되돌아온다. */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div><h1 className="text-xl font-bold tracking-tight">{TAB_TITLE[currentTab]}</h1><p className="mt-2 text-sm text-muted-foreground">{TAB_DESCRIPTION[currentTab]}</p></div>
      </div>
      {canReadSurveys && <nav aria-label="문항형 설문 진행 순서" className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
        <span className="font-medium">문항형 설문:</span>
        <Link href="/admin/survey/hub?tab=templates" className="text-primary underline">1. 템플릿 준비</Link><span aria-hidden="true">→</span>
        <Link href="/admin/survey/hub?tab=questions" className="text-primary underline">2. 설문지·문항 구성</Link><span aria-hidden="true">→</span>
        <Link href="/survey" className="text-primary underline">3. 설문 참여</Link><span aria-hidden="true">→</span>
        <Link href="/survey/stats" className="text-primary underline">4. 결과 확인</Link>
      </nav>}
      {/* 3. Navigation Matrix */}
      <div className="px-2 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <StandardTabs
            items={tabs}
            activeTab={currentTab}
            onChange={onTabChange}
            label="설문조사 관리 탭"
            idPrefix={SURVEY_HUB_ID_PREFIX}
            panelId={SURVEY_HUB_PANEL_ID}
          />
          {/* 온라인 투표(항목 하나 고르기)는 문항형 설문조사와 다른 제품이라 허브 탭이 아니라
     별도 화면으로 안내한다(감사 D12-02 — 종전에는 허브 어디에도 투표로 가는 길이 없었다). */}
          {canReadResponses && (
            <Link className="text-sm text-primary underline" href="/survey/response">설문 응답 관리</Link>
          )}
          {canOpenPolls && (
            <Link
              href="/admin/survey/polls"
              className="inline-flex items-center gap-2 px-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              <Vote size={16} aria-hidden="true" /> 온라인 투표 관리로 이동
            </Link>
          )}
        </div>

        <TabPanel
          id={SURVEY_HUB_PANEL_ID}
          aria-labelledby={standardTabId(SURVEY_HUB_ID_PREFIX, currentTab)}
          className="mt-4 focus-visible:outline-none"
        >
          <div key={currentTab}>
            {currentTab === 'manage' && <SurveyManageClient embedded />}
            {currentTab === 'questions' && <SurveyQuestionsPanel />}
            {currentTab === 'templates' && <SurveyTemplatesPanel />}
            {currentTab === 'stats' && <SurveyStatsClient embedded />}
          </div>
        </TabPanel>
      </div>
      {(canReadSurveys || canReadStats) && <details className="rounded-lg border p-4 space-y-4"><summary className="cursor-pointer font-medium">{!canReadSurveys ? '서비스 이용 현황' : canReadStats ? '설문지 및 서비스 이용 현황' : '설문지 현황'}{hasError ? ' — 일부 조회 실패' : ''}</summary>
        {/* 2. 지표 — 조회 실패 시 0 을 보여주지 않고 실패 사실을 드러낸다(P1-1) */}
        {hasError && (
          <div
            role="alert"
            // palette-frozen: border-rose-500/20 bg-rose-500/5 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
            className="mx-2 flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-lg border-2 border-rose-500/20 bg-rose-500/5 px-6 py-5"
          >
            <div className="flex items-start gap-3">
              {/* palette-frozen: text-rose-500 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계) */}
              <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-bold text-foreground">요약 지표를 불러오지 못했습니다.</p>
                <p className="text-xs font-medium text-muted-foreground">
                  {isSurveyError && isStatsError
                    ? '설문 건수와 접속 요약을 모두 조회하지 못했습니다.'
                    : isSurveyError
                      ? '설문 건수를 조회하지 못했습니다.'
                      : '접속 요약을 조회하지 못했습니다.'} 아래 목록은 별도로 조회됩니다.
                </p>
              </div>
            </div>
            <Button variant="outline" onClick={retryFailed} className="px-6 rounded-lg font-bold text-xs gap-2 shrink-0">
              <RefreshCcw size={14} /> 다시 시도
            </Button>
          </div>
        )}

        <div className={cn('grid grid-cols-1 gap-6 px-2', canReadStats && 'md:grid-cols-3')}>
          {isLoading ? (
            <>
              {canReadSurveys && <MetricCardSkeleton />}
              {canReadStats && <><MetricCardSkeleton /><MetricCardSkeleton /></>}
            </>
          ) : (
            <>
              {canReadSurveys && <MetricCard label="등록된 설문지" value={totalSurveys} unit="건" icon={Layers} color="rose" />}
              {canReadStats && (
                <>
                  <MetricCard label="총 사용자" value={totalUsers} unit="명" icon={Users} color="primary" />
                  <MetricCard label="오늘 접속" value={todayConnects} unit="회" icon={Activity} color="emerald" />
                </>
              )}
            </>
          )}
        </div>


      </details>}
    </div>
  );
}

/**
 * 지표 카드. `value === null` 은 "조회하지 못했거나 서버가 주지 않은 값"이며 0 과 구분해 '—' 로 표기한다.
 * 증감 배지(trend)는 산출 근거가 없어 제거했다(P1-5).
 */
function MetricCard({
  label,
  value,
  unit,
  icon: Icon,
  color,
}: {
  label: string;
  value: number | null;
  unit?: string;
  icon: React.ElementType;
  color: 'rose' | 'emerald' | 'primary';
}) {
  const colorMap: Record<string, string> = {
    // palette-frozen: text-rose-500 bg-rose-500/5 border-rose-500/10 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
    rose: "text-rose-500 bg-rose-500/5 border-rose-500/10",
    // palette-frozen: text-emerald-500 bg-emerald-500/5 border-emerald-500/10 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
    emerald: "text-emerald-500 bg-emerald-500/5 border-emerald-500/10",
    primary: "text-primary bg-primary/5 border-primary/10"
  };

  return (
    <div className="hub-glass-premium p-8 rounded-lg border-2 border-border/50 flex flex-col gap-4 group hover:ring-[20px] hover:ring-border/30 transition-all shadow-sm">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-bold text-muted-foreground tracking-tight">{label}</h3>
        <div className={cn("p-2 rounded-lg border", colorMap[color])}>
          <Icon size={14} />
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-3xl font-bold tracking-tighter text-foreground tabular-nums flex items-baseline gap-1.5">
          {value === null ? '—' : value.toLocaleString()}
          {value !== null && unit && <span className="text-xs font-bold text-muted-foreground">{unit}</span>}
        </p>
        <div className="h-[1px] w-full bg-muted" />
      </div>
    </div>
  );
}

function MetricCardSkeleton() {
  return (
    <div className="hub-glass-premium p-8 rounded-lg border-2 border-border/50 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-8 w-8 rounded-lg" />
      </div>
      <div className="space-y-2 pt-2">
        <Skeleton className="h-9 w-24" />
        <Skeleton className="h-[1px] w-full" />
      </div>
    </div>
  );
}
