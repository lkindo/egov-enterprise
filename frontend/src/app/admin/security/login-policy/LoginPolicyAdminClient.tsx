'use client';

import { useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/use-single-flight';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { FilterSelect } from '@/app/components/patterns/filter-select';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { StandardDataTable, Column, type ServerSortState } from '@/app/components/ui/standard-data-table';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { extractErrorMessage } from '@/app/actions/actionUtils';
import { useQueryPageClamp } from '@/lib/hooks/use-query-page-clamp';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { loginPolicyAdminService, LoginPolicy } from '@/services/foundation/system/LoginPolicyAdminService';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Clock, Globe, RefreshCcw, Settings2, Timer, Trash2, User } from 'lucide-react';
import { useAppForm } from '@/hooks/useAppForm';
import { z } from 'zod';
import { useToast } from '@/app/components/ui/toast';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
  FormErrorSummary,
} from '@/components/ui/form';

import { LoginPolicyDtoSchema } from '@/types/generated-zod';
import { useAuth } from '@/contexts/AuthContext';
import { useUnsavedCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { canPermission } from '@/lib/auth/permissions';
import { MfaSitePolicyCard } from './MfaSitePolicyCard';

const optionalStartTimeSchema = LoginPolicyDtoSchema.shape.bgngTm
  .unwrap()
  .trim()
  .max(5, '시작 시간은 HH:mm 형식으로 입력해 주세요.')
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, '시작 시간은 HH:mm 형식으로 입력해 주세요.')
  .or(z.literal(''));

const optionalEndTimeSchema = LoginPolicyDtoSchema.shape.endTm
  .unwrap()
  .trim()
  .max(5, '종료 시간은 HH:mm 형식으로 입력해 주세요.')
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, '종료 시간은 HH:mm 형식으로 입력해 주세요.')
  .or(z.literal(''));

/**
 * 저장된 접속 허용 시각을 폼 값(HH:mm)으로 옮긴다(2026-11-25). 서버는 이제 HH:mm 으로 저장하지만 그 전 행에는 옛 표기(0900)가
 * 남아 있어, 그대로 채우면 IP 만 고치려 해도 시각 검증에 막혔다. 공백뿐인 값은 시간창 없음이다.
 */
export function toClockInput(value?: string | null): string {
  const trimmed = (value ?? '').trim();
  return /^\d{4}$/.test(trimmed) ? `${trimmed.slice(0, 2)}:${trimmed.slice(2)}` : trimmed;
}

export const loginPolicySchema = LoginPolicyDtoSchema.extend({
  ipAddr: z
    .string()
    .trim()
    .max(45, '접속 제한 IP는 최대 45자까지 입력할 수 있습니다.'),
  lmtYn: z.enum(['Y', 'N']),
  bgngTm: optionalStartTimeSchema,
  endTm: optionalEndTimeSchema,
  otpUseYn: z.enum(['Y', 'N']),
}).pick({
  ipAddr: true,
  lmtYn: true,
  bgngTm: true,
  endTm: true,
  otpUseYn: true,
}).superRefine((values, ctx) => {
  // [2026-09-26 DIP B4 P8] 접속 허용 시간은 시작·종료가 짝이다 — 한쪽만 있으면 서버도 400 으로 거부한다.
  const hasStart = values.bgngTm !== '';
  const hasEnd = values.endTm !== '';
  if (hasStart && !hasEnd) {
    ctx.addIssue({ code: 'custom', path: ['endTm'], message: '종료 시간도 입력하거나 시작 시간을 비워 주세요.' });
  } else if (!hasStart && hasEnd) {
    ctx.addIssue({ code: 'custom', path: ['bgngTm'], message: '시작 시간도 입력하거나 종료 시간을 비워 주세요.' });
  } else if (hasStart && hasEnd && values.bgngTm === values.endTm) {
    ctx.addIssue({ code: 'custom', path: ['endTm'], message: '종료 시간은 시작 시간과 다르게 입력해 주세요.' });
  }
});

