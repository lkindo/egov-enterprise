'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { RefreshCcw, Save } from 'lucide-react';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useConfirm } from '@/app/components/ui/confirm-modal';
import {
  ApprovalFinalReviewStep,
  ApprovalLatestDocumentDetails,
  DRAFT_LABELS as LABELS,
  EMPTY_STAGE_MESSAGE,
  REFERENCE_LIMIT,
  TEMPORARY_DRAFT_LIMIT,
  UNKNOWN_USER,
  describeLine,
  isLineField,
  readLastTask,
  refereesFrom,
  rememberTask,
  responseError,
  savedAtLabel,
  stagesFrom,
  temporaryDraftLabel,
  temporaryDraftNames,
  type LineSuggestion,
  type StageEditor,
} from './ApprovalSavedLinesPanel';
import { ApprovalDraftContentStep } from './ApprovalDraftContentStep';
import { ApprovalFormFields } from './ApprovalFormFields';
import { NO_FORM, formFieldName, formValuesSchema, fromFormItems, inputColumns, previewForm, toFormValueRequests, type ApprovalFormValues } from './approval-form-values';
import { ApprovalDraftLineStep } from './ApprovalDraftLineStep';
import {
  buildBlockedApproverMessage,
  buildBlockedRefereeMessage,
  mapLineStagesForEditor,
  parseTemporaryDraftForEditor,
} from './approval-draft-helpers';
import { Button } from '@/components/ui/button';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { useUnsavedChanges } from '@/contexts/UnsavedChangesContext';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/app/components/ui/toast';
import { fileService } from '@/services/foundation/file/FileService';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { getTodayYmd } from '@/lib/date/today-ymd';
import { canPermission } from '@/lib/auth/permissions';
import { getAuthorizationRequestEpoch } from '@/lib/auth/authorization-state';
import { hasDeliveryChannel } from '@/lib/delivery-channels';
import { ApprovalDraftRequestSchema, ApprovalStageRequestSchema } from '@/types/generated-zod';
import type { UserSearchResult } from '@/services/business/user/UserSearchService';
import {
  approvalUserService,
  type ApprovalReferee,
  type ApprovalSavedLine,
  type ApprovalTemporaryDraftReference,
  type ApprovalTemporaryDraftSummary,
  type ApproverProfile,
  type InformalSanctionDto,
} from '@/services/business/user/approval/ApprovalUserService';
import { approvalKeys, approvalMutationOptions, approvalQueryOptions } from '@/queries/approval-query-options';

const contentSchema = ApprovalDraftRequestSchema.pick({ taskSeCd: true, docTtl: true, docCn: true, reqYmd: true }).extend({
  taskSeCd: z.string().trim().min(1, '업무 구분을 선택해 주세요.').max(12),
  docTtl: z.string().trim().min(1, '제목을 입력해 주세요.').max(256, '제목은 256자 이내로 입력해 주세요.'),
  docCn: z.string().max(4000, '본문은 4000자 이내로 입력해 주세요.'),
});
const stageSchema = ApprovalStageRequestSchema.extend({
  kind: z.enum(['APPROVAL', 'AGREEMENT']),
  approverIds: z.array(z.string().trim().min(1).max(20)).min(1, EMPTY_STAGE_MESSAGE).max(10, '한 단계에는 최대 10명을 지정할 수 있습니다.'),
});
const draftSchema = ApprovalDraftRequestSchema.extend({
  ...contentSchema.shape,
  stages: z.array(stageSchema).min(1, '결재 단계를 추가해 주세요.').max(10, '결재는 최대 10단계입니다.'),
  // 참조자(D4). 지정했을 때만 보낸다 — 빈 목록과 같은 뜻이다(서버도 없음을 빈 목록으로 본다).
  references: z.array(z.string().trim().min(1).max(20)).max(20, '참조자는 최대 20명입니다.').optional(),
}).superRefine((request, context) => {
  const ids = request.stages.flatMap(stage => stage.approverIds);
  if (ids.length > 50) context.addIssue({ code: 'custom', path: ['stages'], message: '전체 결재자는 최대 50명입니다.' });
  if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', path: ['stages'], message: '같은 사람을 결재선에 중복 지정할 수 없습니다.' });
  const references = request.references ?? [];
  if (new Set(references).size !== references.length) context.addIssue({ code: 'custom', path: ['references'], message: '같은 사람을 참조자로 중복 지정할 수 없습니다.' });
  // 한 사람이 같은 차수에 결재자이면서 참조자일 수 없다 — 서버도 400 으로 거부한다.
  if (references.some(id => ids.includes(id))) context.addIssue({ code: 'custom', path: ['references'], message: '결재선에 있는 사람은 참조자로 지정할 수 없습니다.' });
});

const FORM_UNRESOLVED = '입력 양식을 확인할 수 없습니다. 양식을 다시 골라 주세요.';

interface ApprovalDraftDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (ifmlAtrzSn: number) => void;
  resubmission?: InformalSanctionDto;
  /** 복제해서 새로 기안 — 내용과 결재선만 가져오고 새 문서로 상신한다. */
  template?: InformalSanctionDto;
}

