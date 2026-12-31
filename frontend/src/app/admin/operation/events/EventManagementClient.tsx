'use client';

import React, { useCallback, useRef, useState } from 'react';
import * as z from 'zod';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Eye, Loader2, Plus, Settings, Trash2, Users } from 'lucide-react';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { eventService, EventInfo } from '@/services/foundation/operation/eventService';
import { operationKeys } from '@/queries/operation-keys';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { EventInfoRequestSchema } from '@/types/generated-zod';
import { fromDateInputValue, toDisplayYmd } from '@/lib/format-date';
import { getTodayYmd } from '@/lib/date/today-ymd';
import { useKoreanToday } from '@/lib/hooks/use-korean-today';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { EventApplicationsPanel } from './EventApplicationsPanel';

/**
 * `<input type="date">` 는 `2026-05-01`(10자)을 준다. 그러나 evnt_bgng_ymd/evnt_end_ymd 는
 * length=8 YYYYMMDD 컬럼이고 DTO 도 @Size(max = 8) 이라, 종전에는 등록 요청이 **항상 400
 * (C001 "size must be between 0 and 8")** 으로 실패했다 = 행사 등록 기능이 동작한 적이 없다.
 * 저장소의 기존 관례(ScheduleCreateForm·ReportCreateForm·ScheduleDeptClient)와 동일하게
 * 경계에서 하이픈을 제거한다.
 */
const inputToYmd = (value?: string) => (value ?? '').replace(/-/g, '');

/**
 * 저장형(YYYYMMDD) → date input 값(YYYY-MM-DD).
 *
 * 편집으로 폼을 채울 때 필요하다. 8자가 아니면 빈 값으로 둔다 — 손상된 값을 임의로 보정하면
 * 사용자가 고치지 않은 채 저장돼 잘못된 날짜가 굳는다.
 */
const ymdToInput = (value?: string) => {
  const ymd = inputToYmd(value);
  return ymd.length === 8 ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : '';
};

const formatEventYmd = (value?: string) => toDisplayYmd(value, value || '-');

const isValidInputDate = (value: string): boolean => fromDateInputValue(value) !== '';

