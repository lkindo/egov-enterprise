'use client';

/**
 * 사용자·조직 허브(UserOrgHubClient)의 표시 전용 부품.
 *
 * 쓰기 동작·잠금·확인 대화는 UserOrgHubClient 가 소유한다(폼 검증 census 의 소유자). 이 파일에는
 * 저장·삭제 호출을 두지 않는다 — 부품은 값을 그리고 콜백을 부를 뿐이다.
 *
 * [2026-09-20] 업무 화면 문법(docs/02-architecture/work-screen-grammar-catalog.md §3·§4)에 맞춰
 * 장식을 걷고 밀도 토큰으로 이행했다. 이 파일이 지키는 규칙은 셋이다.
 *   - 치수는 토큰에서 온다(--filter-pad·--font-size-body·--control-h-sm). 하드코딩 p-8·text-2xl 을
 *     두지 않는다. 그래야 data-density 축이 이 화면을 그대로 관통한다.
 *   - 색은 시맨틱 토큰만 쓴다. ⚠ `--warning-emphasis` 는 이 저장소에 **정의돼 있지 않다** —
 *     `text-warning-emphasis` 를 쓰면 Tailwind 가 클래스를 만들지 않아 색이 조용히 사라진다
 *     (퇴역한 네트워크 관리 화면이 처음 기록한 함정이다). 경고 상태는 배경 틴트로 말한다.
 *   - 반복 모션·회전·워터마크를 두지 않는다(카탈로그 §3 금지 목록).
 */
import React, { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { defaultDropAnimationSideEffects, type DropAnimation } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { type LucideIcon, Building2, ChevronRight, GripVertical, Info, RefreshCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { useOverflowRegion } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { UserManage } from '@/types/foundation/user';
import type { Department } from '@/services/foundation/system/DeptAdminService';
import { userAdminService } from '@/services/foundation/system/UserAdminService';
import { userOrgKeys } from '@/queries/user-org-keys';
import type { Column } from '@/app/components/ui/standard-data-table';
import { toDisplayYmd } from '@/lib/format-date';
import { userFacingErrorMessage } from '@/lib/safe-error-log';
import type { FlattenedDept } from './departments/treeUtils';
import { DeptPlacementControls } from './DeptPlacementControls';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';

export const INDENTATION_WIDTH = 24;

export const dropAnimation: DropAnimation = {
    sideEffects: defaultDropAnimationSideEffects({
        styles: {
            active: {
                opacity: '0.5',
            },
        },
    }),
};

interface SortableDeptNodeProps {
    node: FlattenedDept;
    isSelected: boolean;
    isTabStop: boolean;
    onClick: () => void;
    isOverlay?: boolean;
    /** 계층을 바꿀 권한(DEPT_UPDATE)이 없으면 끌기 핸들을 두지 않는다 — 저장할 수 없는 변경을 만들지 않는다. */
    reorderable?: boolean;
}

export const SortableDeptNode = ({ node, isSelected, isTabStop, onClick, isOverlay = false, reorderable = true }: SortableDeptNodeProps) => {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id: node.ognzId || '', disabled: isOverlay || !reorderable });

    const style = {
        transform: isOverlay ? undefined : CSS.Translate.toString(transform),
        transition: isOverlay ? undefined : transition,
        paddingLeft: isOverlay ? 0 : `${node.depth * INDENTATION_WIDTH}px`,
    };

    return (
        <div
            ref={setNodeRef}
            style={style}
            aria-hidden={isOverlay ? true : undefined}
            className={cn(
                "group relative outline-none",
                isDragging && !isOverlay && "opacity-30",
                isOverlay && "z-[9999] pointer-events-none"
            )}
        >
            {/* 계층 연결선 — 들여쓰기만으로는 몇 단계 아래인지 읽기 어렵다. */}
            {node.depth > 0 && !isOverlay && (
                <>
                    <div className="absolute left-[11px] top-[-4px] bottom-1/2 w-px bg-border" />
                    <div className="absolute left-[11px] top-1/2 h-px w-2.5 bg-border" />
                </>
            )}

            <div
              className={cn(
                "flex w-full items-center gap-0.5 rounded border border-transparent transition-colors",
                "hover:bg-muted",
                isSelected && "border-primary/40 bg-primary/10",
                isOverlay && "border-primary bg-card shadow-lg"
              )}
            >
              {reorderable && (
              <button
                type="button"
                {...attributes}
                {...listeners}
                disabled={isOverlay}
                aria-label={`${node.ognzNm} (${node.ognzId}) 순서 이동 핸들`}
                className="shrink-0 cursor-grab rounded p-1.5 text-muted-foreground hover:bg-card hover:text-foreground active:cursor-grabbing"
              >
                <GripVertical size={14} aria-hidden="true" />
              </button>
              )}
              <button
                type="button"
                data-a2-master-item={isOverlay ? undefined : ''}
                aria-current={isSelected ? 'true' : undefined}
                tabIndex={isTabStop ? 0 : -1}
                onClick={onClick}
                className="flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <Building2
                  size={14}
                  aria-hidden="true"
                  className={cn("shrink-0", isSelected ? "text-primary" : "text-muted-foreground")}
                />
                {/* 이름과 코드를 한 줄에 둔다 — 두 줄로 쌓으면 행 높이가 두 배가 되는데 코드는 보조 정보다. */}
                <span className={cn(
                    "min-w-0 truncate text-[length:var(--font-size-body)]",
                    isSelected ? "font-semibold text-primary" : "text-foreground"
                )}>
                    {node.ognzNm}
                </span>
                <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                    {node.ognzId}
                </span>
              </button>
            </div>
        </div>
    );
};

