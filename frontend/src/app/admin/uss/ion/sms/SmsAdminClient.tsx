'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { EmptyRecoveryBar, type EmptyRecoveryAction } from '@/app/components/patterns/empty-recovery-bar';
import { WorkListPage, type ActiveFilterChip } from '@/app/components/patterns/work-list-page';
import { KeywordFilter } from '@/app/components/patterns/keyword-filter';
import { emptyResultMessage } from '@/app/components/patterns/empty-result-message';
import { StandardDataTable, Column } from '@/app/components/ui/standard-data-table';
import { useFilterDraft } from '@/lib/hooks/use-filter-draft';
import { useSessionListState } from '@/lib/hooks/use-session-list-state';
import { smsAdminService, SmsDto } from '@/services/foundation/operation/SmsAdminService';
import { smsKeys } from '@/queries/sms-keys';
import { keepCachedPreviousPageData } from '@/lib/query/list-query-defaults';
import { PageResponse } from '@/types/foundation/system';
import { Send,
  RefreshCcw,
  Plus,
  Phone,
  AlertTriangle,
  Users,
  X } from 'lucide-react';
import { RecipientPicker, recipientKey, type RecipientSelection } from '@/app/components/ui/recipient-picker';
import { useRecipientDepartmentSource } from '@/app/components/ui/recipient-department-source';
import { useRecipientAddressBook } from '@/app/components/ui/recipient-picker-sources';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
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
import { formatHms, formatYmdDash } from '@/lib/date-format';
import { SMS_COMPOSE_MAX_LENGTH, smsSchema, smsRecipientNumberSchema } from './sms-form-validation';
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
import { pickAllowedParams } from '@/lib/navigation/allowlist-params';
import { useAuth } from '@/contexts/AuthContext';
import { useServerInitialData } from '@/hooks/api/use-server-initial-data';
import type { InitialDataPrincipal } from '@/lib/auth/initial-data-principal';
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

const smsValidationLabels: Record<string, string> = {
  sndngTelno: '발신 번호',
  rcptnTelno: '수신 번호',
  sndngCn: '메시지 내용',
};

/**
 * 작성 다이얼로그의 폼 스키마. 공유 `smsSchema` 는 수신 번호 1건 필수 축(다른 화면)을 그대로 두고,
 * 이 화면만 **수신 번호 직접 입력 또는 수신자 찾기(사용자, 주소록 기능과 주소록 조회 권한이 있으면 주소록 포함)** 중 하나면 되도록 번호를 선택 항목으로
 * 낮춘다. "둘 다 없음" 은 제출 핸들러가 수신 번호 필드 오류로 드러낸다.
 */
const smsComposeSchema = smsSchema.extend({
  rcptnTelno: z.string().trim().pipe(smsRecipientNumberSchema.or(z.literal(''))),
});

/** 단문 문자(SMS) 한 통의 통상 한도. 게이트웨이에 따라 넘으면 장문으로 보내거나 잘린다. */
const SMS_SHORT_BYTE_LIMIT = 90;

/** 문자 게이트웨이가 세는 방식(한글 등 2바이트, 영문·숫자 1바이트)으로 센다. */
function smsByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) bytes += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  return bytes;
}

/** 단문 여부는 전송할 값으로 추정한다. 실제 인코딩 가능 여부는 발송 서버가 판정한다. */
function SmsByteCounter({ text, usesSens }: { text: string; usesSens: boolean }) {
  const bytes = smsByteLength(text.trim());
  const over = bytes > SMS_SHORT_BYTE_LIMIT;
  return (
    <p aria-live="polite" className={over ? 'text-xs text-destructive-emphasis ml-2' : 'text-xs text-muted-foreground ml-2'}>
      {bytes} / {SMS_SHORT_BYTE_LIMIT}바이트
      {over && (usesSens
        ? ' · 단문 한도를 넘었습니다. 전송 가능한 내용은 장문으로 발송됩니다.'
        : ' · 단문 한도를 넘었습니다. 게이트웨이에 따라 장문으로 보내거나 잘릴 수 있습니다.')}
    </p>
  );
}

/** 요청당 수신자 상한 — 백엔드 SmsDto.MAX_RECIPIENTS_PER_REQUEST 와 같다. */
const MAX_SMS_RECIPIENTS = 100;

/** 화면 선택을 발송 요청의 수신자 항목으로 옮긴다. 사용자는 esntlId 만, 명함·직접 입력은 번호만 싣는다. */
function toSmsRecipient(recipient: RecipientSelection): { esntlId?: string; rcptnTelno?: string } {
  return recipient.kind === 'user'
    ? { esntlId: recipient.esntlId }
    : { rcptnTelno: smsRecipientNumberSchema.parse(recipient.phone) };
}

function smsRecipientKey(recipient: RecipientSelection): string {
  return recipientKey(recipient.kind === 'user' ? recipient : {
    ...recipient, phone: recipient.phone?.trim().replace(/-/g, ''),
  });
}

