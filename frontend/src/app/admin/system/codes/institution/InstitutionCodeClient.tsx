'use client';

import React, { useState, useCallback, useRef } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { codeAdminService, InstitutionCode, InstitutionCodeRecptn } from '@/services/foundation/system/CodeAdminService';
import { PageResponse } from '@/types/foundation/system';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { DataExportExcel } from '@/app/components/ui/data-export-excel';
import {
  Clock,
  RefreshCw,
  Plus,
  ShieldCheck,
  Building2,
  History,
  Server,
  MonitorCheck,
  CheckCircle2
} from 'lucide-react';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { FilterSelect } from '@/app/components/patterns/filter-select';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { SEGMENT_LIST_CLASS, segmentItemClass, Tab, TabList, TabPanel } from '@/app/components/ui/standard-tabs';
import { useSingleFlight } from '@/hooks/use-single-flight';

type InstitutionTab = 'list' | 'reception';
const STANDALONE_PARAM_KEYS = ['tab'] as const;

/** 서버 페이지 크기(백엔드 기본 size). PagePagination 계산과 동일해야 한다. */
/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
const DEFAULT_PAGE_SIZE = 10;

/*
 * [2026-10-20] 빈 상태는 왜 비었는지 말한다(GAP-CODE-001). 이 제품에는 기관 코드 원장과 수신 내역에 행을 쓰는 경로가 없다 —
 * 연계 수신·가져오기·직접 등록이 모두 없고, 행은 데이터베이스에 직접 넣어야 들어온다. '수신 처리'는 이미 있는 수신 건의 처리
 * 상태만 바꾼다. 종전 '등록된 기관 코드가 없습니다' 는 어디서 등록하는지 찾게 했다.
 */
export const INSTITUTION_EMPTY_MESSAGE =
  '등록된 기관 코드가 없습니다. 이 제품에는 기관 코드를 받아 오거나 등록하는 기능이 없어, 데이터베이스에 직접 넣어야 들어옵니다.';
export const RECEPTION_EMPTY_MESSAGE =
  '수신 내역이 없습니다. 이 제품은 기관 코드 변경을 받아 오지 않아, 수신 내역도 데이터베이스에 직접 넣어야 들어옵니다.';

const INSTITUTION_STATUS_LABELS: Record<string, string> = {
  '0': '사용 중',
  '1': '폐지',
};

const RECEPTION_STATUS_LABELS: Record<string, string> = {
  '0': '대기',
  '1': '완료',
};

