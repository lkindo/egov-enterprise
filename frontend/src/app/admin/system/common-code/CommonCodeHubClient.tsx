'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/app/components/layout/page-header';
import { AlertTriangle,
  Building2,
  FileCode,
  MapPin,
  LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CmmnClCode, CmmnCode, CmmnDetailCode } from '@/types/foundation/system';
import CommonCodeClient from './CommonCodeClient';
import AdministCodeClient from '../codes/administ/AdministCodeClient';
import InstitutionCodeClient from '../codes/institution/InstitutionCodeClient';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { Tab, TabList, TabPanel } from '@/app/components/ui/standard-tabs';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 탭 하나만 실어 보낸다.
 *
 * ⚠ 진입 딥링크의 groupId 는 **일부러 목록에 두지 않는다.** 그 값은 서버 컴포넌트 page.tsx 가
 *   읽어 STANDARD 탭의 그룹을 고르는 데만 쓰이므로, ADMINIST·INSTITUTION 으로 옮긴 뒤에도
 *   들고 다니면 의미 없는 상태가 URL 에 남는다. 종전 copy-all 은 그것을 우연히 보존했을 뿐이고,
 *   master-detail 채택 census 가 이 화면에 그 키의 리터럴 자체를 금지한다.
 *   진입 경로는 그대로다 — page.tsx 의 소비는 건드리지 않는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const HUB_PARAM_KEYS = ['tab'] as const;

// --- Types ---
type CodeHubTab = 'STANDARD' | 'ADMINIST' | 'INSTITUTION';

const TABS: CodeHubTab[] = ['STANDARD', 'ADMINIST', 'INSTITUTION'];

function resolveTab(raw: string | null): CodeHubTab {
  const upper = (raw || '').toUpperCase() as CodeHubTab;
  return TABS.includes(upper) ? upper : 'STANDARD';
}

