'use client';

import { useEffect, type ComponentType } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useAuth } from '@/contexts/AuthContext';
import { signedOutLoginPath } from '@/lib/auth/sign-out-state';
import { useRouter } from 'next/navigation';
import { contentLang } from '@/i18n/content-lang';
import { DashboardSkeleton } from '@/app/components/dashboard/DashboardSkeleton';
import { DeptJobHomeCard } from '@/app/components/dashboard/DeptJobHomeCard';
import { homeSections } from '@/extensions/generated-home-sections';
import type { HomeSection } from '@/extensions/slots';
import { useSlotEntries } from '@/extensions/use-slot-entries';
import { canPermission } from '@/lib/auth/permissions';
import { homeAccessDenied } from './home-access';

/**
 * 업무 홈(카탈로그 §3·§7 W4) — 처리 대기 → 내 목록 → 상태·활동 → 홍보 순서다.
 * 모든 재사용 구성에 남는 core 셸이며, 기능별 구역은 `home-sections` 슬롯 기여로 주입받고
 * 서버 자식(`home-data-boundary.tsx`)이 기여 조회를 미리 채운다.
 */

interface CoreCard {
  readonly id: string;
  /** 기여 카드와 같은 순서 축(작은 값 먼저). 같으면 기여 카드가 앞이다. */
  readonly order: number;
  readonly Component: ComponentType;
}

/**
 * core 의 요약 카드 — 부서 업무는 core 기능이라 기여가 아니라 셸이 그린다(나의 업무 탭 줄의 core 탭과 같은 방식). 노출은 카드가 부르는
 * 부서 업무 목록 API 의 권한(DEPT_JOB_READ)이다. 순서는 처리 대기 카드(결재 10·쪽지 20·메모 보고 22·일정 24·설문 26) 뒤, 게시판 글 수
 * 카드(30·40) 앞이다.
 */
const DEPT_JOB_CARD: CoreCard = { id: 'dept-jobs', order: 28, Component: DeptJobHomeCard };

/** 배치별로 나눈 보이는 항목. 레지스트리 순서는 order → 기여 기능 → id 다(visibleEntries). */
function byPlacement(sections: readonly HomeSection[], placement: HomeSection['placement']) {
  return sections.filter(section => section.placement === placement);
}

function renderSections(sections: readonly Pick<HomeSection, 'id' | 'Component'>[]) {
  return sections.map(({ id, Component }) => <Component key={id} />);
}

export default function UnifiedDashboardClient() {
  const t = useTranslations('home');
  const locale = useLocale();
  const { user, loading, mfaPending } = useAuth();
  const router = useRouter();
  const sections = useSlotEntries(homeSections);
  const registered = homeSections.some(entries => entries.length > 0);

  // Enrollment revokes the ordinary session; keep its header challenge mounted while hiding home data.
  useEffect(() => {
    if (!loading && !user && !mfaPending) {
      router.replace(signedOutLoginPath());
    }
  }, [user, loading, mfaPending, router]);

  if (loading || !user) {
    return (
      <>
        <h1 className="sr-only">{t('loadingWorkHome')}</h1>
        <DashboardSkeleton />
      </>
    );
  }

  // 기능이 기여한 자리가 있으면 DASHBOARD_READ 로 진입을 판정한다(home-access.ts). 서버 자식도 같은 판정으로 미리 채우지 않는다.
  if (homeAccessDenied(user, registered)) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold tracking-tight text-foreground">{t('heading')}</h1>
        <div role="status" className="rounded-md border border-border bg-card px-4 py-3 text-[length:var(--font-size-body)]">
          <p className="font-medium text-foreground">{t('accessDeniedTitle')}</p>
          <p className="mt-1 text-muted-foreground">{t('accessDeniedHint')}</p>
        </div>
      </div>
    );
  }

  const actions = byPlacement(sections, 'actions');
  // 정렬은 안정적이라 같은 order 면 기여 카드(이미 visibleEntries 순서)가 앞에 남는다.
  const cards: readonly CoreCard[] = [...byPlacement(sections, 'cards'),
    ...(canPermission(user, 'DEPT_JOB_READ') ? [DEPT_JOB_CARD] : [])].sort((left, right) => left.order - right.order);

  return (
    <div className="space-y-4">
      {renderSections(byPlacement(sections, 'overlay'))}

      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-foreground">{t('heading')}</h1>
          {/* 확인할 일(요약 카드)이 없는 구성에서는 '확인할 일과 업무 현황' 을 약속하지 않는다. */}
          <p className="mt-1 text-[length:var(--font-size-body)] text-muted-foreground">
            {t.rich('greeting', {
              name: () => (locale !== 'ko' && contentLang(user.name) ? <span lang="ko">{user.name}</span> : user.name),
            })}
            {/* 개인 항목이 결재 대기 하나뿐인 구성에서도 어긋나지 않는 요약 문구를 쓴다. */}
            {cards.length > 0 && t('greetingSummary')}
          </p>
        </div>
        {actions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {renderSections(actions)}
          </div>
        )}
      </header>

      {/* 머리 바로 아래 소개(ADR-0039) — 업무 홈을 대체하지 않는다. 기여가 없거나 지정이 없으면 아무것도 그리지 않는다. */}
      {renderSections(byPlacement(sections, 'hero'))}

      {/* 처리 대기 요약 — 목적지가 있는 항목만 링크하고(G10) auto-fit 으로 빠진 기능의 빈 열을 접는다. */}
      {cards.length > 0 && (
        <ul className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
          {renderSections(cards)}
        </ul>
      )}

      {renderSections(byPlacement(sections, 'main'))}

      {renderSections(byPlacement(sections, 'status'))}

      {renderSections(byPlacement(sections, 'bottom'))}
    </div>
  );
}