export default function InstitutionCodeClient({
  initialData,
  embedded = false,
}: {
  initialData?: Partial<PageResponse<InstitutionCode>> | null;
  embedded?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [embeddedTab, setEmbeddedTab] = useState<InstitutionTab>('list');
  const urlTab: InstitutionTab = searchParams.get('tab') === 'reception' ? 'reception' : 'list';
  const [syncedUrlTab, setSyncedUrlTab] = useState<InstitutionTab>(urlTab);
  const [pendingTab, setPendingTab] = useState<InstitutionTab | null>(null);
  // 단독 화면의 router.replace 는 RSC 왕복 뒤 비동기로 반영된다. 탭 전환 직후 입력한 검색어가
  // 지연된 탭 전환으로 지워지지 않도록 즉시 전환하고, URL 이 따라오거나 뒤로가기로 바뀌면 동기화한다.
  if (urlTab !== syncedUrlTab) {
    setSyncedUrlTab(urlTab);
    setPendingTab(null);
  }
  const activeTab: InstitutionTab = embedded ? embeddedTab : (pendingTab ?? urlTab);
  // 세션 저장소 키는 `size` 로 두어 표 pagination 의 `pageSize` 가 queryKey 와 올바르게 대조되도록 한다.
  const [listState, updateListState] = useSessionListState('system-codes-institution', {
    listKeyword: '',
    listAblYn: '',
    listPage: 1,
    receptionKeyword: '',
    receptionProcSe: '',
    receptionPage: 1,
    size: DEFAULT_PAGE_SIZE,
  });
  const listKeyword = listState.listKeyword;
  const listAblYn = listState.listAblYn === '0' || listState.listAblYn === '1' ? listState.listAblYn : '';
  const listPage = listState.listPage;
  const receptionKeyword = listState.receptionKeyword;
  const receptionProcSe = listState.receptionProcSe === '0' || listState.receptionProcSe === '1' ? listState.receptionProcSe : '';
  const receptionPage = listState.receptionPage;
  const pageSize = listState.size;
  const keyword = activeTab === 'list' ? listKeyword : receptionKeyword;
  const page = activeTab === 'list' ? listPage : receptionPage;
  const { toast } = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const canProcessReception = canPermission(user, 'INST_CODE_IMPORT');
  const processFlight = useSingleFlight<string>();

  /** SSR 초기 목록. 1페이지·무검색 첫 진입에서만 자리표시자로 쓴다. */
  const seedList: InstitutionCode[] = initialData?.list ?? [];
  const hasSeed = initialData != null;

  const listQuery = useQuery({
    queryKey: ['institution-codes', listKeyword, listAblYn, listPage, pageSize],
    queryFn: () => codeAdminService.getInstitutionCodeList({
      searchKeyword: listKeyword,
      ...(listAblYn ? { ablYn: listAblYn } : {}),
      page: listPage,
      size: pageSize,
    }),
    enabled: activeTab === 'list',
    placeholderData: (prev) => prev ?? (
      listPage === 1 && listKeyword === '' && listAblYn === '' && hasSeed
        ? { list: seedList, total: initialData?.total ?? seedList.length, page: 1, size: pageSize, totalPage: 1 }
        : undefined
    ),
  });

  const receptionQuery = useQuery({
    queryKey: ['institution-code-receptions', receptionKeyword, receptionProcSe, receptionPage, pageSize],
    queryFn: () => codeAdminService.getInstitutionCodeRecptnList({
      searchKeyword: receptionKeyword,
      ...(receptionProcSe ? { procSe: receptionProcSe } : {}),
      page: receptionPage,
      size: pageSize,
    }),
    enabled: activeTab === 'reception',
    placeholderData: (prev) => prev,
  });

  const isListClamping = useQueryPageClamp({
    query: listQuery,
    page: listPage,
    size: pageSize,
    keyForPage: (p) => ['institution-codes', listKeyword, listAblYn, p, pageSize],
    onPageChange: (p) => updateListState({ listPage: p }),
    enabled: activeTab === 'list',
  });
  const isReceptionClamping = useQueryPageClamp({
    query: receptionQuery,
    page: receptionPage,
    size: pageSize,
    keyForPage: (p) => ['institution-code-receptions', receptionKeyword, receptionProcSe, p, pageSize],
    onPageChange: (p) => updateListState({ receptionPage: p }),
    enabled: activeTab === 'reception',
  });

  const listData: InstitutionCode[] = listQuery.data?.list ?? [];
  const receptionData: InstitutionCodeRecptn[] = receptionQuery.data?.list ?? [];
  const total = (activeTab === 'list' ? listQuery.data?.total : receptionQuery.data?.total) ?? 0;
  const activeQuery = activeTab === 'list' ? listQuery : receptionQuery;

  const handleKeywordChange = useCallback((value: string) => {
    if (activeTab === 'list') {
      updateListState({ listKeyword: value, listPage: 1 });
    } else {
      updateListState({ receptionKeyword: value, receptionPage: 1 });
    }
  }, [activeTab, updateListState]);

  const handleResetAll = useCallback(() => {
    if (activeTab === 'list') {
      updateListState({ listKeyword: '', listAblYn: '', listPage: 1 });
    } else {
      updateListState({ receptionKeyword: '', receptionProcSe: '', receptionPage: 1 });
    }
    setResetToken((token) => token + 1);
  }, [activeTab, updateListState]);

  const setActivePage = useCallback((nextPage: number) => {
    if (activeTab === 'list') updateListState({ listPage: nextPage });
    else updateListState({ receptionPage: nextPage });
  }, [activeTab, updateListState]);

  const handleTabChange = useCallback((tab: InstitutionTab) => {
    if (embedded) {
      setEmbeddedTab(tab);
      return;
    }
    setPendingTab(tab === urlTab ? null : tab);
    const params = pickAllowedParams(searchParams, STANDALONE_PARAM_KEYS);
    if (tab === 'reception') params.set('tab', 'reception');
    else params.delete('tab');
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [embedded, pathname, router, searchParams, urlTab]);

  const hasListFilter = Boolean(listKeyword.trim() || listAblYn);
  const hasReceptionFilter = Boolean(receptionKeyword.trim() || receptionProcSe);
  const hasActiveFilter = activeTab === 'list' ? hasListFilter : hasReceptionFilter;
  const activeFilters: ActiveFilterChip[] = activeTab === 'list'
    ? [
        ...(listKeyword.trim() ? [{ id: 'search', label: `검색어: ${listKeyword.trim()}`, onClear: () => { updateListState({ listKeyword: '', listPage: 1 }); setResetToken((t) => t + 1); } }] : []),
        ...(listAblYn ? [{ id: 'ablYn', label: `상태: ${INSTITUTION_STATUS_LABELS[listAblYn] ?? listAblYn}`, onClear: () => updateListState({ listAblYn: '', listPage: 1 }) }] : []),
      ]
    : [
        ...(receptionKeyword.trim() ? [{ id: 'search', label: `검색어: ${receptionKeyword.trim()}`, onClear: () => { updateListState({ receptionKeyword: '', receptionPage: 1 }); setResetToken((t) => t + 1); } }] : []),
        ...(receptionProcSe ? [{ id: 'procSe', label: `처리 상태: ${RECEPTION_STATUS_LABELS[receptionProcSe] ?? receptionProcSe}`, onClear: () => updateListState({ receptionProcSe: '', receptionPage: 1 }) }] : []),
      ];
  const recoveryActions: EmptyRecoveryAction[] = activeTab === 'list'
    ? (listAblYn ? [{ id: 'clear-ablYn', label: '전체 상태로 보기', onClick: () => updateListState({ listAblYn: '', listPage: 1 }) }] : [])
    : (receptionProcSe ? [{ id: 'clear-procSe', label: '전체 상태로 보기', onClick: () => updateListState({ receptionProcSe: '', receptionPage: 1 }) }] : []);
  const listEmptyMessage = listKeyword.trim()
    ? emptyResultMessage(listKeyword, INSTITUTION_EMPTY_MESSAGE)
    : hasListFilter
      ? '조건에 맞는 공공기관 코드가 없습니다.'
      : INSTITUTION_EMPTY_MESSAGE;
  const receptionEmptyMessage = receptionKeyword.trim()
    ? emptyResultMessage(receptionKeyword, RECEPTION_EMPTY_MESSAGE)
    : hasReceptionFilter
      ? '조건에 맞는 수신 내역이 없습니다.'
      : RECEPTION_EMPTY_MESSAGE;

  /**
   * 수신 내역을 '처리 완료'로 표시한다.
   *
   * [2026-08-28] 종전 문구는 '기관코드 원장에 반영합니다' 였다. **서버는 원장을 건드리지
   * 않는다** — `InstitutionCodeService.updateInstitutionCodeRecptn` 은 수신 로그 행의
   * `procSe` 만 완료로 바꾼다. 원장(`tb_inst_cd`)에 쓰는 경로는 애플리케이션에 없다 — 원장 행은
   * DB 직접 적재로만 들어온다(2026-10-07 배선된 적 없던 원장 쓰기 메서드를 걷었다).
   *
   * 그래서 이 버튼은 "반영했다"고 말하면서 원장을 그대로 두고 대기 신호만 지웠다 — 400 으로
   * 큰 소리를 내며 실패하던 것이 **조용한 성공**으로 바뀐 형태다. 실제 동작(수신 건을 처리
   * 완료로 표시)을 그대로 말하고, 원장 반영이 이 화면의 일이 아니라는 사실을 함께 밝힌다.
   *
   * 원장 반영 자체를 구현하지 않은 이유는 `chgSeCd`(변경구분) 의 값 도메인이 저장소 어디에도
   * 확정돼 있지 않기 때문이다 — 이 화면은 1/2/3 으로, 백엔드 테스트는 "I" 로 쓴다. 근거 없이
   * 해석하면 코어 데이터를 잘못 덮어쓴다(GAP-CODE-001).
   */
  const handleProcess = async (item: InstitutionCodeRecptn) => {
    // 확인 창도 잠금 안에 둔다 — 같은 틱에 두 번 눌러도 확인 창과 요청이 한 번만 나간다.
    await processFlight.runFor(item.receptionKey, async () => {
      // 기관명이 빈 수신 행도 있다(기관이 직접 적재) — 그때는 기관코드로 대상을 가리킨다. 처리는 수신 한 건(발생일자·기관코드·
      //   작업 번호)에 걸리므로, 같은 날 같은 기관의 대기 건이 여럿이어도 어느 건인지 문구로 확인하게 한다.
      const target = item.allInstNm ? `‘${item.allInstNm}’(코드 ${item.instCd})` : `코드 ${item.instCd}`;
      const ok = await confirm({
        title: '수신 내역 처리 완료',
        message: `${target}의 수신 건(발생 일자 ${item.ocrnYmd}, 작업 번호 ${item.jobSn})을 처리 완료로 표시합니다. 기관코드 원장은 이 동작으로 바뀌지 않으며, 표시 후에는 되돌릴 수 없습니다.`,
        confirmText: '처리 완료로 표시',
      });
      if (!ok) return;

      try {
        // 서버는 @RequestBody 를 요구한다. 종전에는 본문 없이 쿼리스트링으로 보내
        // 400(Required request body is missing)이 되어 이 버튼이 항상 실패했다.
        // 완료 구분값(procSe)은 서버가 정한다 — 클라이언트가 상태를 정하지 않는다.
        await codeAdminService.processInstitutionCodeRecptn({
          ocrnYmd: item.ocrnYmd,
          instCd: item.instCd,
          jobSn: item.jobSn,
        });
        toast('수신 내역을 처리 완료로 표시했습니다.', 'success');
        // 재조회로 행이 '완료'가 된 뒤에 잠금을 푼다 — 먼저 풀면 아직 '대기'로 보이는 단추를 다시 누를 수 있다.
        //   refetch 는 실패해도 던지지 않아(throwOnError 기본 false) 아래 실패 알림으로 새지 않는다.
        await receptionQuery.refetch();
      } catch {
        toast('처리 완료 표시 중 오류가 발생했습니다.', 'error');
      }
    });
  };

  const listColumns: Column<InstitutionCode>[] = [
    {
      header: '식별 코드',
      accessor: (item: InstitutionCode) => (
        <div className="flex items-center gap-2">
          <Building2 size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="font-mono text-[length:var(--font-size-body)] text-foreground">{item.instCd}</span>
        </div>
      ),
      className: 'w-40'
    },
    {
      header: '기관 명칭',
      accessor: (item: InstitutionCode) => (
        <span className="text-[length:var(--font-size-body)] font-medium text-foreground">{item.allInstNm}</span>
      ),
      className: ''
    },
    {
      header: '최하위 기관',
      accessor: (item: InstitutionCode) => (
        <span className="text-[length:var(--font-size-body)] text-muted-foreground">{item.lwtrkInstNm}</span>
      ),
      className: 'w-40'
    },
    {
      header: '연락처',
      accessor: (item: InstitutionCode) => (
        <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">{item.telno || '없음'}</span>
      ),
      className: 'w-32'
    },
    {
      header: '상태',
      accessor: (item: InstitutionCode) => (
        <span className={cn(
          "inline-flex w-fit items-center gap-1.5 rounded border px-1.5 py-0.5 text-xs",
          item.ablYn === '0'
            ? "border-success/40 bg-success/15 text-foreground"
            : "border-border bg-muted text-muted-foreground"
        )}>
          <span className={cn("size-1.5 rounded-full", item.ablYn === '0' ? "bg-success" : "bg-muted-foreground")} aria-hidden="true" />
          {/* 원장 값은 '0' 사용 중, '1' 폐지다. 그 밖의 값(빈 값 포함)을 폐지로 단정하지 않는다. */}
          {item.ablYn === '0' ? '사용 중' : item.ablYn === '1' ? '폐지' : '확인 필요'}
        </span>
      ),
      className: 'w-24'
    },
  ];

  const receptionColumns: Column<InstitutionCodeRecptn>[] = [
    {
      header: '발생 일자',
      accessor: (item: InstitutionCodeRecptn) => (
        <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">{item.ocrnYmd}</span>
      ),
      className: 'w-40'
    },
    {
      header: '식별 코드',
      accessor: (item: InstitutionCodeRecptn) => (
        <span className="font-mono text-[length:var(--font-size-body)] text-foreground">{item.instCd}</span>
      ),
      className: 'w-40'
    },
    {
      header: '작업 번호',
      accessor: (item: InstitutionCodeRecptn) => (
        <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">{item.jobSn}</span>
      ),
      className: 'w-24'
    },
    { header: '기관 명칭', accessor: (item) => <span className="text-[length:var(--font-size-body)] font-medium text-foreground">{item.allInstNm}</span> },
    {
      header: '변경 구분',
      accessor: (item: InstitutionCodeRecptn) => {
        const typeMap: Record<string, { label: string; color: string; icon: React.ReactNode }> = {
          '1': { label: '신규', color: 'bg-primary/15 text-foreground border-primary/20', icon: <Plus size={12} aria-hidden="true" /> },
          '2': { label: '수정', color: 'border-warning/40 bg-warning/15 text-foreground', icon: <RefreshCw size={12} aria-hidden="true" /> },
          '3': { label: '정제', color: 'border-destructive/40 bg-destructive/10 text-foreground', icon: <ShieldCheck size={12} aria-hidden="true" /> }
        };
        /*
          종전에는 알 수 없는 값을 전부 `typeMap['1']`(신규)로 떨어뜨렸다. `chgSeCd` 의 값
          도메인은 저장소 어디에도 확정돼 있지 않아(이 화면은 1/2/3, 백엔드 테스트는 "I"),
          그 폴백은 근거 없는 값을 실측값처럼 보이게 만든다. 모르는 값은 원문 그대로 보여 준다.
        */
        const config = typeMap[item.chgSeCd];
        if (!config) {
          return (
            <span className="inline-flex w-fit items-center gap-1.5 rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground">
              {item.chgSeCd || '구분 없음'}
            </span>
          );
        }
        return (
          <span className={cn("inline-flex w-fit items-center gap-1.5 rounded border px-1.5 py-0.5 text-xs", config.color)}>
            {config.icon}
            {config.label}
          </span>
        );
      },
      className: 'w-32'
    },
    {
      header: '상태',
      accessor: (item: InstitutionCodeRecptn) => (
        <span className={cn(
          "inline-flex w-fit items-center gap-1.5 rounded border px-1.5 py-0.5 text-xs text-foreground",
          item.procSe === '1'
            ? "border-success/40 bg-success/15"
            : "border-warning/40 bg-warning/15"
        )}>
          {item.procSe === '1' ? <CheckCircle2 size={12} aria-hidden="true" /> : <Clock size={12} aria-hidden="true" />}
          {item.procSe === '1' ? '완료' : '대기'}
        </span>
      ),
      className: 'w-24'
    },
    // 처리 권한이 없으면 관리 열을 두지 않는다 — 처리 상태(완료·대기)는 그대로 보인다.
    ...(canProcessReception ? [{
      header: '관리',
      accessor: (item: InstitutionCodeRecptn) => {
        if (item.procSe === '1') return null;
        const busy = processFlight.pendingKey === item.receptionKey;
        // 보이는 글자(진행 중 글자 포함)가 접근 이름 안에 그대로 들어 있어야 한다(WCAG 2.5.3).
        // 잠금은 disabled 가 아니라 aria-disabled 다 — 확인 창이 닫힐 때 초점을 이 단추로 되돌리므로 그동안에도 초점을 받을 수
        //   있어야 한다. 잠긴 동안 누른 것은 runFor 가 무시한다.
        return (
          <Button
            onClick={() => handleProcess(item)}
            aria-label={`${item.allInstNm || `코드 ${item.instCd}`} ${item.ocrnYmd} 작업 번호 ${item.jobSn} 수신 건 ${busy ? '처리 완료 표시 중…' : '처리 완료로 표시'}`}
            aria-disabled={processFlight.pending || undefined}
            aria-busy={busy}
            size="sm"
            className="gap-1.5 aria-disabled:opacity-50"
          >
            <MonitorCheck size={14} aria-hidden="true" /> {busy ? '처리 완료 표시 중…' : '처리 완료'}
          </Button>
        );
      },
      className: 'w-24 text-right'
    }] : []),
  ];

  /** 탭 전환 시 패널 DOM 은 하나만 존재하므로 aria-controls 대상 id 도 하나로 고정한다. */
  const panelId = 'institution-tabpanel';

  return (
    <WorkListPage
      title="공공기관 코드 관리"
      headingLevel={embedded ? 2 : 1}
      showBreadcrumb={!embedded}
      description={activeTab === 'list' ? '공공기관 코드 목록을 조회합니다.' : '기관코드 변동 수신 이력을 조회합니다.'}
      breadcrumbItems={[{ label: '시스템 관리' }, { label: '코드 관리' }, { label: '기관 코드' }]}
      filterStateKey="system-codes-institution"
      activeFilters={activeFilters}
      // 지금 탭의 조회가 받은 값(자리표시자 포함)이 없거나 실패하면 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={activeQuery.error || activeQuery.data === undefined ? undefined : total}
      navigation={
        /* 탭은 조회 대상 전환이라 주요 액션이 아닌 navigation 슬롯에 둔다. */
        <TabList aria-label="기관코드 화면 전환" className={SEGMENT_LIST_CLASS}>
          <Tab
            id="institution-tab-list"
            selected={activeTab === 'list'}
            aria-controls={panelId}
            onClick={() => handleTabChange('list')}
            className={segmentItemClass(activeTab === 'list')}>
            <Server size={14} aria-hidden="true" /> 기관 목록
          </Tab>
          <Tab
            id="institution-tab-reception"
            selected={activeTab === 'reception'}
            aria-controls={panelId}
            onClick={() => handleTabChange('reception')}
            className={segmentItemClass(activeTab === 'reception')}>
            <History size={14} aria-hidden="true" /> 수신 이력
          </Tab>
        </TabList>
      }
      filter={
        <KeywordFilter
          key={activeTab}
          label="기관명 · 코드"
          placeholder="기관명 또는 코드"
          value={keyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={handleKeywordChange}
          onReset={hasActiveFilter ? handleResetAll : undefined}
        >
          {activeTab === 'list' ? (
            <FilterSelect
              label="상태"
              id="institution-abl-filter"
              value={listAblYn}
              onChange={(event) => updateListState({ listAblYn: event.target.value, listPage: 1 })}
              className="w-full sm:w-36"
            >
              <option value="">전체 상태</option>
              <option value="0">사용 중</option>
              <option value="1">폐지</option>
            </FilterSelect>
          ) : (
            <FilterSelect
              label="처리 상태"
              id="institution-proc-filter"
              value={receptionProcSe}
              onChange={(event) => updateListState({ receptionProcSe: event.target.value, receptionPage: 1 })}
              className="w-full sm:w-40"
            >
              <option value="">전체 상태</option>
              <option value="0">대기</option>
              <option value="1">완료</option>
            </FilterSelect>
          )}
        </KeywordFilter>
      }
      toolbarActions={
        /*
          * [P1-6] 무동작 Export 버튼 → 동작 검증된 DataExportExcel(BOM 포함 CSV) 배선.
          * 서버 전량 반출이 아니라 현재 페이지 반출이며, 탭별 실제 컬럼을 헤더로 매핑한다.
          * 첫 조회 중·실패·이전 쪽 자리표시 데이터일 때는 잠근다(확인된 0건은 잠그지 않는다).
          */
        activeTab === 'list' ? (
          <DataExportExcel
            scope="page"
            data={listData}
            disabled={listQuery.isPlaceholderData || listQuery.data === undefined || listQuery.isError}
            headers={[
              { label: '기관코드', key: 'instCd' },
              { label: '기관명', key: 'allInstNm' },
              { label: '최하위기관', key: 'lwtrkInstNm' },
              { label: '연락처', key: 'telno' },
              { label: '폐지여부', key: 'ablYn' },
            ]}
            filename="기관코드"
            className="flex h-[var(--control-h-sm)] items-center gap-2 rounded-md border border-border px-3 text-xs font-bold text-muted-foreground transition-colors hover:text-primary disabled:opacity-40"
          />
        ) : (
          <DataExportExcel
            scope="page"
            data={receptionData}
            disabled={receptionQuery.isPlaceholderData || receptionQuery.data === undefined || receptionQuery.isError}
            headers={[
              { label: '발생일자', key: 'ocrnYmd' },
              { label: '기관코드', key: 'instCd' },
              { label: '작업번호', key: 'jobSn' },
              { label: '기관명', key: 'allInstNm' },
              { label: '변경구분', key: 'chgSeCd' },
              { label: '처리구분', key: 'procSe' },
            ]}
            filename="기관코드_수신이력"
            className="flex h-[var(--control-h-sm)] items-center gap-2 rounded-md border border-border px-3 text-xs font-bold text-muted-foreground transition-colors hover:text-primary disabled:opacity-40"
          />
        )
      }
    >
      <TabPanel
        id={panelId}
        aria-labelledby={activeTab === 'list' ? 'institution-tab-list' : 'institution-tab-reception'}
      >
        {activeTab === 'list' ? (
          <>
            <StandardDataTable<InstitutionCode>
              accessibleLabel="공공기관 코드 목록"
              columns={listColumns}
              data={listData}
              loading={listQuery.isPending}
              refreshing={listQuery.isPlaceholderData && listQuery.isFetching}
              error={listQuery.error}
              onRetry={() => listQuery.refetch()}
              keyField="instCd"
              emptyMessage={listEmptyMessage}
              pagination={{
                currentPage: page,
                totalPages: Math.max(Math.ceil(total / pageSize), 1),
                onPageChange: setActivePage,
                pageSize,
                onPageSizeChange: (size) => updateListState({ size, listPage: 1, receptionPage: 1 }),
              }}
            />
            {!listQuery.isPending && !listQuery.error && !isListClamping && listData.length === 0 && hasListFilter && (
              <EmptyRecoveryBar
                actions={recoveryActions}
                onResetAll={handleResetAll}
                focusTargetRef={searchInputRef}
                className="mt-3"
              />
            )}
          </>
        ) : (
          <>
            <StandardDataTable<InstitutionCodeRecptn>
              accessibleLabel="기관코드 수신 이력"
              columns={receptionColumns}
              data={receptionData}
              loading={receptionQuery.isPending}
              refreshing={receptionQuery.isPlaceholderData && receptionQuery.isFetching}
              error={receptionQuery.error}
              onRetry={() => receptionQuery.refetch()}
              keyField="receptionKey"
              emptyMessage={receptionEmptyMessage}
              pagination={{
                currentPage: page,
                totalPages: Math.max(Math.ceil(total / pageSize), 1),
                onPageChange: setActivePage,
                pageSize,
                onPageSizeChange: (size) => updateListState({ size, listPage: 1, receptionPage: 1 }),
              }}
            />
            {!receptionQuery.isPending && !receptionQuery.error && !isReceptionClamping && receptionData.length === 0 && hasReceptionFilter && (
              <EmptyRecoveryBar
                actions={recoveryActions}
                onResetAll={handleResetAll}
                focusTargetRef={searchInputRef}
                className="mt-3"
              />
            )}
          </>
        )}
      </TabPanel>
    </WorkListPage>
  );
}