export default function CommonCodeHubClient({
  clCodes,
  groups,
  details,
  selectedGroupId,
  fetchError = false
}: {
  clCodes: CmmnClCode[];
  groups: CmmnCode[];
  details: CmmnDetailCode[];
  selectedGroupId: string | null;
  /** [P1-1] 서버 컴포넌트의 초기 조회가 실패했음을 알린다(실패를 '0건'으로 위장하지 않기 위함). */
  fetchError?: boolean;
}) {
  /*
   * [P1-7] 활성 탭을 URL(?tab=) 파생값으로 만든다.
   * 공유·새로고침·뒤로가기가 복원되고 사이드바 활성 표시도 유지된다.
   */
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  // 행정·기관 탭은 그 목록 조회의 서버 권한(ADMCODE_READ·INST_CODE_READ)이 있을 때만 그린다. 표준 코드 탭의 조회 권한(CODE_READ)은
  // 이 화면의 진입 권한이라 늘 그린다. 노출 판정일 뿐이고 인가는 서버가 조회마다 한다.
  const readableTabs: Record<CodeHubTab, boolean> = {
    STANDARD: true,
    ADMINIST: canPermission(user, 'ADMCODE_READ'),
    INSTITUTION: canPermission(user, 'INST_CODE_READ'),
  };
  const requestedTab = resolveTab(searchParams.get('tab'));
  // 숨긴 탭을 주소로 요청하면 모르는 값처럼 표준 코드 탭을 연다(게시판 운영 화면과 같은 규칙).
  const activeTab: CodeHubTab = readableTabs[requestedTab] ? requestedTab : 'STANDARD';
  const restoreTabFocusRef = useRef(false);

  const setActiveTab = useCallback((tab: CodeHubTab) => {
    if (tab === activeTab) return;
    restoreTabFocusRef.current = true;
    const params = pickAllowedParams(searchParams, HUB_PARAM_KEYS);
    params.set('tab', tab);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }, [activeTab, router, pathname, searchParams]);

  useEffect(() => {
    if (!restoreTabFocusRef.current) return;
    restoreTabFocusRef.current = false;
    document.getElementById(`code-hub-tab-${activeTab.toLowerCase()}`)?.focus();
  }, [activeTab]);

  // 방향키·Home·End 는 탭 원천(TabList)이 다룬다 — 옮긴 탭의 클릭이 setActiveTab 을 부르고, 주소가 바뀐 뒤 위 effect 가 포커스를 되돌린다.
  const tabNavigation = (
    <TabList
      aria-label="코드 유형 전환"
      className="flex flex-wrap gap-2 rounded-md border border-border bg-muted p-2"
    >
      <HubTabButton
        id="code-hub-tab-standard"
        panelId="code-hub-panel"
        icon={FileCode}
        label="표준 코드"
        active={activeTab === 'STANDARD'}
        onClick={() => setActiveTab('STANDARD')}
      />
      {readableTabs.ADMINIST && (
        <HubTabButton
          id="code-hub-tab-administ"
          panelId="code-hub-panel"
          icon={MapPin}
          label="행정 표준"
          active={activeTab === 'ADMINIST'}
          onClick={() => setActiveTab('ADMINIST')}
        />
      )}
      {readableTabs.INSTITUTION && (
        <HubTabButton
          id="code-hub-tab-institution"
          panelId="code-hub-panel"
          icon={Building2}
          label="기관 코드"
          active={activeTab === 'INSTITUTION'}
          onClick={() => setActiveTab('INSTITUTION')}
        />
      )}
    </TabList>
  );

  const fetchNotice = fetchError ? (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-semibold text-destructive-emphasis"
    >
      <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>
        코드 목록을 불러오지 못했습니다. 목록이 비어 있는 것은 등록된 코드가 없어서가 아니라 조회 실패 때문입니다.
        잠시 후 페이지를 새로고침해 주세요.
      </span>
    </div>
  ) : undefined;

  const activeTabId = `code-hub-tab-${activeTab.toLowerCase()}`;

  return (
    <div className="space-y-4">
      <PageHeader
        title="코드 관리"
        breadcrumbs={[{ label: '시스템관리' }, { label: '코드관리' }, { label: '통합 코드 허브' }]}
      />
      {tabNavigation}
      <TabPanel
        id="code-hub-panel"
        aria-labelledby={activeTabId}
      >
        {/* 행정·기관 탭은 허브가 서버에서 미리 조회하지 않는다 — 빈 목록을 넘기면 두 화면이 '확인된 0건'으로 선채움한다. */}
        {activeTab === 'STANDARD' ? (
          <CommonCodeClient
            clCodes={clCodes}
            groups={groups}
            details={details}
            selectedGroupId={selectedGroupId}
            notice={fetchNotice}
            loadFailed={fetchError}
            embedded
          />
        ) : activeTab === 'ADMINIST' ? (
          <AdministCodeClient embedded />
        ) : (
          <InstitutionCodeClient embedded />
        )}
      </TabPanel>
    </div>
  );
}

// --- Sub-components ---

function HubTabButton({ id, panelId, icon: Icon, label, active, onClick }: { id: string, panelId: string, icon: LucideIcon, label: string, active: boolean, onClick: () => void }) {
  return (
    <Tab
      id={id}
      selected={active}
      aria-controls={panelId}
      onClick={(e) => {
        e.preventDefault();
        onClick();
      }}
      className={cn(
        "relative flex items-center gap-3 rounded-md px-5 py-3 text-xs font-semibold transition-colors",
        active
          ? "bg-card text-foreground ring-1 ring-border"
          : "text-muted-foreground hover:text-foreground hover:bg-card/70"
      )}
    >
      <div className={cn(active ? "text-primary" : "text-muted-foreground")}>
        <Icon size={18} aria-hidden="true" />
      </div>
      <span className="relative z-10">{label}</span>
      {active && (
        <span aria-hidden="true" className="absolute inset-x-4 bottom-0 h-0.5 rounded-full bg-primary" />
      )}
    </Tab>
  );
}
