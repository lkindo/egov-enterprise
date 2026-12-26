'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, type Column } from '@/app/components/ui/standard-data-table';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import MasterDetailSample from './MasterDetailSample';
import ReportSample from './ReportSample';

/**
 * 업무 화면 패턴 갤러리 — 실재하는 archetype 셸의 참조 구현.
 *
 * 정본 스펙: docs/02-architecture/work-screen-grammar-catalog.md §5·§7.
 * 이 화면의 목적은 **시각 판단을 한 곳에 모으는 것**이다. 밀도·간격·문구를 화면마다 눈으로
 * 재발명하지 않도록, 카탈로그가 글로 규정한 문법이 실제로 어떻게 보이는지를 여기서만 확인한다.
 * 표본은 셸이 실재하는 archetype 만 둔다 — A1(이 파일), A2 + A3 인라인 편집(MasterDetailSample), A7(ReportSample).
 * 갤러리가 h1 을 갖고 표본 셸은 h2 로 넣는다(허브가 h1 을 가진 활성 패널과 같은 규칙).
 *
 * 데이터는 전부 정적 표본이다 — 서버·DB 를 타지 않으므로 실행 순서·시드 상태와
 * 무관하게 항상 같은 화면이 나온다(시각 회귀 기준선 후보 조건).
 * 죽은 버튼을 두지 않기 위해(G10) 조회·정렬·페이지당 건수·편집은 표본 위에서 실제로 동작하며,
 * 서버 계약이 필요한 내보내기는 이 갤러리의 범위가 아니라 아예 노출하지 않는다.
 */

interface SampleRequest {
  reqNo: string;
  title: string;
  dept: string;
  status: 'Y' | 'N' | 'R' | 'C';
  requestedAt: string;
  amount: number;
}

const SAMPLE_ROWS: SampleRequest[] = [
  { reqNo: 'RQ-2026-0012', title: '민원 처리 기한 연장 요청', dept: '민원지원과', status: 'R', requestedAt: '2026-08-21', amount: 3 },
  { reqNo: 'RQ-2026-0011', title: '공통코드 신규 등록 검토', dept: '정보화담당관', status: 'Y', requestedAt: '2026-08-21', amount: 12 },
  { reqNo: 'RQ-2026-0010', title: '부서 권한 재배정 협조', dept: '총무과', status: 'R', requestedAt: '2026-08-20', amount: 7 },
  { reqNo: 'RQ-2026-0009', title: '게시판 운영 정책 개정', dept: '홍보담당관', status: 'C', requestedAt: '2026-08-20', amount: 1 },
  { reqNo: 'RQ-2026-0008', title: '개인정보 처리방침 반영', dept: '감사담당관', status: 'Y', requestedAt: '2026-08-19', amount: 4 },
  { reqNo: 'RQ-2026-0007', title: '외부 연계 계정 회수', dept: '정보화담당관', status: 'N', requestedAt: '2026-08-19', amount: 22 },
  { reqNo: 'RQ-2026-0006', title: '설문 문항 승인 요청', dept: '기획예산과', status: 'C', requestedAt: '2026-08-18', amount: 9 },
  { reqNo: 'RQ-2026-0005', title: '보존기간 만료 자료 파기', dept: '기록물관리과', status: 'Y', requestedAt: '2026-08-18', amount: 156 },
  { reqNo: 'RQ-2026-0004', title: '야간 배치 작업 시간 조정', dept: '정보화담당관', status: 'R', requestedAt: '2026-08-17', amount: 2 },
  { reqNo: 'RQ-2026-0003', title: '민원 통계 산출 기준 변경', dept: '민원지원과', status: 'N', requestedAt: '2026-08-17', amount: 5 },
  { reqNo: 'RQ-2026-0002', title: '조직 개편 반영 부서 등록', dept: '총무과', status: 'C', requestedAt: '2026-08-16', amount: 18 },
  { reqNo: 'RQ-2026-0001', title: '접속 로그 보관 정책 검토', dept: '감사담당관', status: 'Y', requestedAt: '2026-08-16', amount: 31 },
];

const STATUS_OPTIONS = [
  { value: 'ALL', label: '전체' },
  { value: 'R', label: '대기' },
  { value: 'Y', label: '승인' },
  { value: 'N', label: '반려' },
  { value: 'C', label: '완료' },
];