const eventInputDate = (label: string, generated: z.ZodOptional<z.ZodString>) => z.string()
  .trim()
  .min(1, `${label}을 선택해 주세요.`)
  .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} 형식을 확인해 주세요.`)
  .refine(isValidInputDate, `${label}을 확인해 주세요.`)
  .transform(inputToYmd)
  .pipe(generated.unwrap());

export const eventCreateSchema = EventInfoRequestSchema.pick({
  evntNm: true,
  evntCn: true,
  evntBgngYmd: true,
  evntEndYmd: true,
  evntUseCnt: true,
  picNm: true,
  prepMttr: true,
  pscpNope: true,
  aplyDdlnYmd: true,
}).extend({
  evntNm: EventInfoRequestSchema.shape.evntNm.trim().min(1, '행사 명칭을 입력해 주세요.'),
  evntCn: EventInfoRequestSchema.shape.evntCn.unwrap().trim().min(1, '상세 내용을 입력해 주세요.'),
  evntBgngYmd: eventInputDate('행사 시작일', EventInfoRequestSchema.shape.evntBgngYmd),
  evntEndYmd: eventInputDate('행사 종료일', EventInfoRequestSchema.shape.evntEndYmd),
  /*
    [2026-08-28] 담당자(picNm)·준비사항(prepMttr)을 폼에 올린다.

    서버 계약에는 있었지만 화면 어디에도 입력·표시가 없어, 저장은 보존만 하고
    (' 이 창에서 보이지 않는 값은 그대로 유지됩니다') 값이 실제로 무엇인지는 제품 어디에서도
    볼 수 없었다. 필수는 아니다 — 기존 행에 값이 없을 수 있고 서버도 요구하지 않는다.
  */
  picNm: EventInfoRequestSchema.shape.picNm.unwrap().trim().optional(),
  prepMttr: EventInfoRequestSchema.shape.prepMttr.unwrap().trim().optional(),
  evntUseCnt: z.string()
    .trim()
    .min(1, '참여 정원을 입력해 주세요.')
    .regex(/^\d+$/, '참여 정원은 0명 이상의 정수로 입력해 주세요.')
    .transform(Number)
    .pipe(EventInfoRequestSchema.shape.evntUseCnt.unwrap().finite().int().min(0, '참여 정원은 0명 이상이어야 합니다.')),
  /*
    [V2_152] 온라인 참가 신청의 정원과 마감일. 둘 다 고르지 않아도 된다 — 정원을 비우면 정원 없이 받고, 마감일을 비우면 신청을 받지 않는다(기존 행사는 사용자 화면에 나오지 않는다).
    받는다. 신청 정원은 '참여 정원'(안내 값)과 달리 서버가 신청을 막는 값이다.
  */
  pscpNope: z.string()
    .trim()
    .regex(/^\d*$/, '신청 정원은 1명 이상의 정수로 입력해 주세요.')
    .transform((value) => (value === '' ? undefined : Number(value)))
    .pipe(EventInfoRequestSchema.shape.pscpNope.unwrap().int().min(1, '신청 정원은 1명 이상이어야 합니다.').optional()),
  aplyDdlnYmd: z.string()
    .trim()
    .refine((value) => value === '' || isValidInputDate(value), '신청 마감일을 확인해 주세요.')
    .transform((value) => (value === '' ? undefined : inputToYmd(value)))
    .pipe(EventInfoRequestSchema.shape.aplyDdlnYmd),
}).refine((values) => values.evntEndYmd >= values.evntBgngYmd, {
  path: ['evntEndYmd'],
  message: '행사 종료일은 시작일보다 빠를 수 없습니다.',
}).refine((values) => values.aplyDdlnYmd === undefined || values.aplyDdlnYmd <= values.evntEndYmd, {
  path: ['aplyDdlnYmd'],
  message: '신청 마감일은 행사 종료일보다 늦을 수 없습니다.',
});

type EventCreateFormInput = z.input<typeof eventCreateSchema>;

const eventValidationLabels: Record<keyof EventCreateFormInput, string> = {
  evntNm: '행사 명칭',
  evntCn: '상세 내용',
  evntBgngYmd: '행사 시작일',
  evntEndYmd: '행사 종료일',
  evntUseCnt: '참여 정원',
  picNm: '담당자',
  prepMttr: '준비사항',
  pscpNope: '신청 정원',
  aplyDdlnYmd: '신청 마감일',
};

const EMPTY_EVENT_FORM: EventCreateFormInput = {
  evntNm: '',
  evntCn: '',
  evntBgngYmd: '',
  evntEndYmd: '',
  evntUseCnt: '0',
  picNm: '',
  prepMttr: '',
  pscpNope: '',
  aplyDdlnYmd: '',
};
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { omitNulls } from '@/lib/api/omit-nulls';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { canPermission } from '@/lib/auth/permissions';

/**
 * 이 라우트가 URL 에 싣는 쿼리 키 전수. 페이지 하나만 읽는다.
 *
 * 종전에는 들어온 쿼리를 통째로 복사해 재발행했다 — 모르는 이름이 한 번 들어오면 이동마다
 * 다시 붙는 캐리어였다. 새 파라미터를 도입하면 이 목록에 함께 넣어야 하고,
 * 빠뜨리면 이동 시 조용히 사라진다.
 */
const LIST_PARAM_KEYS = ['page'] as const;

type EventStatusFilter = 'ALL' | 'RECRUITING' | 'CLOSED' | 'OFFLINE';

const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const EVENT_MANAGE_DEFAULTS = { searchWrd: '', status: 'ALL', size: DEFAULT_PAGE_SIZE };
const STATUS_OPTIONS: ReadonlyArray<{ value: EventStatusFilter; label: string }> = [
  { value: 'ALL', label: '전체' },
  { value: 'RECRUITING', label: '신청 기간 중' },
  { value: 'CLOSED', label: '신청 마감' },
  { value: 'OFFLINE', label: '신청 미운영' },
];
const STATUS_LABEL_MAP: Record<Exclude<EventStatusFilter, 'ALL'>, string> = {
  RECRUITING: '신청 기간 중',
  CLOSED: '신청 마감',
  OFFLINE: '신청 미운영',
};
const VALID_STATUSES = new Set<string>(STATUS_OPTIONS.map((option) => option.value));

export default function EventManagementClient() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 조회 권한(EVENT_READ)만으로 들어온 사람은 종전에 눌러 본 뒤에야 403 을 만났다(표시 판정일 뿐, 서버 인가는 그대로다).
  const { user } = useAuth();
  const canReadEvent = canPermission(user, 'EVENT_READ');
  const canCreateEvent = canPermission(user, 'EVENT_CREATE');
  const canUpdateEvent = canPermission(user, 'EVENT_UPDATE');
  const canUpdateAllEvents = canPermission(user, 'EVENT_UPDATE_ALL');
  const canDeleteEvent = canPermission(user, 'EVENT_DELETE');
  const canDeleteAllEvents = canPermission(user, 'EVENT_DELETE_ALL');

  const isEventOwner = (event: Pick<EventInfo, 'frstRgtrId'>) =>
    Boolean(user?.id) && Boolean(event.frstRgtrId) && event.frstRgtrId === user?.id;
  const canEditEventRow = (event: Pick<EventInfo, 'frstRgtrId'>) =>
    canUpdateEvent && (canUpdateAllEvents || isEventOwner(event));
  const canManageApplicantsRow = (event: Pick<EventInfo, 'frstRgtrId'>) =>
    canReadEvent && (canUpdateAllEvents || isEventOwner(event));
  const canDeleteEventRow = (event: Pick<EventInfo, 'frstRgtrId'>) =>
    canDeleteEvent && (canDeleteAllEvents || isEventOwner(event));

  // 페이지 번호는 URL 파생값이다(공유·새로고침·뒤로가기 복원).
  // ADR-0009는 URL 사용을 의무화하지 않는다. 이 화면은 검색어를 로컬 상태로 유지한다.
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const setPage = useCallback((next: number) => {
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams]);

  const [listState, updateListState] = useSessionListState('operation-events', EVENT_MANAGE_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  if (page === 1 && pendingResetFilterKey !== null) setPendingResetFilterKey(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // [2026-09-26 DIP C9] 검색어는 `조회`/Enter 로 적용된 값이다(카탈로그 G2). 종전에는 타이핑을 디바운스해 조회했다.
  const searchWrd = listState.searchWrd;
  const status: EventStatusFilter = VALID_STATUSES.has(listState.status) ? (listState.status as EventStatusFilter) : 'ALL';
  const statusParam = status === 'ALL' ? undefined : status;
  const pageSize = PAGE_SIZE_OPTIONS.includes(listState.size) ? listState.size : DEFAULT_PAGE_SIZE;
  const filterKey = `${searchWrd}|${status}|${pageSize}`;
  // URL ?page=1 이동이 비동기라 조건 변경 직후 낡은 ?page=3 으로 조회·보정이 먼저 나가지 않게 막는다.
  const awaitingPageReset = page !== 1 && pendingResetFilterKey === filterKey;
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [form, setForm] = useState<EventCreateFormInput>(EMPTY_EVENT_FORM);
  /**
   * 편집 중인 행사의 **원본 DTO**. null 이면 등록이다.
   *
   * [2026-08-28] 종전에는 등록·삭제만 있었다. 수정 경로는 위아래로 다 열려 있었는데
   * (PUT /events/{evntSn} → eventService.updateEvent) 화면이 부르지 않았다. 그래서 오타 하나에도
   * 행사를 지우고 다시 만들어야 했고, **필수로 입력한 '상세 내용'(evntCn)을 다시 볼 방법이
   * 아예 없었다** — 목록 컬럼에 없고 상세 화면도 없었다.
   *
   * ⚠ 원본을 통째로 들고 있는 이유: PUT 은 전체 DTO 를 받는데 이 폼은 5개 필드만 다룬다.
   *   폼 값만 보내면 picNm·prepMttr·evntTypeCd 같은 화면에 없는 값이 지워진다.
   *   저장할 때 원본 위에 편집분만 덮는다. (승인 여부·승인일은 승인 흐름이 없어 2026-10-19 계약에서 걷었다.)
   */
  const [editingEvent, setEditingEvent] = useState<EventInfo | null>(null);
  const [isLoadingEvent, setIsLoadingEvent] = useState(false);
  const [editingViewOnly, setEditingViewOnly] = useState(false);
  // 수정 권한이 없거나 타인 행사에 *_ALL 대행 권한이 없으면 조회 전용이다 — 같은 창으로 상세 내용·담당자·준비사항을 읽기만 한다.
  const isViewOnly = editingViewOnly && (editingEvent !== null || isLoadingEvent);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitPendingRef = useRef(false);
  // 상세 조회의 요청 번호. 창을 닫거나 등록을 열면 올려, 그 뒤에 도착한 응답이 지금 창의 대상·값·열림 상태를 바꾸지 못하게 한다.
  const editRequestSeqRef = useRef(0);
  const deleteFlight = useSingleFlight<number>();
  // [V2_152] 신청자 창 — 고른 행사의 참가 신청을 보고 승인·반려한다.
  const [applicantsEvent, setApplicantsEvent] = useState<EventInfo | null>(null);
  const validation = useManualFormValidation(eventCreateSchema, { labels: eventValidationLabels });

  const today = useKoreanToday();
  // --- Data Fetching ---
  const eventsQuery = useQuery({
    queryKey: [...operationKeys.eventsRoot, searchWrd, page, pageSize, status, today],
    queryFn: () => eventService.getEvents({
      searchWrd,
      page,
      size: pageSize,
      ...(statusParam ? { status: statusParam } : {}),
    }),
    enabled: !awaitingPageReset,
  });
  const { data: eventsData, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = eventsQuery;
  const isClamping = useQueryPageClamp({
    query: eventsQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => [...operationKeys.eventsRoot, searchWrd, targetPage, pageSize, status, today],
    onPageChange: (nextPage) => {
      if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
      setPage(nextPage);
    },
    enabled: !awaitingPageReset,
  });

  const displayItems: EventInfo[] = eventsData?.list ?? [];
  const totalItems = eventsData?.total ?? 0;
  const totalPages = Math.ceil(totalItems / pageSize);

  const refreshEvents = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: operationKeys.eventsRoot }),
    queryClient.invalidateQueries({ queryKey: operationKeys.openEvents }),
    queryClient.invalidateQueries({ queryKey: operationKeys.externalHrEventOptions }),
  ]);

  // --- Mutations ---
  const updateMutation = useMutation({
    mutationFn: ({ evntSn, data }: { evntSn: number; data: Parameters<typeof eventService.createEvent>[0] }) =>
      eventService.updateEvent(evntSn, data),
  });

  const createMutation = useMutation({
    mutationFn: (data: Parameters<typeof eventService.createEvent>[0]) => eventService.createEvent(data),
  });

  const deleteMutation = useMutation({
    mutationFn: ({ evntSn, version }: { evntSn: number; version: number }) =>
      eventService.deleteEvent(evntSn, version),
    onSuccess: () => {
      toast('행사가 성공적으로 삭제되었습니다.', 'success');
      void refreshEvents();
    },
  });

  const handleSubmit = async (e: React.FormEvent) => {
    if (isViewOnly) { e.preventDefault(); return; }
    e.preventDefault();
    // 상세가 오기 전에는 저장 대상(등록인지, 어느 행사의 수정인지)이 정해지지 않았다.
    if (isLoadingEvent || submitPendingRef.current) return;
    const validated = validation.validate(form);
    if (!validated) return;
    // 예전 규칙(시작일 < 마감일 ≤ 종료일)이나 과거 마감일이 저장된 행은 날짜를 그대로 둔 채 다른 항목을 고칠 수 있다.
    const previousDeadline = editingEvent?.aplyDdlnYmd ? inputToYmd(editingEvent.aplyDdlnYmd) : undefined;
    const previousBegin = editingEvent?.evntBgngYmd ? inputToYmd(editingEvent.evntBgngYmd) : undefined;
    const deadlineChanged = !editingEvent || validated.aplyDdlnYmd !== previousDeadline;
    const beginChanged = !editingEvent || validated.evntBgngYmd !== previousBegin;
    const dateChanged = deadlineChanged || beginChanged;
    if (validated.aplyDdlnYmd !== undefined) {
      if (deadlineChanged && validated.aplyDdlnYmd < getTodayYmd()) {
        validation.setFormErrors({ aplyDdlnYmd: '신청 마감일은 오늘 이후로 지정해 주세요.' });
        return;
      }
      if (dateChanged && validated.aplyDdlnYmd > validated.evntBgngYmd) {
        validation.setFormErrors({ aplyDdlnYmd: '신청 마감일은 행사 시작일보다 늦을 수 없습니다.' });
        return;
      }
    }

    submitPendingRef.current = true;
    setIsSubmitting(true);
    try {
      if (editingEvent) {
        /*
          원본을 먼저 펼치고 편집분을 덮는다 — 화면에 없는 필드를 지우지 않기 위해서다.

          ⚠ 원본의 null 은 **떨어뜨려야** 한다. 생성 계약의 요청 스키마는 이 필드들을
          `.optional()`(null 거부)로, 응답 스키마는 `.optional().nullable()` 로 선언한다
          (방향 비대칭). 이 화면의 등록 경로는 evntTypeCd 등을
          보내지 않아 서버가 null 로 저장하므로, 그렇게 만든 행을 수정하려
          하면 null 이 그대로 요청에 실려 `parseGeneratedOperationRequest` 가 **HTTP 전에**
          throw 했다 — 즉 이 화면으로 만든 행사는 이름 한 글자도 고칠 수 없었고, 서버에
          요청이 닿지 않아 로그에도 단서가 없었다.
        */
        const editableOriginal = { ...editingEvent };
        delete editableOriginal.seatsTaken;
        await updateMutation.mutateAsync({
          evntSn: editingEvent.evntSn,
          data: {
            ...omitNulls(editableOriginal),
            ...validated,
            bizYr: validated.evntBgngYmd.slice(0, 4),
          },
        });
        toast('행사 정보를 수정했습니다.', 'success');
        await refreshEvents();
        setIsCreateModalOpen(false);
        setEditingEvent(null);
        setEditingViewOnly(false);
        setForm(EMPTY_EVENT_FORM);
        validation.setFormErrors({}, false);
        return;
      }
      await createMutation.mutateAsync({
        ...validated,
        bizYr: validated.evntBgngYmd.slice(0, 4),
      });
      toast('행사가 성공적으로 생성되었습니다.', 'success');
      await refreshEvents();
      setIsCreateModalOpen(false);
      setForm(EMPTY_EVENT_FORM);
      validation.setFormErrors({}, false);
    } catch (mutationError: unknown) {
      if (isConflictError(mutationError)) void refreshEvents();
      const fieldErrors = extractFieldErrors(mutationError);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else toast(extractErrorMessage(mutationError, editingEvent ? '행사 정보를 수정하지 못했습니다.' : '행사를 등록하지 못했습니다.'), 'error');
    } finally {
      submitPendingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleOpenCreate = () => {
    editRequestSeqRef.current += 1;
    setIsLoadingEvent(false);
    validation.setFormErrors({}, false);
    setEditingEvent(null);
    setEditingViewOnly(false);
    setForm(EMPTY_EVENT_FORM);
    setIsCreateModalOpen(true);
  };

  /** 행 열기 = 수정. 상세 전용 화면을 새로 만들지 않고 등록 모달을 그대로 재사용한다. */
  const handleOpenEdit = async (event: EventInfo) => {
    if (submitPendingRef.current) return;
    const requestSeq = ++editRequestSeqRef.current;
    validation.setFormErrors({}, false);
    setEditingViewOnly(!canEditEventRow(event));
    setIsLoadingEvent(true);
    setIsCreateModalOpen(true);
    try {
      // 목록 응답에 없는 필드(prepMttr 등)까지 받아야 저장 시 지우지 않는다.
      const detail = await eventService.getEvent(event.evntSn);
      if (editRequestSeqRef.current !== requestSeq) return;
      setEditingViewOnly(!canEditEventRow(detail));
      setEditingEvent(detail);
      setForm({
        evntNm: detail.evntNm ?? '',
        evntCn: detail.evntCn ?? '',
        picNm: detail.picNm ?? '',
        prepMttr: detail.prepMttr ?? '',
        evntBgngYmd: ymdToInput(detail.evntBgngYmd),
        evntEndYmd: ymdToInput(detail.evntEndYmd),
        evntUseCnt: String(detail.evntUseCnt ?? 0),
        pscpNope: detail.pscpNope ? String(detail.pscpNope) : '',
        aplyDdlnYmd: ymdToInput(detail.aplyDdlnYmd),
      });
    } catch (loadError: unknown) {
      if (editRequestSeqRef.current !== requestSeq) return;
      setIsCreateModalOpen(false);
      setEditingViewOnly(false);
      toast(extractErrorMessage(loadError, '행사 정보를 불러오지 못했습니다.'), 'error');
    } finally {
      if (editRequestSeqRef.current === requestSeq) setIsLoadingEvent(false);
    }
  };

  const handleCreateModalOpenChange = (open: boolean) => {
    if (!open && submitPendingRef.current) return;
    setIsCreateModalOpen(open);
    if (!open) {
      editRequestSeqRef.current += 1;
      setIsLoadingEvent(false);
      setEditingEvent(null);
      setEditingViewOnly(false);
    }
  };

  // [2026-10-01] 폼에 입력이 있으면 Esc·배경·X 닫기 전에 확인한다(StandardModal 과 같은 보호).
  const unsavedGuard = useUnsavedCloseGuard({ isOpen: isCreateModalOpen, onClose: () => handleCreateModalOpenChange(false) });

  const handleSearchChange = (value: string) => {
    updateListState({ searchWrd: value });
    // 3페이지에서 검색해 빈 화면이 되는 것을 막는다.
    if (page !== 1) {
      setPendingResetFilterKey(`${value}|${status}|${pageSize}`);
      setPage(1);
    }
  };
  const clearSearch = () => {
    setResetToken((token) => token + 1);
    updateListState({ searchWrd: '' });
    if (page !== 1) {
      setPendingResetFilterKey(`|${status}|${pageSize}`);
      setPage(1);
    }
  };
  const clearStatus = () => {
    updateListState({ status: 'ALL' });
    if (page !== 1) {
      setPendingResetFilterKey(`${searchWrd}|ALL|${pageSize}`);
      setPage(1);
    }
  };
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ searchWrd: '', status: 'ALL' });
    if (page !== 1) {
      setPendingResetFilterKey(`|ALL|${pageSize}`);
      setPage(1);
    }
  };
  const activeFilters: ActiveFilterChip[] = [
    ...(searchWrd ? [{ id: 'searchWrd', label: `행사 명칭 · 상세 내용: ${searchWrd}`, onClear: clearSearch }] : []),
    ...(status !== 'ALL' ? [{ id: 'status', label: `상태: ${STATUS_LABEL_MAP[status]}`, onClear: clearStatus }] : []),
  ];
  const hasActiveFilter = Boolean(searchWrd) || status !== 'ALL';
  const showRecovery = !isListPending && !isClamping && !isPlaceholderData && !isError
    && eventsData !== undefined && displayItems.length === 0 && hasActiveFilter;
  const recoveryActions = searchWrd && status !== 'ALL'
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearSearch },
        { id: 'all-status', label: '전체 상태로 보기', onClick: clearStatus },
      ]
    : [];

  const handleDelete = async (event: EventInfo) => {
    const { evntSn, version } = event;
    if (typeof version !== 'number') {
      toast('행사 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      await refreshEvents();
      return;
    }
    await deleteFlight.runFor(evntSn, async () => {
      try {
        const ok = await confirm({
          title: '행사 삭제',
          message: `'${event.evntNm}' 행사를 삭제합니다. 삭제된 행사는 복구할 수 없습니다. 외부인사가 등록되어 있거나 활성 참가 신청이 있으면 먼저 정리(외부인사 삭제·신청 반려)해야 합니다.`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!ok) return;
        await deleteMutation.mutateAsync({ evntSn, version });
      } catch (deleteError) {
        // 서버는 외부인사가 남은 행사를 409 와 건수로 거부한다. 그 사유를 버리지 않는다.
        if (isConflictError(deleteError)) void refreshEvents();
        toast(extractErrorMessage(deleteError, '행사 삭제에 실패했습니다.'), 'error');
      }
    });
  };

  // --- DataTable Configuration ---
  const eventColumns: Column<EventInfo>[] = [
    {
      header: '행사 명칭',
      accessor: (event) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-[length:var(--font-size-body)] font-medium text-foreground">
            {event.evntNm}
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {formatEventYmd(event.evntBgngYmd)} ~ {formatEventYmd(event.evntEndYmd)}
          </span>
        </div>
      )
    },
    {
      header: '참여 정원',
      accessor: (event) => (
        <div className="flex flex-col gap-0.5 text-xs">
          <span className="text-[length:var(--font-size-body)] tabular-nums text-foreground">{event.evntUseCnt}명</span>
          <span className="tabular-nums text-muted-foreground">
            {event.aplyDdlnYmd ? `신청 ${event.seatsTaken ?? 0}${event.pscpNope ? `/${event.pscpNope}` : ''}명 · 마감 ${formatEventYmd(event.aplyDdlnYmd)}` : '온라인 신청 미운영'}
          </span>
        </div>
      ),
      className: 'w-44'
    },
    // 상세 내용·담당자·준비사항은 목록 열에 없고 이 창으로만 볼 수 있다. 수정 권한이 없으면 같은 창을 조회 전용으로 연다.
    {
      header: '관리',
      className: 'text-right w-40',
      accessor: (event: EventInfo) => {
        const isDeleting = deleteFlight.pendingKey === event.evntSn;
        const canEditRow = canEditEventRow(event);
        const canManageApplicants = canManageApplicantsRow(event);
        const canDeleteRow = canDeleteEventRow(event);
        return (
        <div className="flex items-center justify-end gap-1 pr-4">
          {/* 수정 경로는 서버·서비스에 이미 있었고 화면만 부르지 않았다(2026-08-28). */}
          <Button
            variant="ghost"
            size="icon"
            disabled={deleteFlight.pendingKey !== null || submitPendingRef.current}
            aria-label={canEditRow ? `${event.evntNm} 수정` : `${event.evntNm} 상세 보기`}
            onClick={() => { void handleOpenEdit(event); }}
            className="rounded-md text-muted-foreground"
          >
            {canEditRow ? <Settings size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
          </Button>
          {canManageApplicants && (
          <Button
            variant="ghost"
            size="icon"
            disabled={deleteFlight.pendingKey !== null}
            aria-label={`${event.evntNm} 신청자`}
            onClick={() => setApplicantsEvent(event)}
            className="rounded-md text-muted-foreground"
          >
            <Users size={16} aria-hidden="true" />
          </Button>
          )}
          {canDeleteRow && (
          <Button
            variant="ghost"
            size="icon"
            data-testid="delete-event-btn"
            disabled={deleteFlight.pendingKey !== null}
            aria-busy={isDeleting}
            aria-label={isDeleting ? `${event.evntNm} 삭제 중` : `${event.evntNm} 삭제`}
            onClick={() => { void handleDelete(event); }}
            className="rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive-emphasis"
          >
            {isDeleting
              ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              : <Trash2 size={16} aria-hidden="true" />}
          </Button>
          )}
        </div>
        );
      }
    },
  ];

  const canViewApplicants = applicantsEvent !== null && canManageApplicantsRow(applicantsEvent);
  const applicantsAuthKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}:${canReadEvent ? '1' : '0'}:${canUpdateAllEvents ? '1' : '0'}`;
  const [prevApplicantsAuthKey, setPrevApplicantsAuthKey] = useState(applicantsAuthKey);
  if (prevApplicantsAuthKey !== applicantsAuthKey) {
    setPrevApplicantsAuthKey(applicantsAuthKey);
    if (applicantsEvent !== null && !canManageApplicantsRow(applicantsEvent)) {
      setApplicantsEvent(null);
    }
  }

  return (
    <WorkListPage
      title="행사 운영 센터"
      description="사내 행사 및 캠페인을 조회·등록·수정합니다."
      breadcrumbItems={[{ label: '운영지원' }, { label: '행사관리' }]}
      filterStateKey="operation-events"
      activeFilters={activeFilters}
      // 조회 실패 시 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={isError || eventsData === undefined ? undefined : totalItems}
      actions={canCreateEvent ? (
        <Button size="sm" onClick={handleOpenCreate} className="gap-2">
          <Plus size={16} aria-hidden="true" /> 행사 등록
        </Button>
      ) : undefined}
      filter={
        /*
          [2026-08-28] 라벨이 '행사 명칭' 이었지만 서버는 명칭과 상세 내용을 함께 찾는다
          (EventInfoRepository: evntCn LIKE … OR evntNm LIKE …). 제목에 없는 검색어로 행이
          섞여 나오는 이유를 화면이 말하지 않았고, 라벨은 오히려 '명칭으로 찾는다'고 단정했다.
          라벨은 **서버가 실제로 검색하는 필드만** 적는다(EventInfoRepository 는 evntNm·evntCn 을 본다).
        */
        <KeywordFilter
          label="행사 명칭 · 상세 내용"
          searchHint="행사 명칭과 상세 내용에서 검색합니다."
          placeholder="행사 명칭 또는 상세 내용"
          value={searchWrd}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          leading={
            <div role="group" aria-label="신청 상태" className="flex flex-wrap items-center gap-1">
              {STATUS_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={status === option.value}
                  onClick={() => {
                    updateListState({ status: option.value });
                    if (page !== 1) {
                      setPendingResetFilterKey(`${searchWrd}|${option.value}|${pageSize}`);
                      setPage(1);
                    }
                  }}
                  className={cn(
                    'h-[var(--control-h)] whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
                    status === option.value
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          }
          onSearch={handleSearchChange}
          onReset={handleResetAll}
        />
      }
    >
      <StandardDataTable
        accessibleLabel="행사 목록"
        columns={eventColumns}
        data={displayItems}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && (isFetching || awaitingPageReset)}
        error={isError ? (error as Error) : null}
        onRetry={() => refetch()}
        emptyMessage={emptyResultMessage(
          searchWrd,
          status !== 'ALL' ? '선택한 상태의 행사가 없습니다.' : '등록된 행사가 없습니다.',
        )}
        keyField="evntSn"
        pagination={{
          currentPage: page,
          totalPages: totalPages,
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize,
          onPageChange: (p) => {
            if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
            setPage(p);
          },
          onPageSizeChange: (nextSize) => {
            updateListState({ size: nextSize });
            if (page !== 1) {
              setPendingResetFilterKey(`${searchWrd}|${status}|${nextSize}`);
              setPage(1);
            }
          },
          pageSizeOptions: PAGE_SIZE_OPTIONS,
        }}
      />
      {showRecovery && (
        <EmptyRecoveryBar
          className="mt-3"
          focusTargetRef={searchInputRef}
          actions={recoveryActions}
          onResetAll={handleResetAll}
        />
      )}

      {/* Creation Modal */}
      <Dialog open={isCreateModalOpen} onOpenChange={(open) => { if (open) handleCreateModalOpenChange(true); else unsavedGuard.requestClose(); }}>
        {/*
          [2026-08-28] `overflow-hidden` 단독을 걷어내고 세로 스크롤을 준다.

          종전에는 높이 제한도 스크롤도 없이 넘치는 부분을 **잘라내기만** 했다. 폼이 뷰포트보다
          길어지면 DialogFooter(제출·취소)가 잘린 영역으로 들어가 **물리적으로 누를 수 없다.**
          담당자·준비사항 두 필드를 더하자 1280×720 에서 정확히 그 상태가 됐다 — 사용자는
          다 입력하고도 저장할 방법이 없고, e2e 는 클릭이 영원히 대기하다 죽었다(PR #508 CI).

          잘라내는 것과 스크롤을 주는 것의 차이가 곧 "저장할 수 있는가" 다.
        */}
        <DialogContent onInputCapture={unsavedGuard.trackInput} onChangeCapture={unsavedGuard.trackInput} className="max-h-[90vh] overflow-y-auto rounded-lg border-none p-0 shadow-lg">
          <div className="border-b border-border bg-card pb-3 pl-5 pr-10 pt-4">
            <DialogHeader>
              <DialogTitle className="text-base font-semibold text-foreground">
                {isViewOnly ? '행사 상세' : editingEvent ? '행사 정보 수정' : '신규 행사 등록'}
              </DialogTitle>
              <DialogDescription className="text-[length:var(--font-size-body)] text-muted-foreground">
                {isLoadingEvent
                  ? '행사 정보를 불러오는 중입니다…'
                  : isViewOnly
                    ? '조회 전용입니다. 행사 정보를 수정할 권한이 없습니다.'
                  : editingEvent
                    ? '이 창에서 보이지 않는 값은 그대로 유지됩니다.'
                    : '행사 기본 정보를 입력해 주세요.'}
              </DialogDescription>
            </DialogHeader>
          </div>
          <form onSubmit={handleSubmit} noValidate className="space-y-[var(--form-gap)] bg-card px-5 py-4">
            <FormErrorSummary
              errors={validation.errors}
              labels={eventValidationLabels}
              onNavigate={validation.focusError}
            />
            {/* 조회 전용이면 입력을 통째로 잠근다 — 값은 읽히고 바꿀 수는 없다. */}
            <fieldset disabled={isViewOnly} className="min-w-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-[var(--form-gap)]">
              <div className="sm:col-span-2 space-y-2">
                <Label htmlFor="evntNm" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  행사 명칭 <span aria-hidden="true" className="text-destructive-emphasis">*</span>
                </Label>
                <Input
                  id="evntNm"
                  {...validation.fieldProps('evntNm')}
                  aria-label="행사 명칭"
                  value={form.evntNm}
                  onChange={(e) => {
                    validation.clearError('evntNm');
                    setForm({ ...form, evntNm: e.target.value });
                  }}
                  placeholder="행사 명칭을 입력해 주세요"
                  className="h-[var(--control-h)]"
                  required
                  maxLength={200}
                />
                {validation.errors.evntNm ? (
                  <p {...validation.messageProps('evntNm')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="sm:col-span-2 space-y-2">
                <Label htmlFor="evntCn" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  상세 내용 <span aria-hidden="true" className="text-destructive-emphasis">*</span>
                </Label>
                <Textarea
                  id="evntCn"
                  {...validation.fieldProps('evntCn')}
                  aria-label="상세 내용"
                  value={form.evntCn}
                  onChange={(e) => {
                    validation.clearError('evntCn');
                    setForm({ ...form, evntCn: e.target.value });
                  }}
                  placeholder="상세 내용을 입력해 주세요"
                  rows={4}
                  required
                  maxLength={4000}
                />
                {validation.errors.evntCn ? (
                  <p {...validation.messageProps('evntCn')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="evntBgngYmd" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  행사 시작일 <span aria-hidden="true" className="text-destructive-emphasis">*</span>
                </Label>
                <Input
                  id="evntBgngYmd"
                  {...validation.fieldProps('evntBgngYmd')}
                  aria-label="행사 시작일"
                  type="date"
                  value={form.evntBgngYmd}
                  onChange={(e) => {
                    validation.clearError('evntBgngYmd');
                    setForm({ ...form, evntBgngYmd: e.target.value });
                  }}
                  className="h-[var(--control-h)]"
                  required
                />
                {validation.errors.evntBgngYmd ? (
                  <p {...validation.messageProps('evntBgngYmd')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="evntEndYmd" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  행사 종료일 <span aria-hidden="true" className="text-destructive-emphasis">*</span>
                </Label>
                <Input
                  id="evntEndYmd"
                  {...validation.fieldProps('evntEndYmd')}
                  aria-label="행사 종료일"
                  type="date"
                  value={form.evntEndYmd}
                  onChange={(e) => {
                    validation.clearError('evntEndYmd');
                    setForm({ ...form, evntEndYmd: e.target.value });
                  }}
                  className="h-[var(--control-h)]"
                  required
                />
                {validation.errors.evntEndYmd ? (
                  <p {...validation.messageProps('evntEndYmd')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="sm:col-span-2 space-y-2">
                <Label htmlFor="evntUseCnt" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  참여 정원 (명) <span aria-hidden="true" className="text-destructive-emphasis">*</span>
                </Label>
                <Input
                  id="evntUseCnt"
                  {...validation.fieldProps('evntUseCnt')}
                  aria-label="참여 정원 (명)"
                  type="number"
                  value={form.evntUseCnt}
                  onChange={(e) => {
                    validation.clearError('evntUseCnt');
                    setForm({ ...form, evntUseCnt: e.target.value });
                  }}
                  className="h-[var(--control-h)]"
                  required
                  min={0}
                  step={1}
                />
                <p className="text-xs text-muted-foreground">행사의 총 안내용 정원입니다(온라인 신청 제한은 아래 신청 정원 사용).</p>
                {validation.errors.evntUseCnt ? (
                  <p {...validation.messageProps('evntUseCnt')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="pscpNope" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  신청 정원 (명)
                </Label>
                <Input
                  id="pscpNope"
                  {...validation.fieldProps('pscpNope')}
                  aria-describedby={[validation.fieldProps('pscpNope')['aria-describedby'], 'pscpNope-hint'].filter(Boolean).join(' ')}
                  type="number"
                  value={form.pscpNope ?? ''}
                  onChange={(e) => {
                    validation.clearError('pscpNope');
                    setForm({ ...form, pscpNope: e.target.value });
                  }}
                  className="h-[var(--control-h)]"
                  min={1}
                  step={1}
                />
                <p id="pscpNope-hint" className="text-xs text-muted-foreground">온라인 신청을 실제로 제한하는 정원입니다. 비우면 정원 없이 받습니다.</p>
                {validation.errors.pscpNope ? (
                  <p {...validation.messageProps('pscpNope')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="aplyDdlnYmd" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  신청 마감일
                </Label>
                <Input
                  id="aplyDdlnYmd"
                  {...validation.fieldProps('aplyDdlnYmd')}
                  aria-describedby={[validation.fieldProps('aplyDdlnYmd')['aria-describedby'], 'aplyDdlnYmd-hint'].filter(Boolean).join(' ')}
                  type="date"
                  value={form.aplyDdlnYmd ?? ''}
                  onChange={(e) => {
                    validation.clearError('aplyDdlnYmd');
                    setForm({ ...form, aplyDdlnYmd: e.target.value });
                  }}
                  className="h-[var(--control-h)]"
                />
                <p id="aplyDdlnYmd-hint" className="text-xs text-muted-foreground">정하면 사용자의 행사 참가 화면에서 이날까지 신청을 받습니다. 비우면 신청을 받지 않습니다.</p>
                {validation.errors.aplyDdlnYmd ? (
                  <p {...validation.messageProps('aplyDdlnYmd')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              {/*
                [2026-08-28] 담당자·준비사항을 화면에 올린다. 서버 계약에는 있었지만 입력도
                표시도 없어서, 저장 시 보존만 하고("이 창에서 보이지 않는 값은 그대로
                유지됩니다") 값이 무엇인지는 제품 어디에서도 볼 수 없었다. 필수는 아니다 —
                기존 행에 값이 없을 수 있고 서버도 요구하지 않는다.
              */}
              <div className="sm:col-span-2 space-y-2">
                <Label htmlFor="picNm" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  담당자
                </Label>
                <Input
                  id="picNm"
                  {...validation.fieldProps('picNm')}
                  aria-label="담당자"
                  value={form.picNm ?? ''}
                  onChange={(e) => {
                    validation.clearError('picNm');
                    setForm({ ...form, picNm: e.target.value });
                  }}
                  maxLength={100}
                  className="h-[var(--control-h)]"
                  placeholder="예: 총무팀 김담당"
                />
                {validation.errors.picNm ? (
                  <p {...validation.messageProps('picNm')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
              <div className="sm:col-span-2 space-y-2">
                <Label htmlFor="prepMttr" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                  준비사항
                </Label>
                <Textarea
                  id="prepMttr"
                  {...validation.fieldProps('prepMttr')}
                  aria-label="준비사항"
                  value={form.prepMttr ?? ''}
                  onChange={(e) => {
                    validation.clearError('prepMttr');
                    setForm({ ...form, prepMttr: e.target.value });
                  }}
                  maxLength={2500}
                  placeholder="예: 버스 2대 예약, 현수막 제작"
                  // 글자 크기는 다른 칸과 같은 본문 토큰이다(공용 기본 text-base md:text-sm 을 둘 다 덮는다). 조회 전용은 읽으러 연 본문이라
                  //   잠가도 흐리게 하지 않는다.
                  className={cn('min-h-[96px] resize-y text-[length:var(--font-size-body)] md:text-[length:var(--font-size-body)]', isViewOnly && 'disabled:opacity-100')}
                />
                {validation.errors.prepMttr ? (
                  <p {...validation.messageProps('prepMttr')} className="text-xs font-bold text-destructive-emphasis" />
                ) : null}
              </div>
            </div>
            </fieldset>
            <DialogFooter className="border-t border-border pt-3">
              <Button
                type="button"
                variant="ghost"
                disabled={isSubmitting || createMutation.isPending}
                onClick={() => handleCreateModalOpenChange(false)}
>
                {isViewOnly ? '닫기' : '취소'}
              </Button>
              {!isViewOnly && (
              <Button type="submit" disabled={isSubmitting || createMutation.isPending || isLoadingEvent} aria-busy={(isSubmitting || createMutation.isPending) || undefined} className="px-6">
                {isSubmitting || createMutation.isPending || updateMutation.isPending
                  ? (editingEvent ? '저장 중...' : '등록 중...')
                  : (editingEvent ? '변경 사항 저장' : '행사 등록')}
              </Button>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={canViewApplicants} onOpenChange={(open) => { if (!open) setApplicantsEvent(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{canViewApplicants ? applicantsEvent?.evntNm : ''} 신청자</DialogTitle>
            <DialogDescription>참가 신청을 승인하거나 반려합니다. 반려한 신청은 다시 신청할 수 없습니다.</DialogDescription>
          </DialogHeader>
          {canViewApplicants ? (
            <EventApplicationsPanel evntSn={applicantsEvent.evntSn} eventName={applicantsEvent.evntNm ?? '행사'} />
          ) : null}
        </DialogContent>
      </Dialog>
    </WorkListPage>
  );
}
