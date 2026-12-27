'use client';

import { useMemo, useRef, useState, use } from 'react';
import { z } from 'zod';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { SEGMENT_LIST_CLASS, segmentItemClass } from '@/app/components/ui/segment-styles';
import { NativeSelect } from '@/components/ui/native-select';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { StandardDataTable } from '@/app/components/ui/standard-data-table';
import { templateAdminService, TmplatInfo } from '@/services/foundation/system/TemplateAdminService';
import {
  Layout,
  Plus,
  RefreshCcw,
  CheckCircle2,
  XCircle,
  Code,
  Loader2,
  Pencil,
  Trash2
} from 'lucide-react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { TemplateDtoSchema } from '@/types/generated-zod';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
/* reusable-base:board:start */
import Link from 'next/link';
import { canOpenPage } from '@/lib/auth/page-access';
/* reusable-base:board:end */

// [2026-08-29] 생성 DTO 가 이제 길이·필수를 스스로 말한다(백엔드 @Size/@NotBlank 추가).
// 여기서는 사용자에게 보일 한국어 사유만 덧입힌다 — 제약 자체를 여기서 창작하지 않는다.
export const templateFormSchema = TemplateDtoSchema.pick({
  tmpltId: true,
  tmpltNm: true,
  tmpltSeCd: true,
  tmpltPath: true,
  useYn: true,
}).extend({
  // [2026-08-29] tmpltId 는 PK 이자 NOT NULL 인데 폼이 아예 묻지 않아 **등록이 언제나 실패**했다.
  //   엔티티에 생성 전략이 없고 서버도 값을 만들지 않는다 — 사용자가 정하는 업무 키다.
  tmpltId: TemplateDtoSchema.shape.tmpltId.trim()
    .min(1, '템플릿 ID를 입력해 주세요.')
    .max(20, '템플릿 ID는 최대 20자까지 입력할 수 있습니다.'),
  tmpltNm: TemplateDtoSchema.shape.tmpltNm.trim()
    .min(1, '템플릿 명칭을 입력해 주세요.')
    .max(100, '템플릿 명칭은 최대 100자까지 입력할 수 있습니다.'),
  tmpltSeCd: TemplateDtoSchema.shape.tmpltSeCd.trim()
    .min(1, '카테고리를 선택해 주세요.')
    .max(12, '카테고리 코드는 최대 12자까지 입력할 수 있습니다.'),
  tmpltPath: TemplateDtoSchema.shape.tmpltPath.trim()
    .min(1, '소스 경로를 입력해 주세요.')
    .max(1000, '소스 경로는 최대 1000자까지 입력할 수 있습니다.'),
  useYn: TemplateDtoSchema.shape.useYn.pipe(z.enum(['Y', 'N'])),
});

const EMPTY_TEMPLATE: TmplatInfo = {
  tmpltId: '',
  tmpltNm: '',
  tmpltSeCd: 'TMPT01',
  tmpltPath: '',
  useYn: 'Y'
};

const templateValidationLabels = {
  tmpltId: '템플릿 ID',
  tmpltNm: '템플릿 명칭',
  tmpltSeCd: '카테고리',
  tmpltPath: '소스 경로',
  useYn: '상태',
};


/** 템플릿 분류 코드의 표시 이름. 목록 밖 코드는 원문 그대로 보인다(DIP V9). */
const TEMPLATE_CATEGORY_LABEL: Record<string, string> = { TMPT01: '게시판', TMPT02: '커뮤니티', TMPT03: '일반' };
const BASE_CATEGORY_CODES = ['TMPT01', 'TMPT02', 'TMPT03'] as const;
type TemplateUseFilter = '' | 'Y' | 'N';
const USE_FILTER_OPTIONS: readonly { value: TemplateUseFilter; label: string }[] = [
  { value: '', label: '전체' },
  { value: 'Y', label: '활성' },
  { value: 'N', label: '비활성' },
];
const TEMPLATE_LIST_DEFAULTS = {
  keyword: '',
  category: '',
  useYn: '',
};
const asUseFilter = (value: string): TemplateUseFilter => (value === 'Y' || value === 'N' ? value : '');