/** 표 칸의 상태 표지는 연한 변형으로 그린다(badge.tsx). 이름은 위 조회 조건과 같다. */
const STATUS_BADGE: Record<SampleRequest['status'], { label: string; variant: BadgeVariant }> = {
  Y: { label: '승인', variant: 'success-soft' },
  N: { label: '반려', variant: 'destructive-soft' },
  R: { label: '대기', variant: 'info-soft' },
  C: { label: '완료', variant: 'muted' },
};

const columns: Column<SampleRequest>[] = [
  // G4 — 첫 열은 상세로 갈 수 있는 식별 정보다. 표본에는 상세 화면이 없으므로 링크 대신
  // 식별자만 두고, 실제 화면에서는 이 자리에 상세 링크가 들어간다는 사실을 문서로 남긴다.
  { header: '요청번호', accessor: 'reqNo', sortKey: 'reqNo', className: 'font-mono whitespace-nowrap' },
  { header: '제목', accessor: 'title', sortKey: 'title' },
  { header: '담당부서', accessor: 'dept', sortKey: 'dept' },
  { header: '상태', accessor: (item) => <Badge variant={STATUS_BADGE[item.status].variant} className="px-2.5 font-semibold">{STATUS_BADGE[item.status].label}</Badge> },
  { header: '요청일', accessor: 'requestedAt', sortKey: 'requestedAt', className: 'whitespace-nowrap' },
  // G6 — 양적 데이터는 우측 정렬한다.
  {
    header: '건수',
    accessor: (item) => item.amount.toLocaleString(),
    sortKey: 'amount',
    className: 'text-right tabular-nums',
  },
];

const DEPT_OPTIONS = Array.from(new Set(SAMPLE_ROWS.map((row) => row.dept)));

const DEFAULT_PAGE_SIZE = 10;