export function ApprovalDraftDialog({ isOpen, onClose, onCreated, resubmission, template }: ApprovalDraftDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  // 확인 대화 함수. 이름을 `confirm` 으로 두지 않는다 — 쓰기 권한 census(축 3)가 이 파일이 import 하는 결재 쿼리 모듈의
  // `confirm`(승인·반려, APPROVAL_APPROVE)을 이름으로 맞춰, 승인하지 않는 기안 창을 승인 권한이 필요한 화면으로 센다.
  const askConfirm = useConfirm();
  // 알림 기능이 없는 구성에서는 참조자가 알림을 받는다고 말하지 않는다(서버 동작은 그대로다).
  const notifies = hasDeliveryChannel('notification');
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const source = resubmission ?? template;
  // 새 기안은 마지막으로 쓴 업무 구분으로 시작한다. 지금 쓸 수 없는 코드면 아래에서 비운다.
  const [taskSeCd, setTaskSeCd] = useState(() => source?.taskSeCd ?? readLastTask(user?.esntlId));
  // 업무 구분을 사용자가 고르거나 문서·임시저장에서 가져왔는가. 기억해 둔 마지막 업무 구분은 미리 채운 기본값일 뿐이라
  // 그것만으로 임시저장하면 빈 임시저장이 20건 상한을 차지한다.
  const [taskChosen, setTaskChosen] = useState(() => Boolean(source?.taskSeCd));
  const [docTtl, setDocTtl] = useState(source?.docTtl ?? '');
  const [docCn, setDocCn] = useState(source?.docCn ?? '');
  // 입력 양식. 재상신과 복제는 앞 문서의 양식과 값을 가져온다.
  const [formCode, setFormCode] = useState(source?.form?.code ?? NO_FORM);
  const [formValues, setFormValues] = useState<ApprovalFormValues>(() => fromFormItems(source?.form?.items));
  // 양식을 바꿨다가 돌아오면 적던 값을 되살린다. 보내는 것은 지금 고른 양식의 값뿐이다.
  const leftFormValues = useRef(new Map<string, ApprovalFormValues>());
  // 가져온 문서에 적혀 있던 양식의 내용. 그 양식을 지금 쓸 수 없으면 이것을 보여 준다.
  const [importedForm, setImportedForm] = useState(source?.form ?? undefined);
  const [reqYmd, setReqYmd] = useState(() => getTodayYmd());
  const [stages, setStages] = useState<StageEditor[]>(() => stagesFrom(source));
  const nextKey = useRef(stages.length);
  const [pickerStage, setPickerStage] = useState<number | null>(null);
  // 재상신은 이전 차수 참조자를 미리 채우지 않는다 — 이번 차수에 한 명이라도 지정하면 그 차수에는 결재자가 참조자를 더할 수 없으므로
  // (D4 규칙 3) 기안자가 '계속 읽는 이전 참조자' 목록에서 직접 다시 지정하게 한다. 복제는 새 문서라 원 문서 참조자를 가져온다.
  const [referees, setReferees] = useState<UserSearchResult[]>(() => (resubmission ? [] : refereesFrom(template, user?.esntlId)));
  // 복제로 실제로 가져온 참조자 수 — 원 문서에 참조자가 있어도 결재선·본인과 겹쳐 하나도 못 가져올 수 있다.
  const [carriedRefereeCount] = useState(() => (resubmission ? 0 : refereesFrom(template, user?.esntlId).length));
  const [refereePickerOpen, setRefereePickerOpen] = useState(false);
  const refereePickerButton = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState('');
  const [serverError, setServerError] = useState('');
  const [needsReview, setNeedsReview] = useState(false);
  const [latestDocument, setLatestDocument] = useState<InformalSanctionDto>();
  // 재상신에서 이 문서에 이미 참조된 사람(어느 차수든). 충돌 뒤 최신 문서를 불러왔으면 그 문서의 참조자다.
  const existingReferees = useMemo<ApprovalReferee[]>(
    () => (resubmission ? (latestDocument ?? resubmission).references ?? [] : []),
    [resubmission, latestDocument],
  );
  const [expectedVersion, setExpectedVersion] = useState(resubmission?.version);
  // 붙인 묶음(재상신은 지금 차수의 묶음, 이어 쓰기는 임시저장의 묶음)과 아직 올리지 않은 새 파일을 따로 둔다.
  const [attachment, setAttachment] = useState<number | undefined>(() => resubmission?.atchFileSn ?? undefined);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [uploaderKey, setUploaderKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [edited, setEdited] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checked, setChecked] = useState<ApproverProfile[]>([]);
  // 사전 확인에서 결재자가 될 수 없다고 나온 사람이 있으면 상신을 막고 결재선을 고치게 한다.
  const [blockedMessage, setBlockedMessage] = useState('');
  // 참조자도 같은 사전 확인으로 본다(사용 중·결재 조회 권한). 지정할 수 없는 사람이 있으면 상신을 막고 참조자를 고치게 한다.
  const [refereeBlockedMessage, setRefereeBlockedMessage] = useState('');
  const pendingRef = useRef(false);
  const submittedRef = useRef(false);
  // 사전 확인 요청 번호 — 늦게 도착한 앞 확인이 고친 결재선의 결과를 덮지 않게 한다.
  const precheckRef = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pickerButtons = useRef(new Map<number, HTMLButtonElement>());
  const stageHeadings = useRef(new Map<number, HTMLHeadingElement>());
  const canReadApprovals = canPermission(user, 'APPROVAL_READ');
  const taskTypes = useQuery({ ...approvalQueryOptions.taskTypes(), enabled: isOpen && canReadApprovals });
  const forms = useQuery({ ...approvalQueryOptions.forms(), enabled: isOpen && canReadApprovals });
  const selectedForm = forms.data?.find(form => form.code === formCode);
  // 고른 양식을 확인하지 못했으면 저장도 상신도 하지 않는다. 그대로 보내면 앞 문서의 값이 말없이 빠진다.
  const formUnresolved = formCode !== NO_FORM && !selectedForm;
  const taskTypesForbidden = !canReadApprovals || (taskTypes.isError && responseError(taskTypes.error).status === 403);
  const createMutation = useMutation(approvalMutationOptions.create(queryClient));
  const resubmitMutation = useMutation(approvalMutationOptions.resubmit(queryClient));
  // 기안 임시저장(D3). 저장·이어 쓰기·삭제는 기안 권한으로 연다(표시 판정일 뿐 서버 인가는 그대로다).
  const canSaveTemporary = !resubmission && canPermission(user, 'APPROVAL_CREATE');
  const draftAuthKey = `${user?.id ?? ''}:${user?.esntlId ?? ''}:${user?.authorizationVersion ?? ''}:${canSaveTemporary ? '1' : '0'}`;
  const unmountedRef = useRef(false);
  const confirmAbortRef = useRef<AbortController | null>(null);
  const liveAuthRef = useRef({ draftAuthKey, canSaveTemporary });
  useLayoutEffect(() => {
    liveAuthRef.current = { draftAuthKey, canSaveTemporary };
  }, [draftAuthKey, canSaveTemporary]);
  useEffect(() => {
    return () => {
      confirmAbortRef.current?.abort();
      confirmAbortRef.current = null;
    };
  }, [draftAuthKey]);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      confirmAbortRef.current?.abort();
      confirmAbortRef.current = null;
    };
  }, []);
  const createConfirmSignal = () => {
    confirmAbortRef.current?.abort();
    const controller = new AbortController();
    confirmAbortRef.current = controller;
    return controller.signal;
  };
  // 나의 결재선(D2) — 저장·불러오기 API 가 기안 권한을 요구한다. 재상신에서도 결재선을 다시 지정하므로 쓴다.
  const canUseSavedLines = canPermission(user, 'APPROVAL_CREATE');
  // 첨부는 파일 올리기 권한(FILE_UPLOAD)이 있을 때만 고를 수 있다 — 없으면 이미 붙은 첨부만 보인다(표시 판정, 서버가 다시 본다).
  const canUploadFiles = canPermission(user, 'FILE_UPLOAD');
  // 복제 기안 창에도 둔다. 상한(20건) 안내와 409(C014) 문구가 이 목록을 가리키므로, 없으면 창을 닫아야 지울 수 있다.
  const showsTemporaryList = canSaveTemporary;
  // 이 창이 이어 쓰는 임시저장(번호·읽은 버전). 저장하면 받은 버전으로, 상신하면 서버가 이 버전과 함께 지운다.
  const [temporaryDraft, setTemporaryDraft] = useState<ApprovalTemporaryDraftReference>();
  const [temporaryNotice, setTemporaryNotice] = useState('');
  // 이어 쓰던 임시저장이 다른 곳에서 바뀌었거나 사라졌다 — 사용자가 다시 불러오거나 연결을 끊을 때까지 저장·상신을 막는다.
  const [temporaryConflict, setTemporaryConflict] = useState(false);
  const [savingTemporary, setSavingTemporary] = useState(false);
  const [deletingDraftSn, setDeletingDraftSn] = useState<number | null>(null);
  const [resumingDraftSn, setResumingDraftSn] = useState<number | null>(null);
  const temporaryDrafts = useQuery({ ...approvalQueryOptions.temporaryDrafts(), enabled: isOpen && canSaveTemporary });
  const saveTemporaryMutation = useMutation(approvalMutationOptions.saveTemporary(queryClient));
  const deleteTemporaryMutation = useMutation(approvalMutationOptions.deleteTemporary(queryClient));
  const temporaryCount = temporaryDrafts.data?.length ?? 0;
  const temporaryNames = useMemo(() => temporaryDraftNames(temporaryDrafts.data ?? []), [temporaryDrafts.data]);
  const temporaryName = (summary: ApprovalTemporaryDraftSummary) =>
    (typeof summary.temporaryDraftSn === 'number' ? temporaryNames.get(summary.temporaryDraftSn) : undefined) ?? temporaryDraftLabel(summary);
  // 새로 저장할 자리가 없다. 이어 쓰는 임시저장은 같은 행을 바꾸므로 상한과 관계없다.
  const temporaryFull = !temporaryDraft && temporaryDrafts.isSuccess && temporaryCount >= TEMPORARY_DRAFT_LIMIT;
  const taskOptions = useMemo(() => (taskTypes.data ?? []).filter(code => code.useYn === 'Y' && code.dtlCd), [taskTypes.data]);
  const hasTaskTypes = taskOptions.length > 0;
  // 기억해 둔 업무 구분이 더는 쓰이지 않으면 고른 것으로 보지 않는다.
  const effectiveTask = taskTypes.isSuccess && !taskOptions.some(code => code.dtlCd === taskSeCd) ? '' : taskSeCd;
  const taskTemplate = taskOptions.find(code => code.dtlCd === effectiveTask)?.dtlCdExpln?.trim() ?? '';
  const suggestions = useQuery({ ...approvalQueryOptions.suggestions(effectiveTask), enabled: isOpen && step === 1 && !resubmission });
  const absentById = new Map(checked.map(profile => [profile.esntlId, Boolean(profile.absent)]));
  const formLabels = Object.fromEntries((selectedForm?.fields ?? []).flatMap(field => {
    const name = formFieldName(field.key ?? '');
    const cells = Array.from({ length: field.maxRows ?? 0 }, (_, row) => inputColumns(field)
      .map(column => [`${name}.${row}.${column.key ?? ''}`, `${field.label ?? ''} ${row + 1}번째 줄 ${column.label ?? ''}`] as const)).flat();
    return [[name, field.label ?? ''] as const, ...cells];
  }));
  const content = { taskSeCd: effectiveTask, docTtl, docCn, reqYmd: reqYmd || undefined };
  // 양식을 쓰지 않을 때도 빈 글로 말한다. 말하지 않으면 양식이 있던 문서를 고쳐 올릴 때 서버가 거절한다.
  const formRequest = { formSeCd: formCode, formValues: toFormValueRequests(selectedForm, formValues) };
  const refereeIds = referees.map(person => person.esntlId ?? '');
  const lineIds = stages.flatMap(stage => stage.users.map(person => person.esntlId ?? ''));
  const existingRefereeIds = existingReferees.map(person => person.userId ?? '');
  // 문서에 누적된 서로 다른 참조자 수 — 이미 참조된 사람을 이번 차수에 다시 지정해도 늘지 않는다.
  const refereeTotal = new Set([...existingRefereeIds, ...refereeIds]).size;
  // 이미 참조됐지만 이번 차수에는 지정하지 않은 사람(재상신). 계속 읽고, 다시 지정하면 이번 차수의 결과 알림도 받는다.
  const earlierReferees = existingReferees.filter(person => person.userId && !refereeIds.includes(person.userId));
  const values = {
    ...content,
    stages: stages.map(stage => ({ kind: stage.kind, approverIds: stage.users.map(person => person.esntlId ?? '') })),
    ...(refereeIds.length > 0 ? { references: refereeIds } : {}),
  };
  const stageLabels = Object.fromEntries(stages.map((_, index) => [`stages.${index}.approverIds`, `${index + 1}단계 결재자`]));
  const stageFocus = Object.fromEntries(stages.map((stage, index) => [`stages.${index}.approverIds`, () => pickerButtons.current.get(stage.key) ?? null]));
  const formContentSchema = contentSchema.extend({ formValues: formValuesSchema(selectedForm) });
  const contentValidation = useManualFormValidation(formContentSchema, { form: () => formRef.current, labels: { ...LABELS, ...formLabels } });
  const draftValidation = useManualFormValidation(draftSchema, {
    form: () => formRef.current, labels: { ...LABELS, ...stageLabels },
    focusTargets: { ...stageFocus, stages: () => { const first = stages[0]; return first ? pickerButtons.current.get(first.key) ?? null : null; }, references: () => refereePickerButton.current },
  });
  const validation = step === 0 ? contentValidation : draftValidation;
  const close = useDirtyCloseGuard(edited, onClose);
  useUnsavedChanges(() => ({ dirty: edited && !submittedRef.current, pending: (pendingRef.current || refreshing) && !submittedRef.current }));
  const totalApprovers = stages.reduce((count, stage) => count + stage.users.length, 0);
  // 결재자가 없는 단계는 임시저장하지 않는다(서버도 받지 않는다). 결재선을 만들기 시작했을 때만 그 사실을 말한다.
  const emptyStageCount = stages.filter(stage => stage.users.length === 0).length;
  const lineStarted = step > 0 || stages.length > 1 || totalApprovers > 0;
  const touch = () => { setEdited(true); if (!needsReview && !temporaryConflict) setServerError(''); };

  const resolveAttachment = async (): Promise<number | undefined> => {
    if (pendingFiles.length === 0) return attachment;
    const uploaded = await fileService.uploadFiles(pendingFiles);
    setAttachment(uploaded); setPendingFiles([]); setUploaderKey(key => key + 1);
    return uploaded;
  };
  const focusAfterRender = (target: () => HTMLElement | null | undefined) => {
    const origin = document.activeElement;
    requestAnimationFrame(() => {
      // 피커 닫힘과 DOM 갱신을 기다리는 동안 사용자가 옮긴 초점을 빼앗지 않는다.
      if (document.activeElement === origin || document.activeElement === document.body) target()?.focus();
    });
  };
  const changeStep = (next: number) => {
    setStep(next);
    focusAfterRender(() => headingRef.current);
  };
  const setStageHeadingRef = (key: number, node: HTMLHeadingElement | null) => {
    if (node) stageHeadings.current.set(key, node);
    else stageHeadings.current.delete(key);
  };
  const setPickerButtonRef = (key: number, node: HTMLButtonElement | null) => {
    if (node) pickerButtons.current.set(key, node);
    else pickerButtons.current.delete(key);
  };
  const updateStage = (key: number, update: (stage: StageEditor) => StageEditor) => {
    touch(); draftValidation.setFormErrors({}, false);
    setStages(current => current.map(stage => stage.key === key ? update(stage) : stage));
  };
  const moveStage = (index: number, direction: -1 | 1) => {
    const destination = index + direction;
    const moving = stages[index];
    if (destination < 0 || destination >= stages.length || !moving || submitting) return;
    const key = moving.key;
    touch(); draftValidation.setFormErrors({}, false);
    setStages(current => {
      const next = [...current];
      const from = next[index];
      const to = next[destination];
      // 두 자리 중 하나라도 비면 바꾸지 않는다 — 빈 자리를 결재선에 넣지 않는다.
      if (!from || !to) return current;
      next[index] = to;
      next[destination] = from;
      return next;
    });
    setNotice(`${index + 1}단계를 ${destination + 1}단계로 이동했습니다.`);
    focusAfterRender(() => stageHeadings.current.get(key));
  };
  const removeStage = (index: number) => {
    if (stages.length <= 1 || submitting) return;
    const removed = stages[index];
    const nextFocus = stages[index === stages.length - 1 ? index - 1 : index + 1];
    if (!removed || !nextFocus) return;
    const nextFocusKey = nextFocus.key;
    touch(); draftValidation.setFormErrors({}, false);
    setStages(current => current.filter(stage => stage.key !== removed.key));
    setNotice(`${index + 1}단계를 삭제했습니다. 남은 결재 순서를 확인해 주세요.`);
    focusAfterRender(() => stageHeadings.current.get(nextFocusKey));
  };
  const adoptLine = (line: Pick<LineSuggestion, 'stages'>): string | null => {
    const next = mapLineStagesForEditor(line, user?.esntlId, () => nextKey.current++);
    if (next.length === 0) return null;
    touch(); draftValidation.setFormErrors({}, false);
    setStages(next);
    const nextIds = new Set(next.flatMap(stage => stage.users.map(person => person.esntlId ?? '')));
    const moved = referees.filter(person => nextIds.has(person.esntlId ?? ''));
    if (moved.length > 0) setReferees(current => current.filter(person => !nextIds.has(person.esntlId ?? '')));
    return moved.length > 0 ? ` 결재선에 든 ${moved.map(person => person.userNm || UNKNOWN_USER).join(', ')}는 참조자에서 뺐습니다.` : '';
  };
  const applyLine = (line: LineSuggestion) => {
    const movedNotice = adoptLine(line);
    if (movedNotice === null) return;
    setNotice(`결재선을 가져왔습니다: ${describeLine(line)}${movedNotice}`);
  };
  const applySavedLine = (line: ApprovalSavedLine) => {
    const movedNotice = adoptLine(line);
    if (movedNotice === null) {
      setNotice(`‘${line.aplnNm}’ 결재선에 지금 결재자로 지정할 수 있는 사람이 없어 가져오지 않았습니다.`);
      return;
    }
    const dropped = line.droppedApproverCount ?? 0;
    const droppedStages = line.droppedStageCount ?? 0;
    const droppedNotice = dropped > 0
      ? ` 지금 결재자로 지정할 수 없는 ${dropped}명(사용 중이 아니거나 결재 권한을 잃은 사람)은 뺐습니다.${droppedStages > 0 ? ` 그래서 ${droppedStages}개 단계가 빠졌습니다.` : ''} 결재선을 확인해 주세요.`
      : '';
    setNotice(`‘${line.aplnNm}’ 결재선을 가져왔습니다: ${describeLine(line)}${droppedNotice}${movedNotice}`);
  };
  const reportEmptyStages = (indexes: readonly number[]) => {
    draftValidation.setFormErrors(Object.fromEntries(indexes.map(index => [`stages.${index}.approverIds`, EMPTY_STAGE_MESSAGE])));
  };
  const addRecent = (person: ApproverProfile) => {
    const target = stages[stages.length - 1];
    if (!person.esntlId || !target) return;
    if (stages.some(stage => stage.users.some(item => item.esntlId === person.esntlId))) { setNotice('이미 결재선에 지정된 사람입니다.'); return; }
    if (refereeIds.includes(person.esntlId)) { setNotice('참조자로 지정한 사람입니다. 참조자에서 뺀 뒤 결재선에 넣어 주세요.'); return; }
    if (target.users.length >= 10 || totalApprovers >= 50) { setNotice('결재자 지정 한도를 확인해 주세요.'); return; }
    updateStage(target.key, current => ({ ...current, users: [...current.users, { esntlId: person.esntlId, userNm: person.userNm, deptNm: person.deptNm }] }));
    setNotice(`${person.userNm || '선택한 사용자'}를 ${stages.length}단계에 추가했습니다.`);
  };
  const precheckReferees = async (ids: readonly string[], request: number) => {
    if (ids.length === 0) return;
    try {
      const profiles = await approvalUserService.checkApprovers([...ids]);
      if (request !== precheckRef.current || !Array.isArray(profiles)) return;
      const message = buildBlockedRefereeMessage(profiles, referees);
      if (message) setRefereeBlockedMessage(message);
    } catch {
      // 사전 확인은 도움말이며 상신 때 서버가 다시 본다.
    }
  };
  const precheckApprovers = async (ids: string[], refereeCheckIds: readonly string[] = []) => {
    const request = ++precheckRef.current;
    void precheckReferees(refereeCheckIds, request);
    try {
      const profiles = await approvalUserService.checkApprovers(ids);
      if (request !== precheckRef.current || !Array.isArray(profiles)) return;
      setChecked(profiles);
      const message = buildBlockedApproverMessage(profiles, stages);
      if (message) setBlockedMessage(message);
    } catch {
      // 사전 확인은 도움말이다. 실패해도 상신은 서버가 같은 규칙으로 판정한다.
    }
  };
  const goBack = () => {
    if (step === 2) {
      precheckRef.current += 1;
      setChecked([]);
      setBlockedMessage('');
      setRefereeBlockedMessage('');
    }
    changeStep(step - 1);
  };
  const togglePerson = (key: number, index: number, person: UserSearchResult, selected: boolean) => {
    const id = person.esntlId;
    if (!id) { setNotice('사용자 식별자를 확인할 수 없어 추가하지 않았습니다.'); return; }
    if (!selected) {
      updateStage(key, current => ({ ...current, users: current.users.filter(item => item.esntlId !== id) }));
      setNotice(`${person.userNm || '선택한 사용자'}를 ${index + 1}단계에서 뺐습니다.`);
      return;
    }
    if (id === user?.esntlId) { setNotice('자신을 결재자로 지정할 수 없습니다.'); return; }
    if (stages.some(stage => stage.users.some(item => item.esntlId === id))) { setNotice('이미 결재선에 지정된 사람입니다. 다른 사람을 선택해 주세요.'); return; }
    if (refereeIds.includes(id)) { setNotice('참조자로 지정한 사람입니다. 참조자에서 뺀 뒤 결재선에 넣어 주세요.'); return; }
    const target = stages.find(stage => stage.key === key);
    if (!target || target.users.length >= 10 || totalApprovers >= 50) { setNotice('결재자 지정 한도를 확인해 주세요.'); return; }
    updateStage(key, current => ({ ...current, users: [...current.users, person] }));
    setNotice(`${person.userNm || '선택한 사용자'}를 ${index + 1}단계에 추가했습니다.`);
  };
  const toggleReferee = (person: UserSearchResult, selected: boolean) => {
    const id = person.esntlId;
    if (!id) { setNotice('사용자 식별자를 확인할 수 없어 추가하지 않았습니다.'); return; }
    if (!selected) {
      touch(); draftValidation.setFormErrors({}, false);
      setReferees(current => current.filter(item => item.esntlId !== id));
      // 이미 참조된 사람은 빼도 문서를 계속 읽는다 — 그 사실을 말한다(빼기가 열람 회수를 약속하지 않게).
      setNotice(existingRefereeIds.includes(id)
        ? `${person.userNm || '선택한 사용자'}를 이번 차수 참조자에서 뺐습니다. 이미 참조된 사람이라 이 문서는 계속 읽습니다.`
        : `${person.userNm || '선택한 사용자'}를 참조자에서 뺐습니다.`);
      return;
    }
    if (id === user?.esntlId) { setNotice('자신을 참조자로 지정할 수 없습니다.'); return; }
    if (lineIds.includes(id)) { setNotice('결재선에 있는 사람은 참조자로 지정할 수 없습니다.'); return; }
    if (refereeIds.includes(id)) { setNotice('이미 이번 차수의 참조자입니다.'); return; }
    if (!existingRefereeIds.includes(id) && refereeTotal >= REFERENCE_LIMIT) { setNotice(`참조자는 한 문서에 ${REFERENCE_LIMIT}명까지 지정할 수 있습니다.`); return; }
    touch(); draftValidation.setFormErrors({}, false);
    setReferees(current => [...current, person]);
    setNotice(`${person.userNm || '선택한 사용자'}를 참조자로 넣었습니다.`);
  };
  const changeForm = (code: string) => {
    touch(); contentValidation.setFormErrors({}, false);
    leftFormValues.current.set(formCode, formValues);
    setFormCode(code); setFormValues(leftFormValues.current.get(code) ?? {});
  };
  /** 고친 항목의 오류를 지운다. 표에서는 바뀐 칸이나 줄(`part`)과 표 전체의 오류만 지우고, 줄 번호가 밀렸으면 그 표의 모든 칸 오류를 지운다. */
  const clearFormErrors = (key: string, part?: string) => {
    const name = formFieldName(key);
    const changed = part === undefined ? name : `${name}.${part}`;
    Object.keys(contentValidation.errors).filter(error => error === name || error === changed || error.startsWith(`${changed}.`))
      .forEach(contentValidation.clearError);
  };
  const stopOnUnresolvedForm = () => {
    if (!formUnresolved) return false;
    setStep(0);
    contentValidation.setFormErrors({ formSeCd: FORM_UNRESOLVED });
    return true;
  };
  /** 서버가 가리킨 칸이 있는 단계로 옮겨 그 칸에 이유를 붙인다. */
  const showFieldErrors = (error: unknown) => {
    const fieldErrors = extractFieldErrors(error);
    if (!fieldErrors) return;
    // 결재선·참조자 칸의 오류는 결재선 단계에 남긴다 — 내용 작성 단계로 보내면 오류 칸이 보이지 않는다.
    const isContentError = Object.keys(fieldErrors).some(key => (key in LABELS && !isLineField(key)) || key === 'formSeCd' || key.startsWith(formFieldName('')));
    if (isContentError) { setStep(0); contentValidation.setFormErrors(fieldErrors); }
    else { setStep(1); draftValidation.setFormErrors(fieldErrors); }
  };
  /** 기안 임시저장(D3). 저장 중에는 입력을 잠그고, 첨부는 같은 잠금 안에서 한 번만 올린다. */
  const handleSaveTemporary = async () => {
    if (pendingRef.current || !canSaveTemporary || temporaryConflict) return;
    const originDraftAuthKey = liveAuthRef.current.draftAuthKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const isSameDraftAuth = () => (
      !unmountedRef.current
      && liveAuthRef.current.draftAuthKey === originDraftAuthKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canSaveTemporary
    );
    if (stopOnUnresolvedForm()) return;
    const savedStages = stages.filter(stage => stage.users.length > 0);
    if (!(taskChosen && effectiveTask) && !selectedForm && !docTtl.trim() && !docCn.trim() && savedStages.length === 0 && referees.length === 0
      && attachment === undefined && pendingFiles.length === 0) {
      setServerError('저장할 내용이 없습니다. 업무 구분·입력 양식·제목·본문·결재선·참조자·첨부 중 하나는 채워 주세요.');
      return;
    }
    const droppedStages = lineStarted ? stages.length - savedStages.length : 0;
    // 참조자도 함께 저장한다(D4). 다시 저장은 통째로 바꾸므로, 참조자를 다 뺐으면 보내지 않는 것이 비우는 것이다.
    const payload = {
      temporaryDraftSn: temporaryDraft?.temporaryDraftSn,
      request: {
        taskSeCd: effectiveTask, docTtl, docCn, ...formRequest, formValues: toFormValueRequests(selectedForm, formValues, { keepBlankRows: true }),
        stages: savedStages.map(stage => ({ kind: stage.kind, approverIds: stage.users.map(person => person.esntlId ?? '') })),
        ...(refereeIds.length > 0 ? { references: refereeIds } : {}),
        ...(temporaryDraft ? { version: temporaryDraft.version } : {}),
      },
    };
    pendingRef.current = true; setSavingTemporary(true); setServerError('');
    try {
      // 고른 파일은 잠금을 쥔 이 처리기 안에서 한 번 올린다 — 다시 누르면 같은 파일을 두 번 올리지 않는다.
      let atchFileSn = attachment;
      if (pendingFiles.length > 0) {
        atchFileSn = await fileService.uploadFiles(pendingFiles);
        if (!isSameDraftAuth()) return;
        setAttachment(atchFileSn); setPendingFiles([]); setUploaderKey(key => key + 1);
      }
      const saved = await saveTemporaryMutation.mutateAsync({
        ...payload, request: { ...payload.request, ...(atchFileSn ? { atchFileSn } : {}) },
      });
      if (!isSameDraftAuth()) return;
      setTemporaryDraft({ temporaryDraftSn: saved.temporaryDraftSn, version: saved.version });
      // 신청일은 임시저장하지 않는다(이어 쓰면 오늘로 시작한다). 오늘이 아닌 신청일은 저장되지 않은 변경이므로 닫을 때 계속 묻는다.
      const unsavedDate = reqYmd !== '' && reqYmd !== getTodayYmd();
      setEdited(unsavedDate);
      const savedAt = savedAtLabel(saved.mdfcnDt);
      setTemporaryNotice(`임시저장했습니다${savedAt ? ` · ${savedAt}` : ''}.${droppedStages > 0 ? ` 결재자가 없는 단계 ${droppedStages}개는 저장하지 않았습니다.` : ''}${unsavedDate ? ' 신청일은 저장하지 않습니다 — 이어 쓰면 오늘 날짜로 시작합니다.' : ''}`);
      toast('작성 중인 기안을 임시저장했습니다. ‘새 결재 기안’ 에서 이어 쓸 수 있습니다.', 'success');
    } catch (error: unknown) {
      if (!isSameDraftAuth()) return;
      const { status, code } = responseError(error);
      if (status === 409 && code === 'C014') {
        setServerError(`임시저장은 ${TEMPORARY_DRAFT_LIMIT}건까지 둘 수 있습니다. 입력은 유지됩니다. ‘임시저장한 기안’ 목록에서 쓰지 않는 임시저장을 지운 뒤 다시 저장해 주세요.`);
      } else if (temporaryDraft && ((status === 409 && code === 'C013') || status === 404)) {
        setTemporaryConflict(true);
        setServerError(status === 404
          ? '이어 쓰던 임시저장을 찾을 수 없습니다. 다른 곳에서 상신했거나 지웠을 수 있습니다. 입력은 유지됩니다. 연결을 끊으면 지금 내용을 새 임시저장으로 저장하거나 새 문서로 상신할 수 있습니다.'
          : '다른 곳에서 이 임시저장을 고쳤습니다. 입력은 유지됩니다. 최신 임시저장을 불러오거나, 연결을 끊고 지금 내용을 새 임시저장으로 저장해 주세요.');
      } else {
        showFieldErrors(error);
        setServerError(extractErrorMessage(error, '기안을 임시저장하지 못했습니다. 입력한 내용은 유지됩니다. 다시 시도해 주세요.'));
      }
      void queryClient.invalidateQueries({ queryKey: approvalKeys.temporaryDrafts() });
    } finally {
      pendingRef.current = false;
      if (!unmountedRef.current) setSavingTemporary(false);
    }
  };
  const applyTemporaryDraft = (draft: Parameters<typeof parseTemporaryDraftForEditor>[0]) => {
    const parsed = parseTemporaryDraftForEditor(draft, () => nextKey.current++);
    setTaskSeCd(draft.taskSeCd ?? '');
    setTaskChosen(Boolean(draft.taskSeCd));
    setDocTtl(draft.docTtl ?? '');
    setDocCn(draft.docCn ?? '');
    setFormCode(draft.form?.code ?? NO_FORM);
    setFormValues(fromFormItems(draft.form?.items));
    setImportedForm(draft.form ?? undefined);
    leftFormValues.current.clear();
    setReqYmd(getTodayYmd());
    setStages(parsed.stages);
    setReferees(parsed.referees);
    setAttachment(draft.atchFileSn ?? undefined); setPendingFiles([]); setUploaderKey(key => key + 1);
    setTemporaryDraft({ temporaryDraftSn: draft.temporaryDraftSn, version: draft.version });
    contentValidation.setFormErrors({}, false); draftValidation.setFormErrors({}, false);
    precheckRef.current += 1; setChecked([]); setBlockedMessage(''); setRefereeBlockedMessage(''); setPickerStage(null); setRefereePickerOpen(false);
    setTemporaryConflict(false); setServerError(''); setNotice(''); setEdited(false);
    setTemporaryNotice(parsed.notice);
    changeStep(0);
  };
  const loadTemporaryDraft = async (temporaryDraftSn: number) => {
    const originDraftAuthKey = liveAuthRef.current.draftAuthKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const isSameDraftAuth = () => (
      !unmountedRef.current
      && liveAuthRef.current.draftAuthKey === originDraftAuthKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canSaveTemporary
    );
    setResumingDraftSn(temporaryDraftSn);
    try {
      const loaded = await queryClient.fetchQuery(approvalQueryOptions.temporaryDraft(temporaryDraftSn));
      if (!isSameDraftAuth()) return;
      applyTemporaryDraft(loaded);
    } catch (error: unknown) {
      if (!isSameDraftAuth()) return;
      if (responseError(error).status === 404) {
        if (temporaryDraft?.temporaryDraftSn === temporaryDraftSn) { setTemporaryDraft(undefined); setTemporaryConflict(false); setEdited(true); }
        setServerError('임시저장을 찾을 수 없습니다. 다른 곳에서 상신했거나 지웠을 수 있습니다. 결재함에서 확인해 주세요. 입력은 유지됩니다.');
        void queryClient.invalidateQueries({ queryKey: approvalKeys.temporaryDrafts() });
      } else setServerError(extractErrorMessage(error, '임시저장을 불러오지 못했습니다. 입력은 유지됩니다. 다시 시도해 주세요.'));
    } finally {
      if (!unmountedRef.current && isSameDraftAuth()) setResumingDraftSn(null);
    }
  };
  const handleResumeTemporary = async (summary: ApprovalTemporaryDraftSummary) => {
    const temporaryDraftSn = summary.temporaryDraftSn;
    if (typeof temporaryDraftSn !== 'number' || pendingRef.current || resumingDraftSn !== null || !canSaveTemporary) return;
    const originDraftAuthKey = liveAuthRef.current.draftAuthKey;
    const originEpoch = getAuthorizationRequestEpoch();
    // 복제해 연 내용은 손대지 않았어도 사용자가 고른 내용이다 — 임시저장으로 바꾸기 전에 묻는다.
    if ((edited || (template !== undefined && !temporaryDraft)) && !(await askConfirm({
      title: '임시저장 이어 쓰기',
      message: `지금 작성 중인 내용은 저장되지 않고 ‘${temporaryName(summary)}’ 임시저장으로 바뀝니다.`,
      confirmText: '임시저장으로 바꾸기',
      cancelText: '계속 작성',
      signal: createConfirmSignal(),
    }))) return;
    if (
      unmountedRef.current
      || liveAuthRef.current.draftAuthKey !== originDraftAuthKey
      || getAuthorizationRequestEpoch() !== originEpoch
      || !liveAuthRef.current.canSaveTemporary
    ) return;
    await loadTemporaryDraft(temporaryDraftSn);
  };
  const reloadTemporaryDraft = async () => {
    if (!temporaryDraft || pendingRef.current || resumingDraftSn !== null || !canSaveTemporary) return;
    const originDraftAuthKey = liveAuthRef.current.draftAuthKey;
    const originEpoch = getAuthorizationRequestEpoch();
    if (edited && !(await askConfirm({
      title: '최신 임시저장 불러오기',
      message: '지금 작성 중인 내용은 저장되지 않고 서버에 있는 최신 임시저장으로 바뀝니다.',
      confirmText: '최신 내용으로 바꾸기',
      cancelText: '계속 작성',
      signal: createConfirmSignal(),
    }))) return;
    if (
      unmountedRef.current
      || liveAuthRef.current.draftAuthKey !== originDraftAuthKey
      || getAuthorizationRequestEpoch() !== originEpoch
      || !liveAuthRef.current.canSaveTemporary
    ) return;
    await loadTemporaryDraft(temporaryDraft.temporaryDraftSn);
  };
  const detachTemporaryDraft = () => {
    setTemporaryDraft(undefined); setTemporaryConflict(false); setServerError(''); setEdited(true);
    setTemporaryNotice('임시저장과의 연결을 끊었습니다. 다시 임시저장하면 새 임시저장이 되고, 상신하면 새 문서로 올라갑니다.');
  };
  /**
   * 지운 임시저장의 첨부 묶음이 서버에서 함께 수거됐는지 본다. 다른 임시저장이 같은 묶음을 쓰면 남는다.
   * 사라졌다고 확인될 때(404·빈 목록)만 'discarded' — 권한·연결 실패는 알 수 없으므로 붙인 채로 두고 'unknown' 으로 알린다.
   */
  const attachmentState = async (atchFileSn: number): Promise<'discarded' | 'kept' | 'unknown'> => {
    try {
      return (await fileService.getFileList(atchFileSn, { suppressErrorToast: true })).length === 0 ? 'discarded' : 'kept';
    } catch (error: unknown) {
      return responseError(error).status === 404 ? 'discarded' : 'unknown';
    }
  };
  /** 임시저장 삭제. 확인을 받고 한 번만 지운다. 이어 쓰던 것을 지우면 입력은 남기고 연결만 끊는다. */
  const handleDeleteTemporary = async (summary: ApprovalTemporaryDraftSummary) => {
    const temporaryDraftSn = summary.temporaryDraftSn;
    if (typeof temporaryDraftSn !== 'number' || pendingRef.current || !canSaveTemporary) return;
    const originDraftAuthKey = liveAuthRef.current.draftAuthKey;
    const originEpoch = getAuthorizationRequestEpoch();
    const isSameDraftAuth = () => (
      !unmountedRef.current
      && liveAuthRef.current.draftAuthKey === originDraftAuthKey
      && getAuthorizationRequestEpoch() === originEpoch
      && liveAuthRef.current.canSaveTemporary
    );
    pendingRef.current = true;
    try {
      const attached = temporaryDraft?.temporaryDraftSn === temporaryDraftSn;
      // 서버는 지운 임시저장의 첨부 묶음을 다른 업무가 쓰지 않으면 함께 수거한다 — 이어 쓰던 창의 첨부가 그 묶음일 수 있다.
      const attachedFiles = attached ? attachment : undefined;
      const ok = await askConfirm({
        title: '임시저장 삭제',
        message: `‘${temporaryName(summary)}’ 임시저장을 지웁니다. 지운 임시저장은 되살릴 수 없습니다.${attached ? ' 지금 작성 중인 내용은 그대로 남고 임시저장과의 연결만 끊깁니다.' : ''}${typeof attachedFiles === 'number' ? ' 이 임시저장에 붙여 둔 첨부 파일은 다른 곳에서 쓰지 않으면 함께 지워집니다.' : ''}`,
        confirmText: '임시저장 삭제',
        variant: 'destructive',
        signal: createConfirmSignal(),
      });
      if (!ok || !isSameDraftAuth()) return;
      setDeletingDraftSn(temporaryDraftSn);
      await deleteTemporaryMutation.mutateAsync(temporaryDraftSn);
      if (!isSameDraftAuth()) return;
      if (attached) { setTemporaryDraft(undefined); setTemporaryConflict(false); setEdited(true); }
      const files = typeof attachedFiles === 'number' ? await attachmentState(attachedFiles) : 'kept';
      if (!isSameDraftAuth()) return;
      if (files === 'discarded') setAttachment(undefined);
      setTemporaryNotice(`‘${temporaryName(summary)}’ 임시저장을 지웠습니다.${files === 'discarded'
        ? ' 붙여 둔 첨부 파일도 함께 지워졌습니다. 필요하면 파일을 다시 골라 주세요.'
        : files === 'unknown' ? ' 붙여 둔 첨부 파일이 남았는지 확인하지 못했습니다. 저장하거나 상신할 때 첨부를 찾지 못하면 파일을 다시 골라 주세요.' : ''}`);
    } catch (error: unknown) {
      if (!isSameDraftAuth()) return;
      setServerError(responseError(error).status === 404
        ? '임시저장을 찾을 수 없습니다. 다른 곳에서 상신했거나 이미 지웠을 수 있습니다. 목록을 다시 불러왔습니다.'
        : extractErrorMessage(error, '임시저장을 지우지 못했습니다. 다시 시도해 주세요.'));
      void queryClient.invalidateQueries({ queryKey: approvalKeys.temporaryDrafts() });
    } finally {
      pendingRef.current = false;
      if (!unmountedRef.current) setDeletingDraftSn(null);
    }
  };
  const validateStages = () => {
    const ownId = user?.esntlId;
    if (ownId && values.stages.some(stage => stage.approverIds.includes(ownId))) {
      draftValidation.setFormErrors({ stages: '자신을 결재자로 지정할 수 없습니다.' });
      return null;
    }
    if (ownId && refereeIds.includes(ownId)) {
      draftValidation.setFormErrors({ references: '자신을 참조자로 지정할 수 없습니다.' });
      return null;
    }
    // 이미 참조된 사람(재상신)도 자리를 차지한다 — 문서당 서로 다른 사람 20명이다.
    if (refereeTotal > REFERENCE_LIMIT) {
      draftValidation.setFormErrors({ references: `참조자는 한 문서에 ${REFERENCE_LIMIT}명까지 지정할 수 있습니다. 이미 ${existingRefereeIds.length}명이 참조돼 있습니다.` });
      return null;
    }
    return draftValidation.validate(values);
  };
  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pendingRef.current || !hasTaskTypes || needsReview) return;
    // 결재선을 고르는 동안 양식이 사용 중지될 수 있다. 어느 단계에서든 멈춘다.
    if (stopOnUnresolvedForm()) return;
    if (step === 0) {
      if (contentValidation.validate({ ...content, formValues })) changeStep(1);
      return;
    }
    const request = validateStages();
    if (!request) return;
    if (step === 1) {
      setChecked([]); setBlockedMessage(''); setRefereeBlockedMessage('');
      changeStep(2);
      void precheckApprovers(request.stages.flatMap(stage => stage.approverIds), request.references ?? []);
      return;
    }
    if (blockedMessage || refereeBlockedMessage || temporaryConflict) return;
    pendingRef.current = true; setSubmitting(true); setServerError('');
    try {
      let id: number;
      if (resubmission) {
        const originalId = resubmission.ifmlAtrzSn;
        const version = expectedVersion;
        if (originalId === undefined || version === undefined) {
          setNeedsReview(true);
          setServerError('현재 문서 번호와 버전을 확인할 수 없습니다. 입력은 유지됩니다. 최신 문서를 확인해 주세요.');
          return;
        }
        const atchFileSn = await resolveAttachment();
        id = await resubmitMutation.mutateAsync({ ifmlAtrzSn: originalId, request: { ...request, ...formRequest, version, ...(atchFileSn ? { atchFileSn } : {}) } });
      } else {
        const atchFileSn = await resolveAttachment();
        id = await createMutation.mutateAsync({ request: { ...request, ...formRequest, ...(atchFileSn ? { atchFileSn } : {}) }, temporaryDraft });
      }
      setEdited(false);
      submittedRef.current = true;
      rememberTask(user?.esntlId, request.taskSeCd);
      toast(resubmission ? '수정한 문서를 새 차수로 재상신했습니다.' : '결재를 상신했습니다. 결재 진행 상태는 결재함에서 확인할 수 있습니다.', 'success');
      onCreated(id); onClose();
    } catch (error: unknown) {
      showFieldErrors(error);
      // 409 는 무엇이 부딪혔는지에 따라 갈린다(재상신 버전 충돌 vs 이어 쓴 임시저장 C013 충돌).
      const { status, code } = responseError(error);
      if (status === 409 && resubmission) {
        setNeedsReview(true);
        setServerError('문서가 다른 곳에서 변경되었습니다. 입력은 유지됩니다. 최신 문서를 확인한 뒤 다시 상신해 주세요.');
        if (resubmission.ifmlAtrzSn !== undefined) {
          void queryClient.invalidateQueries({ queryKey: approvalKeys.detail(resubmission.ifmlAtrzSn) });
        }
      } else if (status === 409 && code === 'C013' && temporaryDraft) {
        setTemporaryConflict(true);
        setServerError('이어 쓴 임시저장이 이미 상신되었거나 다른 곳에서 바뀌었습니다. 입력은 유지됩니다. 결재함에서 상신 여부를 확인한 뒤, 최신 임시저장을 불러오거나 연결을 끊고 새 문서로 상신해 주세요.');
        void queryClient.invalidateQueries({ queryKey: approvalKeys.temporaryDrafts() });
      } else setServerError(extractErrorMessage(error, '상신하지 못했습니다. 입력한 내용은 유지됩니다. 다시 시도해 주세요.'));
    } finally { pendingRef.current = false; setSubmitting(false); }
  };
  const fieldError = (name: string) => validation.errors[name]
    ? <p {...validation.messageProps(name)} className="text-sm text-destructive-emphasis" /> : null;
  const refreshVersion = async () => {
    if (resubmission?.ifmlAtrzSn === undefined || refreshing) return;
    setRefreshing(true);
    try {
      const latest = await queryClient.fetchQuery({
        ...approvalQueryOptions.detail(resubmission.ifmlAtrzSn),
        staleTime: 0,
      });
      setLatestDocument(latest);
      if (!latest.canResubmit) {
        setServerError('최신 상태에서는 재상신할 수 없습니다. 입력은 유지됩니다. 결재함에서 처리 상태를 확인해 주세요.');
        return;
      }
      setExpectedVersion(latest.version);
      setServerError('최신 문서를 불러왔습니다. 아래 내용과 작성 중인 내용을 비교하고 결재선을 다시 확인해 주세요. 입력은 유지됩니다.');
      setNeedsReview(false);
      changeStep(1);
    } catch { setServerError('최신 문서를 불러오지 못했습니다. 입력은 유지됩니다. 다시 시도해 주세요.'); }
    finally { setRefreshing(false); }
  };

  return <>
    <StandardModal isOpen={isOpen} onClose={close} title={resubmission ? '결재 재상신' : template && !temporaryDraft ? '복제해서 새로 기안' : '새 결재 기안'} maxWidth="2xl" closeDisabled={submitting || savingTemporary}>
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-5" aria-label="결재 기안 폼">
        <ol aria-label="기안 작성 단계" className="flex flex-wrap gap-3 text-sm">
          {['내용 작성', '결재선', '최종 확인'].map((label, index) => <li key={label} aria-current={step === index ? 'step' : undefined} className={step === index ? 'font-bold text-primary' : 'text-muted-foreground'}>{index + 1}. {label}{index < step ? ' · 완료' : ''}</li>)}
        </ol>
        <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-foreground focus-visible:outline-ring">{['내용 작성', '결재선 지정', '상신 전 최종 확인'][step]}</h2>
        <FormErrorSummary errors={validation.errors} labels={{ ...LABELS, ...formLabels, ...stageLabels }} onNavigate={validation.focusError} />
        {serverError && <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive-emphasis"><p>{serverError}</p>{needsReview && resubmission && <Button type="button" variant="outline" disabled={refreshing} onClick={() => { void refreshVersion(); }}>{refreshing ? '불러오는 중…' : '최신 문서 확인'}</Button>}{temporaryConflict && temporaryDraft && <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={savingTemporary || resumingDraftSn !== null} onClick={() => { void reloadTemporaryDraft(); }}>{resumingDraftSn !== null ? '불러오는 중…' : '최신 임시저장 불러오기'}</Button><Button type="button" variant="outline" disabled={savingTemporary || resumingDraftSn !== null} onClick={detachTemporaryDraft}>연결을 끊고 계속 작성</Button></div>}</div>}
        {latestDocument && <ApprovalLatestDocumentDetails latestDocument={latestDocument} />}
        {/* 임시저장·이어 쓰는 동안 입력을 잠근다 — 그 사이 고친 내용이 저장된 것으로 표시되거나 불러온 내용에 덮이지 않게 한다. */}
        <fieldset disabled={submitting || savingTemporary || resumingDraftSn !== null} className="min-w-0 space-y-5">
          {step === 0 && <>
            {showsTemporaryList && (temporaryDrafts.isError ? (
              // 목록을 못 읽은 것을 '임시저장이 없다' 로 보이지 않는다. 기안 작성을 막는 오류가 아니므로 경고(alert)로 끼어들지 않는다.
              <div role="status" className="space-y-2 rounded-md border border-border p-3 text-sm">
                <p>임시저장한 기안을 불러오지 못했습니다. 새 기안은 그대로 작성할 수 있습니다.</p>
                <Button type="button" variant="outline" size="sm" onClick={() => { void temporaryDrafts.refetch(); }}><RefreshCcw aria-hidden="true" /> 임시저장 목록 다시 불러오기</Button>
              </div>
            ) : temporaryCount > 0 ? (
              <section aria-labelledby="approval-temporary-drafts-heading" className="space-y-2 rounded-md border border-border p-3">
                <h3 id="approval-temporary-drafts-heading" className="text-sm font-semibold">임시저장한 기안 ({temporaryCount}/{TEMPORARY_DRAFT_LIMIT})</h3>
                <p className="text-xs text-muted-foreground">서버에 보관되어 다른 기기에서도 이어 쓸 수 있습니다. 결재자에게 보이지 않고 알림도 가지 않습니다.</p>
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {(temporaryDrafts.data ?? []).map(draft => <li key={draft.temporaryDraftSn} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 break-words">{temporaryDraftLabel(draft)}{draft.taskSeNm ? ` · ${draft.taskSeNm}` : ''} · 결재자 {draft.approverCount ?? 0}명{draft.referenceCount ? ` · 참조자 ${draft.referenceCount}명` : ''} · {savedAtLabel(draft.mdfcnDt) || '저장 시각 미확인'}</span>
                    <span className="flex gap-1">
                      {draft.temporaryDraftSn === temporaryDraft?.temporaryDraftSn
                        ? <span className="px-2 text-xs text-muted-foreground">지금 이어 쓰는 중</span>
                        : <Button type="button" size="sm" variant="outline" aria-label={`‘${temporaryName(draft)}’ 이어 쓰기`} disabled={resumingDraftSn !== null || deletingDraftSn !== null} onClick={() => { void handleResumeTemporary(draft); }}>{resumingDraftSn === draft.temporaryDraftSn ? '불러오는 중…' : '이어 쓰기'}</Button>}
                      <Button type="button" size="sm" variant="ghost" aria-label={`‘${temporaryName(draft)}’ 임시저장 삭제`} disabled={deletingDraftSn !== null || savingTemporary || resumingDraftSn !== null} aria-busy={deletingDraftSn === draft.temporaryDraftSn || undefined} onClick={() => { void handleDeleteTemporary(draft); }}>{deletingDraftSn === draft.temporaryDraftSn ? '삭제 중…' : '삭제'}</Button>
                    </span>
                  </li>)}
                </ul>
              </section>
            ) : null)}
            <ApprovalDraftContentStep
              docTtl={docTtl}
              docCn={docCn}
              reqYmd={reqYmd}
              effectiveTask={effectiveTask}
              taskOptions={taskOptions}
              hasTaskTypes={hasTaskTypes}
              taskTypesLoading={taskTypes.isLoading}
              taskTypesError={taskTypes.isError}
              taskTypesForbidden={taskTypesForbidden}
              onRetryTaskTypes={() => { void taskTypes.refetch(); }}
              taskTemplate={taskTemplate}
              attachment={attachment}
              canUploadFiles={canUploadFiles}
              uploaderKey={uploaderKey}
              isResubmission={Boolean(resubmission)}
              formFields={
                <ApprovalFormFields
                  forms={forms.data ?? []}
                  formsLoading={forms.isPending}
                  formsError={forms.isError}
                  onRetryForms={() => { void forms.refetch(); }}
                  formCode={formCode}
                  retiredForm={formUnresolved && forms.isSuccess && importedForm?.code === formCode ? importedForm : undefined}
                  values={formValues}
                  fieldProps={contentValidation.fieldProps}
                  renderFieldError={fieldError}
                  onFormChange={changeForm}
                  onValueChange={(key, value, part) => { touch(); clearFormErrors(key, part); setFormValues(current => ({ ...current, [key]: value })); }}
                />
              }
              fieldProps={contentValidation.fieldProps}
              renderFieldError={fieldError}
              onTitleChange={value => { touch(); contentValidation.clearError('docTtl'); setDocTtl(value); }}
              onContentChange={value => { touch(); contentValidation.clearError('docCn'); setDocCn(value); }}
              onInsertTaskTemplate={() => {
                const next = docCn.trim() ? `${docCn}\n\n${taskTemplate}` : taskTemplate;
                if (next.length > 4000) {
                  setNotice('양식을 추가하면 본문 최대 길이(4,000자)를 초과해 넣지 않았습니다.');
                  return;
                }
                touch();
                setDocCn(next);
                setNotice('업무 구분의 본문 양식을 넣었습니다.');
              }}
              onRemoveAttachment={() => { touch(); setAttachment(undefined); }}
              onPendingFilesChange={files => { touch(); setPendingFiles(files); }}
              onTaskTypeChange={value => { touch(); contentValidation.clearError('taskSeCd'); setTaskSeCd(value); setTaskChosen(true); }}
              onReqYmdChange={value => { touch(); contentValidation.clearError('reqYmd'); setReqYmd(value); }}
            />
          </>}
          {step === 1 && (
            <ApprovalDraftLineStep
              isResubmission={Boolean(resubmission)}
              isCopiedTemplate={Boolean(template && !temporaryDraft)}
              canUseSavedLines={canUseSavedLines}
              actionsDisabled={submitting || savingTemporary}
              suggestionsData={suggestions.data}
              stages={stages}
              serializedStages={values.stages}
              totalApprovers={totalApprovers}
              pickerStage={pickerStage}
              ownUserId={user?.esntlId}
              referees={referees}
              earlierReferees={earlierReferees}
              refereeIds={refereeIds}
              lineIds={lineIds}
              existingRefereeIds={existingRefereeIds}
              refereeTotal={refereeTotal}
              carriedRefereeCount={carriedRefereeCount}
              refereePickerOpen={refereePickerOpen}
              notifies={notifies}
              notice={notice}
              refereePickerButton={refereePickerButton}
              setStageHeadingRef={setStageHeadingRef}
              setPickerButtonRef={setPickerButtonRef}
              fieldProps={draftValidation.fieldProps}
              renderFieldError={fieldError}
              onApplySavedLine={applySavedLine}
              onApplyLineSuggestion={applyLine}
              onAddRecentApprover={addRecent}
              onNotice={setNotice}
              onEmptyStages={reportEmptyStages}
              onMoveStage={moveStage}
              onRemoveStage={removeStage}
              onChangeStageKind={(key, kind) => updateStage(key, current => ({ ...current, kind }))}
              onRemoveStageApprover={(key, esntlId) => updateStage(key, current => ({ ...current, users: current.users.filter(item => item.esntlId !== esntlId) }))}
              onToggleStagePicker={key => { setNotice(''); setPickerStage(current => current === key ? null : key); }}
              onCloseStagePicker={key => { setPickerStage(null); focusAfterRender(() => pickerButtons.current.get(key)); }}
              onTogglePerson={togglePerson}
              onAddStage={() => { touch(); const key = nextKey.current++; setStages(current => [...current, { key, kind: 'APPROVAL', users: [] }]); focusAfterRender(() => stageHeadings.current.get(key)); }}
              onToggleReferee={toggleReferee}
              onToggleRefereePicker={() => { setNotice(''); setRefereePickerOpen(current => !current); }}
              onCloseRefereePicker={() => { setRefereePickerOpen(false); focusAfterRender(() => refereePickerButton.current); }}
            />
          )}
          {step === 2 && (
            <ApprovalFinalReviewStep
              blockedMessage={blockedMessage}
              refereeBlockedMessage={refereeBlockedMessage}
              docTtl={docTtl}
              taskLabel={taskOptions.find(code => code.dtlCd === taskSeCd)?.dtlCdNm || taskSeCd}
              docCn={docCn}
              form={previewForm(selectedForm, formValues)}
              reqYmd={reqYmd}
              stages={stages}
              absentById={absentById}
              refereeTotal={refereeTotal}
              referees={referees}
              earlierReferees={earlierReferees}
              notifies={notifies}
            />
          )}
          <div className="space-y-2 border-t border-border pt-4">
            {canSaveTemporary && <div className="space-y-1 text-sm">
              {/* 저장 결과·불러온 결과를 알린다. role=status 는 결재선 단계의 안내가 쓰므로 여기서는 live region 만 둔다. */}
              <p aria-live="polite" className="text-foreground">{temporaryNotice}</p>
              {emptyStageCount > 0 && lineStarted && <p className="text-muted-foreground">결재자가 없는 단계는 임시저장하지 않습니다.</p>}
              {temporaryFull && <p className="text-muted-foreground">임시저장은 {TEMPORARY_DRAFT_LIMIT}건까지 둘 수 있습니다. 내용 작성 단계의 ‘임시저장한 기안’ 목록에서 쓰지 않는 임시저장을 지워야 새로 저장할 수 있습니다.</p>}
            </div>}
            <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" onClick={close}>취소</Button>{step > 0 && <Button type="button" variant="outline" onClick={goBack}>이전</Button>}{canSaveTemporary && <Button type="button" variant="outline" disabled={savingTemporary || submitting || deletingDraftSn !== null || temporaryConflict || temporaryFull} aria-busy={savingTemporary || undefined} onClick={() => { void handleSaveTemporary(); }}><Save aria-hidden="true" />{savingTemporary ? '기안 임시저장 중…' : '기안 임시저장'}</Button>}<Button type="submit" disabled={!hasTaskTypes || submitting || deletingDraftSn !== null || needsReview || (step === 2 && (Boolean(blockedMessage) || Boolean(refereeBlockedMessage) || temporaryConflict))} aria-busy={submitting || undefined}>{submitting ? '상신 중…' : step === 2 ? resubmission ? '새 차수로 재상신' : '결재 상신' : '다음'}</Button></div>
          </div>
        </fieldset>
      </form>
    </StandardModal>
  </>;
}