const LOGIN_POLICY_FORM_LABELS = {
  ipAddr: '접속 제한 IP',
  bgngTm: '접속 허용 시작 시간',
  endTm: '접속 허용 종료 시간',
  lmtYn: '계정 접속 제한',
  otpUseYn: '2단계 인증 적용',
};

type LoginPolicyFormValues = z.infer<typeof loginPolicySchema>;

/** 서버(BaseSearchDto.size) 기본 페이지 크기와 동일하게 맞춘다. */
const PAGE_SIZE = 10;

/** A1 필수 — 페이지당 건수 선택지(카탈로그 §5 A1 '필수'). */
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/**
 * 정책 설정 여부 배지.
 *
 * 이 목록은 **전체 사용자**를 좌측 조인으로 돌려주고 `regYn` 이 정책 존재 여부다. 그런데 종전
 * 표에는 그 열이 없어, 어느 행이 실제로 설정된 계정인지 알 방법이 해제 버튼의 유무뿐이었다 —
 * 이 목록에서 가장 먼저 알아야 할 사실이 보이지 않았다.
 *
 * ⚠ 색은 배경 틴트로만 말한다. `--warning-emphasis` 는 이 저장소에 정의돼 있지 않고,
 *   `--success-emphasis` 는 premium 라이트에서 자기 색 틴트 위 대비가 AA 미만이다.
 */
function PolicyRegisteredBadge({ registered }: { registered: boolean }) {
  return registered ? (
    <span className="inline-flex items-center rounded border border-success/40 bg-success/15 px-1.5 py-0.5 text-xs font-medium text-foreground">
      설정됨
    </span>
  ) : (
    <span className="text-xs text-muted-foreground">미설정</span>
  );
}

/** 이 화면이 소유한 쿼리 키. 무효화는 반드시 이 범위로만 좁힌다. */
const LOGIN_POLICIES_QUERY_KEY = ['admin-login-policies'] as const;