/** 페이지당 건수 기본값(A1 필수 — 사용자가 바꿀 수 있다). URL 에는 싣지 않고 세션에 건수만 유지한다. */
const DEFAULT_PAGE_SIZE = 10;
const SMS_SESSION_DEFAULTS = { pageUnit: DEFAULT_PAGE_SIZE };

/** 발송 일시 표시. 서버 필드는 crtDt(LocalDateTime)다. */
function formatSentAt(value?: string): { date: string; time: string } {
  if (!value) return { date: '-', time: '' };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { date: '-', time: '' };
  // [2026-09-08] 표기 통일: 시스템 전체 날짜는 yyyy-MM-dd 다(lib/format-date SSOT 와 같은 형식).
  return { date: formatYmdDash(parsed), time: formatHms(parsed) };
}

export default function SmsAdminClient({
  initialSmsList,
  initialPrincipal,
}: {
  /** 서버 프리페치 결과. 실패 시 null 이며, 그때는 클라이언트 쿼리가 실패를 그대로 노출한다. */
  initialSmsList: PageResponse<SmsDto> | null;
  /** 서버가 첫 목록을 계산한 계정·권한. 지금 사용자와 다르면 첫 목록을 쓰지 않는다(useServerInitialData). */
  initialPrincipal?: InitialDataPrincipal | null;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // [2026-10-01] 작성 버튼은 발송 권한으로 보인다. 이 화면은 조회 권한(SMS_READ)만으로 들어올 수 있어, 종전에는
  //   메시지를 다 쓴 뒤에야 403 을 만났다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const { user } = useAuth();
  const canSendSms = canPermission(user, 'SMS_SEND');
  // 서버는 발신자가 아닌 사람에게 발신 번호를 가리고 본문을 비워 보낸다 — 첫 목록은 그것을 계산한 계정의 것이다. 지금 사용자와
  //   다르거나 화면이 떠 있는 동안 계정·권한이 바뀌면 첫 목록을 쓰지 않고 지금 인증으로 다시 읽는다.
  const serverInitial = useServerInitialData(initialPrincipal, user);
  const queryClient = useQueryClient();

  const [isSending, setIsSending] = useState(false);
  const [disableInitialData, setDisableInitialData] = useState(false);
  const sendPendingRef = useRef(false);
  // [2026-09-27 DIP B5 F5] 부서 단위 일괄 선택 — 조직·사용자 조회 권한이 있을 때만 피커에 부서 탭이 생긴다.
  const departmentSource = useRecipientDepartmentSource();
  // [2026-10-11 슬롯 단계 PR-4·PR-5] 주소록 출처는 주소록 기능의 슬롯 기여에서 받는다 — 주소록이 빠진 구성이나 ADBK_READ 가 없는 사용자에게는 없다.
  const addressBook = useRecipientAddressBook('sms');
  const [isSendOpen, setIsSendOpen] = useState(false);
  /** 수신자 찾기·직접 추가로 모은 수신자. 수신 번호 입력란의 값은 제출 시점에 여기에 합쳐진다. */
  const [recipients, setRecipients] = useState<RecipientSelection[]>([]);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const keywordInputRef = useRef<HTMLInputElement>(null);
  const [resetToken, setResetToken] = useState(0);
  const [searchKeyword, setSearchKeyword] = useState('');
  /**
   * 검색 축. 서버가 해석하는 값은 둘뿐이다 — '0' 수신전화번호(rcptnTelno), '1' 전송내용(sndngCn).
   * 그 밖의 값은 서버가 400 으로 거부한다(SmsService.getSmsList).
   */
  const [searchCondition, setSearchCondition] = useState<'0' | '1'>('1');
  const filterDraft = useFilterDraft({ searchCondition });

  const [page, setPage] = useState(() => {
    const raw = Number(searchParams.get('page'));
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  });
  // 수신번호·전송내용 검색어는 개인정보 탐색 흔적이므로 세션에 남기지 않고 페이지당 건수만 유지한다.
  const [sessionState, updateSessionState] = useSessionListState('uss-sms', SMS_SESSION_DEFAULTS);
  const pageSize = Number.isInteger(sessionState.pageUnit) && sessionState.pageUnit > 0
    ? sessionState.pageUnit
    : DEFAULT_PAGE_SIZE;

  /** 페이지는 URL 에 반영한다 — 새로고침·공유·뒤로가기 복원(감사 P1-7). */
  const goToPage = useCallback((next: number) => {
    setPage(next);
    const params = pickAllowedParams(searchParams, LIST_PARAM_KEYS);
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const { data, isPending: isListPending, isError, error, refetch, isFetching, isPlaceholderData } = useQuery({
    queryKey: [...smsKeys.all, searchCondition, searchKeyword, page, pageSize],
    // 서버는 1부터 세는 page 를 읽는다(ADR-0036).
    queryFn: () => smsAdminService.getSmsList({
      // searchCondition 은 '0'(수신전화번호)·'1'(전송내용)만 허용된다 — 그 밖의 값은 서버가 400 으로 거부한다.
      searchCondition: searchKeyword ? searchCondition : undefined,
      searchKeyword: searchKeyword || undefined,
      page,
      size: pageSize,
    }),
    // SSR 프리페치 결과는 검색어 없는 1페이지, 프리페치와 같은 쪽당 건수(page.tsx 10건)에 한해서만 초기값으로 쓴다.
    // 크기가 다른 키에 넣으면 그 값이 신선한 동안 다시 조회하지 않아 더 고른 행이 보이지 않는다.
    initialData: (!disableInitialData && page === 1 && pageSize === 10 && !searchKeyword) ? serverInitial.initialData(initialSmsList ?? undefined) : undefined,
    // 앱 기본값과 같은 규칙이지만 렌더마다 새 함수로 넘긴다. TanStack Query 는 자리표시를 보이는 중이고 함수가 같으면 다시 부르지 않고
    //   직전 값을 쓰므로, 다음 쪽을 불러오는 도중 계정이 바뀌어 캐시를 비워도 이전 계정의 쪽(발신자만 보는 번호·본문)이 남는다.
    placeholderData: (previous, previousQuery) => keepCachedPreviousPageData(queryClient, previous, previousQuery),
  });

  const smsList = data?.list ?? [];
  const totalCount = data?.total ?? 0;

  /**
   * 이 배포에서 문자가 실제로 전달될 수 있는가.
   *
   * [2026-09-02] 종전에는 미연동 배너가 **하드코딩**이었다. 저장소 안의 sender 구현체를 읽는
   * 계약이 이를 지켰지만, 이 저장소는 재사용 base 라 <b>파생 제품이 자기 게이트웨이를 붙이면</b>
   * 화면이 반대로 거짓말한다(연결됐는데 "연동되어 있지 않다"). 그래서 사실을 서버에서 받는다.
   *
   * ⚠ 판정할 수 없으면 <b>경고하는 쪽</b>으로 기운다 — 조회 실패·로딩 중에 배너를 감추면
   * 관리자가 전달을 기대하게 된다. 확인되지 않은 안심보다 불필요한 경고가 낫다.
   */
  const { data: deliveryStatus } = useQuery({
    queryKey: smsKeys.deliveryStatus,
    queryFn: () => smsAdminService.getDeliveryStatus(),
  });
  const deliveryConfigured = deliveryStatus?.deliveryConfigured === true;

  const senderLocked = deliveryStatus?.senderTelnoLocked === true;
  const usesSens = deliveryConfigured && deliveryStatus.senderImplementation === 'NaverSensSmsSender';
  const defaultSenderTelno = deliveryStatus?.defaultSenderTelno ?? '';
  const effectiveMaxRecipients = deliveryStatus?.maxRecipientsPerRequest ?? MAX_SMS_RECIPIENTS;
  const composeDefaults = () => ({ sndngTelno: defaultSenderTelno, rcptnTelno: '', sndngCn: '' });

  // Send SMS Form
  const form = useAppForm(smsComposeSchema, {
    defaultValues: {
      sndngTelno: '',
      rcptnTelno: '',
      sndngCn: ''
    }
  });

  // 작성 중 고정 번호가 조회되거나 바뀔 수 있다. 본문과 수신자는 그대로 둔다.
  const { setValue } = form;
  useEffect(() => {
    if (isSendOpen && senderLocked) {
      setValue('sndngTelno', defaultSenderTelno, { shouldValidate: true });
    }
  }, [isSendOpen, senderLocked, defaultSenderTelno, setValue]);

  /** 선택을 합친다 — 같은 사람·같은 번호(recipientKey)는 한 번만. */
  const mergeRecipients = (incoming: RecipientSelection[]) => {
    setRecipients((previous) => {
      const seen = new Set(previous.map(smsRecipientKey));
      const merged = [...previous];
      for (const recipient of incoming) {
        const key = smsRecipientKey(recipient);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(recipient);
      }
      return merged;
    });
    form.clearErrors('rcptnTelno');
  };

  /** 수신 번호 입력란의 값을 수신자 목록으로 옮긴다(형식은 스키마와 같은 규칙). */
  const handleAddNumber = () => {
    const value = form.getValues('rcptnTelno').trim();
    if (!value) return;
    const parsed = smsComposeSchema.shape.rcptnTelno.safeParse(value);
    if (!parsed.success) {
      form.setError('rcptnTelno', { message: parsed.error.issues[0]?.message ?? '수신 번호를 확인해 주세요.' });
      form.setFocus('rcptnTelno');
      return;
    }
    mergeRecipients([{ kind: 'contact', name: parsed.data, phone: parsed.data }]);
    form.setValue('rcptnTelno', '');
  };

  const handleSend = async (values: z.infer<typeof smsComposeSchema>) => {
    if (!canSendSms || sendPendingRef.current) return;
    // 입력란에 남은 번호는 '추가' 를 누르지 않았어도 수신자로 친다 — 종전(번호 1건 화면)의 습관을 그대로 받는다.
    const typed = values.rcptnTelno.trim();
    const effective: RecipientSelection[] = typed
      ? (() => {
          const extra: RecipientSelection = { kind: 'contact', name: typed, phone: typed };
          return recipients.some((r) => smsRecipientKey(r) === smsRecipientKey(extra)) ? recipients : [...recipients, extra];
        })()
      : recipients;
    if (effective.length === 0) {
      form.setError('rcptnTelno', { message: '수신 번호를 입력하거나 ‘수신자 찾기’로 수신자를 골라 주세요.' });
      form.setFocus('rcptnTelno');
      return;
    }
    if (effective.length > effectiveMaxRecipients) {
      form.setError('rcptnTelno', {
        message: effectiveMaxRecipients < MAX_SMS_RECIPIENTS
          ? `현재 시간당 발송 한도(${effectiveMaxRecipients}건)로 인해 한 번에 최대 ${effectiveMaxRecipients}명까지 보낼 수 있습니다.`
          : `수신자는 한 번에 최대 ${effectiveMaxRecipients}명까지 보낼 수 있습니다.`,
      });
      return;
    }
    sendPendingRef.current = true;
    setIsSending(true);
    try {
      // 백엔드 SmsDto 는 최상위 rcptnTelno 를 받지 않는다 — 수신자는 recipients 배열로 전달해야
      // SmsService 가 수신자 행을 만들고 비동기 발송을 기동한다. 종전에는 top-level 로 보내
      // ignoreUnknown 에 의해 조용히 버려졌고, 수신자 0명인 발송 이력만 남았다.
      // 사용자 수신자는 esntlId 만 싣고 서버가 휴대전화 번호를 해석한다.
      await smsAdminService.sendSms({
        sndngTelno: senderLocked ? defaultSenderTelno : values.sndngTelno,
        sndngCn: values.sndngCn,
        recipients: effective.map(toSmsRecipient),
      });
      // 접수 응답 이후에 발송을 시도하므로 실제 전달 여부는 수신자별 결과로 안내한다.
      toast('발송 요청을 접수했습니다. 전달 결과는 목록의 ‘수신자 결과’에서 확인하세요.', 'info');
      setIsSendOpen(false);
      form.reset(composeDefaults());
      setRecipients([]);
      setDisableInitialData(true);
      void queryClient.invalidateQueries({ queryKey: smsKeys.all });
    } catch (err) {
      if (!form.applyServerErrors(err)) {
        toast(extractErrorMessage(err, '발송에 실패했습니다.'), 'error');
      }
    } finally {
      sendPendingRef.current = false;
      setIsSending(false);
    }
  };

  const handleOpenSend = () => {
    form.reset(composeDefaults());
    setRecipients([]);
    setIsSendOpen(true);
  };

  /**
   * 수신자별 전달 결과. 발송 이력 목록에는 rsltCd 가 없어(수신자 테이블에만 있다) 결과를
   * 판정할 수 없다 — 그래서 종전의 '상태' 열이 전 행을 '전송완료'로 칠했고 지금은 제거돼 있다.
   * 대신 이미 존재하던 GET /{smsTrsmSn}/recipients 를 화면에 연결해 실제 결과를 드러낸다.
   */
  const [recipientTarget, setRecipientTarget] = useState<SmsDto | null>(null);
  const {
    data: recipientRows,
    isFetching: recipientsLoading,
    error: recipientsError,
    refetch: refetchRecipients,
  } = useQuery({
    queryKey: smsKeys.recipients(recipientTarget?.smsTrsmSn),
    enabled: recipientTarget?.smsTrsmSn != null,
    queryFn: () => smsAdminService.getSmsRecipients(recipientTarget!.smsTrsmSn as number),
  });

  /** 이 엔드포인트는 배열을 그대로 돌려준다. 형태가 달라져도 화면 전체가 죽지 않게 좁힌다. */
  const recipientList = Array.isArray(recipientRows) ? recipientRows : [];

  const handleSendOpenChange = (open: boolean) => {
    if (!open && sendPendingRef.current) return;
    setIsSendOpen(open);
  };

  // [2026-10-01] 폼에 입력이 있으면 Esc·배경·X 닫기 전에 확인한다(StandardModal 과 같은 보호).
  const unsavedGuard = useUnsavedCloseGuard({ isOpen: isSendOpen, onClose: () => handleSendOpenChange(false) });

  const columns: Column<SmsDto>[] = [
    {
      header: '발송 일시',
      accessor: (item: SmsDto) => {
        // 종전 코드는 백엔드에 존재하지 않는 trnsmitPnttm 을 읽어 전건 'N/A' 였다.
        const { date, time } = formatSentAt(item.crtDt);
        return (
          <div className="flex flex-col py-1 text-left">
            <span className="font-mono text-sm font-bold leading-none text-foreground tabular-nums">{date}</span>
            {time && <span className="mt-1 text-xs font-medium text-muted-foreground tabular-nums">{time}</span>}
          </div>
        );
      }
    },
    {
      header: '발신 번호',
      accessor: (item: SmsDto) => (
        <div className="flex items-center gap-3">
          <Phone size={14} className="text-primary opacity-50" aria-hidden="true" />
          <span className="font-bold text-foreground tracking-tighter">{item.sndngTelno || '-'}</span>
        </div>
      )
    },
    {
      header: '메시지 내용',
      accessor: (item: SmsDto) => (
        <div className="max-w-[450px] truncate font-bold text-muted-foreground tracking-tight text-left">
          {item.sndngCn ?? '발신자 본인만 내용을 볼 수 있습니다.'}
        </div>
      )
    },
    // 종전의 '상태' 열은 데이터와 무관하게 전 행을 '전송완료'로 칠했다.
    // 실제 결과 코드(rsltCd)는 수신자별 상세(/recipients)에만 있어 목록에서는 판정할 수 없다 → 열을 제거했다(감사 P1-5).
    // 대신 그 상세를 여는 경로를 붙인다 — 결과를 볼 방법이 아예 없으면 '접수했다'는 안내도 확인할 수 없다.
    {
      header: '전달 결과',
      className: 'w-44',
      // [2026-10-01] 목록 조회가 발송 건마다 결과별 수를 싣는다 — 실패한 건을 한 번에 찾고, 수신자별 결과는 버튼으로 연다.
      accessor: (item: SmsDto) => (
        <div className="flex flex-col items-start gap-1">
        {item.recptnCnt != null && (
          <span className="text-xs text-muted-foreground">
            {`${item.recptnCnt}명 · 완료 ${item.successCnt ?? 0}`}
            {(item.failureCnt ?? 0) > 0 && (
              <span className="font-semibold text-destructive-emphasis">{` · 실패 ${item.failureCnt}`}</span>
            )}
            {(item.pendingCnt ?? 0) > 0 && ` · 대기·미확정 ${item.pendingCnt}`}
          </span>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRecipientTarget(item)}
          disabled={item.smsTrsmSn == null}
        >
          수신자 결과
        </Button>
        </div>
      )
    }
  ];

  /** 서버 결과 코드(SmsService 'P' 초기값, SmsAsyncProcessor 'S'/'F')를 사용자 어휘로 옮긴다. */
  const describeResult = (rsltCd?: string | null): { label: string; tone: string } => {
    if (rsltCd === 'S') return { label: '전달 완료', tone: 'text-success-emphasis' };
    if (rsltCd === 'F') return { label: '전달 실패', tone: 'text-destructive-emphasis' };
    if (rsltCd === 'P') return { label: '대기·미확정', tone: 'text-muted-foreground' };
    return { label: rsltCd || '알 수 없음', tone: 'text-muted-foreground' };
  };

  const handleReset = () => {
    setSearchKeyword('');
    setSearchCondition('1');
    filterDraft.resetDraft({ searchCondition: '1' });
    setResetToken((prev) => prev + 1);
    if (page !== 1) goToPage(1);
  };

  const activeFilters: ActiveFilterChip[] = searchKeyword.trim() ? [{
    id: 'keyword',
    label: `${searchCondition === '0' ? '수신번호' : '내용'}: "${searchKeyword.trim()}"`,
    onClear: handleReset,
  }] : [];

  const recoveryActions: EmptyRecoveryAction[] = searchKeyword.trim() ? [{
    id: 'switch-condition',
    label: searchCondition === '0' ? '내용으로 검색' : '수신번호로 검색',
    onClick: () => {
      const next: '0' | '1' = searchCondition === '0' ? '1' : '0';
      setSearchCondition(next);
      filterDraft.resetDraft({ searchCondition: next });
      if (page !== 1) goToPage(1);
    },
  }] : [];

  return (
    <WorkListPage
        title="문자 메시지 발송 관리"
        description="시스템 알림·인증 문자 발송 이력을 조회하고 새 메시지를 발송합니다."
        breadcrumbItems={[{ label: '메시지·연락처' }, { label: '문자메시지' }]}
        filterStateKey="uss-sms"
        activeFilters={activeFilters}
        totalCount={isError || data === undefined ? undefined : totalCount}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-2">
              <RefreshCcw size={16} className={cn(isFetching && "animate-spin")} aria-hidden="true" /> 새로고침
            </Button>
            {canSendSms ? (
            <Button size="sm" onClick={handleOpenSend} className="gap-2">
              <Plus size={16} aria-hidden="true" /> 새 메시지 구성
            </Button>
            ) : (
              <p role="status" className="self-center text-xs text-muted-foreground">문자를 보낼 권한이 없습니다.</p>
            )}
          </>
        }
        filter={
          /*
            [2026-08-29] 라벨을 '발신번호 · 내용' 에서 실제 검색 축으로 고친다.
            서버가 번호로 거르는 축은 **수신**전화번호(rcptnTelno)이고 발신번호로 거르는
            경로는 없다. 한 번에 한 축만 보낼 수 있으므로 축을 고르게 한다 — 두 축을 한
            키워드로 OR 하려면 서버 술어를 바꿔야 하고, 그건 이 수정의 범위 밖이다.
            [2026-09-26 DIP C9] 검색어는 `조회`/Enter 로 적용한다(카탈로그 G2). 검색 시 1페이지로 되돌린다(감사 P1-8).
          */
          <KeywordFilter
            label="문자 발송 이력 검색어"
            searchHint={filterDraft.draft.searchCondition === '0' ? '수신번호' : '전송 내용'}
            placeholder={filterDraft.draft.searchCondition === '0' ? '수신번호 검색' : '전송 내용 검색'}
            value={searchKeyword}
            resetToken={resetToken}
            inputRef={keywordInputRef}
            clearable
            resetOnEscape
            showDraftNotice
            isDirty={filterDraft.isDirty}
            onSearch={(next) => {
              setSearchCondition(filterDraft.draft.searchCondition);
              setSearchKeyword(next);
              if (page !== 1) goToPage(1);
            }}
            onReset={handleReset}
            footer={(
              <p className="text-xs text-muted-foreground">검색은 내가 발송한 문자만 조회합니다.</p>
            )}
          >
            <div className="space-y-1">
              <label htmlFor="sms-search-condition" className="text-[length:var(--font-size-body)] font-medium">
                조회 조건
              </label>
              <NativeSelect
                id="sms-search-condition"
                aria-label="문자 발송 이력 검색 조건"
                className="block rounded-[var(--radius-control)] bg-card px-2"
                value={filterDraft.draft.searchCondition}
                onChange={(e) => {
                  const next: '0' | '1' = e.target.value === '0' ? '0' : '1';
                  filterDraft.updateDraft({ searchCondition: next });
                }}
              >
                <option value="1">내용</option>
                <option value="0">수신번호</option>
              </NativeSelect>
            </div>
          </KeywordFilter>
        }
      >
        {/*
          [2026-08-28] 게이트웨이 미연동을 **보내기 전에** 고지한다.

          전송 구현체는 두 프로필 모두 무조건 실패를 돌려준다 —
          LoggingSmsSender(@Profile("!prod"))·UnavailableSmsSender(@Profile("prod")) 가
          각각 return false 다. 즉 이 화면에서 누르는 발송은 **100% 실패가 확정**돼 있다.
          그런데 화면은 아무 사전 고지 없이 작성·발송을 유도했고, 관리자는 인증 문자를 다 쓴
          뒤에야 결과를 뒤져 실패를 알게 됐다.

          이 문구는 위 두 구현체와 양방향으로 결속돼 있다(sms-gateway-disclosure 계약) —
          실제 게이트웨이 sender 가 생기면 계약이 red 가 되어 이 배너를 걷어내게 한다.

          [2026-09-02] 나아가 **런타임 사실**에 결속했다. 저장소 계약은 이 저장소 안의 구현만
          보므로, 파생 제품이 자기 게이트웨이를 붙이면 배너가 반대로 거짓말한다. 이제 서버가
          알려 주는 deliveryConfigured 가 false 일 때만 띄운다(판정 불가 시에는 띄운다 —
          확인되지 않은 안심보다 불필요한 경고가 낫다).
        */}
        {!deliveryConfigured ? (
          <div
            role="status"
            className="mb-6 flex items-start gap-3 rounded-lg border border-warning/30 bg-warning/10 px-5 py-4"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <div className="text-xs font-bold leading-relaxed text-foreground space-y-1">
              <p>문자 게이트웨이가 연동되어 있지 않아 지금은 문자가 실제로 발송되지 않습니다.</p>
              <p className="font-normal">
                발송을 누르면 요청은 이력에 남지만 전달 결과는 ‘실패’로 기록됩니다. 아래 목록의 ‘수신자 결과’에서 확인할 수 있습니다.
              </p>
            </div>
          </div>
        ) : null}

        <StandardDataTable<SmsDto>
          accessibleLabel="문자 발송 이력"
          columns={columns}
          data={smsList}
          loading={isListPending}
          refreshing={isPlaceholderData && isFetching}
          error={isError ? (error as Error) : null}
          onRetry={() => refetch()}
          keyField="smsTrsmSn"
          emptyMessage={emptyResultMessage(searchKeyword, '발송된 문자 메시지가 없습니다.')}
          pagination={{
            currentPage: page,
            totalPages: Math.max(1, data?.totalPage ?? 1),
            pageSize,
            onPageSizeChange: (size) => { updateSessionState({ pageUnit: size }); goToPage(1); },
            onPageChange: goToPage,
          }}
        />
        {!isListPending && !isError && !(isPlaceholderData && isFetching) && smsList.length === 0 && totalCount === 0 && Boolean(searchKeyword.trim()) && (
          <EmptyRecoveryBar
            actions={recoveryActions}
            onResetAll={handleReset}
            focusTargetRef={keywordInputRef}
          />
        )}

      {/* Send Message Composition Dialog */}
      <Dialog open={isSendOpen} onOpenChange={(open) => { if (open) handleSendOpenChange(true); else unsavedGuard.requestClose(); }}>
        <DialogContent onInputCapture={unsavedGuard.trackInput} onChangeCapture={unsavedGuard.trackInput} className="sm:max-w-[550px] max-h-[90vh] overflow-y-auto rounded-lg p-0 border-none bg-card/95 backdrop-blur-3xl">
          <Form {...form}>
            <form
              noValidate
              onSubmit={(event) => {
                void form.handleSubmit(handleSend)(event);
              }}
            >
              <DialogHeader className="p-12 pb-0 space-y-6 relative z-10">
                <div className="w-20 h-11 bg-surface-inverse text-surface-inverse-foreground rounded-lg flex items-center justify-center shadow-2xl shadow-primary/30 mx-auto border-4 border-white/20">
                  <Send size={32} aria-hidden="true" />
                </div>
                <div className="text-center space-y-2">
                  <DialogTitle className="text-4xl font-bold text-foreground tracking-tighter leading-none">메시지 작성</DialogTitle>
                  <DialogDescription className="text-xs font-bold text-muted-foreground">
                    발송할 문자 메시지를 구성합니다
                  </DialogDescription>
                </div>
              </DialogHeader>

              <div className="p-12 space-y-10 relative z-10 text-left">
                <FormErrorSummary labels={smsValidationLabels} onNavigate={form.focusError} />
                <FormField
                  control={form.control}
                  name="sndngTelno"
                  required
                  render={({ field }) => (
                    <FormItem className="space-y-4">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2 flex items-center gap-3">
                        <div className="w-1.5 h-1.5 bg-primary rounded-full" aria-hidden="true" />
                        발신 번호
                      </FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          inputMode="tel"
                          maxLength={13}
                          readOnly={senderLocked}
                          placeholder="02-000-0000"
                          className="font-bold tabular-nums transition-all tracking-wider read-only:bg-muted"
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground ml-2">
                        {senderLocked
                          ? '등록된 발신 번호로 고정되어 변경할 수 없습니다.'
                          : defaultSenderTelno
                            ? '기본값은 이 배포에 등록된 발신 번호입니다.'
                            : '이 배포에 등록된 기본 발신 번호가 없습니다. 보낼 번호를 입력하세요.'}
                      </p>
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="rcptnTelno"
                  required={recipients.length === 0}
                  render={({ field }) => (
                    <FormItem className="space-y-4">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2 flex items-center gap-3">
                        <div className="w-1.5 h-1.5 bg-primary rounded-full" aria-hidden="true" />
                        수신 번호
                      </FormLabel>
                      {recipients.length > 0 && (
                        <ul aria-label="선택한 수신자" className="flex flex-wrap gap-2">
                          {recipients.map((recipient) => {
                            const key = recipientKey(recipient);
                            return (
                              <li
                                key={key}
                                data-testid="sms-recipient-chip"
                                data-recipient-kind={recipient.kind}
                                className="flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-lg bg-muted text-xs font-bold"
                              >
                                <span>{recipient.name}</span>
                                {recipient.kind === 'user' && (
                                  <span className="text-[10px] text-muted-foreground">{recipient.deptNm || '사용자'}</span>
                                )}
                                <button
                                  type="button"
                                  aria-label={`${recipient.name} 수신자 제외`}
                                  onClick={() => setRecipients((prev) => prev.filter((r) => recipientKey(r) !== key))}
                                  className="min-h-6 min-w-6 rounded-md flex items-center justify-center hover:bg-destructive/10"
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      <div className="flex gap-2">
                        <div className="relative group flex-1">
                          <Phone className="absolute left-6 top-1/2 -translate-y-1/2 text-muted-foreground group-focus-within:text-primary transition-colors" size={20} aria-hidden="true" />
                          <FormControl>
                            <Input
                              {...field}
                              inputMode="tel"
                              maxLength={13}
                              placeholder="010-0000-0000"
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  handleAddNumber();
                                }
                              }}
                              className="pl-16 pr-8 font-bold tabular-nums transition-all tracking-wider"
                            />
                          </FormControl>
                        </div>
                        <Button type="button" variant="outline" onClick={handleAddNumber} className="px-4 rounded-lg shrink-0" aria-label="수신 번호 추가">
                          <Plus size={16} aria-hidden="true" /> 추가
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          data-testid="sms-recipient-picker-btn"
                          onClick={() => setIsPickerOpen(true)}
                          className="px-4 rounded-lg shrink-0 gap-2"
                        >
                          <Users size={16} aria-hidden="true" /> 수신자 찾기
                        </Button>
                      </div>
                      <p className="text-xs text-muted-foreground ml-2">
                        사용자를 고르면 등록된 휴대전화 번호로 보냅니다. 번호는 이 작성 화면에 표시되지 않지만 발송 뒤 ‘수신자 결과’에는 수신 번호가 표시됩니다. 여러 명이면 수신자별 결과가 따로 남습니다. (1회 최대 {effectiveMaxRecipients}명{deliveryStatus && deliveryStatus.dispatchesPerHour < MAX_SMS_RECIPIENTS ? ` · 시간당 ${deliveryStatus.dispatchesPerHour}건 한도` : ''})
                      </p>
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="sndngCn"
                  required
                  render={({ field }) => (
                    <FormItem className="space-y-4">
                      <FormLabel className="text-xs font-bold text-muted-foreground ml-2 flex items-center gap-3">
                        <div className="w-1.5 h-1.5 bg-primary rounded-full" aria-hidden="true" />
                        메시지 내용
                      </FormLabel>
                      <div className="relative">
                        <FormControl>
                          <Textarea
                            {...field}
                            maxLength={SMS_COMPOSE_MAX_LENGTH}
                            placeholder="메시지 내용을 입력하세요..."
                            className="min-h-[180px] p-8 text-base font-bold transition-all resize-none leading-relaxed"
                          />
                        </FormControl>
                      </div>
                      <p className="text-xs text-muted-foreground ml-2">
                        입력 한도 {field.value?.length ?? 0} / {SMS_COMPOSE_MAX_LENGTH}자 · 단문 기준은 아래 예상 바이트 수를 확인하세요.
                      </p>
                      <SmsByteCounter text={field.value ?? ''} usesSens={usesSens} />
                      {usesSens && (
                        <p className="text-xs text-muted-foreground">
                          EUC-KR로 표현할 수 없는 문자는 발송할 수 없습니다. 이모지 등은 빼 주세요.
                        </p>
                      )}
                      <FormMessage className="text-xs font-bold" />
                    </FormItem>
                  )}
                />
              </div>

              <DialogFooter className="p-12 pt-0 relative z-10 gap-4 flex !justify-center">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleSendOpenChange(false)}
                  disabled={isSending || form.formState.isSubmitting}
                  className="px-10 rounded-lg border-2 border-border font-bold text-xs hover:bg-muted hover:text-foreground transition-all hover:border-border"
                >
                  취소
                </Button>
                <Button
                  type="submit"
                  disabled={!canSendSms || isSending || form.formState.isSubmitting}
                  aria-busy={isSending || form.formState.isSubmitting}
                  className="px-16 bg-surface-inverse border-none text-surface-inverse-foreground dark:bg-primary dark:text-primary-foreground rounded-lg font-bold text-xs shadow-2xl hover:bg-primary hover:text-primary-foreground transition-colors flex items-center gap-3 flex-1"
                >
                  {isSending ? <RefreshCcw size={18} className="animate-spin" aria-hidden="true" /> : <Send size={18} aria-hidden="true" />}
                  {isSending ? '발송 중…' : '발송'}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {isPickerOpen && (
        <RecipientPicker
          isOpen={isPickerOpen}
          channel="sms"
          department={departmentSource}
          addressBook={addressBook?.source}
          onClose={() => setIsPickerOpen(false)}
          onConfirm={mergeRecipients}
        />
      )}

      {/* 수신자별 전달 결과 — 발송 이력 목록에는 rsltCd 가 없어 여기서만 실제 결과를 볼 수 있다. */}
      {recipientTarget !== null && (
      <Dialog open onOpenChange={(open) => { if (!open) setRecipientTarget(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>수신자 전달 결과</DialogTitle>
            <DialogDescription>
              발송 요청은 접수 즉시 응답하고 전달은 비동기로 이뤄집니다. 아래가 수신자별 실제 결과입니다.
            </DialogDescription>
          </DialogHeader>

          {recipientsError ? (
            <div className="space-y-3 py-4">
              <p className="text-sm font-medium text-destructive-emphasis">수신자 결과를 불러오지 못했습니다.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void refetchRecipients()}>
                다시 시도
              </Button>
            </div>
          ) : recipientsLoading ? (
            <p className="py-6 text-sm text-muted-foreground">불러오는 중…</p>
          ) : recipientList.length === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">이 발송에 기록된 수신자가 없습니다.</p>
          ) : (
            <ul className="divide-y divide-border py-2">
              {recipientList.map((recipient, index) => {
                const result = describeResult(recipient.rsltCd);
                return (
                  <li key={`${recipient.rcptnTelno}-${index}`} className="flex items-start justify-between gap-4 py-3">
                    <span className="font-mono text-sm font-bold text-foreground">{recipient.rcptnTelno}</span>
                    <span className="text-right">
                      <span className={cn('block text-sm font-bold', result.tone)}>{result.label}</span>
                      {recipient.rsltMsg && (
                        <span className="block text-xs text-muted-foreground">{recipient.rsltMsg}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <DialogFooter>
            {/*
              [2026-08-28] 성공 경로에도 새로고침을 둔다.

              전달은 비동기다(SmsAsyncProcessor 가 재시도 3회 뒤 결과를 쓴다). 그런데 전역
              staleTime 이 60초·refetchOnWindowFocus 가 false 라, 발송 직후 이 창을 열면
              '대기 중'이 뜨고 **그 뒤 60초 동안은 닫았다 다시 열어도 재조회되지 않는다** —
              토스트가 시키는 대로 결과를 보러 와도 실제 '전달 실패'를 볼 수 없었다.
              종전에는 '다시 시도' 가 오류 분기 전용이라 이 경로에 새로고침이 아예 없었다.
            */}
            <Button
              type="button"
              variant="outline"
              onClick={() => void refetchRecipients()}
              disabled={recipientsLoading}
              aria-busy={recipientsLoading || undefined}
              className="gap-2"
            >
              <RefreshCcw size={16} className={cn(recipientsLoading && 'animate-spin')} aria-hidden="true" />
              결과 새로고침
            </Button>
            <Button type="button" variant="outline" onClick={() => setRecipientTarget(null)}>닫기</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      )}
    </WorkListPage>
  );
}
