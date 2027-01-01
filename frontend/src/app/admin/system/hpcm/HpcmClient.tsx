'use client';

import { useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { helpKeys } from '@/queries/help-keys';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { hpcmAdminService, Hpcm } from '@/services/foundation/system/HpcmAdminService';
import { Plus, BookOpen, ShieldCheck, Edit2, Trash2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/app/components/ui/toast';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { z } from 'zod';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormErrorSummary,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import dynamic from 'next/dynamic';

const StandardModal = dynamic(() => import('@/app/components/ui/standard-modal').then(mod => mod.StandardModal), { ssr: false });

import { HpcmDtoSchema } from '@/types/generated-zod';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { failureMessage } from '@/lib/safe-error-log';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 페이지 하나만 읽는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const LIST_PARAM_KEYS = ['page'] as const;

/** 물리 컬럼 상한(tb_hlp_info.hlp_expln varchar(4000), V2_19). 생성 계약의 65535 가 아니다. */
const HLP_EXPLN_MAX = 4000;

export const hpcmSchema = HpcmDtoSchema.extend({
  hlpSeCd: HpcmDtoSchema.shape.hlpSeCd
    .trim()
    .min(1, '분류 구분을 입력해 주세요.')
    .max(3, '분류 구분은 최대 3자까지 입력할 수 있습니다.'),
  hlpDfn: HpcmDtoSchema.shape.hlpDfn
    .trim()
    .min(1, '도움말 명칭을 입력해 주세요.')
    .max(1000, '도움말 명칭은 최대 1,000자까지 입력할 수 있습니다.'),
  /*
    ⚠ 생성 계약은 65,535 자를 허용하지만 **물리 컬럼은 varchar(4000)** 이다
    (V2_19 가 text→varchar(4000) 로 좁혔고, Hpcm 엔티티도 length=4000 이다).
    즉 4,001~65,535 자는 화면 검증과 서버 DTO 검증(@Size(max=65535))을 모두 통과한 뒤
    **DB 에서 죽는다** — 사용자는 일반 오류만 보고 쓴 글을 잃는다.

    이 화면이 그 값을 만들지 못하게 물리 한계로 조인다. 근본 수정은 HpcmDto 의
    @Size 를 4000 으로 낮추는 것인데, 그러면 api-docs.json 재생성(서버 기동 필요)과
    codegen 이 같은 변경에 딸려 오므로 별건으로 분리했다.
  */
  hlpExpln: HpcmDtoSchema.shape.hlpExpln
    .trim()
    .min(1, '도움말 상세 설명을 입력해 주세요.')
    .max(HLP_EXPLN_MAX, `도움말 상세 설명은 최대 ${HLP_EXPLN_MAX.toLocaleString()}자까지 입력할 수 있습니다.`),
});

const HPCM_FORM_LABELS = {
  hlpSeCd: '분류 구분',
  hlpDfn: '도움말 명칭',
  hlpExpln: '도움말 상세 설명',
};

type HpcmFormValues = z.infer<typeof hpcmSchema>;

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
const HPCM_LIST_DEFAULTS = { keyword: '', pageUnit: DEFAULT_PAGE_SIZE };

/**
 * 목록 정렬 키.
 *
 * 서버의 `findByHlpDfnContaining(keyword, pageable)` 은 파생 질의라 **Sort 를 주지 않으면 순서가
 * 정해지지 않는다** — 그 상태로 페이징을 붙이면 2페이지에서 1페이지 행이 되풀이되거나 빠질 수
 * 있다. 페이저를 다는 것과 정렬을 고정하는 것은 같은 변경이어야 한다.
 *
 * `hlpSn` 은 IDENTITY PK 라 유일하고 단조 증가하므로, 내림차순이 곧 최신순이면서 동률이 없다.
 * (`crtDt` 는 동률 가능성이 남는다.) 서버 기본값(`@PageableDefault`)을 바꾸면 api-docs 의 sort
 * default 까지 바뀌어 재생성·codegen 이 딸려 오는데, 이 엔드포인트의 소비자는 이 화면뿐이라
 * 화면이 명시해 보내는 쪽을 택했다.
 */
const LIST_SORT = 'hlpSn,DESC';

export default function HpcmClient({
  initialData,
  fetchError = null,
}: {
  initialData: { list: Hpcm[]; total?: number; totalPage?: number };
  /** 서버 컴포넌트의 첫 조회가 실패한 사유(성공 시 null). 빈 목록 위장을 막는다. */
  fetchError?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 조회 권한(HELP_READ)만으로 들어온 사람은 종전에 눌러 본 뒤에야 403 을 만났다(표시 판정일 뿐, 서버 인가는 그대로다).
  const { user } = useAuth();
  const canCreateHelp = canPermission(user, 'HELP_CREATE');
  const canUpdateHelp = canPermission(user, 'HELP_UPDATE');
  const canDeleteHelp = canPermission(user, 'HELP_DELETE');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [mode, setMode] = useState<'create' | 'edit'>('create');
  const [editingSn, setEditingSn] = useState<number | null>(null);
  const [editingVersion, setEditingVersion] = useState<number | undefined>(undefined);
  const [savePending, setSavePending] = useState(false);
  const savingRef = useRef(false);
  const deletingRef = useRef(false);
  const [deletingSn, setDeletingSn] = useState<number | null>(null);

  const [listState, updateListState] = useSessionListState('system-hpcm', HPCM_LIST_DEFAULTS);
  const keyword = listState.keyword;
  const pageSize = (PAGE_SIZE_OPTIONS as readonly number[]).includes(listState.pageUnit)
    ? listState.pageUnit
    : DEFAULT_PAGE_SIZE;
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState(() => {
    const raw = Number(searchParams.get('page'));
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  });

  /** 페이지는 URL 에 반영한다 — 새로고침·뒤로가기로 보던 페이지가 복원된다. */
  const goToPage = useCallback((next: number) => {
    setPage(next);
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const hpcmQuery = useQuery({
    queryKey: ['admin-hpcm', keyword, page, pageSize],
    // 서버는 1부터 세는 page 를 읽는다(ADR-0036).
    queryFn: () => hpcmAdminService.getHpcmList({
      keyword: keyword || undefined,
      page,
      size: pageSize,
      sort: LIST_SORT,
    }),
    // 첫 페이지·무검색·서버 렌더와 같은 쪽당 건수(page.tsx 가 10건을 가져온다)일 때만 서버 렌더
    // 결과를 재사용한다. 크기가 다르면 10건짜리 선채움이 새 키에 신선한 값으로 남아 11번째 행부터
    // 다시 조회하지 않는다. 조회가 실패했으면 재사용하지 않는다 — 실패를 빈 목록으로 굳히면
    // 화면이 '없음'이라고 거짓말한다.
    //
    // totalPage 를 빠뜨리면 안 된다 — 없으면 아래 페이저가 `|| 1` 로 떨어져 42건이 있어도
    // "1페이지" 로 보이고, 2페이지로 가는 길이 서버 렌더 직후에만 사라진다.
    initialData: (page === 1 && pageSize === 10 && !keyword && !fetchError)
      ? {
          list: initialData.list,
          page: 1,
          size: pageSize,
          total: initialData.total ?? initialData.list.length,
          totalPage: initialData.totalPage
            ?? Math.max(1, Math.ceil((initialData.total ?? initialData.list.length) / pageSize)),
        }
      : undefined,
  });
  const { data, isPending: isListPending, isError, error, refetch, isFetching, isPlaceholderData } = hpcmQuery;
  const isClamping = useQueryPageClamp({
    query: hpcmQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => ['admin-hpcm', keyword, targetPage, pageSize] as const,
    onPageChange: goToPage,
  });

  const hpcmList = data?.list ?? [];
  // 서버 렌더의 실패는 화면이 다시 조회해 결과를 얻기 전까지만 쓴다 — 계속 앞세우면 다시 불러온 목록 위에 오류가 남는다.
  const listError = isError
    ? (error as Error)
    : (data === undefined && !isListPending && fetchError ? new Error(fetchError) : null);
  const isWritePending = savePending || deletingSn !== null;
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ keyword: '' });
    goToPage(1);
  };
  const activeFilters: ActiveFilterChip[] = keyword
    ? [{ id: 'keyword', label: `도움말 명칭: ${keyword}`, onClear: handleResetAll }]
    : [];
  const showRecovery = !isListPending && !isClamping && !isPlaceholderData && !listError
    && data !== undefined && hpcmList.length === 0 && keyword !== '';

  const form = useAppForm(hpcmSchema, {
    defaultValues: {
      hlpSeCd: '',
      hlpDfn: '',
      hlpExpln: '',
    }
  });

  const openCreate = () => {
    if (isWritePending) return;
    setMode('create');
    setEditingSn(null);
    setEditingVersion(undefined);
    form.reset({ hlpSeCd: '', hlpDfn: '', hlpExpln: '' });
    setIsModalOpen(true);
  };

  const openEdit = (item: Hpcm) => {
    if (isWritePending || item.hlpSn === undefined) return;
    setMode('edit');
    setEditingSn(item.hlpSn);
    setEditingVersion(item.version);
    form.reset({
      hlpSeCd: item.hlpSeCd ?? '',
      hlpDfn: item.hlpDfn ?? '',
      hlpExpln: item.hlpExpln ?? '',
    });
    setIsModalOpen(true);
  };

  const onSubmit = async (values: HpcmFormValues) => {
    if (savingRef.current || deletingRef.current) return;
    savingRef.current = true;
    setSavePending(true);
    try {
      if (mode === 'edit' && editingSn !== null) {
        await hpcmAdminService.updateHpcm(editingSn, {
          ...values,
          hlpSn: editingSn,
          ...(editingVersion !== undefined ? { version: editingVersion } : {}),
        });
        toast('도움말 콘텐츠를 수정했습니다.', 'success');
      } else {
        await hpcmAdminService.createHpcm(values);
        toast('도움말 콘텐츠가 등록되었습니다.', 'success');
      }
      setIsModalOpen(false);
      form.reset();
      await Promise.all([
        refetch(),
        queryClient.invalidateQueries({ queryKey: helpKeys.listRoot }),
      ]);
    } catch (error: unknown) {
      // 다른 관리자가 먼저 고쳤다(409). 목록을 다시 읽어, 창을 닫고 다시 열면 지금 버전으로 고칠 수 있게 한다. 입력은 창에 둔다.
      if (isConflictError(error)) void refetch();
      if (!form.applyServerErrors(error)) {
        toast(
          mode === 'edit'
            ? '도움말 수정 중 오류가 발생했습니다. 입력값은 유지됩니다.'
            : '도움말 등록 중 오류가 발생했습니다. 입력값은 유지됩니다.',
          'error',
        );
      }
    } finally {
      savingRef.current = false;
      setSavePending(false);
    }
  };

  const handleDelete = async (item: Hpcm) => {
    if (item.hlpSn === undefined || savingRef.current || deletingRef.current) return;
    const { version } = item;
    if (typeof version !== 'number') {
      toast('도움말 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      return;
    }
    deletingRef.current = true;
    setDeletingSn(item.hlpSn);
    try {
      // 무엇을 지우는지 이름으로 밝힌다 — 되돌릴 수 없는 동작이다.
      const ok = await confirm({
        title: '도움말 삭제',
        message: `'${item.hlpDfn}' 도움말을 삭제합니다. 되돌릴 수 없습니다. 계속하시겠습니까?`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;

      await hpcmAdminService.deleteHpcm(item.hlpSn, version);
      toast(`'${item.hlpDfn}' 도움말을 삭제했습니다.`, 'success');
      await Promise.all([
        refetch(),
        queryClient.invalidateQueries({ queryKey: helpKeys.listRoot }),
      ]);
    } catch (error: unknown) {
      if (isConflictError(error)) void refetch();
      toast(failureMessage(error, '도움말을 삭제하지 못했습니다.'), 'error');
    } finally {
      deletingRef.current = false;
      setDeletingSn(null);
    }
  };

  const closeModal = () => {
    if (!savingRef.current) setIsModalOpen(false);
  };

  const columns: Column<Hpcm>[] = [
    {
      header: '콘텐츠 설명',
      accessor: (item) => (
        <div className="flex items-center gap-3 py-1">
          <BookOpen size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="flex min-w-0 flex-col gap-1 text-left">
            <span className="w-fit rounded border border-border bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
              {item.hlpSeCd || 'SYSTEM'}
            </span>
            <span className="font-semibold leading-snug text-foreground">{item.hlpDfn}</span>
          </div>
        </div>
      )
    },
    {
      header: 'ID / 레퍼런스',
      accessor: (item) => (
        <span className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
          SN: {item.hlpSn}
        </span>
      ),
      className: 'w-40'
    },
    {
      header: '요약 설명',
      accessor: (item) => (
        <p className="text-sm text-muted-foreground font-medium line-clamp-1 max-w-md">
          {/* 이제 이 값은 화면에서 고칠 수 있다 — '아카이브' 같은 다른 도메인 어휘를 쓰지 않는다. */}
          {item.hlpExpln || '설명 없음'}
        </p>
      )
    },
    // 수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
    ...(canUpdateHelp || canDeleteHelp ? [{
      header: '관리',
      className: 'text-right w-40',
      accessor: (item: Hpcm) => (
        <div className="flex items-center gap-2 justify-end">
          {/* 아이콘 전용 버튼은 스크린리더에서 전부 '버튼'으로 읽힌다 → 대상명을 접근명에 넣는다. */}
          {canUpdateHelp && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${item.hlpDfn} 수정`}
            disabled={isWritePending}
            onClick={() => openEdit(item)}
            className="rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/5 transition-all"
          >
            <Edit2 size={16} aria-hidden="true" />
          </Button>
          )}
          {canDeleteHelp && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${item.hlpDfn} ${deletingSn === item.hlpSn ? '삭제 중…' : '삭제'}`}
            aria-busy={deletingSn === item.hlpSn || undefined}
            disabled={isWritePending}
            onClick={() => { void handleDelete(item); }}
            className="rounded-lg text-destructive-emphasis hover:bg-destructive/10 transition-all"
          >
            {deletingSn === item.hlpSn
              ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              : <Trash2 size={16} aria-hidden="true" />}
          </Button>
          )}
        </div>
      )
    }] : []),
  ];

  return (
    <WorkListPage
      title="도움말 콘텐츠 관리(HPCM)"
      description="시스템 가이드와 도움말 콘텐츠를 등록·관리합니다. 등록한 도움말은 로그인한 사용자 누구나 도움말 화면의 도움말 탭에서 읽습니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '콘텐츠 운영' }, { label: '도움말 콘텐츠 관리' }]}
      filterStateKey="system-hpcm"
      activeFilters={activeFilters}
      // 종전에는 현재 페이지의 행 수(항상 10)를 총건수로 내놨다. 서버가 주는 전체 건수를 쓴다.
      totalCount={listError ? undefined : data?.total}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            aria-label="도움말 목록 새로고침"
            onClick={() => { void refetch(); }}
            className="gap-2"
          >
            <Loader2 size={16} className={isFetching ? 'animate-spin' : undefined} aria-hidden="true" />
            새로고침
          </Button>
          {canCreateHelp && (
          <Button size="sm" disabled={isWritePending} onClick={openCreate} className="gap-2">
            <Plus size={16} aria-hidden="true" /> 콘텐츠 등록
          </Button>
          )}
        </>
      }
      filter={
        // 서버는 hlpDfn(도움말 명칭)만 검색한다 — 라벨이 그 범위를 그대로 말한다(카탈로그 G15).
        <KeywordFilter
          label="도움말 명칭"
          searchHint="도움말 명칭에서 대소문자를 구분해 검색합니다."
          placeholder="도움말 명칭으로 검색"
          value={keyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => { updateListState({ keyword: next }); goToPage(1); }}
          onReset={handleResetAll}
        />
      }
    >
      <StandardDataTable<Hpcm>
        accessibleLabel="도움말 콘텐츠 목록"
        columns={columns}
        data={hpcmList}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && isFetching}
        error={listError}
        onRetry={() => { void refetch(); }}
        keyField="hlpSn"
        emptyMessage={emptyResultMessage(keyword, '등록된 도움말 콘텐츠가 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage || 1,
          pageSize,
          pageSizeOptions: [...PAGE_SIZE_OPTIONS],
          onPageSizeChange: (size) => { updateListState({ pageUnit: size }); goToPage(1); },
          onPageChange: goToPage,
        }}
      />
      {showRecovery && (
        <EmptyRecoveryBar
          className="mt-3"
          focusTargetRef={searchInputRef}
          onResetAll={handleResetAll}
        />
      )}

      <StandardModal
        isOpen={isModalOpen}
        onClose={closeModal}
        title={mode === 'edit' ? '도움말 콘텐츠 수정' : '도움말 콘텐츠 등록'}
        maxWidth="xl"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="outline" type="button" disabled={savePending} onClick={closeModal}>취소</Button>
            <Button
              type="submit"
              form="hpcm-create-form"
              disabled={savePending}
              aria-busy={savePending || undefined}
              className="gap-2"
            >
              <ShieldCheck size={16} aria-hidden="true" />
              {savePending
                ? (mode === 'edit' ? '수정 중…' : '등록 중…')
                : (mode === 'edit' ? '수정 저장' : '최종 등록')}
            </Button>
          </div>
        }
      >
        <Form {...form}>
          <form id="hpcm-create-form" onSubmit={(event) => { void form.handleSubmit(onSubmit)(event); }} className="space-y-6 pt-4 text-left" noValidate>
            <FormErrorSummary labels={HPCM_FORM_LABELS} onNavigate={form.focusError} />
            <ShadcnFormField
              control={form.control}
              name="hlpSeCd"
              required
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormLabel className="text-sm font-bold text-foreground">분류 구분</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={3} placeholder="예: BBS" />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="hlpDfn"
              required
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormLabel className="text-sm font-bold text-foreground">도움말 명칭</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={1000} placeholder="도움말 명칭" />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="hlpExpln"
              required
              render={({ field }) => (
                <FormItem className="space-y-2">
                  <FormLabel className="text-sm font-bold text-foreground">도움말 상세 설명</FormLabel>
                  <FormControl>
                    <textarea
                      {...field}
                      maxLength={4000}
                      placeholder="도움말 상세 설명"
                      className="w-full min-h-[160px] rounded-lg border border-input bg-muted/40 p-4 focus:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden transition-all resize-y"
                    />
                  </FormControl>
                  <FormMessage className="text-xs font-bold text-destructive-emphasis" />
                </FormItem>
              )}
            />
          </form>
        </Form>
      </StandardModal>
    </WorkListPage>
  );
}
