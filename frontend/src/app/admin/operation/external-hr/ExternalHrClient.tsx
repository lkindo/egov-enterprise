'use client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import {
  externalHrAdminService,
  type ExternalHr,
  type ExternalHrListItem,
} from '@/services/foundation/operation/ExternalHrAdminService';
import type { EventOptionPage } from './event-options';
import { EventPickerSearch, useEventPicker } from './event-picker';
import { operationKeys } from '@/queries/operation-keys';
import type { PageResponse } from '@/types/foundation/system';
import { useToast } from '@/app/components/ui/toast';
import { Eye, Loader2, Pencil, Plus, RefreshCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { summarizeError } from '@/lib/safe-error-log';
import { isConflictError, keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { FilterSelect } from '@/app/components/patterns/filter-select';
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
import dynamic from 'next/dynamic';

const StandardModal = dynamic(() => import('@/app/components/ui/standard-modal').then(mod => mod.StandardModal), {
  ssr: false,
  // 모달은 열릴 때만 마운트되므로 레이아웃 점유가 없다. 로딩 placeholder 를 두지 않는다.
  loading: () => null,
});

import { ExternalHrDtoRequestSchema } from '@/types/generated-zod';
import { toDisplayYmd } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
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

/** 식별자 축 — 등록·수정 공통. 복합키라 수정 모드에서는 입력이 잠긴다. */
const identityShape = {
  // [2026-08-28] 문구를 실제 조작에 맞춘다 — 이제 목록에서 고른다.
  evntSn: ExternalHrDtoRequestSchema.shape.evntSn.int().positive('소속 행사를 선택해 주세요.'),
  otsdHrId: ExternalHrDtoRequestSchema.shape.otsdHrId.min(1, '외부인사 ID를 입력하세요.'),
};

/**
 * 값이 있을 때만 형식을 본다 — 빈 값은 통과시킨다.
 *
 * 수정 모드에서 쓰는 완화 규칙이다. 형식 검사까지 풀면 잘못된 이메일·생년월일이 그대로 저장되므로
 * 형식은 유지하고 "반드시 채워야 한다"만 뺀다.
 */
const formatOnly = (field: z.ZodString, check: (value: string) => boolean, message: string) =>
  field.refine((value) => !value || check(value), message);

/** 등록 폼 — 새 인사를 만들 때는 연락처·생년월일까지 갖춰 받는다. */
export const externalHrSchema = ExternalHrDtoRequestSchema.extend({
  ...identityShape,
  otsdHrNm: ExternalHrDtoRequestSchema.shape.otsdHrNm.unwrap().min(1, '성명을 입력하세요.'),
  ogdpInstNm: ExternalHrDtoRequestSchema.shape.ogdpInstNm.unwrap().min(1, '소속기관을 입력하세요.'),
  areaNo: ExternalHrDtoRequestSchema.shape.areaNo.unwrap().min(1, '지역번호를 입력하세요.').regex(/^\d+$/, '숫자만 입력하세요.'),
  mdTelno: ExternalHrDtoRequestSchema.shape.mdTelno.unwrap().min(1, '국번을 입력하세요.').regex(/^\d+$/, '숫자만 입력하세요.'),
  endTelno: ExternalHrDtoRequestSchema.shape.endTelno.unwrap().min(1, '종번을 입력하세요.').regex(/^\d+$/, '숫자만 입력하세요.'),
  emlAddr: ExternalHrDtoRequestSchema.shape.emlAddr.unwrap().min(1, '이메일을 입력하세요.').email(),
  brdtYmd: ExternalHrDtoRequestSchema.shape.brdtYmd.unwrap()
    .length(8, '생년월일 8자리를 입력하세요(예: 19900101).'),
});

/**
 * 수정 폼 — 등록 규칙을 그대로 강제하지 않는다.
 *
 * 종전에는 등록·수정이 같은 스키마 하나를 썼다. 그런데 성명·소속기관·지역번호·
 * 국번·종번·이메일·생년월일 7개는 <b>서버 어디에도 필수가 아니다</b> — 요청 DTO 에 `@NotBlank` 가 없고,
 * 엔티티에 `nullable = false` 가 없으며, 물리 컬럼도 NULL 을 받는다. 즉 화면이 서버에 없는 규칙을 스스로
 * 만들어 강제하고 있었고, 그 결과 API·이관으로 최소 필드만 들어온 행은 <b>이름 오타 하나를 고치려 해도
 * 나머지 값을 지어내야</b> 저장됐다. 필수 해제는 화면을 사실에 맞추는 것이지 계약 완화가 아니다.
 *
 * 형식은 그대로 본다. 값을 지우는 것은 사용자의 의도로 받아들이며(PUT 은 전체 치환이다), 화면이 묻지 않는
 * 성별·구분 코드만 기존 값을 되돌려 보내 NULL 덮어쓰기를 막는다.
 */
export const externalHrEditSchema = ExternalHrDtoRequestSchema.extend({
  ...identityShape,
  areaNo: formatOnly(ExternalHrDtoRequestSchema.shape.areaNo.unwrap(), (v) => /^\d+$/.test(v), '숫자만 입력하세요.'),
  mdTelno: formatOnly(ExternalHrDtoRequestSchema.shape.mdTelno.unwrap(), (v) => /^\d+$/.test(v), '숫자만 입력하세요.'),
  endTelno: formatOnly(ExternalHrDtoRequestSchema.shape.endTelno.unwrap(), (v) => /^\d+$/.test(v), '숫자만 입력하세요.'),
  emlAddr: formatOnly(
    ExternalHrDtoRequestSchema.shape.emlAddr.unwrap(),
    (value) => z.string().email().safeParse(value).success,
    '이메일 형식이 올바르지 않습니다.',
  ),
  brdtYmd: formatOnly(
    ExternalHrDtoRequestSchema.shape.brdtYmd.unwrap(),
    (value) => value.length === 8,
    '생년월일 8자리를 입력하세요(예: 19900101).',
  ),
});

type ExternalHrFormValues = z.infer<typeof externalHrSchema>;

const EMPTY_FORM: ExternalHrFormValues = {
  evntSn: 0,
  otsdHrId: '',
  otsdHrNm: '',
  ogdpInstNm: '',
  areaNo: '',
  mdTelno: '',
  endTelno: '',
  emlAddr: '',
  brdtYmd: '',
};

const EVENT_FILTER_UNAVAILABLE = '행사를 볼 권한이 없어 행사로 거를 수 없습니다';
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

const rowKey = (item: Pick<ExternalHrListItem, 'evntSn' | 'otsdHrId'>) => `${item.evntSn}:${item.otsdHrId}`;

/** 표의 행. 외부인사는 (행사, 외부인사 ID) 복합키라 ID 하나로는 행사마다 같은 행 key 가 생긴다. */
type ExternalHrRow = ExternalHrListItem & { rowKey: string };

export default function ExternalHrClient({
  initialPage,
  initialEvents,
  initialPrincipalId,
}: {
  initialPage: PageResponse<ExternalHrListItem> | null;
  initialEvents?: EventOptionPage | null;
  initialPrincipalId?: string;
}) {
  const queryClient = useQueryClient();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 조회 권한(EXT_HR_READ)만으로 들어온 사람은 종전에 눌러 본 뒤에야 403 을 만났다(표시 판정일 뿐, 서버 인가는 그대로다).
  const { user, loading: permissionPending } = useAuth();
  const canReadEvents = canPermission(user, 'EVENT_READ');
  const canReadExternalHr = canPermission(user, 'EXT_HR_READ');
  const canCreateExternalHr = canPermission(user, 'EXT_HR_CREATE');
  const canUpdateExternalHr = canPermission(user, 'EXT_HR_UPDATE');
  const canDeleteExternalHr = canPermission(user, 'EXT_HR_DELETE');
  const authPrincipalKey = `${user?.id ?? ''}:${user?.authorizationVersion ?? ''}`;
  const [initialAuthPrincipalKey] = useState(authPrincipalKey);
  const initialPrincipalMatches = (
    initialPrincipalId === undefined || (Boolean(user?.id) && initialPrincipalId === user?.id)
  ) && authPrincipalKey === initialAuthPrincipalKey;
  const authKey = `${authPrincipalKey}:${canReadExternalHr ? '1' : '0'}:${canCreateExternalHr ? '1' : '0'}:${canUpdateExternalHr ? '1' : '0'}:${canDeleteExternalHr ? '1' : '0'}:${canReadEvents ? '1' : '0'}`;
  const [prevAuthPrincipalKey, setPrevAuthPrincipalKey] = useState(authPrincipalKey);
  const [prevAuthKey, setPrevAuthKey] = useState(authKey);
  // 남이 등록한 행은 그 동작의 대행 권한(EXT_HR_*_ALL)이 있어야 고치고 지운다 — 서버 인가와 같은 판정이고, 집행은 서버가 한다.
  const canUpdateAllExternalHr = canPermission(user, 'EXT_HR_UPDATE_ALL');
  const canDeleteAllExternalHr = canPermission(user, 'EXT_HR_DELETE_ALL');
  // 목록 행과 단건 상세가 같은 판정을 쓴다 — 상세 응답의 등록자는 null 일 수 있다.
  type RegistrantHolder = { frstRgtrId?: string | null };
  const isExternalHrRegistrant = (item: RegistrantHolder) =>
    Boolean(user?.id) && Boolean(item.frstRgtrId) && item.frstRgtrId === user?.id;
  const canEditExternalHrRow = (item: RegistrantHolder) =>
    canUpdateExternalHr && (canUpdateAllExternalHr || isExternalHrRegistrant(item));
  const canDeleteExternalHrRow = (item: RegistrantHolder) =>
    canDeleteExternalHr && (canDeleteAllExternalHr || isExternalHrRegistrant(item));

  const filterEvents = useEventPicker(authPrincipalKey, canReadEvents, initialPrincipalMatches ? initialEvents : null);
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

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

  // PII 화면(@PrivacyAccess): 성명 검색어와 행사 필터는 sessionStorage 에 저장하지 않고 메모리 상태로만 유지한다.
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const selectedEvntSn = filterEvents.selected?.evntSn;
  const [searchKeyword, setSearchKeyword] = useState('');
  const [resetToken, setResetToken] = useState(0);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  const [pendingStaleEventPageReset, setPendingStaleEventPageReset] = useState(false);
  if (page === 1 && pendingResetFilterKey !== null) setPendingResetFilterKey(null);
  if (page === 1 && pendingStaleEventPageReset) setPendingStaleEventPageReset(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  if (filterEvents.removed || (!canReadEvents && selectedEvntSn !== undefined)) {
    filterEvents.reset();
    if (page !== 1) {
      setPendingResetFilterKey(`|${searchKeyword}|${pageSize}`);
      setPendingStaleEventPageReset(true);
    }
  }
  useEffect(() => {
    if (pendingStaleEventPageReset && page !== 1) setPage(1);
  }, [pendingStaleEventPageReset, page, setPage]);
  const filterKey = `${selectedEvntSn ?? ''}|${searchKeyword}|${pageSize}`;
  // URL ?page=1 이동이 비동기라 조건 변경 직후 낡은 ?page=3 으로 조회·보정이 먼저 나가지 않게 막는다.
  const awaitingPageReset = page !== 1 && pendingResetFilterKey === filterKey;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [registerLoading, setRegisterLoading] = useState(false);
  const [loadingEditKey, setLoadingEditKey] = useState<string | null>(null);
  const registerSubmitLock = useRef(false);
  // 저장 실패 뒤의 초점은 입력 잠금이 풀린 커밋 뒤에 준다 — 아래 효과가 이 두 값을 소비한다.
  const serverErrorAfterUnlockRef = useRef<unknown>(undefined);
  const focusBeforeSubmitRef = useRef<Element | null>(null);
  const editFetchLock = useRef(false);
  const editRequestSeqRef = useRef(0);
  const confirm = useConfirm();
  const confirmAbortRef = useRef<AbortController | null>(null);
  /**
   * 수정 대상. null 이면 등록 모달이다.
   * 종전에는 등록만 되고 고칠 수 없었다(감사 D11-01) — 같은 폼을 두 모드로 쓴다.
   * 식별자(소속 행사·외부인사 ID)는 복합키라 수정 모드에서 잠근다.
   */
  const [editing, setEditing] = useState<ExternalHr | null>(null);
  // 수정 권한은 있지만 고칠 수 없는 행(남이 등록했고 대행 권한이 없다)은 조회 전용이다 — 같은 창으로 원문을 읽기만 한다.
  const formEvents = useEventPicker(authPrincipalKey, canReadEvents && isModalOpen && !editing);
  const isViewOnly = editing !== null && !canEditExternalHrRow(editing);
  const deleteFlight = useSingleFlight<string>();

  // 등록·수정이 요구하는 것이 다르므로 모드에 맞는 스키마를 준다.
  const form = useAppForm(editing ? externalHrEditSchema : externalHrSchema, {
    defaultValues: EMPTY_FORM,
  });
  const { select: selectFormEvent, removed: formEventRemoved } = formEvents;
  const { setValue, setError } = form;
  const clearRemovedEvent = useCallback(() => {
    selectFormEvent(undefined);
    setValue('evntSn', 0, { shouldDirty: true });
    setError('evntSn', { type: 'server', message: '선택한 행사가 삭제되었습니다. 다른 행사를 선택해 주세요.' });
  }, [selectFormEvent, setValue, setError]);
  useLayoutEffect(() => {
    if (formEventRemoved && isModalOpen && !editing) clearRemovedEvent();
  }, [formEventRemoved, isModalOpen, editing, clearRemovedEvent]);
  if (prevAuthKey !== authKey) {
    const principalChanged = prevAuthPrincipalKey !== authPrincipalKey;
    setPrevAuthPrincipalKey(authPrincipalKey);
    setPrevAuthKey(authKey);
    if (principalChanged) setSearchKeyword('');
    if (principalChanged || !canReadEvents) {
      filterEvents.reset();
      formEvents.reset();
    }
    // 권한 회수·사용자/버전 변경 시 조회 기반 개인정보 수정/상세 창을 즉시 닫는다.
    // 신규 등록 창도 주체가 바뀌거나 등록·행사 조회 권한을 잃으면 즉시 닫는다.
    if (editing !== null || principalChanged || !canCreateExternalHr || !canReadEvents) {
      setEditing(null);
      setIsModalOpen(false);
    }
  }
  const authGuardRef = useRef({
    authPrincipalKey,
    canReadExternalHr,
    canDeleteExternalHrRow,
  });
  useLayoutEffect(() => {
    authGuardRef.current = {
      authPrincipalKey,
      canReadExternalHr,
      canDeleteExternalHrRow,
    };
  });
  const lastAuthKeyRef = useRef(authKey);
  useEffect(() => {
    if (lastAuthKeyRef.current === authKey) return;
    lastAuthKeyRef.current = authKey;
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
    editRequestSeqRef.current += 1;
    editFetchLock.current = false;
    setLoadingEditKey(null);
    if (!isModalOpen) {
      form.reset(EMPTY_FORM);
    }
  }, [authKey, form, isModalOpen]);
  useEffect(() => () => {
    confirmAbortRef.current?.abort();
    confirmAbortRef.current = null;
  }, []);

  const closeRegisterModal = () => {
    if (registerSubmitLock.current) return;
    editRequestSeqRef.current += 1;
    editFetchLock.current = false;
    setLoadingEditKey(null);
    setIsModalOpen(false);
    setEditing(null);
  };
  // 창을 열 때 form.reset 으로 기본값을 그 값에 맞추므로, 수정·조회로 연 직후는 dirty 가 아니다. 취소도 같은 확인을 거친다.
  const requestCloseRegisterModal = useDirtyCloseGuard(form.formState.isDirty, closeRegisterModal);

  const openCreate = () => {
    editRequestSeqRef.current += 1;
    editFetchLock.current = false;
    setLoadingEditKey(null);
    setEditing(null);
    formEvents.reset();
    form.reset(EMPTY_FORM);
    setIsModalOpen(true);
  };

  const openEdit = async (item: ExternalHrListItem) => {
    if (!canReadExternalHr || editFetchLock.current) return;
    const requestSeq = ++editRequestSeqRef.current;
    editFetchLock.current = true;
    const key = rowKey(item);
    setLoadingEditKey(key);
    try {
      const detail = await externalHrAdminService.getExternalHr(item.evntSn, item.otsdHrId);
      if (editRequestSeqRef.current !== requestSeq) return;
      formEvents.select({
        evntSn: item.evntSn,
        evntNm: (canReadEvents && (item.evntNm || filterEvents.options.find(ev => ev.evntSn === item.evntSn)?.evntNm))
          || '행사 #' + item.evntSn,
      });
      setEditing(detail);
      form.reset({
        evntSn: detail.evntSn,
        otsdHrId: detail.otsdHrId,
        otsdHrNm: detail.otsdHrNm ?? '',
        ogdpInstNm: detail.ogdpInstNm ?? '',
        areaNo: detail.areaNo ?? '',
        mdTelno: detail.mdTelno ?? '',
        endTelno: detail.endTelno ?? '',
        emlAddr: detail.emlAddr ?? '',
        brdtYmd: detail.brdtYmd ?? '',
        // [2026-09-06] PUT 은 전체 치환이다 — 이 화면이 묻지 않는 성별·구분 코드는 기존 값을 그대로 되돌려 보내
        //   수정이 그 값을 NULL 로 덮어쓰지 않게 한다. 값이 없으면 여전히 지어내지 않고 보내지 않는다.
        ...(detail.gndrCd ? { gndrCd: detail.gndrCd } : {}),
        ...(detail.crTypeCd ? { crTypeCd: detail.crTypeCd } : {}),
      });
      setIsModalOpen(true);
    } catch (error) {
      if (editRequestSeqRef.current !== requestSeq) return;
      toast(extractErrorMessage(error, '외부인사 상세 정보를 불러오지 못했습니다.'), 'error');
    } finally {
      if (editRequestSeqRef.current === requestSeq) {
        editFetchLock.current = false;
        setLoadingEditKey(null);
      }
    }
  };

  const handleDelete = async (item: ExternalHrListItem) => {
    if (!canReadExternalHr || !canDeleteExternalHrRow(item)) return;
    const { version } = item;
    if (typeof version !== 'number') {
      toast('외부인사 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      await queryClient.invalidateQueries({ queryKey: operationKeys.externalHrRoot });
      return;
    }
    const originPrincipalKey = authPrincipalKey;
    await deleteFlight.runFor(rowKey(item), async () => {
      const controller = new AbortController();
      confirmAbortRef.current?.abort();
      confirmAbortRef.current = controller;
      try {
        const ok = await confirm({
          title: '외부인사 삭제',
          message: `'${item.otsdHrNm || item.otsdHrId}' 정보를 삭제합니다. 삭제한 정보는 복구할 수 없습니다.`,
          confirmText: '삭제',
          variant: 'destructive',
          signal: controller.signal,
        });
        if (
          !ok
          || authGuardRef.current.authPrincipalKey !== originPrincipalKey
          || !authGuardRef.current.canReadExternalHr
          || !authGuardRef.current.canDeleteExternalHrRow(item)
        ) return;
        await externalHrAdminService.deleteExternalHr(item.evntSn, item.otsdHrId, version);
        toast('외부인사 정보를 삭제했습니다.', 'success');
        queryClient.invalidateQueries({ queryKey: operationKeys.externalHrRoot });
      } catch (error) {
        if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: operationKeys.externalHrRoot });
        toast(extractErrorMessage(error, '외부인사 삭제에 실패했습니다.'), 'error');
      } finally {
        if (confirmAbortRef.current === controller) {
          confirmAbortRef.current = null;
        }
      }
    });
  };

  /**
   * 목록 조회. 서버 응답은 PageResponse(list/total/page/size/totalPage) 이며,
   * 화면의 페이지 번호(1부터)를 그대로 전송한다(ADR-0036).
   * 조회 실패는 삼키지 않고 StandardDataTable 의 error/onRetry 로 화면에 드러낸다.
   */
  const listQuery = useQuery({
    queryKey: [...operationKeys.externalHrRoot, selectedEvntSn ?? null, searchKeyword, page, pageSize, authPrincipalKey],
    enabled: canReadExternalHr && !awaitingPageReset,
    queryFn: () => externalHrAdminService.getExternalHrList({
      ...(selectedEvntSn !== undefined ? { evntSn: selectedEvntSn } : {}),
      name: searchKeyword,
      page,
      size: pageSize,
    }),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey?.[previousQuery.queryKey.length - 1] === authPrincipalKey
        ? keepCachedPreviousPageData(queryClient, previous, previousQuery)
        : undefined,
    // SSR 프리페치 결과는 조회 권한과 주체가 일치하고, 검색어·행사 필터 없는 1페이지, 프리페치와 같은 쪽당 건수(page.tsx 10건)일 때만 초기값으로 쓴다.
    // 서버 프리페치가 실패했으면 initialPage 가 null 이므로 클라이언트가 다시 조회하고 실패를 노출한다.
    initialData: (
      canReadExternalHr
      && initialPrincipalMatches
      && !searchKeyword
      && selectedEvntSn === undefined
      && page === 1
      && pageSize === DEFAULT_PAGE_SIZE
      && initialPage
    )
      ? initialPage
      : undefined,
  });
  const { data, isPending: isListPending, isError, error, refetch, isPlaceholderData, isFetching } = listQuery;
  const isClamping = useQueryPageClamp({
    query: listQuery,
    page,
    size: pageSize,
    keyForPage: (targetPage) => [...operationKeys.externalHrRoot, selectedEvntSn ?? null, searchKeyword, targetPage, pageSize, authPrincipalKey],
    onPageChange: (nextPage) => {
      if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
      setPage(nextPage);
    },
    enabled: canReadExternalHr && !awaitingPageReset,
  });

  const rows = useMemo<ExternalHrRow[]>(
    () => (canReadExternalHr ? (data?.list ?? []).map((item) => ({ ...item, rowKey: rowKey(item) })) : []),
    [canReadExternalHr, data],
  );
  const totalItems = canReadExternalHr ? (data?.total ?? 0) : 0;
  const totalPages = canReadExternalHr ? (data?.totalPage ?? Math.ceil(totalItems / pageSize)) : 0;

  const handleSearch = (keyword: string) => {
    // 3페이지에서 검색해 빈 화면이 되는 것을 막는다.
    setSearchKeyword(keyword);
    if (page !== 1) {
      setPendingResetFilterKey(`${selectedEvntSn ?? ''}|${keyword}|${pageSize}`);
      setPage(1);
    }
  };
  const clearKeyword = () => {
    setResetToken((token) => token + 1);
    setSearchKeyword('');
    if (page !== 1) {
      setPendingResetFilterKey(`${selectedEvntSn ?? ''}||${pageSize}`);
      setPage(1);
    }
  };
  const clearEvent = () => {
    filterEvents.select(undefined);
    if (page !== 1) {
      setPendingResetFilterKey(`|${searchKeyword}|${pageSize}`);
      setPage(1);
    }
  };
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    setSearchKeyword('');
    filterEvents.reset();
    if (page !== 1) {
      setPendingResetFilterKey(`||${pageSize}`);
      setPage(1);
    }
  };
  const selectedEventLabel = selectedEvntSn !== undefined
    ? (filterEvents.selected?.evntNm ?? `행사 #${selectedEvntSn}`)
    : undefined;
  const activeFilters: ActiveFilterChip[] = [
    ...(searchKeyword ? [{ id: 'keyword', label: `인사 성명: ${searchKeyword}`, onClear: clearKeyword }] : []),
    ...(selectedEvntSn !== undefined ? [{ id: 'event', label: `참여 행사: ${selectedEventLabel}`, onClear: clearEvent }] : []),
  ];
  const hasActiveFilter = Boolean(searchKeyword) || selectedEvntSn !== undefined;
  const showRecovery = canReadExternalHr && !isListPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && rows.length === 0 && hasActiveFilter;
  const recoveryActions = searchKeyword && selectedEvntSn !== undefined
    ? [
        { id: 'clear-keyword', label: '검색어 없이 찾기', onClick: clearKeyword },
        { id: 'all-events', label: '전체 행사 보기', onClick: clearEvent },
      ]
    : [];

  const onRegisterSubmit = async (values: ExternalHrFormValues) => {
    if (isViewOnly || (!editing && formEventRemoved)) return;
    if (registerSubmitLock.current) return;
    registerSubmitLock.current = true;
    focusBeforeSubmitRef.current = document.activeElement;
    try {
      setRegisterLoading(true);
      // [2026-08-27] 종전에는 gndrCd:'M'·crTypeCd:'STANDARD' 를 덧붙여 보냈다.
      //   이 화면은 성별을 **묻지 않는데** 등록되는 모든 외부 인사가 남성으로 저장됐고,
      //   'STANDARD' 는 어떤 Flyway 시드에도 없는 값이었다. 두 컬럼 모두 nullable 이고
      //   (ExternalHr 엔티티 @Column(length=12), DTO 는 @Size 만) 저장소 어디에서도 읽지 않는다.
      //   묻지 않은 개인정보를 지어내 저장하지 않는다 — 값이 없으면 보내지 않는다.
      if (editing) {
        // 식별자는 경로로만 간다 — 본문의 evntSn·otsdHrId 는 서버가 무시한다.
        await externalHrAdminService.updateExternalHr(editing.evntSn, editing.otsdHrId, {
          ...values,
          ...(editing.version !== undefined ? { version: editing.version } : {}),
        });
        toast('외부인사 정보를 수정했습니다.', 'success');
      } else {
        await externalHrAdminService.createExternalHr({ ...values });
        toast('성공적으로 등록되었습니다.', 'success');
      }
      // 성공하면 창이 닫힌다 — 닫히는 창 안으로 초점을 되돌리지 않는다.
      focusBeforeSubmitRef.current = null;
      const wasEditing = editing !== null;
      setIsModalOpen(false);
      setEditing(null);
      form.reset(EMPTY_FORM);
      // 최신 등록건은 crtDt DESC 정렬로 1페이지 선두에 노출된다(수정은 현재 페이지에 남긴다)
      if (!wasEditing && page !== 1) setPage(1);
      queryClient.invalidateQueries({ queryKey: operationKeys.externalHrRoot });
    } catch (error) {
      if (!editing && summarizeError(error).status === 404 && authGuardRef.current.authPrincipalKey === authPrincipalKey) {
        clearRemovedEvent();
        void queryClient.invalidateQueries({ queryKey: operationKeys.externalHrEventOptions });
      } else if (form.applyServerErrors(error)) {
        serverErrorAfterUnlockRef.current = error;
      } else {
        // 409 는 서버 사유를 그대로 보인다 — '다른 사용자가 먼저 수정했습니다 … 다시 불러온 뒤 고쳐 주세요' 가 고정 문구에 묻히면
        //   같은 옛 버전으로 저장을 되풀이하게 된다. 목록도 다시 읽어, 창을 닫고 다시 열 때 최신 버전으로 열리게 한다.
        //   그 밖의 실패(5xx 등)는 서버 원문을 사용자 문장으로 쓰지 않는다.
        if (isConflictError(error)) {
          toast(extractErrorMessage(error, '다른 사용자가 먼저 바꿨습니다. 창을 닫고 다시 열어 최신 내용으로 고쳐 주세요.'), 'error');
          void queryClient.invalidateQueries({ queryKey: operationKeys.externalHrRoot });
        } else {
          toast(editing ? '수정 중 오류가 발생했습니다.' : '등록 중 오류가 발생했습니다.', 'error');
        }
      }
    } finally {
      registerSubmitLock.current = false;
      setRegisterLoading(false);
    }
  };

  /*
    저장 요청 중에는 fieldset 이 입력을 잠그고, 잠긴 칸은 초점을 받지 못한다. 그래서 실패 뒤의 초점은 잠금이 풀린 커밋 뒤에 다시 준다.
    서버 필드 오류는 같은 오류를 한 번 더 걸어(앞선 초점 이동을 대체한다) 그 칸으로 보내고, 필드 오류가 아닌 실패는 잠금 때문에
    body 로 빠진 초점을 제출 전 자리(Enter 로 제출한 입력 등)로 되돌린다. 사용자가 그사이 옮긴 초점은 빼앗지 않는다.
  */
  useEffect(() => {
    if (registerLoading) return;
    const serverError = serverErrorAfterUnlockRef.current;
    const origin = focusBeforeSubmitRef.current;
    serverErrorAfterUnlockRef.current = undefined;
    focusBeforeSubmitRef.current = null;
    if (serverError !== undefined) {
      form.applyServerErrors(serverError);
    } else if (origin instanceof HTMLElement && origin.isConnected && document.activeElement === document.body) {
      origin.focus();
    }
  }, [registerLoading, form]);

  // 컬럼 접근자는 백엔드 ExternalHrListItemDto 필드명(SSOT)만 사용한다.
  const columns: Column<ExternalHrRow>[] = [
    {
      header: '성명',
      className: 'whitespace-nowrap',
      accessor: (item) => (
        <span className="whitespace-nowrap font-bold text-foreground group-hover:text-primary transition-colors tracking-tight">
          {item.otsdHrNm || '미지정'}
        </span>
      )
    },
    {
      header: '소속 행사',
      className: 'min-w-[8rem] break-keep',
      accessor: (item) => {
        /*
          폴백을 '미지정' 으로 두면 안 된다. 물리 FK(V2_80)가 행사의 실재를 보장하므로,
          이름이 안 잡히는 것은 "행사가 없다" 가 아니라 **"이 화면이 아직 이름을 모른다"** 다
          (선택지 조회가 아직 오지 않았거나 실패했거나, 행사 조회 권한이 없어 부르지 않았다).
          번호를 그대로 보여 주면 사용자가 행사 관리 화면에서 대조할 수 있다.
        */
        if (item.evntSn === undefined || item.evntSn === null) {
          return <span className="text-xs text-muted-foreground">-</span>;
        }
        const name = canReadEvents && (item.evntNm || filterEvents.options.find(ev => ev.evntSn === item.evntSn)?.evntNm);
        return name
          ? <span className="break-keep text-xs font-bold text-foreground tracking-tight">{name}</span>
          : <span className="whitespace-nowrap text-xs font-bold text-muted-foreground tabular-nums">행사 #{item.evntSn}</span>;
      }
    },
    {
      header: '소속기관',
      className: 'min-w-[6rem] break-keep',
      accessor: (item) => (
        <span className="break-keep text-xs font-bold text-muted-foreground tracking-tight">
          {item.ogdpInstNm || '미지정'}
        </span>
      )
    },
    {
      header: '연락처',
      accessor: (item) => {
        const { areaNo, mdTelno, endTelno } = item;
        return (
          <span className="whitespace-nowrap text-xs font-bold text-muted-foreground tabular-nums tracking-tighter">
            {areaNo && mdTelno && endTelno ? `${areaNo}-${mdTelno}-${endTelno}` : '미등록'}
          </span>
        );
      },
      className: 'whitespace-nowrap'
    },
    {
      header: '이메일',
      className: 'min-w-[9rem]',
      accessor: (item) => (
        <span className="break-words text-xs font-bold text-muted-foreground tracking-tight">
          {item.emlAddr
            ? (item.emlAddr.includes('@')
              ? <>{item.emlAddr.slice(0, item.emlAddr.indexOf('@') + 1)}<wbr />{item.emlAddr.slice(item.emlAddr.indexOf('@') + 1)}</>
              : item.emlAddr)
            : '-'}
        </span>
      )
    },
    {
      header: '생년월일',
      accessor: (item) => (
        <span className="whitespace-nowrap text-xs font-bold text-muted-foreground tabular-nums">
          {item.brdtYmd && /^\d{8}$/.test(item.brdtYmd) ? toDisplayYmd(item.brdtYmd) : (item.brdtYmd || '-')}
        </span>
      ),
      className: 'text-right whitespace-nowrap'
    },
    // 조회·수정·삭제 권한이 하나도 없으면 관리 열을 두지 않는다.
    ...(canReadExternalHr || canUpdateExternalHr || canDeleteExternalHr ? [{
      header: '관리',
      className: 'text-right whitespace-nowrap',
      accessor: (item: ExternalHrListItem) => {
        const key = rowKey(item);
        const isDeleting = deleteFlight.pendingKey === key;
        const isFetchingDetail = loadingEditKey === key;
        const label = item.otsdHrNm || item.otsdHrId;
        const canEditRow = canEditExternalHrRow(item);
        return (
          <div className="flex items-center justify-end gap-1 pr-2">
            {/* 원문 상세 API는 EXT_HR_READ 를 요구하므로 조회 권한 없이는 상세/수정 열기 버튼을 노출하지 않는다. */}
            {canReadExternalHr && (
            <Button
              variant="ghost"
              size="icon"
              disabled={loadingEditKey !== null || deleteFlight.pendingKey !== null || registerLoading}
              aria-busy={isFetchingDetail}
              aria-label={isFetchingDetail ? `${label} 상세 불러오는 중` : canEditRow ? `${label} 수정` : `${label} 상세 보기`}
              onClick={() => { void openEdit(item); }}
              className="rounded-lg hover:bg-muted transition-colors"
            >
              {isFetchingDetail
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : canEditRow
                  ? <Pencil size={16} aria-hidden="true" />
                  : <Eye size={16} aria-hidden="true" />}
            </Button>
            )}
            {canDeleteExternalHrRow(item) && (
            <Button
              variant="ghost"
              size="icon"
              disabled={deleteFlight.pendingKey !== null}
              aria-busy={isDeleting}
              aria-label={isDeleting ? `${label} 삭제 중` : `${label} 삭제`}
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
      },
    }] : []),
  ];

  return (
    <WorkListPage
      title="행사 외부인사 관리"
      description="행사에 참여하는 외부 인사의 연락처와 연결된 행사 정보를 관리합니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '업무지원' }, { label: '행사 외부인사 관리' }]}
      filterStateKey="operation-external-hr"
      activeFilters={activeFilters}
      // 조회 권한이 없거나 조회 실패·응답 부재일 때의 총 건수는 0 이 아니라 '알 수 없음'이다.
      totalCount={!canReadExternalHr || isError || data === undefined ? undefined : totalItems}
      actions={
        <>
          {canReadExternalHr && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => { if (canReadExternalHr) void refetch(); }}
            aria-label="외부 인사 목록 새로고침"
            className="gap-2"
          >
            <RefreshCcw size={16} aria-hidden="true" />
            새로고침
          </Button>
          )}
          {canCreateExternalHr && (
          <Button size="sm" onClick={openCreate} className="gap-2">
            <Plus size={16} aria-hidden="true" /> 인사 등록
          </Button>
          )}
        </>
      }
      filter={
        <KeywordFilter
          key={authPrincipalKey}
          label="인사 성명"
          className="@container"
          footer={!canReadEvents ? (
            <p className="text-xs text-muted-foreground @min-[26rem]:hidden">{EVENT_FILTER_UNAVAILABLE}</p>
          ) : undefined}
          searchHint="인사 성명에서 검색합니다."
          placeholder="인사 성명으로 검색"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={handleSearch}
          onReset={handleResetAll}
        >
          <FilterSelect
            label="참여 행사"
            className="min-w-[min(15rem,100%)] max-w-[min(26rem,100%)]"
            id="external-hr-event-filter"
            aria-label="참여 행사 필터"
            title={filterEvents.selected?.evntNm}
            value={selectedEvntSn ?? ''}
            onChange={(event) => {
              const raw = event.target.value;
              const nextEvnt = raw ? Number(raw) : undefined;
              filterEvents.select(filterEvents.options.find(ev => ev.evntSn === nextEvnt));
              if (page !== 1) {
                setPendingResetFilterKey(`${nextEvnt ?? ''}|${searchKeyword}|${pageSize}`);
                setPage(1);
              }
            }}
            disabled={!canReadEvents}
          >
            {/* 권한이 없으면 닫힌 선택기에서도 거를 수 없는 이유가 보이게 그 문구를 첫 선택지로 둔다. */}
            <option value="">{canReadEvents ? '전체 행사' : EVENT_FILTER_UNAVAILABLE}</option>
            {filterEvents.isError ? <option value="" disabled>행사 목록을 불러오지 못했습니다</option> : null}
            {filterEvents.options.map((ev) => (
              <option key={ev.evntSn} value={String(ev.evntSn)}>
                {ev.evntNm}
              </option>
            ))}
          </FilterSelect>
          {canReadEvents ? <EventPickerSearch key={resetToken} picker={filterEvents} label="참여 행사" /> : null}
          {canReadEvents && filterEvents.isError ? (
            <Button type="button" variant="outline" onClick={() => void filterEvents.refetch()}>행사 목록 다시 조회</Button>
          ) : null}
        </KeywordFilter>
      }
    >
      {!permissionPending && !canReadExternalHr ? (
        <p role="status" className="rounded-md border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
          외부인사 조회 권한이 없습니다. 필요하면 시스템 관리자에게 문의해 주세요.
        </p>
      ) : (
      <>
      <StandardDataTable
        accessibleLabel="외부 인사 목록"
        columns={columns}
        data={rows}
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && (isFetching || awaitingPageReset)}
        error={isError ? (error as Error) : null}
        onRetry={() => { if (canReadExternalHr) void refetch(); }}
        emptyMessage={emptyResultMessage(
          searchKeyword,
          // 검색어 없이 행사만 고른 0건은 그 행사에 참여자가 없다는 뜻이다 — 전체가 없다고 말하지 않는다.
          selectedEvntSn !== undefined ? '선택한 행사에 참여한 외부 인사가 없습니다.' : '등록된 외부인사 정보가 없습니다.',
        )}
        keyField="rowKey"
        pagination={{
          currentPage: page,
          totalPages: totalPages,
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize,
          onPageChange: (nextPage) => {
            if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
            if (pendingStaleEventPageReset) setPendingStaleEventPageReset(false);
            setPage(nextPage);
          },
          onPageSizeChange: (size) => {
            setPageSize(size);
            if (page !== 1) {
              setPendingResetFilterKey(`${selectedEvntSn ?? ''}|${searchKeyword}|${size}`);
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
      </>
      )}

      <StandardModal
        isOpen={isModalOpen && (editing === null || canReadExternalHr)}
        onClose={requestCloseRegisterModal}
        title={isViewOnly ? '외부 인사 정보 상세' : editing ? '외부 인사 정보 수정' : '외부 인사 정보 등록'}
        maxWidth="xl"
        closeDisabled={registerLoading}
        footer={
          <div className="flex w-full gap-4">
            <Button
              type="button"
              variant="outline"
              onClick={requestCloseRegisterModal}
              disabled={registerLoading || form.formState.isSubmitting}
              className="flex-1"
            >
              {isViewOnly ? '닫기' : '취소'}
            </Button>
            {!isViewOnly && (
            <Button
              type="submit"
              form="external-hr-register-form"
              disabled={registerLoading || form.formState.isSubmitting}
              aria-busy={registerLoading || undefined}
              className="flex-[2] gap-2"
            >
              <ShieldCheck size={16} aria-hidden="true" />
              {registerLoading ? (editing ? '저장 중…' : '등록 중…') : (editing ? '수정 저장' : '최종 등록')}
            </Button>
            )}
          </div>
        }
      >
        <Form {...form}>
          <form
            id="external-hr-register-form"
            noValidate
            onSubmit={(event) => { void form.handleSubmit(onRegisterSubmit)(event); }}
            className="space-y-6 pt-4 text-left"
          >
            {/*
              조회 전용이면 입력을 통째로 잠근다 — 값은 읽히고 바꿀 수는 없다. 저장 요청 중에도 잠가, 보낸 뒤 고친 값이 응답과 함께 사라지지 않게 한다.
              fieldset 은 form 의 직계 자식 하나라 form 의 space-y 가 항목 사이에 닿지 않는다 — 간격은 fieldset 이 준다.
              min-w-0 은 fieldset 기본 min-inline-size(min-content)가 넓은 자식으로 창을 밀지 않게 한다.
            */}
            <fieldset disabled={isViewOnly || registerLoading} className="min-w-0 space-y-6">
            <FormErrorSummary
              labels={{
                evntSn: '소속 행사',
                otsdHrId: '외부인사 ID',
                otsdHrNm: '성명',
                ogdpInstNm: '소속기관',
                areaNo: '지역번호',
                mdTelno: '국번',
                endTelno: '종번',
                emlAddr: '이메일',
                brdtYmd: '생년월일',
              }}
              onNavigate={form.focusError}
            />
            {/*
              소속 행사는 행사 목록 선택지로 고른다(일련번호는 목록에 노출하지 않는다).
              행사 목록은 EVENT_READ 라 이 화면(EXT_HR_READ)과 따로 준다 — 권한이 없으면 선택지를 부르지 않고,
              등록 창이 그 사실을 알린다. 수정은 행사를 바꾸지 않으므로 연 행의 번호를 그대로 보인다.
            */}
            <ShadcnFormField
              control={form.control}
              name="evntSn"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">소속 행사</FormLabel>
                  <FormControl>
                    <NativeSelect
                      {...field}
                      value={field.value || ''}
                      disabled={editing !== null}
                      onChange={(event) => {
                        const id = Number(event.target.value);
                        formEvents.select(formEvents.options.find(ev => ev.evntSn === id));
                        field.onChange(id);
                        if (id) form.clearErrors('evntSn');
                      }}
                      className="w-full rounded-lg bg-muted text-sm disabled:opacity-60"
                    >
                      <option value="">— 행사를 선택하세요 —</option>
                      {formEvents.options.map((event) => (
                        <option key={event.evntSn} value={event.evntSn}>
                          {event.evntNm}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormControl>
                  {!editing && canReadEvents ? <EventPickerSearch picker={formEvents} label="소속 행사" /> : null}
                  {editing !== null ? null : !canReadEvents ? (
                    // 권한이 없으면 고를 행사가 없다 — 다시 불러와도 같으니 권한을 받아야 한다고 알린다.
                    <p role="alert" className="text-xs text-destructive-emphasis">
                      행사를 볼 권한이 없어 소속 행사를 고를 수 없습니다. 관리자에게 행사 조회 권한을 요청해 주세요.
                    </p>
                  ) : formEvents.isError ? (
                    // 조회 실패를 '행사 없음'으로 말하지 않는다 — 행사가 있는데 먼저 등록하라고 안내하게 된다.
                    <p role="alert" className="text-xs text-destructive-emphasis">
                      행사 목록을 불러오지 못했습니다.{' '}
                      <button type="button" className="underline" onClick={() => void formEvents.refetch()}>다시 불러오기</button>
                    </p>
                  ) : !formEvents.search && formEvents.data?.total === 0 ? (
                    // 행사가 없으면 외부인사를 붙일 곳이 없다. 빈 셀렉트만 두면 이유를 알 수 없다.
                    <p className="text-xs text-muted-foreground">
                      등록된 행사가 없습니다. ‘행사 관리’에서 먼저 행사를 등록해 주세요.
                    </p>
                  ) : null}
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="otsdHrId"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">외부인사 ID</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      maxLength={20}
                      disabled={editing !== null}
                      placeholder="HR-2026-001"
                      className="rounded-lg bg-muted border-input disabled:opacity-60"
                    />
                  </FormControl>
                  {editing && !isViewOnly ? (
                    <p className="text-xs text-muted-foreground">소속 행사와 외부인사 ID 는 식별자라 바꿀 수 없습니다. 바꾸려면 삭제 후 다시 등록하세요.</p>
                  ) : null}
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="otsdHrNm"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">성명</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={100} placeholder="홍길동" className="rounded-lg bg-muted border-input" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="ogdpInstNm"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">소속기관</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={200} placeholder="한국인재개발원" className="rounded-lg bg-muted border-input" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-3 gap-3">
              <ShadcnFormField
                control={form.control}
                name="areaNo"
                required
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-[length:var(--font-size-body)] font-medium">지역번호</FormLabel>
                    <FormControl>
                      <Input {...field} maxLength={4} inputMode="numeric" placeholder="02" className="rounded-lg bg-muted border-input" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <ShadcnFormField
                control={form.control}
                name="mdTelno"
                required
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-[length:var(--font-size-body)] font-medium">국번</FormLabel>
                    <FormControl>
                      <Input {...field} maxLength={4} inputMode="numeric" placeholder="1234" className="rounded-lg bg-muted border-input" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <ShadcnFormField
                control={form.control}
                name="endTelno"
                required
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-[length:var(--font-size-body)] font-medium">종번</FormLabel>
                    <FormControl>
                      <Input {...field} maxLength={4} inputMode="numeric" placeholder="5678" className="rounded-lg bg-muted border-input" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <ShadcnFormField
              control={form.control}
              name="emlAddr"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">이메일</FormLabel>
                  <FormControl>
                    <Input {...field} type="email" maxLength={320} placeholder="example@domain.com" className="rounded-lg bg-muted border-input" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="brdtYmd"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">생년월일 (8자리)</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={8} inputMode="numeric" placeholder="19900101" className="rounded-lg bg-muted border-input" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            </fieldset>
          </form>
        </Form>
      </StandardModal>
    </WorkListPage>
  );
}