export default function PatternGalleryClient() {
  const deptSelectId = useId();
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [keyword, setKeyword] = useState('');
  const [resetToken, setResetToken] = useState(0);
  const [status, setStatus] = useState('ALL');
  const [dept, setDept] = useState('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const { draft, isDirty, updateDraft, resetDraft } = useFilterDraft({ status, dept });

  const filtered = useMemo(() => {
    const needle = keyword.trim();
    return SAMPLE_ROWS.filter((row) => {
      const matchesStatus = status === 'ALL' || row.status === status;
      const matchesDept = dept === 'ALL' || row.dept === dept;
      const matchesKeyword = needle === ''
        || row.title.includes(needle)
        || row.dept.includes(needle)
        || row.reqNo.includes(needle);
      return matchesStatus && matchesDept && matchesKeyword;
    });
  }, [keyword, status, dept]);

  const totalPages = Math.max(Math.ceil(filtered.length / pageSize), 1);
  const currentPage = Math.min(page, totalPages);
  const rows = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const applySearch = (nextKeyword: string) => {
    setKeyword(nextKeyword);
    setStatus(draft.status);
    setDept(draft.dept);
    setPage(1);
  };

  const resetSearch = () => {
    setKeyword('');
    setResetToken((prev) => prev + 1);
    setStatus('ALL');
    setDept('ALL');
    resetDraft({ status: 'ALL', dept: 'ALL' });
    setPageSize(DEFAULT_PAGE_SIZE);
    setPage(1);
  };

  const advancedAppliedCount = dept !== 'ALL' ? 1 : 0;
  const hasAnyFilter = Boolean(keyword.trim() || status !== 'ALL' || dept !== 'ALL');

  const activeFilters: ActiveFilterChip[] = [];
  if (status !== 'ALL') {
    const label = STATUS_OPTIONS.find((opt) => opt.value === status)?.label ?? status;
    activeFilters.push({
      id: 'status',
      label: `상태: ${label}`,
      onClear: () => {
        setStatus('ALL');
        setPage(1);
      },
    });
  }
  if (dept !== 'ALL') {
    activeFilters.push({
      id: 'dept',
      label: `담당부서: ${dept}`,
      onClear: () => {
        setDept('ALL');
        setPage(1);
      },
    });
  }
  if (keyword.trim()) {
    activeFilters.push({
      id: 'keyword',
      label: `검색어: ${keyword.trim()}`,
      onClear: () => {
        setKeyword('');
        setPage(1);
      },
    });
  }

  const recoveryActions: EmptyRecoveryAction[] = [];
  if (status !== 'ALL') {
    recoveryActions.push({
      id: 'clear-status',
      label: '전체 상태에서 찾기',
      onClick: () => {
        setStatus('ALL');
        setPage(1);
      },
    });
  }
  if (dept !== 'ALL') {
    recoveryActions.push({
      id: 'clear-dept',
      label: '전체 부서에서 찾기',
      onClick: () => {
        setDept('ALL');
        setPage(1);
      },
    });
  }

  return (
    <div className="space-y-10">
      <header className="space-y-2">
        <h1 className="text-xl font-bold tracking-tight text-foreground">업무 화면 패턴 갤러리</h1>
        <p className="text-[length:var(--font-size-body)] text-muted-foreground">
          A1 조회형 목록, A2 마스터-디테일과 A3 인라인 편집, A7 현황 + 원본 표를 실제 디자인 토큰과 셸로 보입니다.
        </p>
        <p
          role="note"
          className="rounded-md border border-border bg-muted/40 px-[var(--filter-pad)] py-2 text-[length:var(--font-size-body)] text-muted-foreground"
        >
          정적 표본 데이터로 동작하는 <strong className="font-semibold text-foreground">참조 화면</strong>입니다. 실제 업무
          데이터가 아니며, 조회·정렬·페이지당 건수·편집은 표본 위에서만 동작합니다. 규칙 정본은 저장소 문서
          <span className="font-mono"> docs/02-architecture/work-screen-grammar-catalog.md </span>
          입니다.
        </p>
      </header>

      <WorkListPage
        title="업무 요청 목록"
        headingLevel={2}
        description="A1 조회형 목록 archetype — 페이지 헤더 → 조회 조건 → 결과 툴바 → 표 순서를 고정합니다."
        filterStateKey="pattern-gallery-work-list"
        activeFilters={activeFilters}
        showBreadcrumb={false}
        totalCount={filtered.length}
        actions={
          <Button type="button" size="sm" variant="outline" onClick={resetSearch}>
            표본 초기화
          </Button>
        }
        filter={
          // G2 — 공용 KeywordFilter opt-in 하이브리드 바 표본(초안 알림·지우기·Esc·접이식 상세 조건).
          <KeywordFilter
            label="검색어"
            landmarkLabel="업무 요청 조회 조건"
            placeholder="제목·부서·요청번호"
            value={keyword}
            resetToken={resetToken}
            inputRef={keywordInputRef}
            onSearch={applySearch}
            onReset={resetSearch}
            clearable
            resetOnEscape
            showDraftNotice
            isDirty={isDirty}
            advancedAppliedCount={advancedAppliedCount}
            advanced={
              <div className="flex items-center gap-2">
                <label htmlFor={deptSelectId} className="whitespace-nowrap text-xs font-semibold text-foreground">
                  담당부서
                </label>
                <NativeSelect
                  id={deptSelectId}
                  value={draft.dept}
                  onChange={(event) => updateDraft({ dept: event.target.value })}
                >
                  <option value="ALL">전체 부서</option>
                  {DEPT_OPTIONS.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </NativeSelect>
              </div>
            }
          >
            <div className="w-full space-y-1 sm:w-44">
              <label htmlFor="pattern-gallery-status" className="text-[length:var(--font-size-body)] font-medium">
                상태
              </label>
              <Select
                value={draft.status}
                onValueChange={(value) => updateDraft({ status: value })}
              >
                <SelectTrigger id="pattern-gallery-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </KeywordFilter>
        }
      >
        <div className="space-y-3">
          <StandardDataTable<SampleRequest>
            accessibleLabel="업무 요청 표본 목록"
            columns={columns}
            data={rows}
            keyField="reqNo"
            emptyMessage={emptyResultMessage(
              keyword,
              hasAnyFilter ? '조회 조건에 맞는 요청이 없습니다.' : '등록된 요청이 없습니다.',
            )}
            stickyHeader
            rowTestId="pattern-gallery-row"
            pagination={{
              currentPage,
              totalPages,
              onPageChange: setPage,
              pageSize,
              onPageSizeChange: (size) => {
                setPageSize(size);
                setPage(1);
              },
              pageSizeOptions: [10, 20, 50],
            }}
          />
          {filtered.length === 0 && hasAnyFilter && (
            <EmptyRecoveryBar
              actions={recoveryActions}
              onResetAll={resetSearch}
              focusTargetRef={keywordInputRef}
            />
          )}
        </div>
      </WorkListPage>

      <MasterDetailSample />

      <ReportSample />
    </div>
  );
}
