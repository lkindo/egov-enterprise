'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import dynamic from 'next/dynamic';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { Loader2, Pencil, Plus, Users, XCircle } from 'lucide-react';
import { z } from 'zod';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormErrorSummary,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { getHttpStatus, isConflictError } from '@/lib/query/list-query-defaults';
import { summarizeError } from '@/lib/safe-error-log';
import { PagePagination } from '@/components/common/PagePagination';
import { communityAdminService, type Community } from '@/services/foundation/system/CommunityAdminService';
import { CommunityMembersPanel } from './CommunityMembersPanel';
import { communityKeys } from '@/queries/community-keys';
import { CommunityDtoSchema } from '@/types/generated-zod';

const StandardModal = dynamic(
  () => import('@/app/components/ui/standard-modal').then((mod) => mod.StandardModal),
  { ssr: false },
);

/** Radix Select 는 빈 문자열 value 를 허용하지 않는다 — '템플릿 없음' 은 별도 sentinel 로 나른다. */
const NO_TEMPLATE = '__none__';
const PAGE_SIZE = 10;
const TEMPLATE_PAGE_SIZE = 50;

/**
 * 커뮤니티 폼 계약. 서버 DTO(CommunityDto)의 필수 이름·300자 상한을 사용한다.
 * 소개는 비워도 되지만 빈 문자열로 보낸다(읽기 계약 fromCommunity 가 문자열을 요구한다).
 */
export const communitySchema = CommunityDtoSchema.pick({ tmpltId: true }).extend({
  cmntyNm: CommunityDtoSchema.shape.cmntyNm.trim().min(1, '커뮤니티 이름을 입력하세요.'),
  cmntyIntroCn: z.string().max(4000, '소개는 4000자 이하여야 합니다.').optional(),
  tmpltId: z.string().max(20).optional(),
  useYn: z.enum(['Y', 'N']),
});

type CommunityFormValues = z.infer<typeof communitySchema>;

const EMPTY_FORM: CommunityFormValues = { cmntyNm: '', cmntyIntroCn: '', tmpltId: undefined, useYn: 'Y' };

interface CommunityManageDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * 🏘 커뮤니티 관리 다이얼로그 — 지식 허브 커뮤니티 탭의 관리자 액션.
 * 허브에 딸린 자원이라 전용 화면 대신 다이얼로그로 둔다 — 새 URL·라우트·쿼리 상태를 만들지 않는다.
 *
 * 관리자 CRUD API(/admin/content/community)와 프런트 서비스 메서드는 있었는데 호출부가
 * 0건이라 커뮤니티 생성이 시드에 의존했다(감사 D07-01). 여기서 생성·수정·폐쇄를 배선한다.
 *
 * 서버의 DELETE 는 물리 삭제가 아니라 `useYn='N'` 논리 삭제다(Community.delete). 그래서 화면 동사는 '삭제' 가
 * 아니라 **'폐쇄'** 이고, 폐쇄된 커뮤니티는 이 목록에 '사용 안 함' 으로 남아 수정에서 다시 열 수 있다 —
 * 화면이 없는 일(영구 삭제)을 약속하지 않는다.
 *
 * 행마다 '회원' 버튼으로 {@link CommunityMembersPanel} 을 연다 — 가입 신청 승인·반려와
 * 회원 목록(GAP-CMTY-001 의 dead write 를 읽는 첫 화면). 패널이 열린 동안 목록·폼은 감추고 footer 는 돌아가기만 둔다.
 */