export default function LoginPolicyAdminClient() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const confirm = useConfirm();
  // [2026-10-01] 쓰기 버튼은 그 동작의 기능 권한으로 보인다. 이 화면은 조회 권한(LOGIN_POL_READ)만으로 들어올 수 있어,
  //   종전에는 폼을 다 채운 뒤에야 403 을 만났다. 정책이 없는 사용자의 저장은 등록, 있는 사용자의 저장은 수정이다.
  //   표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canCreatePolicy = canPermission(user, 'LOGIN_POL_CREATE');
  const canUpdatePolicy = canPermission(user, 'LOGIN_POL_UPDATE');
  const canDeletePolicy = canPermission(user, 'LOGIN_POL_DELETE');
  const [selectedPolicy, setSelectedPolicy] = useState<LoginPolicy | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  /**
   * [2026-09-26 DIP C9] 검색어는 `조회`/Enter 로 적용된 값이다(카탈로그 G2). 종전에는 타이핑을 디바운스해 조회했다.
   * 그보다 앞서는 수동 fetch + try/catch 라 조회 실패 시 목록이 빈 배열로 남아
   * '데이터 없음'으로 위장됐다(토스트만 뜨고 화면은 정상처럼 보임).
   */
  const [searchKeyword, setSearchKeyword] = useState('');
  const [resetToken, setResetToken] = useState(0);
  // PII 화면(사용자 ID·성명): 검색어와 조건은 sessionStorage 에 저장하지 않고 메모리에만 둔다.
  const [regYnFilter, setRegYnFilter] = useState<'Y' | 'N' | ''>('');
  const [lmtYnFilter, setLmtYnFilter] = useState<'Y' | 'N' | ''>('');
  const [sortState, setSortState] = useState<ServerSortState>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState(1);
  /** 페이지당 건수(A1 필수). 크기는 반드시 queryKey 에 실어야 컨트롤이 조용히 죽지 않는다. */
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const hasFilter = Boolean(regYnFilter || lmtYnFilter);
  const handleResetAll = () => {
    setSearchKeyword('');
    setRegYnFilter('');
    setLmtYnFilter('');
    setResetToken((prev) => prev + 1);
    setPage(1);
  };

  const form = useAppForm<typeof loginPolicySchema>(loginPolicySchema, {
    defaultValues: {
      ipAddr: '',
      lmtYn: 'N',
      bgngTm: '',
      endTm: '',
      otpUseYn: 'N',
    }
  });
  // [2026-10-01] 폼에 입력이 있으면 Esc·배경·X 닫기 전에 확인한다(StandardModal 과 같은 보호). 저장 중에는 닫지 않는다.
  const unsavedGuard = useUnsavedCloseGuard({
    isOpen: isEditModalOpen,
    onClose: () => setIsEditModalOpen(false),
    closeDisabled: form.formState.isSubmitting,
  });

  /**
   * 목록 조회. 서버는 @ModelAttribute BaseSearchDto(page 1부터 / size / searchKeyword)로 받는다(ADR-0036).
   * 표의 번호를 그대로 보낸다.
   */
  const { data: pageData, isPending: isListPending, isSuccess, error, refetch, isPlaceholderData, isFetching } = useQuery({
    queryKey: [...LOGIN_POLICIES_QUERY_KEY, page, searchKeyword, pageSize, regYnFilter, lmtYnFilter, sortState.sortBy ?? '', sortState.sortDir ?? ''],
    queryFn: () => loginPolicyAdminService.getLoginPolicyList({
      page,
      size: pageSize,
      searchKeyword,
      ...(regYnFilter ? { regYn: regYnFilter } : {}),
      ...(lmtYnFilter ? { lmtYn: lmtYnFilter } : {}),
      ...(sortState.sortBy === 'userId' || sortState.sortBy === 'userNm'
        ? { sortBy: sortState.sortBy, sortDir: sortState.sortDir ?? 'asc' }
        : {}),
    }),
  });
  const isClamping = useQueryPageClamp({
    query: { data: pageData, isSuccess, isFetching, isPlaceholderData },
    page,
    size: pageSize,
    keyForPage: (targetPage) => [...LOGIN_POLICIES_QUERY_KEY, targetPage, searchKeyword, pageSize, regYnFilter, lmtYnFilter, sortState.sortBy ?? '', sortState.sortDir ?? ''],
    onPageChange: setPage,
  });

  const data: LoginPolicy[] = pageData?.list || [];
  const totalPage = pageData?.totalPage || 1;
  const total = pageData?.total || 0;
  // [2026-11-08 화면 용어 원장 후속] 받은 목록이 없으면(조회 중·오프라인 일시 정지·오류) 건수를 0 으로 말하지 않는다.
  const countsKnown = !error && pageData !== undefined;

  const handleEdit = (policy: LoginPolicy) => {
    setSelectedPolicy(policy);
    form.reset({
      ipAddr: policy.ipAddr || '',
      lmtYn: policy.lmtYn || 'N',
      bgngTm: toClockInput(policy.bgngTm),
      endTm: toClockInput(policy.endTm),
      otpUseYn: policy.otpUseYn || 'N',
    });
    setIsEditModalOpen(true);
  };

  /*
    [2026-09-08] 신규 등록 경로를 붙인다.

    목록(searchLoginPolicies)은 **전체 사용자**를 좌측 조인으로 돌려주고 regYn 이 정책 존재
    여부다. 그런데 화면에는 등록 경로가 없어, 정책이 없는 사용자(regYn='N')를 골라 저장하면
    서버 updateLoginPolicy 가 findById(...).orElseThrow 로 **404** 를 냈다 — 새 사용자에게
    IP 제한·허용 시간대·OTP 를 걸 방법이 없었다(operation-consumer-census 축 1 이
    insertLoginPolicy 를 소비 0 으로 지목).
  */
  /*
    [2026-09-08] 정책 해제(삭제) 배선.

    ⚠ 정책을 **비우는 것**(lmtYn='N'·ipAddr='')과 **지우는 것**은 다르다. 비우면 행이 남아
    목록에 regYn='Y'(정책 보유)로 계속 표시되고, 지워야 regYn='N'(정책 없음)이 된다. 즉
    화면에는 정책을 완전히 해제할 방법이 없었다 — 등록 경로와 짝이 되는 기능 부재였다.

    정책이 없는 사용자(regYn='N')에게는 이 액션을 노출하지 않는다. 서버가 404 를 낼 뿐이고,
    사용자에게는 "지울 것이 없는데 삭제 버튼이 있는" 상태가 된다.
  */
  const releaseFlight = useSingleFlight<string>();

  const handleRelease = async (policy: LoginPolicy) => {
    if (form.formState.isSubmitting) return;
    await releaseFlight.runFor(policy.userId, async () => {
      try {
        const ok = await confirm({
          title: '로그인 정책 해제',
          message: `'${policy.userNm || policy.userId}'(${policy.userId})의 로그인 정책을 해제합니다. `
            + 'IP 제한·허용 시간대·2단계 인증 설정이 모두 사라지고 이 계정에는 로그인 제한이 적용되지 않습니다.',
          confirmText: '해제',
          variant: 'destructive',
        });
        if (!ok) return;

        await loginPolicyAdminService.deleteLoginPolicy(policy.userId);
        toast('로그인 정책을 해제했습니다.', 'success');
        queryClient.invalidateQueries({ queryKey: LOGIN_POLICIES_QUERY_KEY });
      } catch (releaseError: unknown) {
        toast(extractErrorMessage(releaseError, '정책 해제 중 오류가 발생했습니다.'), 'error');
      }
    });
  };

  const onFormSubmit = async (values: LoginPolicyFormValues) => {
    if (!selectedPolicy) return;
    const isNew = selectedPolicy.regYn !== 'Y';
    // [2026-09-25 DIP D6] 2단계 인증은 켤 수 없다 — 비밀키 발급·번호 입력 경로가 없어 켜면 그 사용자는
    //   로그인할 수 없다. 서버도 'Y' 를 400 으로 거부한다. 이미 켜져 있던 계정은 저장하면서 끈다.
    const payload = { ...values, otpUseYn: 'N' as const };
    try {
      if (isNew) {
        await loginPolicyAdminService.createLoginPolicy(selectedPolicy.userId, payload as Partial<LoginPolicy>);
      } else {
        // [2026-11-25 V2_155] 연 정책의 버전을 함께 보낸다 — 그 사이 다른 관리자가 고쳤으면 서버가 409 로 거부한다.
        await loginPolicyAdminService.saveLoginPolicy(selectedPolicy.userId, {
          ...(payload as Partial<LoginPolicy>),
          ...(selectedPolicy.version != null ? { version: selectedPolicy.version } : {}),
        });
      }
      toast(isNew ? '로그인 정책을 등록했습니다.' : '로그인 정책이 성공적으로 업데이트되었습니다.', 'success');
      setIsEditModalOpen(false);
      queryClient.invalidateQueries({ queryKey: LOGIN_POLICIES_QUERY_KEY });
    } catch (error: unknown) {
      // 다른 관리자가 먼저 고쳤다(409). 목록을 다시 읽어, 창을 닫고 다시 열면 지금 버전으로 고칠 수 있게 한다. 입력은 창에 둔다.
      if (isConflictError(error)) void queryClient.invalidateQueries({ queryKey: LOGIN_POLICIES_QUERY_KEY });
      if (!form.applyServerErrors(error)) {
        // 동시 수정(409)처럼 칸에 붙지 않는 거절은 서버가 준 안내를 그대로 보인다.
        toast(extractErrorMessage(error, isNew ? '정책 등록 중 오류가 발생했습니다.' : '정책 저장 중 오류가 발생했습니다.'), 'error');
      }
    }
  };

  /**
   * 목록 열.
   *
   * 종전 첫 열은 아바타 상자 + 이름 + ID 한 덩어리였고 정렬 가능한 열이 하나도 없었다.
   * 이름·ID 를 열로 가르고 정책 설정 여부를 노출한다.
   */
  const columns: Column<LoginPolicy>[] = [
    {
      header: '사용자명',
      sortKey: 'userNm',
      serverSortKey: 'userNm',
      className: 'w-32',
      accessor: (item) => <span className="font-semibold text-foreground">{item.userNm || '-'}</span>,
    },
    {
      header: '사용자 ID',
      sortKey: 'userId',
      serverSortKey: 'userId',
      className: 'w-40',
      accessor: (item) => <span className="tabular-nums text-muted-foreground">{item.userId}</span>,
    },
    {
      header: '정책',
      sortKey: 'regYn',
      className: 'w-24',
      accessor: (item) => <PolicyRegisteredBadge registered={item.regYn === 'Y'} />,
    },
    {
      header: '제한 IP',
      className: 'w-40',
      accessor: (item) => (
        <span className="font-mono text-xs text-muted-foreground">{item.ipAddr || '제한 없음'}</span>
      ),
    },
    {
      header: '허용 시간',
      className: 'w-32',
      accessor: (item) => (
        <span className="tabular-nums text-muted-foreground">
          {item.bgngTm && item.endTm ? `${item.bgngTm} ~ ${item.endTm}` : '24시간'}
        </span>
      ),
    },
    {
      header: '계정 제한',
      sortKey: 'lmtYn',
      className: 'w-24',
      accessor: (item) => (
        item.lmtYn === 'Y'
          ? (
            <span className="inline-flex items-center rounded border border-destructive/40 bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-foreground">
              제한됨
            </span>
          )
          : <span className="text-xs text-muted-foreground">정상</span>
      ),
    },
    {
      header: '2단계 인증',
      sortKey: 'otpUseYn',
      className: 'w-28',
      // [2026-08-29] ADR-0002 한국어 우선. 종전 ACTIVE/DISABLED 는 영문 원시값이었다.
      accessor: (item) => (
        item.otpUseYn === 'Y'
          ? <span className="text-foreground">적용</span>
          : <span className="text-muted-foreground">미적용</span>
      ),
    },
    // 쓸 수 있는 동작이 하나도 없으면 설정 열을 두지 않는다 — 정책 내용은 앞 열들이 그대로 보인다.
    ...(canCreatePolicy || canUpdatePolicy || canDeletePolicy ? [{
      header: '설정',
      className: 'text-right w-28',
      accessor: (item: LoginPolicy) => (
        <div className="flex items-center justify-end gap-1">
          {/* 같은 모달이 등록·수정을 겸한다 — 그 행에서 저장이 부를 동작의 권한으로 여는 버튼을 가린다. */}
          {(item.regYn === 'Y' ? canUpdatePolicy : canCreatePolicy) && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => handleEdit(item)}
            aria-label={`${item.userNm || item.userId} 로그인 정책 수정`}
          >
            <Settings2 size={16} aria-hidden="true" />
          </Button>
          )}
          {/* 정책이 있는 사용자에게만 해제를 노출한다 — 없는 대상에 삭제 버튼을 두면 거짓 어포던스다. */}
          {item.regYn === 'Y' && canDeletePolicy ? (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => { void handleRelease(item); }}
              disabled={releaseFlight.pendingKey !== null}
              aria-busy={releaseFlight.pendingKey === item.userId || undefined}
              aria-label={`${item.userNm || item.userId} 로그인 정책 해제`}
              className="text-destructive-emphasis hover:bg-destructive/10"
            >
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ),
    }] : []),
  ];

  const otpEnabledCount = data.filter(p => p.otpUseYn === 'Y').length;
  const restrictedCount = data.filter(p => p.lmtYn === 'Y').length;
  const trimmedKeyword = searchKeyword.trim();
  const activeFilters: ActiveFilterChip[] = [];
  if (trimmedKeyword) {
    activeFilters.push({
      id: 'keyword',
      label: `검색: ${trimmedKeyword}`,
      onClear: () => { setSearchKeyword(''); setResetToken((prev) => prev + 1); setPage(1); },
    });
  }
  if (regYnFilter) {
    activeFilters.push({
      id: 'regYn',
      label: `정책 상태: ${regYnFilter === 'Y' ? '설정됨' : '미설정'}`,
      onClear: () => { setRegYnFilter(''); setPage(1); },
    });
  }
  if (lmtYnFilter) {
    activeFilters.push({
      id: 'lmtYn',
      label: `계정 제한: ${lmtYnFilter === 'Y' ? '제한됨' : '정상'}`,
      onClear: () => { setLmtYnFilter(''); setPage(1); },
    });
  }
  const showEmptyRecovery = !isListPending && !error && !isClamping && data.length === 0 && (Boolean(trimmedKeyword) || hasFilter);
  const recoveryActions: EmptyRecoveryAction[] = [];
  if (showEmptyRecovery && trimmedKeyword && hasFilter) {
    recoveryActions.push({
      id: 'clear-keyword',
      label: '검색어만 해제',
      onClick: () => { setSearchKeyword(''); setResetToken((prev) => prev + 1); setPage(1); },
    });
    recoveryActions.push({
      id: 'clear-filters',
      label: '필터 조건만 해제',
      onClick: () => { setRegYnFilter(''); setLmtYnFilter(''); setPage(1); },
    });
  }

  return (
    <WorkListPage
      title="로그인 보안 정책 관리"
      description="사이트 전체의 2단계 인증과 사용자별 접속 IP·허용 시간대·접속 제한을 관리합니다. 목록은 전체 사용자이며 정책이 설정된 계정만 해제할 수 있습니다."
      scopeSettings={<MfaSitePolicyCard />}
      breadcrumbItems={[{ label: '권한 보안' }, { label: '로그인 정책 관리' }]}
      filterStateKey="security-login-policy"
      totalCount={countsKnown ? total : undefined}
      activeFilters={activeFilters}
      filter={(
        // ⚠ 이 접근 이름은 e2e(security-administration)가 셀렉터로 쓴다 — 보이는 라벨과 같게 둔다(WCAG 2.5.3).
        <KeywordFilter
          label="사용자 ID 또는 성명 검색"
          placeholder="사용자 ID 또는 성명"
          value={searchKeyword}
          resetToken={resetToken}
          inputRef={searchInputRef}
          clearable
          resetOnEscape
          showDraftNotice
          onSearch={(next) => { setSearchKeyword(next); setPage(1); }}
          onReset={handleResetAll}
        >
          <FilterSelect
            label="정책 상태"
            value={regYnFilter}
            onChange={(event) => {
              const next = event.target.value;
              setRegYnFilter(next === 'Y' || next === 'N' ? next : '');
              setPage(1);
            }}
          >
            <option value="">전체</option>
            <option value="Y">설정됨</option>
            <option value="N">미설정</option>
          </FilterSelect>
          <FilterSelect
            label="계정 제한"
            value={lmtYnFilter}
            onChange={(event) => {
              const next = event.target.value;
              setLmtYnFilter(next === 'Y' || next === 'N' ? next : '');
              setPage(1);
            }}
          >
            <option value="">전체</option>
            <option value="Y">제한됨</option>
            <option value="N">정상</option>
          </FilterSelect>
        </KeywordFilter>
      )}
      toolbarActions={(
        <>
          {/*
            종전에는 이 수치들이 96px 아이콘 박스를 가진 지표 카드 3장이었다. 전체 건수는 셸의
            총 건수가 이미 말하므로 중복이고, 나머지 둘은 **현재 페이지에서만** 셀 수 있는 값이라
            그 범위를 문구로 함께 말한다(종전에는 배지로 말했다 — 사실은 그대로 보존한다).
          */}
          {countsKnown && (
          <span className="text-[length:var(--font-size-body)] text-muted-foreground tabular-nums">
            현재 페이지 · 2단계 인증 {otpEnabledCount}건 · 접속 제한 {restrictedCount}건
          </span>
          )}
          <Button
            type="button"
            onClick={() => refetch()}
            variant="outline"
            size="sm"
            aria-label="로그인 정책 목록 새로고침"
            className="gap-1.5"
          >
            <RefreshCcw size={14} aria-hidden="true" className={isListPending ? 'animate-spin' : undefined} />
            새로고침
          </Button>
        </>
      )}
    >
      <StandardDataTable
        accessibleLabel="로그인 정책 목록"
        columns={columns}
        data={data}
        loading={isListPending}
        refreshing={isPlaceholderData && isFetching}
        error={error as Error | null}
        onRetry={() => refetch()}
        keyField="userId"
        emptyMessage={hasFilter && !searchKeyword.trim() ? '조건에 맞는 사용자가 없습니다.' : emptyResultMessage(searchKeyword, '조회된 사용자가 없습니다.')}
        serverSort={{ ...sortState, onSortChange: (next) => { setSortState(next); setPage(1); } }}
        // 업무형 화면은 표 진입 애니메이션을 두지 않는다(카탈로그 §3 금지 목록).
        // ⚠ 총 건수는 셸의 결과 툴바가 단독으로 소유한다 — 여기 totalCount 를 다시 넘기면
        //   같은 수치가 표 위아래로 두 번 나온다(work-list-adoption-census 가 red 로 막는다).
        pagination={{
          currentPage: page,
          totalPages: totalPage,
          pageSize,
          pageSizeOptions: PAGE_SIZE_OPTIONS,
          onPageSizeChange: (size) => { setPageSize(size); setPage(1); },
          onPageChange: (p) => setPage(p),
        }}
      />
      {showEmptyRecovery && (
        <EmptyRecoveryBar
          actions={recoveryActions}
          onResetAll={handleResetAll}
          focusTargetRef={searchInputRef}
        />
      )}

      {/* Edit Modal */}
      <Dialog
        open={isEditModalOpen}
        onOpenChange={(open) => {
          if (open) setIsEditModalOpen(true);
          else unsavedGuard.requestClose();
        }}
      >
        {/* 기본 닫기(X)는 첫 자식인 어두운 머리 띠 위에 놓인다 — 띠의 글자색을 받아야 띠 위에서 보인다.
            호버하면 닫기 단추가 밝은 바탕(bg-muted)을 깔므로 그때는 본문 글자색으로 바꾼다(띠 글자색과 그 바탕이 같은 테마가 있다). */}
        <DialogContent onInputCapture={unsavedGuard.trackInput} onChangeCapture={unsavedGuard.trackInput} className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-lg border-none shadow-2xl p-0 [&>[data-slot=dialog-close]]:text-surface-inverse-foreground [&>[data-slot=dialog-close]]:hover:text-foreground">
          <div className="bg-surface-inverse p-8 text-surface-inverse-foreground flex items-center justify-between">
            <div className="space-y-1">
              <DialogHeader>
                <DialogTitle className="text-2xl font-bold flex items-center gap-3">
                  <Settings2 className="text-primary" />
                  {selectedPolicy?.regYn === 'Y' ? '정책 수정' : '정책 신규 등록'}
                </DialogTitle>
              </DialogHeader>
              <p className="text-xs font-bold text-surface-inverse-muted">로그인 ID: {selectedPolicy?.userId}</p>
              {selectedPolicy?.regYn !== 'Y' ? (
                <p className="text-xs font-semibold text-surface-inverse-foreground/70">
                  이 사용자에게는 아직 로그인 정책이 없습니다. 저장하면 새로 등록됩니다.
                </p>
              ) : null}
            </div>
            <div className="w-14 h-11 rounded-lg bg-white/10 flex items-center justify-center border border-white/5">
              <User size={24} className="text-primary" />
            </div>
          </div>

          <Form {...form}>
            <form onSubmit={form.handleSubmit(onFormSubmit)} className="space-y-5 p-6" noValidate>
              <FormErrorSummary labels={LOGIN_POLICY_FORM_LABELS} onNavigate={form.focusError} />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="ipAddr"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel className="text-xs font-bold">접속 제한 IP</FormLabel>
                      <div className="relative group">
                        <Globe className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground group-focus-within:text-primary transition-colors" size={18} />
                        <FormControl>
                          <Input {...field} maxLength={45} placeholder="예: 192.168.0.1 또는 2001:db8::1 (미입력 시 제한 없음)" className="pl-12 rounded-lg border-2 bg-muted/50 font-bold" />
                        </FormControl>
                      </div>
                      <FormDescription className="text-xs font-medium">특정 IP에서만 접근을 허용하려면 입력해 주세요.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="bgngTm"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs font-bold">접속 허용 시작 시간</FormLabel>
                      <div className="relative group">
                        <Timer className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground group-focus-within:text-primary transition-colors" size={18} />
                        <FormControl>
                          <Input {...field} maxLength={5} placeholder="09:00" className="pl-12 rounded-lg border-2 bg-muted/50 font-bold" />
                        </FormControl>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="endTm"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs font-bold">접속 허용 종료 시간</FormLabel>
                      <div className="relative group">
                        <Clock className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground group-focus-within:text-primary transition-colors" size={18} />
                        <FormControl>
                          <Input {...field} maxLength={5} placeholder="18:00" className="pl-12 rounded-lg border-2 bg-muted/50 font-bold" />
                        </FormControl>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="space-y-6 rounded-lg border border-border bg-muted p-6 sm:col-span-2">
                  <FormField
                    control={form.control}
                    name="lmtYn"
                    render={({ field }) => (
                      <FormItem className="flex items-center justify-between space-y-0">
                        <div className="space-y-1">
                          <FormLabel className="text-sm font-bold tracking-tight">계정 접속 전면 제한</FormLabel>
                          <p className="text-xs font-bold text-muted-foreground">켜면 이 계정은 로그인할 수 없습니다</p>
                        </div>
                        <FormControl>
                          <Switch 
                            checked={field.value === 'Y'} 
                            onCheckedChange={(checked) => field.onChange(checked ? 'Y' : 'N')} 
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />

                  <div className="h-px bg-border w-full" />

                  {/*
                    [2026-09-25 DIP D6] 2단계 인증 스위치를 걷었다. 로그인은 켜진 사용자에게 OTP 번호를 요구하지만
                    비밀키를 발급하거나 번호를 입력하는 화면이 제품에 없어, 켜는 순간 그 사용자는 로그인할 수 없었다.
                    보안 강화처럼 보이는 스위치가 실제로는 계정 잠금을 만들고 있었다.
                  */}
                  <div className="space-y-1" data-testid="login-policy-otp-notice">
                    <p className="text-sm font-bold tracking-tight">2단계 인증(OTP)</p>
                    <p className="text-xs text-muted-foreground">
                      계정별 2단계 인증(OTP)은 로그인 정책에서 켜거나 끄지 않고, 각 계정의 보안 설정(인증앱 등록·확인)에서 관리합니다. 사이트 전체 사용 여부는 목록 위의 ‘2단계 인증’에서 바꿉니다.
                    </p>
                    {selectedPolicy?.otpUseYn === 'Y' ? (
                      <p className="text-xs font-bold text-destructive-emphasis">
                        과거 로그인 정책의 2단계 인증 플래그가 켜져 있습니다. 저장하면 이 플래그는 해제되며, 계정에 등록된 인증앱(MFA) 자격에는 영향을 주지 않습니다.
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>

              <DialogFooter className="pt-6">
                <Button variant="ghost" type="button" disabled={form.formState.isSubmitting} onClick={() => setIsEditModalOpen(false)} className="px-8 rounded-lg font-bold text-xs">취소</Button>
                <Button type="submit" disabled={form.formState.isSubmitting} className="px-10 rounded-lg bg-surface-inverse text-surface-inverse-foreground font-bold text-xs shadow-xl hover:bg-primary hover:text-primary-foreground dark:bg-primary dark:text-primary-foreground transition-all">
                  {form.formState.isSubmitting ? '정책 저장 중…' : '정책 저장'}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
    </WorkListPage>
  );
}
