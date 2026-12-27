'use client';

import { useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Loader2, Pencil, Plus, RefreshCcw, Trash2 } from 'lucide-react';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { rewardAdminService, type Reward } from '@/services/foundation/operation/RewardAdminService';
import { operationKeys } from '@/queries/operation-keys';
import type { PageResponse } from '@/types/foundation/system';
import { useToast } from '@/app/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { z } from 'zod';
import { useAppForm } from '@/hooks/useAppForm';
import {
  Form,
  FormControl,
  FormDescription,
  FormErrorSummary,
  FormField as ShadcnFormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import dynamic from 'next/dynamic';
import { UserPicker } from '@/app/components/ui/user-picker';

const StandardModal = dynamic(() => import('@/app/components/ui/standard-modal').then(mod => mod.StandardModal), { ssr: false });

import { RewardManageDtoSchema } from '@/types/generated-zod';
import { useAuth } from '@/contexts/AuthContext';
import { canPermission } from '@/lib/auth/permissions';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';
import { toDisplayYmd } from '@/lib/format-date';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { parsePositivePage } from '@/lib/navigation/url-state-values';
import { AttachmentFileList } from '@/app/components/ui/attachment-file-list';
import { StandardFileUploader } from '@/app/components/ui/standard-file-uploader';
import { fileService } from '@/services/foundation/file/FileService';
import { useAttachmentSelection } from '@/lib/attachments/use-attachment-selection';

const LIST_PARAM_KEYS = ['page'] as const;
const DEFAULT_PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const REWARD_DEFAULTS = { searchKeyword: '', size: DEFAULT_PAGE_SIZE };

export const rewardSchema = RewardManageDtoSchema.extend({
  rwardNm: RewardManageDtoSchema.shape.rwardNm.trim().min(1),
  // [2026-10-18] 수상자·포상 코드는 서버 계약에서도 필수다(물리 컬럼 NOT NULL) — 생성 스키마가 optional 이 아니다.
  // [2026-10-20] 수상자는 사용자 검색으로 고르는 내부 식별자(esntlId)다 — 빈 값은 "고르지 않았다" 로 말한다.
  rwardwnrId: RewardManageDtoSchema.shape.rwardwnrId.trim().min(1, '수상자를 선택해 주세요.').max(20),
  rwardCode: RewardManageDtoSchema.shape.rwardCode.trim().min(1).max(12),
  rwardDe: RewardManageDtoSchema.shape.rwardDe.unwrap()
    .length(8, '포상일자 8자리를 입력하세요(예: 20260515).'),
  pblenCn: RewardManageDtoSchema.shape.pblenCn.unwrap().trim().min(1).max(4000),
});

type RewardFormValues = z.infer<typeof rewardSchema>;

/** 고른 수상자 — 식별자(esntlId)는 서버에 보내는 값이고 이름·부서는 화면에 보이는 값이다. */
type Awardee = { esntlId: string; userNm?: string | null; deptNm?: string | null };

/**
 * 수상자 표시 — 이름·부서가 먼저이고 내부 식별자는 보조다(2026-10-20 — 종전에는 목록이 식별자만 보였다).
 * 계정이 지워져 이름을 모르면 그 사실과 식별자만 보인다 — 이름을 지어내지 않는다.
 */
function AwardeeIdentity({ awardee }: { awardee: Awardee | null }) {
  if (!awardee?.esntlId) return <span className="text-muted-foreground">-</span>;
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-[length:var(--font-size-body)] font-medium text-foreground">
        {awardee.userNm || '계정을 찾을 수 없는 사용자'}
      </span>
      <span className="text-xs text-muted-foreground">
        {awardee.userNm ? `${awardee.deptNm || '소속 부서 없음'} · ` : ''}
        <span className="font-mono">ID {awardee.esntlId}</span>
      </span>
    </span>
  );
}

const awardeeOf = (item: Reward): Awardee | null => (item.rwardwnrId
  ? { esntlId: item.rwardwnrId, userNm: item.rwardwnrNm, deptNm: item.rwardwnrDeptNm }
  : null);

