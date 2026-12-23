'use client';

import { useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { helpKeys } from '@/queries/help-keys';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { WorkListPage } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { manualAdminService, ManualDto } from '@/services/foundation/user/ManualAdminService';
import { PageResponse } from '@/types/foundation/system';
import { Plus,
  RefreshCcw,
  FileText,
  Trash2,
  Loader2,
  Edit2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { manualSchema } from './manual-form-validation';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormErrorSummary,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { z } from 'zod';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { failureMessage } from '@/lib/safe-error-log';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 페이지 하나만 읽는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const LIST_PARAM_KEYS = ['page'] as const;

const manualValidationLabels: Record<string, string> = {
  onlnMnlNm: '매뉴얼 명칭',
  onlnMnlSeCd: '매뉴얼 구분 코드',
  onlnMnlDfn: '리소스 경로',
  onlnMnlExpln: '상세 설명',
};

/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않는다. */
const DEFAULT_PAGE_SIZE = 10;

export default function ManualAdminClient({
  initialManuals
}: {
  /** 서버 프리페치 결과. 실패 시 null 이며, 그때는 클라이언트 쿼리가 실패를 그대로 노출한다. */
  initialManuals: PageResponse<ManualDto> | null
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 조회 권한(HELP_READ)만으로 들어온 사람은 종전에 눌러 본 뒤에야 403 을 만났다(표시 판정일 뿐, 서버 인가는 그대로다).
  const { user } = useAuth();
  const canCreateManual = canPermission(user, 'HELP_CREATE');
  const canUpdateManual = canPermission(user, 'HELP_UPDATE');
  const canDeleteManual = canPermission(user, 'HELP_DELETE');

  const [isSaving, setIsSaving] = useState(false);
  const savePendingRef = useRef(false);
  const deletePendingRef = useRef(false);
  const [deletingManualId, setDeletingManualId] = useState<number | null>(null);
  /** [2026-09-26 DIP C9] 검색어는 `조회`/Enter 로 적용된 값이다(카탈로그 G2). 종전에는 타이핑을 디바운스해 조회했다. */
  const [searchKeyword, setSearchKeyword] = useState('');

  const [page, setPage] = useState(() => {
    const raw = Number(searchParams.get('page'));
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  });
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [mode, setMode] = useState<'create' | 'edit'>('create');
  const [editingVersion, setEditingVersion] = useState<number | undefined>(undefined);

  /** 페이지는 URL 에 반영한다 — 새로고침·공유·뒤로가기 복원(감사 P1-7). 검색어는 넣지 않는다. */
  const goToPage = useCallback((next: number) => {
    setPage(next);
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const { data, isPending: isListPending, isError, error, refetch, isFetching, isPlaceholderData } = useQuery({
    queryKey: ['admin-manuals', searchKeyword, page, pageSize],
    // 서버는 1부터 세는 page 를 읽는다(ADR-0036).
    queryFn: () => manualAdminService.getManualList({
      keyword: searchKeyword || undefined,
      page,
      size: pageSize,
    }),
    // SSR 프리페치 결과는 검색어 없는 1페이지, 프리페치와 같은 쪽당 건수(page.tsx 10건)에 한해서만 초기값으로 쓴다.
    // 크기가 다른 키에 넣으면 그 값이 신선한 동안 다시 조회하지 않아 더 고른 행이 보이지 않는다.
    initialData: (page === 1 && pageSize === 10 && !searchKeyword) ? (initialManuals ?? undefined) : undefined,
  });

  const manuals = data?.list ?? [];

  const form = useAppForm<typeof manualSchema>(manualSchema, {
    defaultValues: {
      onlnMnlSn: undefined,
      onlnMnlNm: '',
      onlnMnlExpln: '',
      onlnMnlDfn: '',
      onlnMnlSeCd: 'GNR'
    }
  });

  const handleOpenAdd = () => {
    if (savePendingRef.current || deletePendingRef.current) return;
    setMode('create');
    setEditingVersion(undefined);
    form.reset({ onlnMnlSn: undefined, onlnMnlNm: '', onlnMnlExpln: '', onlnMnlDfn: '', onlnMnlSeCd: 'GNR' });
    setIsFormOpen(true);
  };

  const handleOpenEdit = (manual: ManualDto) => {
    if (savePendingRef.current || deletePendingRef.current) return;
    setMode('edit');
    setEditingVersion(manual.version);
    form.reset({
      onlnMnlSn: manual.onlnMnlSn,
      onlnMnlNm: manual.onlnMnlNm || '',
      onlnMnlExpln: manual.onlnMnlExpln || '',
      onlnMnlDfn: manual.onlnMnlDfn || '',
      onlnMnlSeCd: manual.onlnMnlSeCd || 'GNR'
    });
    setIsFormOpen(true);
  };

  const handleFormOpenChange = (open: boolean) => {
    if (savePendingRef.current || deletePendingRef.current) return;
    setIsFormOpen(open);
  };

  // [2026-10-01] 폼에 입력이 있으면 Esc·배경·X 닫기 전에 확인한다(StandardModal 과 같은 보호).
  const unsavedGuard = useUnsavedCloseGuard({ isOpen: isFormOpen, onClose: () => handleFormOpenChange(false) });

  const onFormSubmit = async (values: z.infer<typeof manualSchema>) => {
    if (savePendingRef.current || deletePendingRef.current) return;
    savePendingRef.current = true;
    setIsSaving(true);
    // 스키마는 설명·경로를 optional 로 두지만 ManualDto 계약은 필수다 —
    // 캐스팅으로 덮지 않고 빈 문자열로 정규화해 실제 계약을 맞춘다.
    const payload: ManualDto = {
      onlnMnlNm: values.onlnMnlNm,
      onlnMnlSeCd: values.onlnMnlSeCd,
      onlnMnlDfn: values.onlnMnlDfn ?? '',
      onlnMnlExpln: values.onlnMnlExpln ?? '',
    };
    try {
      if (mode === 'create') {
        await manualAdminService.createManual(payload);
        toast('새 매뉴얼을 등록했습니다.', 'success');
      } else {
        await manualAdminService.updateManual(values.onlnMnlSn!, {
          ...payload,
          onlnMnlSn: values.onlnMnlSn,
          ...(editingVersion !== undefined ? { version: editingVersion } : {}),
        });
        toast('매뉴얼 정보를 수정했습니다.', 'success');
      }
      setIsFormOpen(false);
      refetch();
      void queryClient.invalidateQueries({ queryKey: helpKeys.listRoot });
    } catch (err) {
      // 다른 관리자가 먼저 고쳤다(409). 목록을 다시 읽어, 창을 닫고 다시 열면 지금 버전으로 고칠 수 있게 한다. 입력은 창에 둔다.
      if (isConflictError(err)) void refetch();
      if (!form.applyServerErrors(err)) {
        toast(extractErrorMessage(err, '저장에 실패했습니다.'), 'error');
      }
    } finally {
      savePendingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleDelete = async (manual: ManualDto) => {
    if (!manual.onlnMnlSn || savePendingRef.current || deletePendingRef.current) return;
    deletePendingRef.current = true;
    const manualId = manual.onlnMnlSn;
    setDeletingManualId(manualId);

    try {
      // native confirm 은 대상이 무엇인지 알려주지 않는다 → useConfirm + 대상명 노출(감사 P1-9).
      const ok = await confirm({
        title: '매뉴얼 삭제',
        message: `'${manual.onlnMnlNm}' 매뉴얼을 삭제합니다. 되돌릴 수 없습니다. 계속하시겠습니까?`,
        variant: 'destructive',
        confirmText: '삭제',
      });
      if (!ok) return;

      await manualAdminService.deleteManual(manualId);
      toast(`'${manual.onlnMnlNm}' 매뉴얼을 삭제했습니다.`, 'success');
      refetch();
      void queryClient.invalidateQueries({ queryKey: helpKeys.listRoot });
    } catch (err) {
      toast(failureMessage(err, '삭제에 실패했습니다.'), 'error');
    } finally {
      deletePendingRef.current = false;
      setDeletingManualId(null);
    }
  };

  const isWritePending = isSaving || deletingManualId !== null;

  const columns: Column<ManualDto>[] = [
    {
      header: '매뉴얼 명칭',
      accessor: (item: ManualDto) => (
        <div className="flex items-center gap-4 py-2">
          <div className="w-10 h-10 rounded-lg bg-primary/5 flex items-center justify-center text-primary border border-primary/10 shadow-inner">
            <FileText size={18} aria-hidden="true" />
          </div>
          <div className="flex flex-col text-left">
            <span className="font-bold text-foreground tracking-tighter">
              {item.onlnMnlNm}
            </span>
            <span className="text-xs font-bold text-muted-foreground mt-1 tracking-widest">
              SN: {item.onlnMnlSn}
            </span>
          </div>
        </div>
      )
    },
    {
      header: '설명',
      accessor: (item: ManualDto) => (
        <div className="max-w-[300px] truncate font-medium text-muted-foreground text-left">
          {item.onlnMnlExpln || '-'}
        </div>
      )
    },
    {
      header: '경로',
      accessor: (item: ManualDto) => (
        <div className="flex items-center gap-2 font-mono text-xs text-foreground bg-primary/5 px-3 py-1 rounded-lg border border-primary/10 w-fit">
          <FileText size={12} aria-hidden="true" />
          {item.onlnMnlDfn || '-'}
        </div>
      )
    },
    // 수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
    ...(canUpdateManual || canDeleteManual ? [{
      header: '관리',
      accessor: (item: ManualDto) => (
        <div className="flex items-center gap-2 justify-end">
          {/* 아이콘 전용 버튼은 스크린리더에서 전부 '버튼'으로 읽혀 오조작을 부른다 → 대상명 포함 접근명(감사 P1-10). */}
          {canUpdateManual && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${item.onlnMnlNm} 수정`}
            disabled={isWritePending}
            onClick={() => handleOpenEdit(item)}
            className="rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/5 transition-all"
          >
            <Edit2 size={16} aria-hidden="true" />
          </Button>
          )}
          {canDeleteManual && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${item.onlnMnlNm} ${deletingManualId === item.onlnMnlSn ? '삭제 중…' : '삭제'}`}
            aria-busy={deletingManualId === item.onlnMnlSn || undefined}
            disabled={isWritePending}
            onClick={() => handleDelete(item)}
            // palette-frozen: text-rose-400 text-rose-600 bg-rose-500/10 -- 동결 부채: 시맨틱 토큰 이행 전(종전 색 동결표 승계)
            className="rounded-lg text-rose-400 hover:text-rose-600 hover:bg-rose-500/10 transition-all"
          >
            {deletingManualId === item.onlnMnlSn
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
      title="온라인 매뉴얼 관리"
      description="온라인 매뉴얼 항목을 등록·관리합니다. 등록한 매뉴얼은 로그인한 사용자 누구나 도움말 화면의 온라인 매뉴얼 탭에서 읽습니다."
      breadcrumbItems={[{ label: '소통·지식' }, { label: '온라인 매뉴얼 관리' }]}
      filterStateKey="uss-online-manual"
      totalCount={isError ? undefined : data?.total}
      actions={
        <>
          <Button
            onClick={() => refetch()}
            variant="outline"
            size="sm"
            aria-label="매뉴얼 목록 새로고침"
            className="gap-2"
          >
            <RefreshCcw size={16} className={cn(isFetching && "animate-spin")} aria-hidden="true" />
            새로고침
          </Button>
          {canCreateManual && (
          <Button size="sm" disabled={isWritePending} onClick={handleOpenAdd} className="gap-2">
            <Plus size={16} aria-hidden="true" /> 새 매뉴얼 등록
          </Button>
          )}
        </>
      }
      filter={
        // 검색 시 1페이지로 되돌린다 — 3페이지에서 검색하면 빈 화면이 되던 결함(감사 P1-8).
        <KeywordFilter
          label="매뉴얼 명"
          placeholder="매뉴얼 검색"
          value={searchKeyword}
          onSearch={(next) => {
            setSearchKeyword(next);
            if (page !== 1) goToPage(1);
          }}
        />
      }
    >
      <StandardDataTable<ManualDto>
        accessibleLabel="온라인 매뉴얼 목록"
        columns={columns}
        data={manuals}
        loading={isListPending}
        refreshing={isPlaceholderData && isFetching}
        error={isError ? (error as Error) : null}
        onRetry={() => refetch()}
        keyField="onlnMnlSn"
        emptyMessage={emptyResultMessage(searchKeyword, '등록된 매뉴얼이 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: data?.totalPage || 1,
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize,
          onPageSizeChange: (size) => { setPageSize(size); goToPage(1); },
          onPageChange: goToPage,
        }}
      />


      <Dialog open={isFormOpen} onOpenChange={(open) => { if (open) handleFormOpenChange(true); else unsavedGuard.requestClose(); }}>
        <DialogContent onInputCapture={unsavedGuard.trackInput} onChangeCapture={unsavedGuard.trackInput} className="sm:max-w-[500px] max-h-[90vh] overflow-y-auto border-none shadow-2xl rounded-lg p-0 bg-card">
          <Form {...form}>
            <form
              noValidate
              onSubmit={(event) => {
                void form.handleSubmit(onFormSubmit)(event);
              }}
            >
              <DialogHeader className="p-8 pb-0 space-y-4">
                <div className="w-16 h-11 bg-primary text-white rounded-lg flex items-center justify-center shadow-2xl shadow-primary/30 mx-auto">
                  {mode === 'edit' ? <Edit2 size={28} aria-hidden="true" /> : <Plus size={28} aria-hidden="true" />}
                </div>
                <div className="text-center space-y-2">
                  <DialogTitle className="text-3xl font-bold text-foreground tracking-tighter text-center">
                    {mode === 'edit' ? '매뉴얼 수정' : '매뉴얼 등록'}
                  </DialogTitle>
                  <DialogDescription className="text-center font-bold text-muted-foreground text-xs tracking-widest">
                    사용자 교육을 위한 지식 자산을 {mode === 'edit' ? '수정' : '정의'}합니다
                  </DialogDescription>
                </div>
              </DialogHeader>

              <div className="p-8 space-y-8 text-left">
                <FormErrorSummary labels={manualValidationLabels} onNavigate={form.focusError} />
                <FormField
                  control={form.control}
                  name="onlnMnlNm"
                  required
                  render={({ field }) => (
                    <FormItem className="space-y-3">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2">매뉴얼 명칭</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          maxLength={100}
                          placeholder="매뉴얼 명을 입력하세요..."
                          className="px-8 rounded-lg border-2 border-input bg-muted/50 font-bold focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all shadow-inner"
                        />
                      </FormControl>
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="onlnMnlSeCd"
                  required
                  render={({ field }) => (
                    <FormItem className="space-y-3">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2">매뉴얼 구분 코드</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          maxLength={12}
                          placeholder="예: GNR"
                          className="px-8 rounded-lg border-2 border-input bg-muted/50 font-mono text-sm font-bold focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all shadow-inner"
                        />
                      </FormControl>
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="onlnMnlDfn"
                  render={({ field }) => (
                    <FormItem className="space-y-3">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2">리소스 경로</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          maxLength={1000}
                          placeholder="/src/docs/manuals/..."
                          className="px-8 rounded-lg border-2 border-input bg-muted/50 font-mono text-sm font-bold focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all shadow-inner"
                        />
                      </FormControl>
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="onlnMnlExpln"
                  render={({ field }) => (
                    <FormItem className="space-y-3">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2">상세 설명</FormLabel>
                      <FormControl>
                        <Textarea
                          {...field}
                          maxLength={4000}
                          placeholder="매뉴얼 설명을 입력하세요..."
                          className="min-h-[120px] p-8 rounded-lg border-2 border-input bg-muted/50 text-sm font-bold outline-none focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all resize-none shadow-inner"
                        />
                      </FormControl>
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />
              </div>

              <DialogFooter className="p-8 pt-0 gap-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isWritePending}
                  onClick={() => unsavedGuard.requestClose()}
                  className="px-10 rounded-lg border-2 border-border font-bold text-xs tracking-[0.2em] hover:bg-muted hover:text-foreground transition-all flex-1"
                >
                  취소
                </Button>
                <Button
                  type="submit"
                  disabled={isWritePending || form.formState.isSubmitting}
                  aria-busy={isSaving || undefined}
                  className="px-16 bg-surface-inverse border-none text-surface-inverse-foreground dark:bg-primary dark:text-primary-foreground rounded-lg font-bold text-xs tracking-[0.3em] shadow-2xl hover:bg-primary hover:text-primary-foreground transition-colors flex-1"
                >
                  {isSaving ? (mode === 'edit' ? '매뉴얼 수정 중…' : '매뉴얼 등록 중…') : mode === 'edit' ? '수정 완료' : '등록 완료'}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </WorkListPage>
  );
}
