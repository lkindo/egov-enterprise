'use client';

import React, { useState } from 'react';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useRouter } from 'next/navigation';
import type { BoardPreviewFeatures } from './BoardPreview';
import { Card, CardContent, CardHeader, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { boardAdminService, type BoardMasterSummary } from '@/services/foundation/system/BoardAdminService';
import { useQueryClient } from "@tanstack/react-query";
/* reusable-base:community:start */
import { useQuery } from "@tanstack/react-query";
import { communityUserService } from '@/services/business/user/community/CommunityUserService';
import { fetchAllPages } from '@/lib/api/fetch-all-pages';
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
/* reusable-base:community:end */
import {
  ChevronRight,
  ChevronLeft,
  Loader2,
} from "lucide-react";
import { DEFAULT_BOARD_TYPE, BOARD_TYPES, type BoardTemplateId } from '@/lib/board/board-types';
import { cn } from "@/lib/utils";
import { useAppForm } from '@/hooks/useAppForm';
import { FormErrorSummary } from '@/components/ui/form';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import { useToast } from '@/app/components/ui/toast';
import { DynamicBreadcrumb } from '@/app/components/layout/DynamicBreadcrumb';
import { handOffScreen } from '@/lib/navigation/target-handoff';
import { boardMenuRoute } from '@/lib/board/board-menu-links';
import { userFacingErrorMessage } from '@/lib/safe-error-log';
import { boardMasterKeys, invalidateBoardCaches } from '@/queries/board-master-query-options';
import { SERVER_MAX_FILE_SIZE_MB, formatMegabytes } from '@/lib/attachments/server-upload-limits';
import { boardOperationsHref } from '../../master/board-operations-tabs';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenPage } from '@/lib/auth/page-access';
import { canPermission } from '@/lib/auth/permissions';
import { BoardMakerStepIndicator } from './BoardMakerStepIndicator';
import { BoardMakerStep1Fields } from './BoardMakerStep1Fields';
import { BoardMakerStep2Fields } from './BoardMakerStep2Fields';
import { BoardMakerStep3Summary } from './BoardMakerStep3Summary';
import { BoardMakerResultView } from './BoardMakerResultView';
import {
  BOARD_MAKER_STEPS as STEPS,
  PIN_DAYS_RANGE,
  PIN_LIMIT_RANGE,
  boardMakerFormSchema,
  type BoardMakerFormValues,
} from './board-maker-schema';
import {
  BOARD_MAKER_FIELD_STEPS,
  BOARD_MAKER_FORM_LABELS,
  BOARD_MASTER_LIST_ROUTE,
  BOARD_PURPOSES,
  BYTES_PER_MB,
  PURPOSE_FIELD_LABELS,
  QUIET,
  displayCreatedAt,
  findJustCreatedBoard,
  responseStatus,
  writeOutcomeUnknown,
  type CreatedBoard,
  type PurposeField,
  type Recovery,
} from './board-maker-model';

export { boardMakerFormSchema, findJustCreatedBoard, type BoardMakerFormValues };
type FormValues = BoardMakerFormValues;

// 상단 고정 상한·기본 일수의 처음 값 — 기존 게시판 기본값(5건·30일)이다.
const PIN_COUNT_DEFAULTS = { upendFixUplmtNocs: 5, upendFixBscDayCnt: 30 } as const;
const PIN_COUNT_FIELDS = Object.keys(PIN_COUNT_DEFAULTS) as Array<keyof typeof PIN_COUNT_DEFAULTS>;