/**
 * 마스터(좌측) 영역의 제목 있는 섹션.
 *
 * 종전에는 `compact=false` 분기가 `HubSectionCard`(96px 아이콘 박스 + 400px 블러 오브 + p-12)를
 * 렌더해 **업무 목록을 장식 카드로 감쌌다** — 카탈로그 §3 금지 목록 1행이다. 분기를 걷고
 * 업무형 한 가지 형태만 남긴다.
 */
export function UserOrgMasterSection({
  title,
  description,
  icon: Icon,
  tools,
  children,
}: {
  title: string;
  description?: string;
  icon: LucideIcon;
  /** 이 모집단에 적용되는 도구(저장 등). 조회 조건은 셸의 조회조건 영역이 소유한다. */
  tools?: React.ReactNode;
  children: React.ReactNode;
}) {
  const titleId = useId();

  return (
    <section aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col rounded-md border border-border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-[var(--filter-pad)] py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <h2 id={titleId} className="truncate text-[length:var(--font-size-body)] font-semibold text-foreground">{title}</h2>
            {/* 설명은 자르지 않는다 — 부서 조직 구조의 설명 끝에 끌기의 키보드 대안 안내가 있다. */}
            {description && <p className="break-keep text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>
        {tools && <div className="flex shrink-0 flex-wrap items-center gap-2">{tools}</div>}
      </header>
      <div className="min-h-0 flex-1 p-[var(--filter-pad)]">{children}</div>
    </section>
  );
}

/**
 * 계정 상태 코드(userSttsCd) → 표시 라벨. 일괄 상태 변경 모달의 코드 체계와 동일하다.
 *
 * ⚠ 세 상태 모두 **배경 틴트가 상태를 말하고 글자는 전경 토큰으로 읽는다.** 이유가 둘이다.
 *   - `--warning-emphasis` 는 이 저장소에 정의돼 있지 않아 `text-warning-emphasis` 는 Tailwind 가
 *     클래스를 만들지 않고 색이 조용히 사라진다(퇴역한 네트워크 관리 화면이 기록한 함정).
 *   - `text-success-emphasis` 는 정의돼 있지만 premium 라이트에서 `--success` 와 **같은 값**이라
 *     (premium.css:54,57) 자기 색 10% 틴트 위에서 대비가 4.04:1 로 AA(4.5:1) 미만이 된다.
 *     불투명 카드 위 4.62:1 만 보는 `status-token-contrast` 계약이 그 축을 보지 못한다.
 *     실측: premium light 4.04 / premium dark 9.12 / krds light 6.83 / krds dark 8.22.
 *   `text-foreground` 로 두면 네 축 전부 10:1 이상이고, 상태는 색 하나로만 전달되지 않는다
 *   (라벨 문구가 함께 있다 — WCAG 1.4.1).
 */
export const USER_STATUS_LABELS: Record<string, { label: string; className: string }> = {
  P: { label: '정상', className: 'border-success/40 bg-success/15 text-foreground' },
  A: { label: '승인 대기', className: 'border-warning/40 bg-warning/15 text-foreground' },
  D: { label: '비활성', className: 'border-border bg-muted text-muted-foreground' },
};

/** 계정 상태 배지. 목록 열과 상세 패널이 같은 어휘를 쓰도록 한 곳에서 그린다. */
export function UserStatusBadge({ code }: { code: string | undefined }) {
  const status = USER_STATUS_LABELS[code ?? ''];
  if (!status) return <span className="text-xs text-muted-foreground">-</span>;
  return (
    <span className={cn(
      'inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium',
      status.className,
    )}>
      {status.label}
    </span>
  );
}

/** 일괄 작업 모달의 선택 대상 요약. 다섯 명까지 이름을 보이고 나머지는 수로 말한다. */
export function BulkSelectionSummary({ users }: { users: UserManage[] }) {
  return (
    <div className="rounded-md border border-border bg-muted/40 p-3">
      <p className="mb-2 text-xs text-muted-foreground">선택된 사용자 ({users.length}명)</p>
      <div className="flex flex-wrap gap-1.5">
        {users.slice(0, 5).map(u => (
          <span key={u.userId} className="rounded border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground">{u.userNm}</span>
        ))}
        {users.length > 5 && <span className="text-xs text-muted-foreground">외 {users.length - 5}명</span>}
      </div>
    </div>
  );
}

/**
 * 부재 탭 목록 위의 안내.
 *
 * [2026-09-07] 종전 문구는 "부재 정보는 아직 연동되지 않았습니다" 였다. 이제 연동됐으므로
 * 그 고지를 걷되, 남은 사실 두 가지는 계속 말한다 — 목록은 전체 사용자이고(부재자 필터가 아니다),
 * 조회가 실패하면 전원 정상으로 위장하지 않는다.
 */
export function AbsenceStatusNotice({
  isError,
  error,
  isLoading,
  absentCount,
  onRetry,
}: {
  isError: boolean;
  error: unknown;
  isLoading: boolean;
  absentCount: number;
  onRetry: () => void;
}) {
  if (isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-left">
        <Info size={14} className="shrink-0 text-destructive-emphasis" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-[length:var(--font-size-body)] text-destructive-emphasis">
          부재 상태를 불러오지 못했습니다. 아래 목록의 부재 여부는 <strong>알 수 없음</strong>이며 정상이라는 뜻이 아닙니다.
          {/* 서버가 준 사유만 붙인다 — axios 의 전송 원문은 안내가 아니다(safe-error-log). */}
          {userFacingErrorMessage(error) ? ` (${userFacingErrorMessage(error)})` : ''}
        </p>
        <Button variant="outline" size="sm" onClick={onRetry} className="shrink-0 gap-1.5">
          <RefreshCcw size={14} aria-hidden="true" /> 다시 시도
        </Button>
      </div>
    );
  }

  return (
    <div role="note" className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-left">
      <Info size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <p className="text-[length:var(--font-size-body)] text-muted-foreground">
        아래 목록은 <strong className="font-semibold text-foreground">전체 사용자</strong>이며, 각 행의 부재 여부를 함께 표시합니다.
        {isLoading
          ? ' 부재 상태를 불러오는 중입니다.'
          : ` 현재 페이지에서 부재로 표시된 사용자는 ${absentCount}명입니다.`}
      </p>
    </div>
  );
}