export default function TemplateAdminClient({
  templatesPromise
}: {
  templatesPromise: Promise<TmplatInfo[]>
}) {
  const initialTemplates = use(templatesPromise);
  const { toast } = useToast();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다. 이 화면은 조회 권한(TEMPLATE_READ)만으로 들어올 수 있어,
  //   종전에는 등록·수정·삭제가 모두 보였고 폼을 다 채운 뒤에야 403 을 만났다.
  //   표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canCreateTemplate = canPermission(user, 'TEMPLATE_CREATE');
  const canUpdateTemplate = canPermission(user, 'TEMPLATE_UPDATE');
  const canDeleteTemplate = canPermission(user, 'TEMPLATE_DELETE');
  const [loading, setLoading] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const addPendingRef = useRef(false);
  // 감사 P1-1: 새로고침 조회가 실패했을 때 목록을 그대로 두고 "0건"으로 위장하지 않도록
  // 실패를 상태로 보관해 StandardDataTable 의 error/onRetry 로 노출한다.
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [templates, setTemplates] = useState(initialTemplates);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newTemplate, setNewTemplate] = useState<TmplatInfo>(EMPTY_TEMPLATE);
  /**
   * 수정 대상 ID. null 이면 등록 다이얼로그다.
   * 종전에는 등록·조회만 가능했다(감사 D11-02). 템플릿 ID 는 PK 라 수정 모드에서 잠근다.
   */
  const [editingId, setEditingId] = useState<string | null>(null);
  const deleteFlight = useSingleFlight<string>();
  const confirm = useConfirm();
  const validation = useManualFormValidation(templateFormSchema, { labels: templateValidationLabels });
  const [listState, updateListState] = useSessionListState('community-templates', TEMPLATE_LIST_DEFAULTS);
  const appliedKeyword = listState.keyword;
  const appliedCategory = listState.category;
  const appliedUseYn = asUseFilter(listState.useYn);
  const { draft, isDirty, updateDraft, resetDraft } = useFilterDraft({ category: appliedCategory });
  const [resetToken, setResetToken] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const categoryOptions = useMemo(() => {
    const extras = [...new Set([
      ...templates.map((item) => item.tmpltSeCd),
      ...(appliedCategory ? [appliedCategory] : []),
    ].filter((code): code is string => Boolean(code) && !(BASE_CATEGORY_CODES as readonly string[]).includes(code)))].sort();
    return [...BASE_CATEGORY_CODES, ...extras].map((code) => ({
      value: code,
      label: TEMPLATE_CATEGORY_LABEL[code] ?? code,
    }));
  }, [templates, appliedCategory]);

  const filteredTemplates = useMemo(() => {
    const needle = appliedKeyword.trim().toLowerCase();
    return templates.filter((item) => {
      if (appliedUseYn && item.useYn !== appliedUseYn) return false;
      if (appliedCategory && item.tmpltSeCd !== appliedCategory) return false;
      if (needle) {
        const hay = `${item.tmpltId ?? ''} ${item.tmpltNm ?? ''} ${item.tmpltPath ?? ''}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [templates, appliedUseYn, appliedCategory, appliedKeyword]);

  const handleResetAll = () => {
    resetDraft({ category: '' });
    setResetToken((token) => token + 1);
    updateListState({ keyword: '', category: '', useYn: '' });
  };

  const activeFilters: ActiveFilterChip[] = [
    ...(appliedUseYn
      ? [{
          id: 'useYn',
          label: `사용 여부: ${USE_FILTER_OPTIONS.find((option) => option.value === appliedUseYn)?.label ?? appliedUseYn}`,
          onClear: () => updateListState({ useYn: '' }),
        }]
      : []),
    ...(appliedCategory
      ? [{
          id: 'category',
          label: `구분: ${TEMPLATE_CATEGORY_LABEL[appliedCategory] ?? appliedCategory}`,
          onClear: () => updateListState({ category: '' }),
        }]
      : []),
    ...(appliedKeyword
      ? [{
          id: 'keyword',
          label: `검색어: ${appliedKeyword}`,
          onClear: () => {
            updateListState({ keyword: '' });
            setResetToken((token) => token + 1);
          },
        }]
      : []),
  ];
  const hasNonKeywordFilter = appliedUseYn !== '' || appliedCategory !== '';
  const hasAnyFilter = hasNonKeywordFilter || appliedKeyword !== '';
  const showRecovery = !loading && !loadError && filteredTemplates.length === 0 && hasAnyFilter;

  const handleRefresh = async () => {
    setLoading(true);
    try {
      const res = await templateAdminService.getTemplateList();
      setTemplates(res);
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err : new Error('템플릿 목록을 불러오지 못했습니다.'));
      toast('템플릿 목록을 불러오지 못했습니다.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAdd = async () => {
    if (addPendingRef.current) return;
    const validated = validation.validate(newTemplate);
    if (!validated) return;

    addPendingRef.current = true;
    setIsAdding(true);
    try {
      if (editingId) {
        await templateAdminService.updateTemplate(editingId, {
          ...validated,
          ...(newTemplate.version != null ? { version: newTemplate.version } : {}),
        });
        toast('템플릿을 수정했습니다.', 'success');
      } else {
        await templateAdminService.createTemplate(validated);
        toast('새 템플릿을 등록했습니다.', 'success');
      }
      setIsAddOpen(false);
      setEditingId(null);
      await handleRefresh();
    } catch (err: unknown) {
      // 다른 관리자가 먼저 고쳤다(409). 목록을 다시 읽어, 창을 닫고 다시 열면 지금 버전으로 고칠 수 있게 한다. 입력은 창에 둔다.
      if (isConflictError(err)) void handleRefresh();
      const fieldErrors = extractFieldErrors(err);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else toast(extractErrorMessage(err, editingId ? '템플릿 수정에 실패했습니다.' : '템플릿 등록에 실패했습니다.'), 'error');
    } finally {
      addPendingRef.current = false;
      setIsAdding(false);
    }
  };

  const handleOpenAdd = () => {
    validation.setFormErrors({}, false);
    setEditingId(null);
    setNewTemplate(EMPTY_TEMPLATE);
    setIsAddOpen(true);
  };

  const handleOpenEdit = (item: TmplatInfo) => {
    validation.setFormErrors({}, false);
    setEditingId(item.tmpltId);
    setNewTemplate({
      tmpltId: item.tmpltId,
      tmpltNm: item.tmpltNm,
      tmpltSeCd: item.tmpltSeCd,
      tmpltPath: item.tmpltPath,
      useYn: item.useYn,
      version: item.version,
    });
    setIsAddOpen(true);
  };

  const handleDelete = async (item: TmplatInfo) => {
    await deleteFlight.runFor(item.tmpltId, async () => {
      try {
        const ok = await confirm({
          title: '템플릿 삭제',
          message: `'${item.tmpltNm}' 템플릿을 삭제합니다. 커뮤니티 또는 이전 게시판이 원장을 참조 중이면 삭제할 수 없습니다. 구현된 기본 게시판 레이아웃은 원장과 별개입니다. 삭제한 템플릿은 복구할 수 없습니다.`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!ok) return;
        await templateAdminService.deleteTemplate(item.tmpltId);
        toast('템플릿을 삭제했습니다.', 'success');
        await handleRefresh();
      } catch (err: unknown) {
        toast(extractErrorMessage(err, '템플릿 삭제에 실패했습니다.'), 'error');
      }
    });
  };

  const handleAddOpenChange = (open: boolean) => {
    if (!open && addPendingRef.current) return;
    setIsAddOpen(open);
    if (!open) setEditingId(null);
  };

  const columns = [
    {
      header: '템플릿 ID',
      className: 'whitespace-nowrap',
      accessor: (item: TmplatInfo) => (
        <span className="font-mono font-bold text-muted-foreground text-xs tracking-tight whitespace-nowrap">{item.tmpltId}</span>
      )
    },
    {
      header: '템플릿 명',
      accessor: (item: TmplatInfo) => (
        <div className="flex items-center gap-2">
          <Layout size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="break-keep font-medium text-foreground">{item.tmpltNm}</span>
        </div>
      )
    },
    {
      header: '구분',
      className: 'w-24 whitespace-nowrap',
      accessor: (item: TmplatInfo) => (
        <span className="inline-block whitespace-nowrap text-xs font-bold text-muted-foreground tracking-tight bg-muted px-2 py-1 rounded-md">
          {/* 모르는 코드를 '일반'으로 부르지 않는다 — 원문을 보여야 관리자가 잘못 들어간 값을 찾는다. */}
          {TEMPLATE_CATEGORY_LABEL[item.tmpltSeCd ?? ''] ?? (item.tmpltSeCd || '-')}
        </span>
      )
    },
    {
      header: '템플릿 경로',
      accessor: (item: TmplatInfo) => (
        <div className="flex items-center gap-2 text-muted-foreground font-mono text-xs ">
          <Code size={12} className="shrink-0" />
          {item.tmpltPath}
        </div>
      )
    },
    {
      header: '사용 여부',
      className: 'w-24 whitespace-nowrap',
      accessor: (item: TmplatInfo) => (
        <div className={cn(
          "flex items-center gap-2 px-3 py-1 rounded-lg border w-fit whitespace-nowrap transition-all",
          item.useYn === 'Y' ? "bg-success/10 text-success-emphasis border-success" : "bg-muted text-muted-foreground border-border"
        )}>
          {item.useYn === 'Y' ? <CheckCircle2 size={12} className="shrink-0" /> : <XCircle size={12} className="shrink-0" />}
          <span className="whitespace-nowrap text-xs font-bold tracking-tight">{item.useYn === 'Y' ? '활성' : '비활성'}</span>
        </div>
      )
    },
    // 수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
    ...(canUpdateTemplate || canDeleteTemplate ? [{
      header: '관리',
      className: 'text-right w-28',
      accessor: (item: TmplatInfo) => {
        const isDeleting = deleteFlight.pendingKey === item.tmpltId;
        return (
          <div className="flex items-center justify-end gap-1 pr-2">
            {canUpdateTemplate && (
              <Button
                variant="ghost"
                size="icon"
                disabled={deleteFlight.pendingKey !== null || isAdding}
                aria-label={`${item.tmpltNm} 수정`}
                onClick={() => handleOpenEdit(item)}
                className="rounded-lg hover:bg-muted transition-colors"
              >
                <Pencil size={16} aria-hidden="true" />
              </Button>
            )}
            {canDeleteTemplate && (
              <Button
                variant="ghost"
                size="icon"
                disabled={deleteFlight.pendingKey !== null}
                aria-busy={isDeleting}
                aria-label={isDeleting ? `${item.tmpltNm} 삭제 중` : `${item.tmpltNm} 삭제`}
                onClick={() => { void handleDelete(item); }}
                className="rounded-lg hover:bg-destructive/10 hover:text-destructive-emphasis transition-colors"
              >
                {isDeleting
                  ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                  : <Trash2 size={16} aria-hidden="true" />}
              </Button>
            )}
          </div>
        );
      }
    }] : []),
  ];

  return (
    <WorkListPage
      title="템플릿 관리"
      description="커뮤니티 등이 참조하는 템플릿 원장을 관리합니다. 게시판의 구현된 기본 레이아웃과는 별개이며, 경로를 등록해도 새 화면이 자동 생성되지 않습니다."
      breadcrumbItems={[{ label: '시스템관리' }, { label: '커뮤니티관리' }, { label: '템플릿관리' }]}
      filterStateKey="community-templates"
      activeFilters={activeFilters}
      totalCount={loadError ? undefined : filteredTemplates.length}
      filter={
        <KeywordFilter
          label="템플릿 검색"
          placeholder="ID·명칭·경로 검색"
          value={appliedKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          isDirty={isDirty}
          leading={
            <div className="space-y-1">
              <span className="block text-[length:var(--font-size-body)] font-medium">사용 여부</span>
              <div role="group" aria-label="사용 여부" className={SEGMENT_LIST_CLASS}>
                {USE_FILTER_OPTIONS.map((option) => (
                  <button
                    key={option.value || 'all'}
                    type="button"
                    aria-pressed={appliedUseYn === option.value}
                    onClick={() => updateListState({ useYn: option.value })}
                    className={segmentItemClass(appliedUseYn === option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          }
          onSearch={(keyword) => updateListState({ keyword, category: draft.category })}
          onReset={handleResetAll}
        >
          <div className="space-y-1">
            <label htmlFor="template-category-filter" className="block text-[length:var(--font-size-body)] font-medium">구분</label>
            <NativeSelect
              id="template-category-filter"
              value={draft.category}
              onChange={(event) => updateDraft({ category: event.target.value })}
              className="bg-card"
            >
              <option value="">전체</option>
              {categoryOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </NativeSelect>
          </div>
        </KeywordFilter>
      }
      actions={
        <>
          <Button
            onClick={() => void handleRefresh()}
            disabled={loading}
            variant="outline"
            size="sm"
            aria-label="템플릿 목록 새로고침"
            className="gap-2"
          >
            <RefreshCcw size={16} className={cn(loading && "animate-spin")} aria-hidden="true" />
            새로고침
          </Button>
          {canCreateTemplate && (
            <Button size="sm" onClick={handleOpenAdd} className="gap-2">
              <Plus size={16} aria-hidden="true" />
              신규 템플릿 등록
            </Button>
          )}
        </>
      }
    >
      {/* reusable-base:board:start */}
      <div role="note" className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
        <p>게시판 화면 유형은 게시판 만들기의 2단계에서 미리 볼 수 있습니다. 이 원장에 경로를 등록해도 게시판 화면 유형이 추가되지 않습니다.</p>
        {canPermission(user, 'BBS_MST_CREATE') && canOpenPage(user, '/admin/community/boards/maker') && (
          <Link href="/admin/community/boards/maker" prefetch={false} className="mt-2 inline-block text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">
            게시판 만들기에서 화면 유형 확인
          </Link>
        )}
      </div>
      {/* reusable-base:board:end */}
      <StandardDataTable
        accessibleLabel="템플릿 목록"
        keyField="tmpltId"
        columns={columns}
        data={filteredTemplates}
        loading={loading}
        error={loadError}
        onRetry={() => void handleRefresh()}
        emptyMessage={emptyResultMessage(
          appliedKeyword,
          hasNonKeywordFilter ? '조건에 맞는 템플릿이 없습니다.' : '등록된 템플릿이 없습니다.',
        )}
      />
      {showRecovery && (
        <EmptyRecoveryBar
          className="mt-3"
          focusTargetRef={searchInputRef}
          onResetAll={handleResetAll}
          actions={[
            ...(appliedUseYn
              ? [{ id: 'all-use', label: '전체 사용 여부로 보기', onClick: () => updateListState({ useYn: '' }) }]
              : []),
            ...(appliedCategory
              ? [{ id: 'all-category', label: '전체 구분으로 보기', onClick: () => updateListState({ category: '' }) }]
              : []),
            ...(appliedKeyword
              ? [{
                  id: 'clear-keyword',
                  label: '검색어 없이 찾기',
                  onClick: () => {
                    updateListState({ keyword: '' });
                    setResetToken((token) => token + 1);
                  },
                }]
              : []),
          ]}
        />
      )}

      <Dialog open={isAddOpen} onOpenChange={handleAddOpenChange}>
        <DialogContent className="sm:max-w-[500px] rounded-lg p-10 border-none shadow-2xl bg-card">
          <DialogHeader className="space-y-4">
            <div className="w-16 h-11 bg-primary text-primary-foreground rounded-lg flex items-center justify-center shadow-2xl shadow-primary/20 mx-auto">
              {editingId ? <Pencil size={28} aria-hidden="true" /> : <Plus size={28} aria-hidden="true" />}
            </div>
            <DialogTitle className="text-3xl font-bold text-foreground tracking-tighter text-center">{editingId ? '템플릿 수정' : '신규 템플릿 원장 등록'}</DialogTitle>
            <DialogDescription className="text-center font-bold text-muted-foreground text-sm">
              {editingId ? '템플릿 ID 는 바꿀 수 없습니다. 명칭·카테고리·경로·상태를 고칩니다.' : '템플릿의 명칭·분류·관리 경로를 기록합니다. 경로를 실행하거나 새 화면을 생성하지 않습니다.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-8 py-8">
            <FormErrorSummary
              errors={validation.errors}
              labels={templateValidationLabels}
              onNavigate={validation.focusError}
            />
            <div className="space-y-3">
              <label htmlFor="tmplt-id" className="text-xs font-bold text-muted-foreground tracking-tight ml-2">템플릿 ID<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span></label>
              <Input
                id="tmplt-id"
                {...validation.fieldProps('tmpltId')}
                placeholder="예: TMPLT_NOTICE"
                value={newTemplate.tmpltId ?? ''}
                onChange={(e) => {
                  validation.clearError('tmpltId');
                  setNewTemplate(prev => ({ ...prev, tmpltId: e.target.value }));
                }}
                required
                maxLength={20}
                disabled={editingId !== null}
                className="px-8 rounded-lg border-2 border-input bg-muted/50 font-bold focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all shadow-inner disabled:opacity-60"
              />
              {validation.errors.tmpltId ? <p {...validation.messageProps('tmpltId')} className="text-xs font-bold text-destructive-emphasis ml-2" /> : null}
            </div>

            <div className="space-y-3">
              <label htmlFor="tmplt-nm" className="text-xs font-bold text-muted-foreground tracking-tight ml-2">템플릿 명칭<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span></label>
              <Input
                id="tmplt-nm"
                {...validation.fieldProps('tmpltNm')}
                placeholder="템플릿 명..."
                value={newTemplate.tmpltNm}
                onChange={(e) => {
                  validation.clearError('tmpltNm');
                  setNewTemplate(prev => ({ ...prev, tmpltNm: e.target.value }));
                }}
                required
                maxLength={100}
                className="px-8 rounded-lg border-2 border-input bg-muted/50 font-bold focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all shadow-inner"
              />
              {validation.errors.tmpltNm ? <p {...validation.messageProps('tmpltNm')} className="text-xs font-bold text-destructive-emphasis ml-2" /> : null}
            </div>

            <div className="grid grid-cols-2 gap-6">
              <div className="space-y-3">
                <label htmlFor="tmplt-se-cd" className="text-xs font-bold text-muted-foreground tracking-tight ml-2">카테고리<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span></label>
                <Select
                  value={newTemplate.tmpltSeCd}
                  onValueChange={(v) => {
                    validation.clearError('tmpltSeCd');
                    setNewTemplate(prev => ({ ...prev, tmpltSeCd: v }));
                  }}
                >
                  <SelectTrigger id="tmplt-se-cd" {...validation.fieldProps('tmpltSeCd')} aria-required="true" className="rounded-lg border-2 border-input bg-muted/50 font-bold text-xs tracking-tight focus:bg-card">
                    <SelectValue placeholder="카테고리 선택" />
                  </SelectTrigger>
                  <SelectContent className="rounded-lg border-none shadow-2xl">
                    <SelectItem value="TMPT01" className="font-bold text-xs tracking-tight ">게시판</SelectItem>
                    <SelectItem value="TMPT02" className="font-bold text-xs tracking-tight ">커뮤니티</SelectItem>
                    <SelectItem value="TMPT03" className="font-bold text-xs tracking-tight ">일반</SelectItem>
                  </SelectContent>
                </Select>
                {validation.errors.tmpltSeCd ? <p {...validation.messageProps('tmpltSeCd')} className="text-xs font-bold text-destructive-emphasis ml-2" /> : null}
              </div>
              <div className="space-y-3">
                <label htmlFor="tmplt-use-yn" className="text-xs font-bold text-muted-foreground tracking-tight ml-2">상태<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span></label>
                <Select
                  value={newTemplate.useYn}
                  onValueChange={(v) => {
                    validation.clearError('useYn');
                    if (v === 'Y' || v === 'N') {
                      setNewTemplate(prev => ({ ...prev, useYn: v }));
                    }
                  }}
                >
                  <SelectTrigger id="tmplt-use-yn" {...validation.fieldProps('useYn')} aria-required="true" className="rounded-lg border-2 border-input bg-muted/50 font-bold text-xs tracking-tight focus:bg-card">
                    <SelectValue placeholder="상태 선택" />
                  </SelectTrigger>
                  <SelectContent className="rounded-lg border-none shadow-2xl">
                    <SelectItem value="Y" className="font-bold text-xs tracking-tight ">활성</SelectItem>
                    <SelectItem value="N" className="font-bold text-xs tracking-tight ">비활성</SelectItem>
                  </SelectContent>
                </Select>
                {validation.errors.useYn ? <p {...validation.messageProps('useYn')} className="text-xs font-bold text-destructive-emphasis ml-2" /> : null}
              </div>
            </div>

            <div className="space-y-3">
              <label htmlFor="tmplt-path" className="text-xs font-bold text-muted-foreground tracking-tight ml-2">소스 경로<span aria-hidden="true" className="ml-1 text-destructive-emphasis">*</span></label>
              <div className="relative">
                <Code className="absolute left-6 top-1/2 -translate-y-1/2 text-muted-foreground" size={18} aria-hidden="true" />
                <Input
                  id="tmplt-path"
                  {...validation.fieldProps('tmpltPath')}
                  placeholder="/src/templates/..."
                  value={newTemplate.tmpltPath}
                  onChange={(e) => {
                    validation.clearError('tmpltPath');
                    setNewTemplate(prev => ({ ...prev, tmpltPath: e.target.value }));
                  }}
                  required
                  maxLength={1000}
                  className="pl-16 pr-8 rounded-lg border-2 border-input bg-muted/50 font-mono text-sm font-bold focus:bg-card focus:ring-4 focus:ring-primary/10 transition-all shadow-inner"
                />
              </div>
              {validation.errors.tmpltPath ? <p {...validation.messageProps('tmpltPath')} className="text-xs font-bold text-destructive-emphasis ml-2" /> : null}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isAdding}
              onClick={() => handleAddOpenChange(false)}
              className="px-10 rounded-lg border-2 border-border font-bold text-sm tracking-tight hover:bg-muted hover:text-foreground transition-all"
            >
              취소
            </Button>
            <Button
              type="button"
              onClick={handleAdd}
              disabled={loading || isAdding}
              aria-busy={isAdding || undefined}
              aria-label={isAdding ? (editingId ? '템플릿 수정 중' : '템플릿 등록 중') : (editingId ? '템플릿 저장' : '템플릿 등록')}
              className="px-14 bg-surface-inverse text-surface-inverse-foreground dark:bg-primary dark:text-primary-foreground rounded-lg font-bold text-sm tracking-[0.2em] shadow-xl hover:bg-primary hover:text-primary-foreground transition-colors flex items-center gap-3 flex-1"
            >
              {isAdding ? <RefreshCcw size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
              {isAdding ? (editingId ? '수정 중...' : '등록 중...') : (editingId ? '템플릿 저장' : '템플릿 등록')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </WorkListPage>
  );
}