const EMPTY_FORM: RewardFormValues = {
  rwardNm: '',
  rwardwnrId: '',
  rwardCode: '',
  rwardDe: '',
  pblenCn: '',
};

export default function RewardManageClient({ initialPage }: { initialPage: PageResponse<Reward> | null }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다 — 조회 권한(REWARD_READ)만으로 들어온 사람은 종전에 눌러 본 뒤에야 403 을 만났다(표시 판정일 뿐, 서버 인가는 그대로다).
  const { user } = useAuth();
  const canCreateReward = canPermission(user, 'REWARD_CREATE');
  const canUpdateReward = canPermission(user, 'REWARD_UPDATE');
  const canDeleteReward = canPermission(user, 'REWARD_DELETE');
  // 남이 등록한 기록은 그 동작의 대행 권한(REWARD_*_ALL)이 있어야 고치고 지운다 — 서버 인가와 같은 판정이고, 집행은 서버가 한다.
  const canUpdateAllRewards = canPermission(user, 'REWARD_UPDATE_ALL');
  const canDeleteAllRewards = canPermission(user, 'REWARD_DELETE_ALL');
  const canUploadAttachments = canPermission(user, 'FILE_UPLOAD');
  const isRewardRegistrant = (item: Pick<Reward, 'frstRgtrId'>) =>
    Boolean(user?.id) && Boolean(item.frstRgtrId) && item.frstRgtrId === user?.id;
  const canEditRewardRow = (item: Pick<Reward, 'frstRgtrId'>) =>
    canUpdateReward && (canUpdateAllRewards || isRewardRegistrant(item));
  const canDeleteRewardRow = (item: Pick<Reward, 'frstRgtrId'>) =>
    canDeleteReward && (canDeleteAllRewards || isRewardRegistrant(item));
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const page = parsePositivePage(searchParams.get('page'));
  const setPage = useCallback((next: number) => {
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname, searchParams]);
  const [listState, updateListState] = useSessionListState('operation-rewards', REWARD_DEFAULTS);
  const [resetToken, setResetToken] = useState(0);
  const [pendingResetFilterKey, setPendingResetFilterKey] = useState<string | null>(null);
  if (page === 1 && pendingResetFilterKey !== null) setPendingResetFilterKey(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const searchKeyword = listState.searchKeyword;
  const size = PAGE_SIZE_OPTIONS.includes(listState.size) ? listState.size : (initialPage?.size || DEFAULT_PAGE_SIZE);
  const filterKey = `${searchKeyword}|${size}`;
  // URL ?page=1 이동이 비동기라 조건 변경 직후 낡은 ?page=3 으로 조회·보정이 먼저 나가지 않게 막는다.
  const awaitingPageReset = page !== 1 && pendingResetFilterKey === filterKey;

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [registerLoading, setRegisterLoading] = useState(false);
  const registerSubmitLock = useRef(false);
  // 저장 실패 뒤의 초점은 입력 잠금이 풀린 커밋 뒤에 준다 — 아래 효과가 이 두 값을 소비한다.
  const serverErrorAfterUnlockRef = useRef<unknown>(undefined);
  const focusBeforeSubmitRef = useRef<Element | null>(null);
  const confirm = useConfirm();
  /** 수정 대상. null 이면 등록 모달이다(종전에는 등록만 되고 고칠 수 없었다, 감사 D11-01). */
  const [editing, setEditing] = useState<Reward | null>(null);
  // 고칠 수 없는 행(수정 권한이 없거나, 남이 등록했고 대행 권한이 없다)은 조회 전용이다 — 같은 창으로 공적 내용을 읽기만 한다.
  const isViewOnly = editing !== null && !canEditRewardRow(editing);
  const existingAtchFileSn = editing?.atchFileSn ?? undefined;
  const attachments = useAttachmentSelection(existingAtchFileSn, editing !== null);
  const [uploaderKey, setUploaderKey] = useState(0);
  const deleteFlight = useSingleFlight<number>();
  /*
    [2026-10-20] 수상자는 사용자 검색으로 고른다. 종전에는 내부 식별자(USR_…)를 자유 입력으로 받아, 없는 사람에게도 포상이
    기록됐다(서버도 존재를 보지 않았다). 식별자는 사람이 타이핑할 값이 아니다 — 결재·메모 보고와 같은 공용 피커를 쓴다.
    서버는 등록과 수상자를 바꾸는 수정에서 그 계정이 있고 사용 중인지 다시 본다.
  */
  const [isPickerOpen, setPickerOpen] = useState(false);
  const [awardee, setAwardee] = useState<Awardee | null>(null);
  const awardeeRequiredId = useId();
  const tForm = useTranslations('form');

  // 등록하거나 이미 채운 값은 필수다. 일자·공적이 없던 기록은 다른 항목만 고칠 수 있다.
  const dateRequired = !editing || !!editing.rwardDe;
  const meritRequired = !editing || !!editing.pblenCn?.trim();
  const formSchema = useMemo(() => rewardSchema.extend({
    rwardDe: dateRequired ? rewardSchema.shape.rwardDe : RewardManageDtoSchema.shape.rwardDe.unwrap(),
    pblenCn: meritRequired ? rewardSchema.shape.pblenCn : RewardManageDtoSchema.shape.pblenCn.unwrap().trim(),
  }), [dateRequired, meritRequired]);
  const form = useAppForm(formSchema, {
    defaultValues: EMPTY_FORM,
  });

  const closeRegisterModal = () => {
    if (registerSubmitLock.current) return;
    attachments.reset(undefined);
    setUploaderKey((prev) => prev + 1);
    setIsModalOpen(false);
    setEditing(null);
  };
  // 창을 열 때 form.reset 으로 기본값을 그 값에 맞추므로, 수정·조회로 연 직후는 dirty 가 아니다. 피커로 바꾼 수상자도
  // setValue(shouldDirty)로 dirty 에 든다. 취소도 같은 확인을 거친다.
  const requestCloseRegisterModal = useDirtyCloseGuard(form.formState.isDirty || attachments.hasAttachmentChanges, closeRegisterModal);

  const openCreate = () => {
    setEditing(null);
    setAwardee(null);
    attachments.reset(undefined);
    setUploaderKey((prev) => prev + 1);
    form.reset(EMPTY_FORM);
    setIsModalOpen(true);
  };

  const openEdit = (item: Reward) => {
    setEditing(item);
    setAwardee(awardeeOf(item));
    attachments.reset(item.atchFileSn ?? undefined);
    setUploaderKey((prev) => prev + 1);
    form.reset({
      rwardNm: item.rwardNm ?? '',
      rwardwnrId: item.rwardwnrId ?? '',
      rwardCode: item.rwardCode ?? '',
      rwardDe: item.rwardDe ?? '',
      pblenCn: item.pblenCn ?? '',
    });
    setIsModalOpen(true);
  };

  const handleDelete = async (item: Reward) => {
    const { rwrdSn, version } = item;
    if (rwrdSn === undefined) return;
    if (typeof version !== 'number') {
      toast('포상 기록 버전 정보를 확인할 수 없습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.', 'error');
      await queryClient.invalidateQueries({ queryKey: operationKeys.rewardsRoot });
      return;
    }
    await deleteFlight.runFor(rwrdSn, async () => {
      try {
        const ok = await confirm({
          title: '포상 기록 삭제',
          message: `'${item.rwardNm}' 포상 기록을 삭제합니다. 삭제한 기록은 복구할 수 없습니다.`,
          confirmText: '삭제',
          variant: 'destructive',
        });
        if (!ok) return;
        await rewardAdminService.deleteReward(rwrdSn, version);
        toast('포상 기록을 삭제했습니다.', 'success');
        queryClient.invalidateQueries({ queryKey: operationKeys.rewardsRoot });
      } catch (error) {
        if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: operationKeys.rewardsRoot });
        toast(extractErrorMessage(error, '포상 기록 삭제에 실패했습니다.'), 'error');
      }
    });
  };

  /*
    [2026-08-29] 조회 실패를 '없음' 으로 그리지 않는다.
    종전에는 useQuery 에서 data·isLoading 만 꺼내 써서, 조회가 실패하면 rewards 가 []가 되고
    표는 '등록된 포상 기록이 없습니다.', 셸 툴바는 '총 0건' 을 보여 줬다. 실패했다는 사실도
    다시 시도할 경로도 화면에 없었다 — 사용자는 기록이 정말 없다고 결론 내린다.
    StandardDataTable 은 error·onRetry 를 이미 지원한다(standard-data-table.tsx:102-103).
  */
  const rewardQuery = useQuery({
    queryKey: [...operationKeys.rewardsRoot, searchKeyword, page, size],
    // 서버 계약: name(포상명 부분일치) + page(1부터)·size(ADR-0036)
    queryFn: () => rewardAdminService.getRewardList({
      name: searchKeyword,
      page,
      size
    }),
    enabled: !awaitingPageReset,
    // SSR 프리페치 결과는 검색어 없는 1페이지, 프리페치와 같은 쪽당 건수(page.tsx 10건)에 한해서만 초기값으로 사용한다.
    // 크기가 다른 키에 넣으면 그 값이 신선한 동안 다시 조회하지 않아 더 고른 행이 보이지 않는다.
    initialData: (!searchKeyword && page === 1 && size === 10 && initialPage) ? initialPage : undefined,
  });
  const { data, isPending: isListPending, isError, error: listError, refetch, isPlaceholderData, isFetching } = rewardQuery;
  const isClamping = useQueryPageClamp({
    query: rewardQuery,
    page,
    size,
    keyForPage: (targetPage) => [...operationKeys.rewardsRoot, searchKeyword, targetPage, size],
    onPageChange: (nextPage) => {
      if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
      setPage(nextPage);
    },
    enabled: !awaitingPageReset,
  });

  const rewards = data?.list || [];
  const totalItems = data?.total || 0;
  const totalPages = data?.totalPage ?? Math.ceil(totalItems / size);

  const handleSearch = (keyword: string) => {
    updateListState({ searchKeyword: keyword });
    if (page !== 1) {
      setPendingResetFilterKey(`${keyword}|${size}`);
      setPage(1);
    }
  };
  const handleResetAll = () => {
    setResetToken((token) => token + 1);
    updateListState({ searchKeyword: '' });
    if (page !== 1) {
      setPendingResetFilterKey(`|${size}`);
      setPage(1);
    }
  };
  const activeFilters: ActiveFilterChip[] = [
    ...(searchKeyword ? [{ id: 'keyword', label: `포상 명칭: ${searchKeyword}`, onClear: handleResetAll }] : []),
  ];
  const hasActiveFilter = Boolean(searchKeyword);
  const showRecovery = !isListPending && !isClamping && !isPlaceholderData && !isError
    && data !== undefined && rewards.length === 0 && hasActiveFilter;

  const onRegisterSubmit = async (values: RewardFormValues) => {
    if (isViewOnly) return;
    if (registerSubmitLock.current) return;
    registerSubmitLock.current = true;
    focusBeforeSubmitRef.current = document.activeElement;
    try {
      setRegisterLoading(true);
      /*
       * [2026-08-28] 위조 값 3종 제거.
       * - sanctnerId:'SYSTEM' — 승인 절차가 제품에 없는데 **승인자 ID 를 미리 박고 있었다.**
       *   atrzr_id 는 nullable 이고 DTO 검증도 없다. 승인자가 없으면 비워 두는 것이 사실이다.
       * - frstRgtrId/lastMdfrId:'SYSTEM' — 서버 auditing 이 실제 등록자로 덮어쓰므로
       *   보내봐야 버려지고, 코드만 "시스템이 등록했다"는 오해를 남긴다.
       * [2026-09-25 DIP I6 ③] confmAt:'N'(대기)도 걷었다. [2026-10-19] 승인 절차가 제품에 없어 승인 필드는
       * API 계약에서도 빠졌다 — 서버는 그 물리 컬럼에 쓰지 않고, 요청에 실으면 모르는 필드로 거부한다.
       */
      const nextAtchFileSn = await attachments.resolveAtchFileSn(
        existingAtchFileSn,
        canUploadAttachments,
        () => fileService.uploadFiles(attachments.pendingFiles),
      );
      const attachmentFields = attachments.clearedExisting && attachments.pendingFiles.length === 0
        ? { clearAttachment: true as const }
        : nextAtchFileSn !== undefined
          ? { atchFileSn: nextAtchFileSn }
          : {};
      if (editing && editing.rwrdSn !== undefined) {
        // 수정은 화면이 편집하는 필드와 첨부 제어만 보낸다(승인 필드는 계약에 없다).
        // [2026-10-18] 창을 열 때 읽은 버전을 함께 보낸다 — 그 사이 다른 사람이 고쳤으면 서버가 409 로 거부해 덮어쓰지 않는다.
        await rewardAdminService.updateReward(editing.rwrdSn, {
          ...values,
          rwardDe: values.rwardDe || (editing.rwardDe ?? undefined),
          pblenCn: values.pblenCn || (editing.pblenCn ?? undefined),
          ...attachmentFields,
          version: editing.version,
        });
        toast('포상 기록을 수정했습니다.', 'success');
      } else {
        await rewardAdminService.createReward({ ...values, ...attachmentFields });
        toast('포상 기록이 성공적으로 등록되었습니다.', 'success');
        // 최신 등록건은 crtDt DESC 정렬로 1페이지 선두에 노출된다
        setPage(1);
      }
      // 성공하면 창이 닫힌다 — 닫히는 창 안으로 초점을 되돌리지 않는다.
      focusBeforeSubmitRef.current = null;
      attachments.reset(undefined);
      setUploaderKey((prev) => prev + 1);
      setIsModalOpen(false);
      setEditing(null);
      form.reset(EMPTY_FORM);
      queryClient.invalidateQueries({ queryKey: operationKeys.rewardsRoot });
    } catch (error) {
      if (isConflictError(error)) {
        // 다른 사람이 먼저 고쳤다 — 서버 사유를 그대로 보이고 목록을 다시 읽는다. 입력한 내용은 창에 그대로 둔다.
        toast(failureMessage(error, '다른 사용자가 먼저 수정했습니다. 최신 내용을 다시 불러온 뒤 고쳐 주세요.'), 'error');
        void queryClient.invalidateQueries({ queryKey: operationKeys.rewardsRoot });
      } else if (form.applyServerErrors(error)) {
        serverErrorAfterUnlockRef.current = error;
      } else {
        // 서버가 준 사유(예: 수상자가 사용 중인 계정이 아니다)를 그대로 보인다 — 무엇을 고쳐야 하는지 알 수 있어야 한다.
        toast(failureMessage(error, editing ? '포상 기록 수정 중 오류가 발생했습니다.' : '포상 기록 등록 중 오류가 발생했습니다.'), 'error');
      }
    } finally {
      registerSubmitLock.current = false;
      setRegisterLoading(false);
    }
  };

  /*
    저장 요청 중에는 fieldset 이 입력을 잠그고, 잠긴 칸은 초점을 받지 못한다. 그래서 실패 뒤의 초점은 잠금이 풀린 커밋 뒤에 다시 준다.
    서버 필드 오류는 같은 오류를 한 번 더 걸어(앞선 초점 이동을 대체한다) 그 칸으로 보내고, 필드 오류가 아닌 실패(409 포함)는 잠금 때문에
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

  // 컬럼 접근자는 백엔드 RewardManageDto 필드명(SSOT)만 사용한다.
  const columns: Column<Reward>[] = [
    {
      header: '포상 명칭',
      accessor: (item) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-[length:var(--font-size-body)] font-medium text-foreground">
            {item.rwardNm}
          </span>
          <span className="font-mono text-xs text-muted-foreground">{item.rwardCode}</span>
        </div>
      )
    },
    {
      header: '수상자',
      accessor: (item) => <AwardeeIdentity awardee={awardeeOf(item)} />,
      className: 'w-48'
    },
    {
      header: '포상일자',
      accessor: (item) => (
        <span className="text-[length:var(--font-size-body)] tabular-nums text-muted-foreground">
          {toDisplayYmd(item.rwardDe)}
        </span>
      ),
      className: 'w-32'
    },
    // [2026-08-28] '승인상태'·'승인일시' 두 열을 제거한다.
    //   confmYn 을 'Y' 로 바꾸는 경로가 **제품 어디에도 없다** — RewardManageApiController 에는
    //   GET 목록과 POST 등록 두 개뿐이고 PUT/PATCH 가 없으며, 서비스에도 갱신 메서드가 없다
    //   (전 저장소 grep 실측). 그래서 두 열은 전 건 영구 '대기중'·빈칸이었고, 결재자는 무엇을
    //   눌러야 할지 알 수 없고 등록자는 왜 안 넘어가는지 알 수 없었다.
    //   열이 존재하는 것 자체가 없는 절차를 약속한다. 승인 기능을 만들 때 함께 되살린다.
    // 공적 내용은 목록 열에 없고 이 창으로만 볼 수 있다. 수정 권한이 없으면 같은 창을 조회 전용으로 연다.
    {
      header: '관리',
      className: 'text-right w-28',
      accessor: (item: Reward) => {
        const isDeleting = deleteFlight.pendingKey !== null && deleteFlight.pendingKey === item.rwrdSn;
        const canEditRow = canEditRewardRow(item);
        return (
          <div className="flex items-center justify-end gap-1 pr-2">
            <Button
              variant="ghost"
              size="icon"
              disabled={deleteFlight.pendingKey !== null || registerLoading}
              aria-label={canEditRow ? `${item.rwardNm} 수정` : `${item.rwardNm} 상세 보기`}
              onClick={() => openEdit(item)}
              className="rounded-md text-muted-foreground"
            >
              {canEditRow ? <Pencil size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            </Button>
            {canDeleteRewardRow(item) && (
            <Button
              variant="ghost"
              size="icon"
              disabled={deleteFlight.pendingKey !== null}
              aria-busy={isDeleting}
              aria-label={isDeleting ? `${item.rwardNm} 삭제 중` : `${item.rwardNm} 삭제`}
              onClick={() => { void handleDelete(item); }}
              className="rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive-emphasis"
            >
              {isDeleting
                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                : <Trash2 size={16} aria-hidden="true" />}
            </Button>
            )}
          </div>
        );
      },
    },
  ];

  // 조회 실패나 받은 값이 없을 때(선채움이 없는 첫 조회 중·오프라인 멈춤)의 총 건수는 0 이 아니라 '알 수 없음' 이다 — 숫자를 찍으면 빈 결과와 구분되지 않는다.
  return (
    <WorkListPage
      title="포상 기록 관리"
      description="조직 내 성과 및 공헌에 대한 포상 기록을 조회·등록합니다."
      breadcrumbItems={[{ label: '관리 센터' }, { label: '업무지원' }, { label: '포상 기록 관리' }]}
      filterStateKey="operation-rewards"
      activeFilters={activeFilters}
      totalCount={isError || data === undefined ? undefined : totalItems}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            aria-label="포상 목록 새로고침"
            onClick={() => queryClient.invalidateQueries({ queryKey: operationKeys.rewardsRoot })}
            className="gap-2"
          >
            <RefreshCcw size={16} aria-hidden="true" />
            새로고침
          </Button>
          {canCreateReward && (
          <Button size="sm" onClick={openCreate} className="gap-2">
            <Plus size={16} aria-hidden="true" /> 포상 기록 등록
          </Button>
          )}
        </>
      }
      filter={
        <KeywordFilter
          label="포상 명칭"
          searchHint="포상 명칭에서 검색합니다."
          placeholder="포상 명칭으로 검색"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={handleSearch}
          onReset={handleResetAll}
        />
      }
    >
      <StandardDataTable
        accessibleLabel="포상 기록 목록"
        columns={columns}
        data={rewards}
        keyField="rwrdSn"
        loading={isListPending || isClamping}
        refreshing={isPlaceholderData && (isFetching || awaitingPageReset)}
        error={isError ? listError : null}
        onRetry={() => { void refetch(); }}
        emptyMessage={emptyResultMessage(searchKeyword, '등록된 포상 기록이 없습니다.')}
        pagination={{
          currentPage: page,
          totalPages: totalPages,
          onPageChange: (p) => {
            if (pendingResetFilterKey !== null) setPendingResetFilterKey(null);
            setPage(p);
          },
          // totalCount 는 셸 툴바가 소유한다(표 하단 중복 표기 방지).
          pageSize: size,
          onPageSizeChange: (next) => {
            updateListState({ size: next });
            if (page !== 1) {
              setPendingResetFilterKey(`${searchKeyword}|${next}`);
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
          onResetAll={handleResetAll}
        />
      )}

      <StandardModal
        isOpen={isModalOpen}
        onClose={requestCloseRegisterModal}
        title={isViewOnly ? '포상 기록 상세' : editing ? '포상 기록 수정' : '포상 기록 등록'}
        maxWidth="xl"
        closeDisabled={registerLoading}
        footer={
          <div className="flex w-full gap-2">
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
              form="reward-register-form"
              disabled={registerLoading || form.formState.isSubmitting}
              aria-busy={registerLoading || undefined}
              className="flex-[2]"
            >
{registerLoading ? (editing ? '저장 중…' : '등록 중…') : (editing ? '수정 저장' : '최종 등록')}
            </Button>
            )}
          </div>
        }
      >
        <Form {...form}>
          <form
            id="reward-register-form"
            noValidate
            onSubmit={(event) => { void form.handleSubmit(onRegisterSubmit)(event); }}
            className="space-y-[var(--form-gap)] pt-2 text-left"
          >
            {/*
              조회 전용이면 입력을 통째로 잠근다 — 값은 읽히고 바꿀 수는 없다. 저장 요청 중에도 잠가, 보낸 뒤 고친 값이 응답과 함께 사라지지 않게 한다.
              fieldset 은 form 의 직계 자식 하나라 form 의 space-y 가 항목 사이에 닿지 않는다 — 간격은 fieldset 이 준다.
              min-w-0 은 fieldset 기본 min-inline-size(min-content)가 넓은 자식으로 창을 밀지 않게 한다.
            */}
            <fieldset disabled={isViewOnly || registerLoading} className="min-w-0 space-y-[var(--form-gap)]">
            <FormErrorSummary
              labels={{
                rwardNm: '포상 명칭',
                rwardwnrId: '수상자',
                rwardCode: '포상 코드',
                rwardDe: '포상 일자',
                pblenCn: '공적 내용',
              }}
              onNavigate={form.focusError}
            />
            <ShadcnFormField
              control={form.control}
              name="rwardNm"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">포상 명칭</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={300} placeholder="모범 사원상" className="h-[var(--control-h)]" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {/*
              수상자는 텍스트가 아니라 선택값이다 — rwardwnrId 는 esntlId 축이라 사람이 타이핑할 값이 아니다. 폼 필드로 두는 것은
              "수상자 없이 등록" 을 다른 필드와 같은 오류 요약·초점 경로로 잡기 위해서다. 오류 초점은 피커를 여는 단추가 받는다.
            */}
            <ShadcnFormField
              control={form.control}
              name="rwardwnrId"
              required
              render={({ field }) => {
                const label = awardee ? '수상자 변경' : '수상자 선택';
                return (
                  <FormItem>
                    <FormLabel className="text-[length:var(--font-size-body)] font-medium">수상자</FormLabel>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {/*
                        button 역할은 aria-required 를 가질 수 없다 — FormControl 이 넣는 값을 자식 prop(undefined)으로 덮는다(Slot 은 자식이 이긴다).
                        이름은 aria-label 이라 FormLabel 의 '(필수)' 가 닿지 않으므로, 필수 사실은 숨긴 문구를 설명으로 잇는다(Slot 이 설명 id 를 합친다).
                      */}
                      <FormControl>
                        <Button
                          ref={field.ref}
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={label}
                          aria-required={undefined}
                          aria-describedby={awardeeRequiredId}
                          onBlur={field.onBlur}
                          onClick={() => setPickerOpen(true)}
                        >
                          {label}
                        </Button>
                      </FormControl>
                      <span id={awardeeRequiredId} hidden>{tForm('required')}</span>
                      {/* 고른 사람은 단추의 설명(aria-describedby)으로도 읽힌다 — FormControl 이 설명 id 를 단추에 잇는다. */}
                      <FormDescription aria-live="polite" className="text-[length:var(--font-size-body)]">
                        {awardee
                          ? <AwardeeIdentity awardee={awardee} />
                          : '선택한 수상자가 없습니다. 이름으로 검색해 고릅니다.'}
                      </FormDescription>
                    </div>
                    <FormMessage />
                  </FormItem>
                );
              }}
            />
            <ShadcnFormField
              control={form.control}
              name="rwardCode"
              required
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">포상 코드</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={12} placeholder="R01" className="h-[var(--control-h)]" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="rwardDe"
              required={dateRequired}
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">포상 일자 (8자리)</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={8} inputMode="numeric" placeholder="20260515" className="h-[var(--control-h)]" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <ShadcnFormField
              control={form.control}
              name="pblenCn"
              required={meritRequired}
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="text-[length:var(--font-size-body)] font-medium">공적 내용</FormLabel>
                  <FormControl>
                    <Textarea
                      {...field}
                      maxLength={4000}
                      placeholder="사내 인프라 아키텍처 개선 및 현대화 프로젝트 공헌"
                      // 글자 크기·줄높이는 다른 칸과 같은 본문 토큰이다(공용 기본 text-base md:text-sm 을 둘 다 덮는다). 조회 전용은 읽으러 연
                      //   본문이라 잠가도 흐리게 하지 않는다 — 저장 중 잠금의 흐림은 그대로 둔다.
                      className={cn('min-h-[96px] resize-none text-[length:var(--font-size-body)] leading-relaxed md:text-[length:var(--font-size-body)]', isViewOnly && 'disabled:opacity-100')}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {typeof existingAtchFileSn === 'number' && existingAtchFileSn > 0 && (
              <AttachmentFileList
                atchFileSn={existingAtchFileSn}
                clearable={!isViewOnly}
                cleared={attachments.clearedExisting}
                onToggleClear={attachments.toggleClearExisting}
                replacing={attachments.pendingFiles.length > 0}
                title="현재 첨부파일"
              />
            )}
            {!isViewOnly && canUploadAttachments && (
              <div className="space-y-1.5">
                <span className="text-xs font-bold text-muted-foreground">
                  {attachments.replacesExistingAttachment ? '새 첨부파일로 교체' : '첨부파일'}
                </span>
                <StandardFileUploader
                  key={`${editing?.rwrdSn ?? 'new'}-${uploaderKey}`}
                  onFilesChange={attachments.handleFilesChange}
                  disabled={registerLoading}
                />
              </div>
            )}
            </fieldset>
          </form>
        </Form>
      </StandardModal>

      <UserPicker
        isOpen={isPickerOpen}
        onClose={() => setPickerOpen(false)}
        title="수상자 검색 및 선택"
        onSelect={(picked) => {
          setPickerOpen(false);
          /*
            esntlId 는 검색 결과 타입에서 optional 이다. 없는 채로 담으면 서버가 '계정 없음' 으로 거부할 값을 보내게 된다 —
            조용히 담지 않고 고를 수 없다는 사실을 그 필드의 오류로 말한다(메모 보고 받는 사람과 같다).
          */
          if (!picked.esntlId) {
            form.setError('rwardwnrId', {
              type: 'value',
              message: '선택한 사용자의 식별자를 확인할 수 없습니다. 다른 사용자를 선택해 주세요.',
            });
            return;
          }
          form.setValue('rwardwnrId', picked.esntlId, { shouldValidate: true, shouldDirty: true });
          setAwardee({ esntlId: picked.esntlId, userNm: picked.userNm, deptNm: picked.deptNm });
        }}
      />
    </WorkListPage>
  );
}