/**
 * 사용자 상세의 접근 제어 안내. 권한 부여·회수는 권한 그룹 관리 화면이 소유한다.
 * [2026-10-01] 이 사람을 대상으로 연다 — 종전 '권한 설정 열기' 는 대상 없이 그룹 탭을 열어 탭을 바꾸고 같은 사람을
 * 다시 검색해야 했다. 들어갈 수 없는 화면의 버튼은 호출부가 빼서 넘긴다(라우트 게이트와 같은 판정).
 */
export function AccessControlLink({ onOpen, onOpenHistory, onOpenLoginLog, onRecoverMfa }: {
  onOpen?: () => void;
  onOpenHistory?: () => void;
  onOpenLoginLog?: () => void;
  /** 인증앱을 잃은 사용자의 복구 승인 — 계정 메뉴의 추가 인증 관리 대화상자를 이 대상으로 연다(결정 18). */
  onRecoverMfa?: () => void;
}) {
  const baseId = useId();
  const links = [
    onOpen ? { key: 'open', label: '이 사용자 권한 배정', description: '소속 권한 그룹을 확인하고 배정합니다.', onClick: onOpen } : null,
    onOpenHistory ? { key: 'history', label: '권한 변경 이력', description: '권한 변경 내역을 확인합니다.', onClick: onOpenHistory } : null,
    onOpenLoginLog ? { key: 'loginLog', label: '로그인 이력', description: '접속 시각과 실패 기록을 확인합니다.', onClick: onOpenLoginLog } : null,
    onRecoverMfa ? { key: 'recoverMfa', label: '추가 인증 복구 승인', description: '인증앱을 잃은 사용자의 복구를 승인합니다.', onClick: onRecoverMfa } : null,
  ].filter((item): item is { key: string; label: string; description: string; onClick: () => void } => item !== null);

  if (links.length === 0) return null;

  return (
    <section aria-labelledby={`${baseId}-heading`} className="space-y-1.5">
      <div className="space-y-0.5">
        <h3 id={`${baseId}-heading`} className="text-xs font-semibold text-muted-foreground">
          권한 · 이력
        </h3>
        <p className="text-xs text-muted-foreground">
          사용자별 권한은 <span className="font-medium text-foreground">권한 그룹 관리</span> 화면에서 부여·회수합니다.
        </p>
      </div>
      <ul className="divide-y divide-border rounded-md border border-border bg-card">
        {links.map((item) => {
          const descId = `${baseId}-${item.key}-desc`;
          return (
            <li key={item.key} className="px-2 py-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-describedby={descId}
                onClick={item.onClick}
                className="w-full px-2 font-semibold text-foreground [&>span]:w-full [&>span]:justify-between"
              >
                {item.label}
                <ChevronRight size={14} aria-hidden="true" />
              </Button>
              <p id={descId} className="px-2 text-xs text-muted-foreground">
                {item.description}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function NavButton({ icon, label, active, onClick }: { icon: React.ReactNode, label: string, active: boolean, onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-[var(--control-h-sm)] items-center gap-1.5 rounded px-3 text-[length:var(--font-size-body)] transition-colors',
        active
          ? 'bg-background font-semibold text-foreground shadow-sm'
          : 'text-muted-foreground hover:text-foreground'
      )}
    >
      <span className={cn("shrink-0", active ? "text-primary" : "text-muted-foreground")} aria-hidden="true">
        {icon}
      </span>
      <span>{label}</span>
    </button>
  );
}

/**
 * 조직 정책 탭 패널.
 *
 * 종전에는 이 탭이 사용자 목록을 그대로 재사용해, 정책 화면인 척하며 계정 목록을 보여줬다
 * (감사: 사용자/조직 > 부재관리·개인정보정책 D등급). 이 허브에는 정책 편집 기능이 없으므로
 * 실제 편집 화면으로 안내한다 — 없는 기능을 있는 것처럼 그리지 않는다.
 */
export function OrgPolicyPanel({ onNavigate }: { onNavigate: (href: string) => void }) {
  const { user } = useAuth();
  const allLinks: { href: string; title: string; description: string }[] = [
    {
      href: '/admin/security/login-policy',
      title: '로그인 정책 관리',
      description: '사이트 전체 2단계 인증과 사용자별 접속 IP·허용 시간대·접속 제한을 관리합니다.',
    },
    {
      href: '/admin/system/policies',
      title: '개인정보처리방침 · 이용약관',
      description: '정책 본문을 편집합니다. 등록된 정책은 로그인한 사용자가 열람할 수 있습니다.',
    },
    {
      href: '/admin/security/authority',
      title: '권한 그룹 관리',
      description: '그룹별 기능권한과 메뉴 표시를 설정하고 사용자에게 하나 이상의 권한 그룹을 배정합니다.',
    },
  ];
  // 들어갈 수 없는 화면은 목록에서 뺀다 — 라우트 게이트와 같은 판정이다(DIP B4 P1).
  const links = allLinks.filter((link) => canOpenPage(user, link.href));

  return (
    <div className="space-y-3">
      <div role="note" className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-left">
        <Info size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <p className="text-[length:var(--font-size-body)] text-muted-foreground">
          조직 정책 편집 기능은 이 허브가 아니라 아래 전용 화면에 있습니다.
        </p>
      </div>
      {links.length === 0 && (
        <p role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
          열 수 있는 정책 화면이 없습니다. 정책을 바꾸려면 해당 화면 권한이 있는 관리자에게 요청해 주세요.
        </p>
      )}
      <ul className="divide-y divide-border rounded-md border border-border bg-card">
        {links.map((link) => (
          <li key={link.href}>
            <button
              type="button"
              onClick={() => onNavigate(link.href)}
              className="flex w-full items-center justify-between gap-3 px-[var(--filter-pad)] py-2.5 text-left outline-none transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
            >
              <span className="min-w-0">
                <span className="block text-[length:var(--font-size-body)] font-semibold text-foreground">{link.title}</span>
                <span className="block text-xs text-muted-foreground">{link.description}</span>
              </span>
              <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 상세 패널의 항목 묶음.
 *
 * 종전 `InfoBlock` 은 라벨·값 한 쌍에 `p-8`(사방 32px) + `text-2xl` + 워터마크 아이콘 +
 * `hover:scale-105 hover:shadow-2xl` 을 썼다 — 값 하나가 세로 약 120px 을 차지해 네 항목을
 * 보는 데 스크롤이 필요했다. 정의 목록(`dl`)으로 바꿔 항목당 세로 약 42px 로 줄인다.
 */
/**
 * 상세 패널 본문의 스크롤 영역.
 *
 * 부서 탭에서는 이 안에 포커스 가능한 자손이 하나도 없다 — 액션은 패널 헤더가 갖고, 권한 안내는
 * 사용자 탭 전용이다. 그런데 부서 설명은 4,000자까지 들어가고 정의 목록은 의도적으로 truncate 하지
 * 않으므로 고정 높이 안에서 실제로 넘친다. 그러면 키보드만 쓰는 사용자는 잘린 내용을 볼 방법이
 * 없다(axe `scrollable-region-focusable`, WCAG 2.1.1).
 *
 * ⚠ 이 훅은 **스크롤 노드와 같은 컴포넌트에서** 불러야 한다. 허브에서 부르고 props 만 내려보내면
 *   동작하지 않는다 — 상세 패널은 항목을 선택해야 마운트되는데, 훅의 `useLayoutEffect` 는 deps 가
 *   고정(`enabled` 상수)이라 허브가 마운트될 때 `ref.current === null` 로 한 번 돌고 다시 돌지
 *   않는다. 그래서 role·tabIndex·이름이 한 번도 붙지 않는다. 소스 문자열만 보는 계약은 그 배선을
 *   통과시키므로 이 컴포넌트의 계약 테스트가 **렌더 결과**로 고정한다.
 */
export function DetailScrollArea({ children }: { children: React.ReactNode }) {
  const scrollRegionProps = useOverflowRegion<HTMLDivElement>('상세 정보 스크롤 영역');

  return (
    <div
      {...scrollRegionProps}
      // relative — 안쪽 sr-only(절대 위치) 요소가 이 상자에 잘리지 않고 문서 높이를 늘리지 않게 한다
      // (scroll-region-containment 계약).
      className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-3 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {children}
    </div>
  );
}

export function DetailFieldList({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-1 gap-x-4 sm:grid-cols-2', className)}>
      {children}
    </dl>
  );
}

export function DetailField({
  label,
  value,
  span,
}: {
  label: string;
  value: React.ReactNode;
  /** 주소처럼 긴 값은 두 열을 다 쓴다. */
  span?: boolean;
}) {
  return (
    <div className={cn('min-w-0 border-b border-border/60 py-1.5', span && 'sm:col-span-2')}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      {/* ⚠ truncate 를 쓰지 않는다 — 선택한 항목의 이름·연락처는 생략이 허용되는 보조 정보가
          아니다(프런트엔드 헌법 제16조 2항). 길면 줄바꿈으로 전부 보인다. */}
      <dd className="mt-0.5 break-words [overflow-wrap:anywhere] text-[length:var(--font-size-body)] font-medium text-foreground">
        {value}
      </dd>
    </div>
  );
}

/** 소속 부서 표시 — 이름이 있으면 이름(ID), 목록에 없으면 ID 원문, 없으면 '미지정'. */
export function departmentLabel(
  ognzId: string | null | undefined,
  departments: ReadonlyArray<{ ognzId?: string | null; ognzNm?: string | null }> | null | undefined,
): string {
  if (!ognzId) return '미지정';
  const name = departments?.find((dept) => dept?.ognzId === ognzId)?.ognzNm;
  return name ? `${name} (${ognzId})` : ognzId;
}

/** [2026-09-26 DIP B5 F4] 사용자 목록 조건 — 빈 문자열은 조건 없음. 어휘 밖 값은 서버가 400 으로 거부한다. */
export type UserListFilters = { userSttsCd: string; ognzId: string; lckYn: string };
export const EMPTY_USER_FILTERS: UserListFilters = { userSttsCd: '', ognzId: '', lckYn: '' };
/** 부서 상세의 소속 인원 목록에 이름을 보이는 최대 인원. 나머지는 '외 N명' 으로 말한다. */
export const DEPT_MEMBER_PREVIEW = 20;
export const USER_LOCK_FILTER_OPTIONS = [
  { value: '', label: '전체' },
  { value: 'Y', label: '잠김' },
  { value: 'N', label: '잠기지 않음' },
] as const;
const FILTER_SELECT_CLASS = 'px-2';

export function formatDeptMembersLabel(deptMembersQuery: {
  isError: boolean;
  data: { total: number; list?: UserManage[] | null } | undefined;
}): string {
  if (deptMembersQuery.isError) return '불러오지 못했습니다';
  if (deptMembersQuery.data === undefined) return '불러오는 중';
  if (deptMembersQuery.data.total === 0) return '없음';
  return (
    `${deptMembersQuery.data.total.toLocaleString()}명 — ${(deptMembersQuery.data.list ?? []).map((member) => member.userNm).join(', ')}`
    + (deptMembersQuery.data.total > DEPT_MEMBER_PREVIEW ? ` 외 ${(deptMembersQuery.data.total - DEPT_MEMBER_PREVIEW).toLocaleString()}명` : '')
  );
}

/**
 * 사용자 상세 조회. 허브의 선택 훅(useUserOrgSelection)이 조회를 켜고, 상세 패널은 같은 캐시 항목의 상태만 읽는다
 * — 키와 조회 함수를 여기 한 곳에 두어 두 쪽이 다른 항목을 보지 않게 한다.
 */
export function userDetailQueryOptions(userId: string | number | null) {
  return {
    queryKey: userOrgKeys.userDetail.detail(userId),
    queryFn: () => userAdminService.getUser(userId as string),
  };
}

/**
 * 권한 그룹 칸. 목록 행에는 권한 그룹이 없어(상세 조회만 싣는다) 상세가 오기 전과 실패 뒤를 '없음'과 가른다.
 * 다시 읽는 동안에는 이미 받은 값을 그대로 보인다.
 */
function formatUserGroups(detailQuery: {
  data: UserManage | undefined;
  isError: boolean;
  isFetching: boolean;
}): React.ReactNode {
  if (detailQuery.data !== undefined) {
    return detailQuery.data.groups?.length ? detailQuery.data.groups.join(', ') : '없음';
  }
  if (detailQuery.isError && !detailQuery.isFetching) return '권한 그룹을 확인하지 못했습니다.';
  return <span role="status">권한 그룹을 불러오는 중입니다.</span>;
}

export const COMMON_USER_COLUMNS: Column<UserManage>[] = [
  {
    header: '이름',
    // 사용자 탭은 서버가 목록 전체로 정렬한다(Wave 4). 부재 탭은 서버 정렬을 주지 않아 현재 페이지 정렬이다.
    sortKey: 'userNm',
    serverSortKey: 'userNm',
    className: 'break-keep [overflow-wrap:anywhere]',
    accessor: (user) => <span className="break-keep [overflow-wrap:anywhere] font-semibold text-foreground">{user.userNm}</span>,
  },
  {
    header: '사용자 ID',
    sortKey: 'userId',
    serverSortKey: 'userId',
    className: 'break-all',
    accessor: (user) => <span className="break-all text-xs tabular-nums text-muted-foreground">{user.userId}</span>,
  },
];

export function buildStandardUserColumns(
  departments: ReadonlyArray<{ ognzId?: string | null; ognzNm?: string | null }> | null | undefined,
  { compact = false, preserveSortKey }: { compact?: boolean; preserveSortKey?: string } = {},
): Column<UserManage>[] {
  const statusColumn: Column<UserManage> = {
    header: '상태',
    className: 'whitespace-nowrap',
    accessor: (user: UserManage) => (
      <div className="flex flex-col items-start gap-1">
        <UserStatusBadge code={user.userSttsCd} />
        {user.lckYn === 'Y' ? (
          <span className="whitespace-nowrap rounded border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-xs font-semibold text-foreground">로그인 잠김</span>
        ) : null}
      </div>
    ),
  };

  const createdAtColumn: Column<UserManage> = {
    header: '등록일',
    sortKey: 'crtDt',
    serverSortKey: 'crtDt',
    className: 'whitespace-nowrap',
    // crtDt 는 Jackson 이 직렬화한 LocalDateTime(타임존 없음)이다. `new Date()` 로 해석하면
    // 로컬 타임존만큼 날짜가 밀 수 있으므로 문자열 앞 10자리를 그대로 표기한다.
    accessor: (user: UserManage) => (
      <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{toDisplayYmd(user.crtDt?.slice(0, 10))}</span>
    ),
  };

  if (compact) return preserveSortKey === 'crtDt' ? [statusColumn, createdAtColumn] : [statusColumn];

  return [
    statusColumn,
    {
      header: '부서 · 직함',
      className: 'max-w-[10.5rem]',
      accessor: (user: UserManage) => (
        <div className="flex flex-col gap-0.5">
          <span className="block break-keep [overflow-wrap:anywhere] text-xs leading-snug">
            {user.ognzId
              ? departmentLabel(user.ognzId, departments)
              : <span className="whitespace-nowrap text-muted-foreground">미지정</span>}
          </span>
          {user.ofcpsNm ? <span className="block break-keep [overflow-wrap:anywhere] text-xs text-muted-foreground">{user.ofcpsNm}</span> : null}
        </div>
      ),
    },
    {
      header: '연락처 · 이메일',
      className: 'max-w-[11.5rem]',
      accessor: (user: UserManage) => (
        user.emlAddr || user.mblTelno ? (
          <div className="flex flex-col gap-0.5">
            {user.emlAddr ? (
              <span className="break-words text-xs text-muted-foreground">
                {user.emlAddr.includes('@')
                  ? <>{user.emlAddr.slice(0, user.emlAddr.indexOf('@') + 1)}<wbr />{user.emlAddr.slice(user.emlAddr.indexOf('@') + 1)}</>
                  : user.emlAddr}
              </span>
            ) : null}
            {user.mblTelno ? <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{user.mblTelno}</span> : null}
          </div>
        ) : <span className="text-muted-foreground">-</span>
      ),
    },
    createdAtColumn,
  ];
}

export function UserListFilterFields({
  userFilterId,
  userFilters,
  departments,
  onChangeFilter,
}: {
  userFilterId: string;
  userFilters: UserListFilters;
  departments: ReadonlyArray<Department> | undefined;
  onChangeFilter: (patch: Partial<UserListFilters>) => void;
}) {
  return (
    <>
      <div className="space-y-1">
        <label htmlFor={`${userFilterId}-status`} className="block text-[length:var(--font-size-body)] font-medium">계정 상태</label>
        <NativeSelect
          id={`${userFilterId}-status`}
          value={userFilters.userSttsCd}
          onChange={(event) => onChangeFilter({ userSttsCd: event.target.value })}
          className={FILTER_SELECT_CLASS}
        >
          <option value="">전체</option>
          {Object.entries(USER_STATUS_LABELS).map(([code, status]) => (
            <option key={code} value={code}>{status.label}</option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1">
        <label htmlFor={`${userFilterId}-dept`} className="block text-[length:var(--font-size-body)] font-medium">소속 부서</label>
        <NativeSelect
          id={`${userFilterId}-dept`}
          value={userFilters.ognzId}
          onChange={(event) => onChangeFilter({ ognzId: event.target.value })}
          className={cn(FILTER_SELECT_CLASS, 'max-w-[14rem]')}
        >
          <option value="">전체</option>
          {(departments || []).filter((dept) => dept?.ognzId).map((dept) => (
            <option key={dept.ognzId} value={dept.ognzId}>{dept.ognzNm || dept.ognzId}</option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1">
        <label htmlFor={`${userFilterId}-lock`} className="block text-[length:var(--font-size-body)] font-medium">로그인 잠금</label>
        <NativeSelect
          id={`${userFilterId}-lock`}
          value={userFilters.lckYn}
          onChange={(event) => onChangeFilter({ lckYn: event.target.value })}
          className={FILTER_SELECT_CLASS}
        >
          {USER_LOCK_FILTER_OPTIONS.map((option) => (
            <option key={option.value || 'all'} value={option.value}>{option.label}</option>
          ))}
        </NativeSelect>
      </div>
    </>
  );
}

export interface UserDetailActionSlots {
  edit: React.ReactNode;
  unlock: React.ReactNode;
  security: React.ReactNode;
  danger: React.ReactNode;
}

export function UserOrgDetailPanel({
  isDeptTab,
  selectedItem,
  displayedUser,
  detailActions,
  userActions,
  onClose,
  closeDisabled = false,
  headingRef,
  selectedDeptParentId,
  departments,
  deptMembersLabel,
  canUpdateDept,
  selectedFlatDept,
  flattenedDepts,
  isSaving,
  isDeptModalOpen,
  onMoveDeptToParent,
  onShiftDept,
  accessControlLinks,
}: {
  isDeptTab: boolean;
  selectedItem: Department | UserManage | null;
  displayedUser: UserManage | undefined;
  detailActions?: React.ReactNode;
  userActions?: UserDetailActionSlots | null;
  onClose?: () => void;
  closeDisabled?: boolean;
  headingRef?: React.Ref<HTMLHeadingElement>;
  selectedDeptParentId: string | null;
  departments: ReadonlyArray<Department> | undefined;
  deptMembersLabel: string;
  canUpdateDept: boolean;
  selectedFlatDept: FlattenedDept | undefined;
  flattenedDepts: FlattenedDept[];
  isSaving: boolean;
  isDeptModalOpen: boolean;
  onMoveDeptToParent: (ognzId: string, parentId: string | null) => boolean;
  onShiftDept: (ognzId: string, direction: 'up' | 'down') => boolean;
  accessControlLinks?: {
    onOpen?: () => void;
    onOpenHistory?: () => void;
    onOpenLoginLog?: () => void;
    onRecoverMfa?: () => void;
  } | null;
}) {
  const securityHeadingId = useId();
  const dangerHeadingId = useId();
  // 조회를 켜지 않는다(enabled: false) — 허브가 켠 상세 조회의 진행·실패 상태만 읽는다.
  const userDetailQuery = useQuery({
    ...userDetailQueryOptions(isDeptTab ? null : (displayedUser?.userId ?? null)),
    enabled: false,
  });

  if (!selectedItem) {
    if (!isDeptTab) return null;
    /* 미선택 안내. 종전에는 `p-20` + 점선 4px 테두리 + 96px 아이콘 상자 + 장식 아이콘
       3개로 세로 400px 이상을 썼다 — 아무 정보도 없는 영역이다. 한 줄로 줄인다.
       ⚠ role="status" 와 이 문구는 단위 테스트에 고정돼 있다.
       USERS·ABSENCES 는 이 자리를 아예 비운다 — 안 고른 상태에서 화면 3분의 1을
       빈 상자에 내주는 대신 목록이 전폭을 쓴다. */
    return (
      <p
        role="status"
        className="rounded-md border border-dashed border-border bg-muted/30 px-[var(--filter-pad)] py-6 text-center text-[length:var(--font-size-body)] text-muted-foreground"
      >
        조직 구조에서 확인하거나 편집할 부서를 선택하세요.
      </p>
    );
  }

  return (
    <section className="flex h-full min-h-0 flex-col rounded-md border border-border bg-card">
      {isDeptTab ? (
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border p-3">
          <div className="min-w-0">
            {/* ⚠ 제목에는 이름만 둔다 — 단위 테스트가 `heading level 2` 의 접근 이름을
                이름 문자열과 정확히 대조한다. 식별자·배지는 아래 줄이 갖는다. */}
            <h2
              ref={headingRef}
              tabIndex={-1}
              className="break-words text-[length:var(--font-size-body)] font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {(selectedItem as Department)?.ognzNm}
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {(selectedItem as Department)?.ognzId}
              </span>
            </p>
          </div>
          {detailActions && (
            <div className="flex flex-wrap items-center gap-1.5">
              {detailActions}
            </div>
          )}
        </header>
      ) : (
        <header className="space-y-2 border-b border-border p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              {/* ⚠ 제목에는 이름만 둔다 — 단위 테스트가 `heading level 2` 의 접근 이름을
                  이름 문자열과 정확히 대조한다. 식별자·배지는 아래 줄이 갖는다. */}
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="break-words text-[length:var(--font-size-body)] font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {displayedUser?.userNm}
              </h2>
              <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="tabular-nums">
                  {displayedUser?.userId}
                </span>
                {displayedUser?.userSttsCd && (
                  <UserStatusBadge code={displayedUser.userSttsCd} />
                )}
                {displayedUser?.lckYn === 'Y' && (
                  <span className="rounded border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-xs font-semibold text-foreground">
                    로그인 잠김
                  </span>
                )}
                {displayedUser?.passwordChangeRequired && (
                  <span className="rounded border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-xs font-semibold text-foreground">
                    비밀번호 변경 필요
                  </span>
                )}
              </p>
            </div>
            {onClose && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="상세 닫기"
                disabled={closeDisabled}
                onClick={onClose}
                className="shrink-0"
              >
                <X size={16} aria-hidden="true" />
              </Button>
            )}
          </div>
          {userActions?.edit && (
            <div className="flex flex-wrap items-center gap-1.5">
              {userActions.edit}
            </div>
          )}
        </header>
      )}

      <DetailScrollArea>
        {isDeptTab ? (
          <DetailFieldList>
            <DetailField label="상위 부서" value={selectedDeptParentId ? departmentLabel(selectedDeptParentId, departments) : '최상위'} />
            <DetailField
              label="부서 설명"
              span
              value={(selectedItem as Department)?.ognzExpln || '미등록'}
            />
            <DetailField label="소속 인원" span value={deptMembersLabel} />
          </DetailFieldList>
        ) : null}
        {isDeptTab && canUpdateDept && selectedFlatDept ? (
          <DeptPlacementControls
            key={selectedFlatDept.ognzId}
            dept={selectedFlatDept}
            depts={flattenedDepts}
            disabled={isSaving || isDeptModalOpen}
            onMoveToParent={onMoveDeptToParent}
            onShift={onShiftDept}
          />
        ) : null}
        {isDeptTab ? null : (
          <>
            {userActions?.unlock && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2">
                <p className="min-w-0 text-xs font-medium text-foreground">
                  계정의 로그인이 잠겨 있습니다.
                </p>
                {userActions.unlock}
              </div>
            )}
            <DetailFieldList>
              <DetailField label="사번" value={displayedUser?.emplNo || '미지정'} />
              <DetailField label="직함" value={displayedUser?.ofcpsNm || '미지정'} />
              <DetailField label="소속 부서" span value={departmentLabel(displayedUser?.ognzId, departments)} />
              <DetailField label="권한 그룹" span value={formatUserGroups(userDetailQuery)} />
              <DetailField label="이메일 주소" span value={displayedUser?.emlAddr || '미지정'} />
              <DetailField label="휴대전화" value={displayedUser?.mblTelno || '미등록'} />
              <DetailField label="사무실 전화" value={displayedUser?.officeTelno || '미등록'} />
              <DetailField label="등록일" value={toDisplayYmd(displayedUser?.crtDt?.slice(0, 10))} />
              {displayedUser?.mfaEnabled !== undefined && displayedUser?.mfaEnabled !== null && (
                <DetailField label="추가 인증" value={displayedUser.mfaEnabled ? '인증앱 사용 중' : '미등록'} />
              )}
            </DetailFieldList>
            {userActions?.security && (
              <section aria-labelledby={securityHeadingId} className="space-y-2">
                <h3 id={securityHeadingId} className="text-xs font-semibold text-muted-foreground">
                  보안 · 세션
                </h3>
                <div className="flex flex-wrap gap-2">
                  {userActions.security}
                </div>
              </section>
            )}
            {accessControlLinks && (
              <AccessControlLink
                onOpen={accessControlLinks.onOpen}
                onOpenHistory={accessControlLinks.onOpenHistory}
                onOpenLoginLog={accessControlLinks.onOpenLoginLog}
                onRecoverMfa={accessControlLinks.onRecoverMfa}
              />
            )}
            {userActions?.danger && (
              <section aria-labelledby={dangerHeadingId} className="space-y-2 rounded-md border border-destructive/40 p-3">
                <h3 id={dangerHeadingId} className="text-xs font-semibold text-foreground">
                  되돌릴 수 없는 작업
                </h3>
                <p className="text-xs text-muted-foreground">
                  계정을 영구히 삭제합니다. 로그인만 막으려면 계정 상태를 비활성으로 변경하세요.
                </p>
                {userActions.danger}
              </section>
            )}
          </>
        )}
      </DetailScrollArea>
    </section>
  );
}

export function AbsenceStateBadge({
  isUnknown,
  isAbsent,
  delegation,
  delegateName,
}: {
  isUnknown: boolean;
  isAbsent: boolean;
  delegation: { sbtAprvrId: string; absnBgngYmd: string | null; absnEndYmd: string | null } | null;
  delegateName?: string;
}) {
  if (isUnknown) return <span className="text-xs text-muted-foreground">알 수 없음</span>;
  if (!isAbsent) {
    return <span className="text-xs text-muted-foreground">정상</span>;
  }
  const shortYmd = (ymd: string | null) => (ymd && ymd.length === 8 ? `${ymd.slice(4, 6)}.${ymd.slice(6, 8)}` : '?');
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="inline-flex items-center rounded border border-warning/40 bg-warning/15 px-1.5 py-0.5 text-xs font-medium text-foreground">
        부재
      </span>
      {delegation ? (
        <span className="break-keep [overflow-wrap:anywhere] text-xs text-muted-foreground">
          대리결재 {delegateName ?? delegation.sbtAprvrId} · {shortYmd(delegation.absnBgngYmd)}~{shortYmd(delegation.absnEndYmd)}
        </span>
      ) : null}
    </span>
  );
}