export function CommunityManageDialog({ isOpen, onClose }: CommunityManageDialogProps) {
  const { user } = useAuth();
  const canCreate = canPermission(user, 'COMMUNITY_CREATE_ALL');
  const canUpdate = canPermission(user, 'COMMUNITY_UPDATE_ALL');
  const canDelete = canPermission(user, 'COMMUNITY_DELETE_ALL');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Community | null>(null);
  const [saving, setSaving] = useState(false);
  const submitLock = useRef(false);
  const closeFlight = useSingleFlight<number>();
  const [membersOf, setMembersOf] = useState<Community | null>(null);
  const [templateSearch, setTemplateSearch] = useState('');
  const [templatePage, setTemplatePage] = useState(1);
  const templateSearchId = useId();

  const form = useAppForm(communitySchema, { defaultValues: EMPTY_FORM });

  const { data, isPending: listPending, isError, refetch, fetchStatus } = useQuery({
    queryKey: communityKeys.adminList(page),
    queryFn: () => communityAdminService.getCommunityList({ page, size: PAGE_SIZE }),
    enabled: isOpen,
  });
  // 템플릿은 커뮤니티의 선택 연동이다. 후보는 커뮤니티 API 로 받는다 — 템플릿 관리 API 를 직접 부르면 템플릿이
  // 빠진 구성에서 없는 API 를 부른다. 템플릿 기능이 없으면(available=false) 칸을 그리지 않고 편집 대상의 기존 값을 그대로 보낸다.
  // 템플릿 조회 권한이 없으면(403) 종전처럼 '템플릿 없음'과 기존 선택만 남는다.
  const { data: templateOptions, isError: isTemplateOptionsError, error: templateOptionsError } = useQuery({
    queryKey: ['community-template-options'],
    queryFn: () => communityAdminService.getTemplateOptions(),
    enabled: isOpen,
    staleTime: 5 * 60 * 1000,
    retry: (failureCount, error) => getHttpStatus(error) !== 403 && failureCount < 1,
  });

  const communities = data?.list ?? [];
  const total = data?.total ?? 0;
  // 목록을 다시 읽는 동안(끊겨서 기다리는 동안 포함) 보이는 행은 옛 버전이다. 그 행을 고르면 옛 버전으로 저장해 거절당하므로,
  //   다 읽을 때까지 수정 대상으로 고르지 못하게 한다.
  const listRefreshing = fetchStatus !== 'idle';
  const templateFieldShown = templateOptions?.available !== false;
  const activeTemplates = templateOptions?.templates ?? [];
  const hasManyTemplates = activeTemplates.length > TEMPLATE_PAGE_SIZE;
  const matchingTemplates = useMemo(() => {
    const search = templateSearch.trim().toLowerCase();
    const candidates = templateOptions?.templates ?? [];
    if (!search || candidates.length <= TEMPLATE_PAGE_SIZE) return candidates;
    return candidates.filter(({ tmpltId, tmpltNm }) =>
      tmpltId.toLowerCase().includes(search) || tmpltNm?.toLowerCase().includes(search));
  }, [templateSearch, templateOptions]);
  const lastTemplatePage = Math.max(1, Math.ceil(matchingTemplates.length / TEMPLATE_PAGE_SIZE));
  const currentTemplatePage = Math.min(templatePage, lastTemplatePage);
  const firstTemplate = (currentTemplatePage - 1) * TEMPLATE_PAGE_SIZE;
  const visibleTemplates = matchingTemplates.slice(firstTemplate, firstTemplate + TEMPLATE_PAGE_SIZE);
  const existingTemplateId = editing?.tmpltId;
  const preserveExistingTemplate = !!existingTemplateId
    && !activeTemplates.some(template => template.tmpltId === existingTemplateId);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: communityKeys.adminRoot });
    // 사용자 커뮤니티 목록·포틀릿도 같은 데이터를 읽는다.
    queryClient.invalidateQueries({ queryKey: communityKeys.listRoot });
  };

  const startCreate = () => {
    setEditing(null);
    form.reset(EMPTY_FORM);
  };

  const startEdit = (community: Community) => {
    if (!canUpdate || community.editable !== true) return;
    setEditing(community);
    form.reset({
      cmntyNm: community.cmntyNm ?? '',
      cmntyIntroCn: community.cmntyIntrcn ?? '',
      tmpltId: community.tmpltId || undefined,
      useYn: community.useYn === 'N' ? 'N' : 'Y',
    });
  };

  const onSubmit = async (values: CommunityFormValues) => {
    if (!(editing ? canUpdate : canCreate)) return;
    if (submitLock.current) return;
    submitLock.current = true;
    setSaving(true);
    try {
      const payload = {
        cmntyNm: values.cmntyNm,
        cmntyIntroCn: values.cmntyIntroCn ?? '',
        tmpltId: values.tmpltId || undefined,
      };
      if (editing) {
        await communityAdminService.updateCommunity(editing.cmntySn, {
          ...payload,
          useYn: values.useYn,
          ...(editing.version !== undefined ? { version: editing.version } : {}),
        });
        toast('커뮤니티를 수정했습니다.', 'success');
      } else {
        // 등록은 서버가 useYn='Y'·regSeCd='REGC01' 로 고정한다 — 화면은 사용 여부를 묻지 않는다.
        await communityAdminService.createCommunity({ ...payload, useYn: 'Y' });
        toast('커뮤니티를 등록했습니다.', 'success');
        setPage(1);
      }
      setEditing(null);
      form.reset(EMPTY_FORM);
      invalidate();
    } catch (error) {
      const { status, code } = summarizeError(error);
      if (editing && status === 409 && code === 'C013') {
        // 다른 운영자가 먼저 고쳤다. 이 폼은 고르던 때의 버전을 쥐고 있어 다시 저장해도 같은 거절이 반복되고,
        //   버전만 새것으로 바꾸면 그 변경을 덮어쓴다. 편집을 끝내고 목록을 다시 읽어, 지금 내용에서 다시 고르게 한다.
        toast(extractErrorMessage(error, '다른 사용자가 먼저 수정했습니다. 저장하지 않았습니다.'), 'error');
        setEditing(null);
        form.reset(EMPTY_FORM);
        // 이 거절보다 먼저 떠난 목록 조회(다른 쪽의 조회 포함)는 그 변경 전의 버전을 싣고 올 수 있다. 늦게 온 그 응답이
        //   새 목록으로 남으면 옛 버전의 행을 다시 고르게 되므로, 진행 중인 목록 조회를 버리고 지금부터 떠나는 조회만 남긴다.
        //   회원 목록 조회는 커뮤니티의 버전을 싣지 않으므로 버리지 않는다 — 버리면 제대로 온 회원 응답을 잃는다.
        await queryClient.cancelQueries({ queryKey: communityKeys.adminListAll() });
        invalidate();
      } else if (!form.applyServerErrors(error)) {
        toast(extractErrorMessage(error, editing ? '커뮤니티 수정에 실패했습니다.' : '커뮤니티 등록에 실패했습니다.'), 'error');
      }
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  const handleClose = async (community: Community) => {
    if (!canDelete || community.deletable !== true) return;
    const { version } = community;
    if (typeof version !== 'number') {
      toast('커뮤니티 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      return;
    }
    await closeFlight.runFor(community.cmntySn, async () => {
      try {
        const ok = await confirm({
          title: '커뮤니티 폐쇄',
          message: `'${community.cmntyNm}' 커뮤니티를 폐쇄합니다. 게시글과 회원 정보는 남고 사용자 목록에서만 숨겨집니다. 수정에서 사용 여부를 '사용' 으로 바꾸면 다시 열립니다.`,
          confirmText: '폐쇄',
          variant: 'destructive',
        });
        if (!ok) return;
        await communityAdminService.deleteCommunity(community.cmntySn, version);
        toast('커뮤니티를 폐쇄했습니다.', 'success');
        if (editing?.cmntySn === community.cmntySn) startCreate();
        invalidate();
      } catch (error) {
        toast(extractErrorMessage(error, '커뮤니티 폐쇄에 실패했습니다.'), 'error');
        if (isConflictError(error)) {
          // 저장의 충돌 처리와 같다 — 그 변경 전에 떠난 목록 조회의 옛 버전을 남기지 않는다.
          await queryClient.cancelQueries({ queryKey: communityKeys.adminListAll() });
          invalidate();
        }
      }
    });
  };

  const handleDialogClose = () => {
    if (submitLock.current) return;
    startCreate();
    setTemplateSearch('');
    setTemplatePage(1);
    setMembersOf(null);
    onClose();
  };

  if (membersOf) {
    return (
      <StandardModal
        isOpen={isOpen}
        onClose={handleDialogClose}
        title="커뮤니티 관리"
        footer={
          <Button type="button" variant="outline" className="w-full" onClick={() => setMembersOf(null)}>
            커뮤니티 목록으로
          </Button>
        }
      >
        <CommunityMembersPanel community={membersOf} onBack={() => setMembersOf(null)} />
      </StandardModal>
    );
  }

  const editingLabel = editing ? `${editing.cmntyNm} 수정 중` : null;

  return (
    <StandardModal
      isOpen={isOpen}
      onClose={handleDialogClose}
      title="커뮤니티 관리"
      footer={
        <div className="flex w-full items-center gap-2">
          {editing && (
            <Button type="button" variant="outline" className="flex-1" onClick={startCreate} disabled={saving}>
              수정 취소
            </Button>
          )}
          {(editing ? canUpdate : canCreate) && <Button type="submit" form="community-manage-form" className="flex-[2]" disabled={saving || form.formState.isSubmitting}>
            {saving ? '저장 중…' : editing ? '수정 저장' : '커뮤니티 등록'}
          </Button>}
        </div>
      }
    >
      <div className="space-y-6 pt-2 text-left">
        <section aria-labelledby="community-list-heading" className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 id="community-list-heading" className="text-xs font-bold uppercase tracking-widest text-muted-foreground">
              등록된 커뮤니티 <span className="tabular-nums">{total}</span>개
            </h3>
            {editingLabel && <span className="text-xs font-bold text-primary">{editingLabel}</span>}
          </div>
          {isError ? (
            <div role="alert" className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
              <span>커뮤니티 목록을 불러오지 못했습니다.</span>
              <Button type="button" size="sm" variant="outline" onClick={() => refetch()}>다시 시도</Button>
            </div>
          ) : listPending ? (
            <p className="text-xs text-muted-foreground">불러오는 중…</p>
          ) : communities.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              등록된 커뮤니티가 없습니다. 아래에서 첫 커뮤니티를 등록하세요.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border" aria-label="커뮤니티 목록">
              {communities.map((community) => {
                const isClosePending = closeFlight.pendingKey === community.cmntySn;
                const isCurrent = editing?.cmntySn === community.cmntySn;
                const isOpenState = community.useYn !== 'N';
                // [2026-10-01 결정 20] 승인을 기다리는 가입 신청 수. 종전에는 회원 관리를 하나씩 열어 봐야 알았다.
                const pendingMembers = Number(community.pendingMemberCount ?? 0);
                return (
                  <li
                    key={community.cmntySn}
                    className={`flex items-center gap-3 px-3 py-2 ${isCurrent ? 'bg-muted' : ''}`}
                    aria-current={isCurrent ? 'true' : undefined}
                  >
                    <div className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 text-sm font-bold text-foreground">
                        <span className="truncate">{community.cmntyNm}</span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${isOpenState ? 'bg-success/10 text-success-emphasis' : 'bg-muted text-muted-foreground'}`}
                        >
                          {isOpenState ? '사용' : '사용 안 함'}
                        </span>
                        {pendingMembers > 0 && (
                          <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold text-foreground">
                            가입 신청 {pendingMembers}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {community.cmntyIntrcn || '소개 없음'}
                      </span>
                    </div>
                    <Button type="button" variant="ghost" size="icon" aria-label={`${community.cmntyNm} 회원 관리${pendingMembers > 0 ? ` (가입 신청 ${pendingMembers}건)` : ''}`} onClick={() => setMembersOf(community)} disabled={saving}>
                      <Users size={16} aria-hidden="true" />
                    </Button>
                    {canUpdate && community.editable === true && <Button type="button" variant="ghost" size="icon" aria-label={`${community.cmntyNm} 수정`} onClick={() => startEdit(community)} disabled={saving || listRefreshing}>
                      <Pencil size={16} aria-hidden="true" />
                    </Button>}
                    {canDelete && community.deletable === true && <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${community.cmntyNm} 폐쇄`}
                      aria-busy={isClosePending}
                      disabled={closeFlight.pendingKey !== null || saving || !isOpenState}
                      onClick={() => handleClose(community)}
                      className="text-destructive-emphasis hover:text-destructive-emphasis"
                    >
                      {isClosePending ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <XCircle size={16} aria-hidden="true" />}
                    </Button>}
                  </li>
                );
              })}
            </ul>
          )}
          <PagePagination page={page} total={total} size={PAGE_SIZE} onPageChange={setPage} />
        </section>

        {(editing ? canUpdate : canCreate) && <Form {...form}>
          <form
            id="community-manage-form"
            noValidate
            // 렌더 시점이 아니라 이벤트 시점에 handleSubmit 을 만든다 — onSubmit 이 읽는 동기 잠금 ref 를 렌더에서 읽지 않는다(react-hooks/refs).
            onSubmit={(event) => { void form.handleSubmit(onSubmit)(event); }}
            className="space-y-4"
            aria-label={editing ? '커뮤니티 수정' : '커뮤니티 등록'}
          >
            <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-muted-foreground">
              <Plus size={14} aria-hidden="true" /> {editing ? '커뮤니티 수정' : '새 커뮤니티'}
            </h3>
            <FormErrorSummary
              labels={{ cmntyNm: '커뮤니티 이름', cmntyIntroCn: '소개', tmpltId: '템플릿', useYn: '사용 여부' }}
              onNavigate={form.focusError}
            />
            <ShadcnFormField
              control={form.control}
              name="cmntyNm"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel>커뮤니티 이름</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={300} placeholder="예: 신입사원 모임" className="rounded-lg" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="cmntyIntroCn"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>소개</FormLabel>
                  <FormControl>
                    <Textarea {...field} value={field.value ?? ''} maxLength={4000} rows={3} placeholder="커뮤니티의 목적과 대상을 적어 주세요." className="rounded-lg" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {templateFieldShown && (
            <ShadcnFormField
              control={form.control}
              name="tmpltId"
              render={({ field }) => {
                // Radix needs the selected option to render its label even when the search or page changes.
                const selectedTemplate = field.value && !visibleTemplates.some(t => t.tmpltId === field.value)
                  ? activeTemplates.find(t => t.tmpltId === field.value)
                  : undefined;
                return <FormItem>
                  <FormLabel>템플릿</FormLabel>
                  {hasManyTemplates && (
                    <div className="space-y-2">
                      <label htmlFor={templateSearchId} className="text-sm">템플릿 이름 또는 ID 검색</label>
                      <Input
                        id={templateSearchId}
                        value={templateSearch}
                        onChange={(event) => {
                          setTemplateSearch(event.target.value);
                          setTemplatePage(1);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
                        }}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <p role="status" className="mr-auto text-xs text-muted-foreground">
                          {matchingTemplates.length === 0
                            ? '일치하는 템플릿이 없습니다.'
                            : `${matchingTemplates.length.toLocaleString()}개 중 ${firstTemplate + 1}–${firstTemplate + visibleTemplates.length}`}
                        </p>
                        <Button type="button" variant="outline" size="sm" disabled={currentTemplatePage === 1}
                          onClick={() => setTemplatePage(currentTemplatePage - 1)}>템플릿 목록 이전 페이지</Button>
                        <Button type="button" variant="outline" size="sm" disabled={currentTemplatePage === lastTemplatePage}
                          onClick={() => setTemplatePage(currentTemplatePage + 1)}>템플릿 목록 다음 페이지</Button>
                      </div>
                    </div>
                  )}
                  <Select
                    value={field.value || NO_TEMPLATE}
                    onValueChange={(value) => {
                      // 동적 기존 항목을 등록할 때 Radix의 native bridge가 빈 값을 보낼 수 있다.
                      // 해제는 명시적인 '템플릿 없음'만 허용하고 RHF의 reset 기본값으로 되돌리지 않는다.
                      if (value) field.onChange(value === NO_TEMPLATE ? '' : value);
                    }}
                  >
                    <FormControl>
                      <SelectTrigger className="rounded-lg" aria-label="템플릿">
                        <SelectValue placeholder="템플릿 선택" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value={NO_TEMPLATE}>템플릿 없음</SelectItem>
                      {preserveExistingTemplate && existingTemplateId && <SelectItem value={existingTemplateId}>
                        {existingTemplateId} (기존 선택 유지·사용 상태 확인 필요)
                      </SelectItem>}
                      {selectedTemplate && <SelectItem value={selectedTemplate.tmpltId}>
                        {selectedTemplate.tmpltNm || selectedTemplate.tmpltId}
                      </SelectItem>}
                      {visibleTemplates.map((template) => (
                          <SelectItem key={template.tmpltId} value={template.tmpltId}>
                            {template.tmpltNm || template.tmpltId}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">새 선택은 사용 중인 원장 항목만 가능합니다. 기존 선택은 유지할 수 있으며 경로 등록만으로 새 화면이 만들어지지는 않습니다.</p>
                  {isTemplateOptionsError && (
                    <p role="status" className="text-xs text-muted-foreground">
                      {getHttpStatus(templateOptionsError) === 403
                        ? '템플릿 조회 권한이 없어 새 템플릿 목록을 불러올 수 없습니다. 기존 선택만 유지할 수 있습니다.'
                        : '템플릿 목록을 불러오지 못했습니다. 기존 선택만 유지할 수 있습니다.'}
                    </p>
                  )}
                  <FormMessage />
                </FormItem>;
              }}
            />
            )}
            {editing && (
              <ShadcnFormField
                control={form.control}
                name="useYn"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>사용 여부</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger className="rounded-lg" aria-label="사용 여부">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="Y">사용</SelectItem>
                        <SelectItem value="N">사용 안 함(폐쇄)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
          </form>
        </Form>}
      </div>
    </StandardModal>
  );
}