export function BoardMakerWizard() {
  const router = useRouter();
  const confirm = useConfirm();
  const { toast } = useToast();
  // [2026-09-26 DIP B4 P1] 게시판을 만들 수 있다고 메뉴·권한 화면에 들어갈 수 있는 것은 아니다.
  //   다른 화면으로 가는 길은 라우트 게이트와 같은 판정으로만 보인다.
  const { user } = useAuth();
  const canOpenMenus = canOpenPage(user, '/admin/system/menus');
  const canOpenBoardMasters = canOpenPage(user, BOARD_MASTER_LIST_ROUTE);
  // [2026-10-23 ADR-0040 §5.3] 결과 화면의 주 동작은 운영 화면(게시판 관리 조회 권한)이다. 마법사 진입 권한이 그것을 함축하지 않는다.
  const canOpenBoardOperations = canOpenPage(user, '/admin/community/boards/master/[id]');
  // [2026-10-26 ADR-0043 결정 1] 마법사는 게시판만 만든다 — 필요한 권한은 게시판 만들기(BBS_MST_CREATE) 하나다. 메뉴 권한이 없는
  //   게시판 운영 담당자도 게시판을 만든다. 표시 판정일 뿐이며 서버 인가는 그대로 집행된다(H3).
  const canCreateBoard = canPermission(user, 'BBS_MST_CREATE');
  // 결과 화면의 갈래(표시 판정). 사용 전환은 기존 사용 상태 바꾸기 경로(BBS_MST_UPDATE)다(결정 2). 메뉴에 붙이기는 메뉴 관리의 새 메뉴
  //   추가와 저장(MENU_CREATE·MENU_UPDATE)을 할 수 있을 때만 넘긴다 — 그룹 표시(AUTHRT_GRANT)는 메뉴 관리가 따로 판정한다.
  const canSwitchBoardUse = canPermission(user, 'BBS_MST_UPDATE');
  const canAttachMenu = canOpenMenus && canPermission(user, 'MENU_CREATE') && canPermission(user, 'MENU_UPDATE');
  // [WIZ-15] 생성 결과를 모를 때 같은 이름의 게시판을 찾는 목록 조회(BBS_MST_READ). 없으면 찾지 않고 목록 확인을 안내한다.
  const canReadBoardMasters = canPermission(user, 'BBS_MST_READ');
  const missingPermissionReason = !canCreateBoard ? '게시판을 만들 권한이 없습니다.' : null;
  const [currentStep, setCurrentStep] = useState(1);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = React.useRef(false);
  const [createdBoard, setCreatedBoard] = useState<CreatedBoard | null>(null);
  // 감사 P1-1/삼킴 금지: 배포 실패 시 status 문자열만 바꿨는데 그 문자열은 isSubmitting 중에만 렌더돼
  // 제출이 끝나는 순간 사라졌다(= 실패가 화면에 전혀 남지 않음). 별도 상태로 오류를 계속 노출한다.
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submitErrorRef = React.useRef<HTMLDivElement>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [switchPending, setSwitchPending] = useState(false);
  const switchingRef = React.useRef(false);
  const [menuHandoffFailed, setMenuHandoffFailed] = useState(false);
  const queryClient = useQueryClient();
  const [purpose, setPurpose] = useState<string>('');
  const [purposeNotice, setPurposeNotice] = useState('');
  // 사용자가 직접 바꾼 칸 — 용도를 바꿔도 덮지 않는다(§5.3).
  const touchedRef = React.useRef(new Set<PurposeField>());

  const form = useAppForm<typeof boardMakerFormSchema>(boardMakerFormSchema, {
    defaultValues: {
      bbsTtl: '',
      bbsExpln: '',
      atchPsbltyFileQty: 3,
      // 비우면(0) 게시판 상한 없이 서버 전역 상한만 적용한다(설계서 §5.3 — 용도와 무관하게 비워 둔다).
      atchPsbltyFileSz: 0,
      // [2026-09-27 DIP B5 F9] 댓글·만족도·첨부 설정은 이제 서버가 집행한다. 기본값은 지금까지의 실제 동작(받음)이다.
      ansYn: 'Y',
      stsfdgYn: 'Y',
      fileAtchPsbltyYn: 'Y',
      // [2026-10-23 ADR-0040 결정 3·6] 예약 게시는 기존 게시판 기본값(받지 않음)으로 시작한다 — 공지형 용도만 켠다.
      rsvtPstgPsbltyYn: 'N',
      // [2026-10-23 ADR-0040 결정 5·6] 상단 고정도 기존 게시판 기본값(허용 안 함 · 5건 · 30일)으로 시작한다 — 공지형 용도만 켠다.
      upendFixPsbltyYn: 'N',
      upendFixUplmtNocs: PIN_COUNT_DEFAULTS.upendFixUplmtNocs,
      upendFixBscDayCnt: PIN_COUNT_DEFAULTS.upendFixBscDayCnt,
      // [2026-10-23 ADR-0040 결정 6·7] 비밀글 정책·추천 받기도 기존 게시판 기본값(없음·받음)으로 시작한다 — 질의응답형은 선택,
      //   공지형은 추천을 받지 않는다.
      prvtPstPlcyCd: 'NONE',
      rcmdtnUseYn: 'Y',
      bbsTypeCd: DEFAULT_BOARD_TYPE.code,
      bbsAtrbCd: 'BBSA01',
      tmpltId: DEFAULT_BOARD_TYPE.templateId,
      // [2026-10-23 ADR-0040 결정 1·§5.3] 사용 안 함으로 만든다 — 공개 준비를 마친 뒤 사용으로 바꾼다.
      useYn: 'N',
      cmntySn: '',
    }
  }, {
    revealField: async (fieldName) => {
      const targetStep = BOARD_MAKER_FIELD_STEPS[fieldName];
      if (targetStep) setCurrentStep(targetStep);
    },
  });
  const { register, handleSubmit, formState: { errors, isDirty }, watch, setValue, trigger, getFieldState, clearErrors } = form;
  // 단계 오류는 제출 전에 trigger 로 띄운 것이라 react-hook-form 이 값이 바뀌어도 다시 검증하지 않는다(재검증은 제출 뒤에만 한다).
  //   오류가 걸린 칸이 바뀌면 그 칸만 다시 검증해, 고친 칸의 오류가 다음 단계를 누를 때까지 남지 않게 한다.
  // 상단 고정이 꺼지면(직접 끄거나 용도 추천값이 끄면) 상한·기본 일수 칸은 읽기 전용이 된다. 그 칸에 남은 잘못된 값은 처음 값으로
  //   되돌려, 고칠 수 없는 칸의 오류가 다음 단계를 막지 않게 한다. 올바르게 바꾼 값은 끈 뒤에도 그대로 싣는다.
  React.useEffect(() => {
    const subscription = watch((values, { name }) => {
      if (name === 'upendFixPsbltyYn' && values.upendFixPsbltyYn !== 'Y') {
        for (const field of PIN_COUNT_FIELDS) {
          if (boardMakerFormSchema.shape[field].safeParse(values[field]).success) continue;
          touchedRef.current.delete(field);
          clearErrors(field);
          setValue(field, PIN_COUNT_DEFAULTS[field], { shouldDirty: true });
        }
      }
      if (name && getFieldState(name).invalid) void trigger(name);
    });
    return () => subscription.unsubscribe();
  }, [watch, getFieldState, trigger, clearErrors, setValue]);
  useUnsavedChanges(() => ({
    dirty: createdBoard === null && isDirty,
    pending: submittingRef.current || switchingRef.current,
  }));

  /*
    [2026-09-08 PD-CMTY-001] 귀속 후보 목록. 관리자 화면이므로 관리자용 목록을 쓴다
    (사용 중지된 커뮤니티도 포함되지만, 그런 커뮤니티에 새 게시판을 붙일 이유가 없어
    사용 중인 것만 후보로 둔다).
  */
  /* reusable-base:community:start */
  const {
    data: communities,
    isPending: communitiesPending,
    isError: communitiesFailed,
    isFetching: communitiesFetching,
    refetch: refetchCommunities,
  } = useQuery({
    queryKey: ['board-maker-communities'],
    // 한 쪽(최대 100건)만 읽으면 그 뒤의 커뮤니티를 고를 수 없다 — 끝까지 읽는다.
    queryFn: () => fetchAllPages((page, size) => communityUserService.getCommunityList({ page, size })),
    // 귀속 후보는 마법사의 한 칸이다. 서버 오류를 화면 오류 경계로 올리면 입력하던 마법사 전체가 사라진다 — 칸 안에서 알린다.
    throwOnError: false,
  });
  const communityOptions = (communities ?? []).filter((community) => community.useYn === 'Y');
  // 읽지 못한 목록을 빈 목록처럼 보이면 귀속할 커뮤니티가 없다고 믿고 귀속 없이 만든다 — 귀속은 만든 뒤 바꿀 수 없다.
  //   전에 읽은 목록이 있으면 그 후보는 그대로 두고, 새로 읽지 못했다는 사실만 알린다.
  const communityStatus = communitiesFailed
    ? (communities ? 'stale' : 'failed')
    : communitiesPending ? 'loading' : communityOptions.length === 0 ? 'empty' : null;
  /* reusable-base:community:end */

  const selectedTemplate = watch('tmpltId');
  const bbsTtl = watch('bbsTtl');
  const bbsExpln = watch('bbsExpln');

  const setTemplate = (templateId: BoardTemplateId) => {
    const type = BOARD_TYPES.find((candidate) => candidate.templateId === templateId);
    if (!type) return;
    setValue('tmpltId', type.templateId, { shouldDirty: true });
    setValue('bbsTypeCd', type.code, { shouldDirty: true });
  };
  const touch = (field: PurposeField) => { touchedRef.current.add(field); };
  /**
   * 용도를 고르면 아직 직접 바꾸지 않은 칸만 채운다. 고르지 않음이면 아무것도 바꾸지 않는다.
   * [2026-10-26 WIZ-10] 무엇을 채웠고 무엇을 남겼는지 바로 알린다 — 종전에는 조용히 값만 바꿔, 2단계를 지나치면 모르는 사이에
   *   예약·고정·추천 설정이 정해졌다.
   */
  const applyPurpose = (id: string) => {
    setPurpose(id);
    const preset = BOARD_PURPOSES.find((candidate) => candidate.id === id);
    if (!preset) {
      setPurposeNotice('용도를 고르지 않았습니다. 지금 칸의 값은 그대로입니다.');
      return;
    }
    const touched = touchedRef.current;
    if (!touched.has('tmpltId')) setTemplate(preset.tmpltId);
    if (!touched.has('ansYn')) setValue('ansYn', preset.ansYn, { shouldDirty: true });
    if (!touched.has('stsfdgYn')) setValue('stsfdgYn', preset.stsfdgYn, { shouldDirty: true });
    if (!touched.has('fileAtchPsbltyYn')) setValue('fileAtchPsbltyYn', preset.fileAtchPsbltyYn, { shouldDirty: true });
    if (!touched.has('atchPsbltyFileQty')) setValue('atchPsbltyFileQty', preset.atchPsbltyFileQty, { shouldDirty: true });
    if (!touched.has('rsvtPstgPsbltyYn')) setValue('rsvtPstgPsbltyYn', preset.rsvtPstgPsbltyYn, { shouldDirty: true });
    if (!touched.has('upendFixPsbltyYn')) setValue('upendFixPsbltyYn', preset.upendFixPsbltyYn, { shouldDirty: true });
    if (!touched.has('upendFixUplmtNocs')) setValue('upendFixUplmtNocs', preset.upendFixUplmtNocs, { shouldDirty: true });
    if (!touched.has('upendFixBscDayCnt')) setValue('upendFixBscDayCnt', preset.upendFixBscDayCnt, { shouldDirty: true });
    if (!touched.has('prvtPstPlcyCd')) setValue('prvtPstPlcyCd', preset.prvtPstPlcyCd, { shouldDirty: true });
    if (!touched.has('rcmdtnUseYn')) setValue('rcmdtnUseYn', preset.rcmdtnUseYn, { shouldDirty: true });
    const kept = PURPOSE_FIELD_LABELS.filter(([field]) => touched.has(field)).map(([, label]) => label);
    setPurposeNotice(kept.length > 0
      ? `직접 바꾼 항목(${kept.join(', ')})은 그대로 두고 나머지를 ${preset.label} 추천값으로 채웠습니다.`
      : `화면 유형과 기능 칸을 ${preset.label} 추천값으로 채웠습니다.`);
  };
  const fileSizeBytes = Number(watch('atchPsbltyFileSz'));
  const attachmentSummary = watch('fileAtchPsbltyYn') === 'N'
    ? '허용 안 함'
    : `허용(${Number(watch('atchPsbltyFileQty')) === 0 ? '개수 상한 없음' : `${watch('atchPsbltyFileQty')}개까지`} · 파일당 ${fileSizeBytes > 0 ? `${fileSizeBytes / BYTES_PER_MB}MB` : `전역 상한 ${formatMegabytes(SERVER_MAX_FILE_SIZE_MB)}`})`;
  // 미리보기는 새로 받는 기능과 누적 수 표시를 구별하고, 실제 조회·변경 없이 예시를 그린다.
  const previewFeatures: BoardPreviewFeatures = {
    comments: watch('ansYn') !== 'N',
    recommendations: watch('rcmdtnUseYn') !== 'N',
    satisfaction: watch('stsfdgYn') !== 'N',
    attachments: {
      allowed: watch('fileAtchPsbltyYn') !== 'N',
      maxFiles: Number(watch('atchPsbltyFileQty')) || 0,
      maxFileBytes: fileSizeBytes > 0 ? fileSizeBytes : 0,
    },
    privatePostPolicy: watch('prvtPstPlcyCd') ?? 'NONE',
    reservation: watch('rsvtPstgPsbltyYn') === 'Y',
    pinning: watch('upendFixPsbltyYn') === 'Y',
  };

  React.useEffect(() => {
    if (!submitError || !submitErrorRef.current) return;
    submitErrorRef.current.scrollIntoView?.({ behavior: 'auto', block: 'center' });
    submitErrorRef.current.focus({ preventScroll: true });
  }, [submitError]);

  const handleNextStep = async () => {
    const fields: Array<keyof FormValues> = currentStep === 1
      ? ['bbsTtl', 'bbsExpln']
      : currentStep === 2
        ? ['tmpltId', 'atchPsbltyFileQty', 'atchPsbltyFileSz', 'upendFixUplmtNocs', 'upendFixBscDayCnt']
        : [];
    const isValid = fields.length === 0 || await form.trigger(fields);
    if (!isValid) {
      const firstInvalid = fields.find((field) => form.getFieldState(field).invalid);
      if (firstInvalid) await form.focusError(firstInvalid);
      return;
    }
    setSubmitError(null);
    setCurrentStep((prev) => Math.min(prev + 1, STEPS.length));
  };
  const prevStep = () => setCurrentStep((prev) => Math.max(prev - 1, 1));
  // [2026-10-26 ADR-0043] 만들기 취소 — 목록으로 간다. 라우터 이동은 미저장 보호(useUnsavedChanges)를 거친다.
  const cancelWizard = () => {
    if (canOpenBoardMasters) router.push(BOARD_MASTER_LIST_ROUTE);
    else router.back();
  };

  /** [WIZ-15] 생성 결과를 모를 때 같은 이름으로 방금 만든 게시판을 목록에서 찾는다. 목록을 볼 수 없으면 찾지 않는다. */
  const searchJustCreated = async (draft: { bbsTtl: string; tmpltId: string; cmntySn: number | null }) => {
    if (!canReadBoardMasters) {
      setRecovery({ status: 'unavailable' });
      return;
    }
    setRecovery({ status: 'searching' });
    try {
      const page = await boardAdminService.getBoardMasterList({ searchKeyword: draft.bbsTtl, searchUseYn: 'N', page: 1, size: 20 }, QUIET);
      const board = findJustCreatedBoard(page.list, draft);
      setRecovery(board ? { status: 'found', board } : { status: 'none' });
    } catch {
      setRecovery({ status: 'failed' });
    }
  };

  const continueWithFound = (board: BoardMasterSummary) => {
    void queryClient.invalidateQueries({ queryKey: boardMasterKeys.lists() });
    setSubmitError(null);
    setRecovery(null);
    // 귀속은 지금 폼 값이 아니라 찾은 게시판의 값이다 — 찾은 뒤 이전 단계에서 귀속을 바꿔도 결과 화면이 틀리지 않는다.
    setCreatedBoard({ bbsId: board.bbsId, bbsTtl: board.bbsTtl, communityBound: board.community != null, inUse: board.useYn === 'Y' });
  };

  const onSubmit = async (data: FormValues) => {
    if (submittingRef.current) return;

    submittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    setRecovery(null);

    try {
      const bbsId = await boardAdminService.createBoardMaster({
        bbsTtl: data.bbsTtl,
        bbsExpln: data.bbsExpln,
        bbsTypeCd: data.bbsTypeCd,
        bbsAtrbCd: 'BBSA01', // Missing field causing 500 error
        // [2026-08-29] 종전 토글은 저장될 뿐 집행자가 없어 걷어냈다. [2026-09-27 DIP B5 F9] 서버가 댓글(ansYn)·
        //   만족도(stsfdgYn)·첨부(fileAtchPsbltyYn·파일 수·크기)를 집행하므로 토글을 되살린다.
        //   답글 가능 여부(ansPsbltyYn)는 여전히 집행자가 없어 기본값으로 둔다.
        ansPsbltyYn: 'N',
        ansYn: data.ansYn ?? 'Y',
        stsfdgYn: data.stsfdgYn ?? 'Y',
        fileAtchPsbltyYn: data.fileAtchPsbltyYn ?? 'Y',
        atchPsbltyFileQty: Number(data.atchPsbltyFileQty),
        atchPsbltyFileSz: Number(data.atchPsbltyFileSz),
        tmpltId: data.tmpltId,
        // [2026-10-23 ADR-0040 결정 3·6] 예약 게시(새 미래 시작일을 받을지). 커뮤니티 마커 블록 앞에 둔다 — 투영에서 블록이 빠져도 남는다.
        rsvtPstgPsbltyYn: data.rsvtPstgPsbltyYn === 'Y' ? 'Y' : 'N',
        // [2026-10-23 ADR-0040 결정 5·6] 상단 고정 허용·상한·기본 일수. 같은 이유로 커뮤니티 마커 블록 앞에 둔다.
        upendFixPsbltyYn: data.upendFixPsbltyYn === 'Y' ? 'Y' : 'N',
        upendFixUplmtNocs: Number(data.upendFixUplmtNocs),
        upendFixBscDayCnt: Number(data.upendFixBscDayCnt),
        // [2026-10-23 ADR-0040 결정 6·7] 비밀글 정책·추천 받기. 같은 이유로 커뮤니티 마커 블록 앞에 둔다(useYn 이 마지막이다).
        prvtPstPlcyCd: data.prvtPstPlcyCd ?? 'NONE',
        rcmdtnUseYn: data.rcmdtnUseYn === 'N' ? 'N' : 'Y',
        // [2026-09-08 PD-CMTY-001] 빈 값은 '귀속 없음' 이라 필드를 아예 보내지 않는다.
        //   서버는 없는 커뮤니티 귀속을 404 로 거부한다.
        /* reusable-base:community:start */
        ...(data.cmntySn ? { cmntySn: Number(data.cmntySn) } : {}),
        /* reusable-base:community:end */
        // [2026-10-23 ADR-0040 결정 1·§5.3] 사용 안 함으로 만든다 — 글을 준비한 뒤 결과 화면이나 운영 화면에서 사용으로 바꾼다.
        useYn: 'N'
      }, QUIET);

      // 식별자 없는 성공 응답은 결과를 모르는 것과 같다 — 아래 결과 모름 경로로 같은 이름의 게시판을 찾는다.
      if (!bbsId) throw new Error('board id missing');
      void queryClient.invalidateQueries({ queryKey: boardMasterKeys.lists() });
      // [2026-10-26 ADR-0043 결정 1] 메뉴는 만들지 않는다 — 결과 화면이 '메뉴에 붙이기'로 메뉴 관리에 넘긴다.
      setCreatedBoard({ bbsId, bbsTtl: data.bbsTtl, communityBound: Boolean(data.cmntySn), inUse: false });
    } catch (error: unknown) {
      const serverErrors = extractFieldErrors(error);
      if (serverErrors && Object.keys(serverErrors).length > 0) {
        let firstNavigableField: string | null = null;
        for (const [serverField, message] of Object.entries(serverErrors)) {
          const fieldName = Object.prototype.hasOwnProperty.call(BOARD_MAKER_FIELD_STEPS, serverField) ? serverField : 'root.server';
          form.setError(fieldName as never, { type: 'server', message });
          if (!firstNavigableField && fieldName !== 'root.server') firstNavigableField = fieldName;
        }
        if (firstNavigableField) void form.focusError(firstNavigableField, 'server');
      } else if (!form.applyServerErrors(error)) {
        // [2026-10-26 WIZ-03·15] 서버 사유를 화면 문구로도 보인다. 결과를 모르면(응답 없음·5xx) 같은 이름으로 방금 만든 게시판을 찾는다.
        const reason = responseStatus(error) === null ? undefined : userFacingErrorMessage(error);
        const detail = reason ? ` ${reason}` : '';
        if (writeOutcomeUnknown(error)) {
          setSubmitError(`게시판 생성 결과를 확인하지 못했습니다.${detail} 입력값은 유지됩니다.`);
          // 찾기가 끝날 때까지 제출 잠금을 유지한다 — '확인하는 중'에 다시 만들면 같은 게시판이 하나 더 생긴다.
          await searchJustCreated({ bbsTtl: data.bbsTtl, tmpltId: data.tmpltId, cmntySn: data.cmntySn ? Number(data.cmntySn) : null });
        } else {
          setSubmitError(`게시판을 만들지 못했습니다.${detail} 입력값은 유지됩니다.`);
        }
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  /**
   * [2026-10-26 ADR-0043 결정 2] 지금 사용으로 바꾸기. 기존 사용 상태 바꾸기 경로(BBS_MST_UPDATE, 변경 이력·버전)를 쓴다 — 마법사가
   * 사용 중으로 만들지 않는다(ADR-0040 결정 1). 이용자에게 여는 동작이라 확인을 거친다.
   */
  const switchBoardToUse = async () => {
    if (!createdBoard || switchingRef.current) return;
    const { bbsId, bbsTtl: name, communityBound } = createdBoard;
    const confirmed = await confirm({
      title: '게시판 사용으로 바꾸기',
      message: communityBound
        ? `'${name}' 게시판을 사용으로 바꿉니다. 귀속 커뮤니티의 승인 회원과 관리자가 이 게시판을 열고 글을 쓸 수 있게 됩니다.`
        : `'${name}' 게시판을 사용으로 바꿉니다. 게시글 권한이 있는 로그인 사용자는 누구나 주소·통합 검색·게시판 선택지로 이 게시판을 열고 글을 쓸 수 있게 됩니다.`,
      confirmText: '사용으로 바꾸기',
      details: (
        <ul className="list-disc space-y-1 pl-5 text-[length:var(--font-size-body)]">
          <li>{communityBound
            ? '이 게시판의 입구는 커뮤니티 화면입니다. 메뉴를 따로 붙이지 않습니다.'
            : '메뉴는 따로 붙입니다. 메뉴는 길 안내일 뿐이라 메뉴가 없어도 위 경로로 열립니다.'}</li>
          <li>되돌리려면 운영 화면 설정 탭이나 게시판 목록에서 사용 안 함으로 바꿉니다.</li>
        </ul>
      ),
      detailsLabel: '사용으로 바꾸면 달라지는 것',
    });
    if (!confirmed) return;
    switchingRef.current = true;
    setSwitchPending(true);
    try {
      await boardAdminService.batchUpdateBoardMasterStatus([bbsId], 'Y');
      setCreatedBoard((current) => (current && current.bbsId === bbsId ? { ...current, inUse: true } : current));
      toast(`'${name}' 게시판을 사용으로 바꿨습니다.`, 'success');
      // 사용 여부는 목록만의 값이 아니다 — 운영 화면 상세·이용 화면 메타·선택지·변경 이력도 다시 읽는다.
      void invalidateBoardCaches(queryClient);
    } catch (error: unknown) {
      // 화면이 실패의 주인이다 — 전역 실패 알림을 이 문구로 바꾸고 서버 사유는 설명 줄에 싣는다.
      //   응답이 없거나 5xx 면 서버에서 바뀌었을 수 있다 — '그대로'라고 단정하지 않고 상태를 다시 읽는다(WIZ-15 와 같은 판정).
      if (writeOutcomeUnknown(error)) {
        toast('사용 전환 결과를 확인하지 못했습니다. 운영 화면에서 상태를 확인하거나 다시 시도하세요.', 'error');
        void invalidateBoardCaches(queryClient);
        // 결과 화면의 상태 줄이 틀리지 않게 서버 값을 다시 읽는다. 읽지 못하면 종전 표시를 둔다(위 알림이 확인하라고 말한다).
        try {
          const detail = await boardAdminService.getBoardMaster(bbsId, QUIET);
          setCreatedBoard((current) => (current && current.bbsId === bbsId ? { ...current, inUse: detail.useYn === 'Y' } : current));
        } catch { /* 재조회 실패는 위 알림으로 충분하다 */ }
      } else {
        toast('게시판을 사용으로 바꾸지 못했습니다. 게시판은 사용 안 함 그대로입니다.', 'error');
      }
    } finally {
      switchingRef.current = false;
      setSwitchPending(false);
    }
  };

  /**
   * [2026-10-26 ADR-0043 결정 1] 메뉴에 붙이기 — 게시판 이용 화면 주소와 이름, 돌아갈 곳을 메뉴 관리에 넘긴다. 메뉴 관리가 새 메뉴 위치
   * 고르기를 열고, 저장은 메뉴 관리의 구조 저장이 권한을 집행한다. 넘기지 못하면 이동하지 않고 주소를 직접 등록하도록 안내한다.
   */
  const attachMenu = () => {
    if (!createdBoard) return;
    const handedOff = handOffScreen({
      route: boardMenuRoute(createdBoard.bbsId),
      label: createdBoard.bbsTtl,
      returnTo: canOpenBoardOperations
        ? { route: boardOperationsHref(createdBoard.bbsId, 'access'), label: '게시판 공개 준비로 돌아가기' }
        : null,
    });
    if (!handedOff) {
      setMenuHandoffFailed(true);
      return;
    }
    router.push('/admin/system/menus');
  };

  const copyBoardAddress = async (route: string) => {
    try {
      await navigator.clipboard.writeText(route);
      toast('게시판 주소를 복사했습니다.', 'success');
    } catch {
      toast('주소를 복사하지 못했습니다. 직접 선택해 복사하세요.', 'error');
    }
  };

  /** 다른 게시판 만들기 — 새로 읽지 않고 처음 단계로 되돌린다. */
  const startOver = () => {
    form.reset();
    touchedRef.current = new Set();
    setPurpose('');
    setPurposeNotice('');
    setSubmitError(null);
    setRecovery(null);
    setMenuHandoffFailed(false);
    setCurrentStep(1);
    setCreatedBoard(null);
  };

  const breadcrumb = (
    <DynamicBreadcrumb
      customItems={[
        { name: '관리 센터' },
        { name: '콘텐츠 운영' },
        { name: '게시판 관리', href: canOpenBoardMasters ? BOARD_MASTER_LIST_ROUTE : undefined },
        { name: '게시판 만들기' },
      ]}
      currentLabel="게시판 만들기"
    />
  );

  if (createdBoard) {
    const { bbsId, bbsTtl: createdTitle, communityBound, inUse } = createdBoard;
    return (
      <BoardMakerResultView
        breadcrumb={breadcrumb}
        bbsId={bbsId}
        createdTitle={createdTitle}
        communityBound={communityBound}
        inUse={inUse}
        canSwitchBoardUse={canSwitchBoardUse}
        switchAction={(
          <div className="space-y-2">
            <p>준비가 되면 사용으로 바꿉니다. 나중에 운영 화면 설정 탭에서 바꿔도 됩니다.</p>
            <Button type="button" onClick={() => void switchBoardToUse()} disabled={switchPending} aria-busy={switchPending || undefined}>
              {switchPending ? '사용으로 바꾸는 중…' : '지금 사용으로 바꾸기'}
            </Button>
          </div>
        )}
        canAttachMenu={canAttachMenu}
        attachMenu={attachMenu}
        menuHandoffFailed={menuHandoffFailed}
        copyBoardAddress={copyBoardAddress}
        canOpenBoardOperations={canOpenBoardOperations}
        canOpenBoardMasters={canOpenBoardMasters}
        onOpenOperations={() => router.push(boardOperationsHref(bbsId, 'access'))}
        onOpenMasters={() => router.push(BOARD_MASTER_LIST_ROUTE)}
        startOver={startOver}
      />
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 pb-8 text-left">
      {breadcrumb}
      <h1 className="sr-only">게시판 만들기</h1>
      {/* 단계 표시 — 지금 단계는 aria-current="step" 으로 알린다(시각 표시만으로 전하지 않는다). */}
      <BoardMakerStepIndicator steps={STEPS} currentStep={currentStep} />

      {/* Main Content Card */}
      <Card className="overflow-hidden rounded-md border border-border bg-card py-0 shadow-none">
        {/* [2026-07-26] 프로덕션 코드에 남아 있던 디버그 로그 제거. 검증 실패는 폼 UI(필드별 메시지)가
     이미 사용자에게 알리므로 콘솔 출력은 정보 가치가 없다. 게다가 E2E 의 콘솔 오류 가드가 이를
     금지 로그로 잡아 테스트를 실패시켰다(Validation Edge Case: Creation Failure with Empty Name).
     진단이 필요하면 개발 모드 조건부로 출력할 것. */}
        <form
          onSubmit={(event) => {
            // 마지막 단계 전의 제출(이름 칸 Enter 의 암묵 제출 등)은 만들지 않고 '다음 단계로'와 같게 다룬다 — 2·3단계 확인을 건너뛰지 않게.
            if (currentStep < STEPS.length) {
              event.preventDefault();
              if (!submittingRef.current) void handleNextStep();
              return;
            }
            void handleSubmit(onSubmit)(event);
          }}
          noValidate
        >
          <FormErrorSummary
            errors={errors}
            labels={BOARD_MAKER_FORM_LABELS}
            onNavigate={form.focusError}
            className="mx-4 mt-4"
          />
          {submitError ? (
            <div className="mx-4 mt-4 space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-[length:var(--font-size-body)]">
              <div
                ref={submitErrorRef}
                role="alert"
                tabIndex={-1}
                className="font-medium text-destructive-emphasis"
              >
                {submitError}
              </div>
              {recovery && (
                <div role="status" className="space-y-2 text-foreground">
                  {recovery.status === 'searching' && <p>같은 이름으로 방금 만든 게시판이 있는지 게시판 목록에서 확인하는 중…</p>}
                  {recovery.status === 'found' && (
                    <>
                      <p>
                        같은 이름으로 방금 만든 게시판이 있습니다 — {recovery.board.bbsTtl}(ID {recovery.board.bbsId}, 만든 시각 {displayCreatedAt(recovery.board.crtDt)}).
                        이 게시판이 방금 만든 것이면 이어서 진행하세요. 다시 만들면 같은 이름의 게시판이 하나 더 생깁니다.
                      </p>
                      <Button type="button" size="sm" onClick={() => continueWithFound(recovery.board)}>
                        이 게시판으로 계속하기
                      </Button>
                    </>
                  )}
                  {recovery.status === 'none' && (
                    <p>같은 이름으로 방금 만든 게시판을 찾지 못했습니다. 게시판 목록에서 생성 여부를 확인한 뒤 다시 시도해 주세요.</p>
                  )}
                  {recovery.status === 'failed' && (
                    <p>게시판 목록을 불러오지 못해 생성 여부를 확인하지 못했습니다. 게시판 목록에서 생성 여부를 확인한 뒤 다시 시도해 주세요.</p>
                  )}
                  {recovery.status === 'unavailable' && (
                    <p>게시판 목록을 볼 권한이 없어 생성 여부를 확인할 수 없습니다. 게시판 관리 조회 권한이 있는 관리자에게 생성 여부를 확인한 뒤 다시 시도해 주세요.</p>
                  )}
                </div>
              )}
            </div>
          ) : null}
          <CardHeader className="relative border-b border-border bg-muted p-4 text-foreground">
            <div className="relative z-10 space-y-1 text-left">
              <h2 className="text-lg font-bold text-left">
                {STEPS[currentStep - 1]?.title}
              </h2>
              <p className="text-[length:var(--font-size-body)] text-muted-foreground text-left">
                {STEPS[currentStep - 1]?.description}
              </p>
            </div>
          </CardHeader>

          <CardContent className="min-h-[20rem] p-4 text-left">
            <div key={currentStep}>
              {currentStep === 1 && (
                <BoardMakerStep1Fields
                  purpose={purpose}
                  applyPurpose={applyPurpose}
                  purposeNotice={purposeNotice}
                  register={register}
                  errors={errors}
                  bbsTtl={bbsTtl}
                  communityField={(
                    <>
                      {/* reusable-base:community:start */}
                      <div className="space-y-1 text-left">
                        <Label htmlFor="cmntySn" className="text-[length:var(--font-size-body)] font-medium text-foreground">
                          커뮤니티 귀속
                        </Label>
                        <NativeSelect
                          id="cmntySn"
                          aria-describedby={communityStatus ? 'cmntySn-status cmntySn-help' : 'cmntySn-help'}
                          className="w-full bg-card"
                          {...register('cmntySn')}
                        >
                          <option value="">귀속하지 않음 (모든 인증 사용자 열람)</option>
                          {communityOptions.map((community) => (
                            <option key={community.cmntySn} value={String(community.cmntySn)}>
                              {community.cmntyNm}
                            </option>
                          ))}
                        </NativeSelect>
                        {communityStatus === 'failed' || communityStatus === 'stale' ? (
                          <div id="cmntySn-status" role="alert" className="flex flex-wrap items-center gap-2 text-[length:var(--font-size-body)] text-destructive-emphasis">
                            <span>
                              {communityStatus === 'failed'
                                ? '커뮤니티 목록을 불러오지 못해 귀속할 커뮤니티를 고를 수 없습니다.'
                                : '커뮤니티 목록을 새로 불러오지 못했습니다. 보이는 후보는 전에 불러온 목록입니다.'}
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={communitiesFetching}
                              aria-busy={communitiesFetching}
                              onClick={() => { void refetchCommunities(); }}
                            >
                              커뮤니티 목록 다시 불러오기
                            </Button>
                          </div>
                        ) : communityStatus === 'loading' ? (
                          <p id="cmntySn-status" role="status" className="text-[length:var(--font-size-body)] text-muted-foreground">
                            커뮤니티 목록을 불러오는 중입니다.
                          </p>
                        ) : communityStatus === 'empty' ? (
                          <p id="cmntySn-status" className="text-[length:var(--font-size-body)] text-muted-foreground">
                            귀속할 수 있는 사용 중인 커뮤니티가 없습니다.
                          </p>
                        ) : null}
                        <p id="cmntySn-help" className="text-[length:var(--font-size-body)] text-muted-foreground">
                          커뮤니티에 귀속하면 <strong>승인된 회원과 관리자만</strong> 이 게시판의 글을 보고 쓸 수 있고,
                          통합 검색 결과에서도 제외됩니다. 귀속은 생성 후에는 바꿀 수 없습니다.
                        </p>
                      </div>
                      {/* reusable-base:community:end */}
                    </>
                  )}
                />
              )}

              {currentStep === 2 && (
                <BoardMakerStep2Fields
                  selectedTemplate={selectedTemplate}
                  setTemplate={setTemplate}
                  touch={touch}
                  watch={watch}
                  setValue={setValue}
                  errors={errors}
                  fileSizeBytes={fileSizeBytes}
                  bbsTtl={bbsTtl}
                  bbsExpln={bbsExpln || ''}
                  previewFeatures={previewFeatures}
                  pinLimitRange={PIN_LIMIT_RANGE}
                  pinDaysRange={PIN_DAYS_RANGE}
                />
              )}

              {currentStep === 3 && (
                <BoardMakerStep3Summary
                  bbsTtl={bbsTtl}
                  bbsExpln={bbsExpln}
                  purpose={purpose}
                  selectedTemplate={selectedTemplate}
                  watch={watch}
                  attachmentSummary={attachmentSummary}
                  communitySummaryRow={(
                    <>
                      {/* reusable-base:community:start */}
                      <dt className="text-muted-foreground">커뮤니티 귀속</dt>
                      <dd className="text-foreground">
                        {communityOptions.find((community) => String(community.cmntySn) === watch('cmntySn'))?.cmntyNm ?? '귀속하지 않음'}
                        {' '}<span className="text-muted-foreground">(만든 뒤 바꿀 수 없음)</span>
                      </dd>
                      {/* reusable-base:community:end */}
                    </>
                  )}
                  communityAccessRuleItem={(
                    <>
                      {/* reusable-base:community:start */}
                      <li>회원 범위: 게시판마다 이용자를 나누는 수단은 커뮤니티 귀속 하나입니다. 귀속 게시판은 그 커뮤니티의 승인 회원만 씁니다.</li>
                      {/* reusable-base:community:end */}
                    </>
                  )}
                />
              )}
            </div>
          </CardContent>

          <CardFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/50 p-4 text-left">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="lg"
                onClick={prevStep}
                disabled={currentStep === 1 || isSubmitting}
                className="flex items-center gap-2 font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground disabled:invisible"
              >
                <ChevronLeft className="size-4" aria-hidden="true" /> 이전 단계
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="lg"
                onClick={cancelWizard}
                disabled={isSubmitting}
                className="font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
              >
                만들기 취소
              </Button>
            </div>

            {/* 권한이 없으면 첫 단계부터 사유를 보인다 — 단계를 다 채운 뒤에 알리지 않는다. */}
            {missingPermissionReason ? (
              <p role="status" className="text-[length:var(--font-size-body)] font-medium text-muted-foreground">
                {missingPermissionReason}
              </p>
            ) : (
              <Button
                type={currentStep === STEPS.length ? 'submit' : 'button'}
                onClick={currentStep === STEPS.length ? undefined : (event) => {
                  event.preventDefault();
                  void handleNextStep();
                }}
                size="lg"
                disabled={isSubmitting}
                aria-busy={isSubmitting || undefined}
                className={cn(
                  "w-full font-semibold transition-colors sm:w-auto",
                  currentStep === STEPS.length
                    ? "bg-primary text-primary-foreground"
                    : "bg-surface-inverse text-surface-inverse-foreground dark:bg-primary dark:text-primary-foreground hover:bg-surface-inverse/90 dark:hover:bg-primary/90"
                )}
              >
                {isSubmitting ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    {/* 결과를 모를 때는 다시 보내지 않고 방금 만든 게시판을 찾는 중이다 — 그동안 잠긴 단추가 그 일을 말한다. */}
                    <span className="text-left font-semibold">{recovery?.status === 'searching' ? '생성 여부 확인 중…' : '게시판 만드는 중…'}</span>
                  </span>
                ) : (
                  <span className="flex items-center gap-3">
                    {currentStep === STEPS.length ? '게시판 만들기' : '다음 단계로'}
                    <ChevronRight className="size-4" aria-hidden="true" />
                  </span>
                )}
              </Button>
            )}
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
