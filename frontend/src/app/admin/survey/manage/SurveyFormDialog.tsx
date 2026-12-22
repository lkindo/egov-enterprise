'use client';

import { useRef, useState } from 'react';
import { formatYmdDash } from '@/lib/date-format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StandardModal } from '@/app/components/ui/standard-modal';
import { useToast } from '@/app/components/ui/toast';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { FormErrorSummary } from '@/components/ui/form';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useDirtyCloseGuard } from '@/hooks/useDirtyCloseGuard';
import { createPoll, pollUserService } from '@/services/business/user/poll/PollUserService';
import type { OnlinePollManageVO, OnlinePollItemVO } from '@/types/business/poll';
import { fromDateInputValue } from '@/lib/format-date';
import { pollFormSchema } from './poll-form-validation';
import { useAuth } from '@/contexts/AuthContext';
import { canManagePoll } from '../poll-permissions';
import { isConflictError } from '@/lib/query/list-query-defaults';
import { failureMessage } from '@/lib/safe-error-log';

/** 오류 요약 라벨 — 종전 등록·수정 화면과 같은 문구를 쓴다. */
const pollValidationLabels = {
  pollNm: '설문명',
  pollBgngYmd: '시작일',
  pollEndYmd: '종료일',
  pollKndCd: '설문 유형',
  pollDsuseYn: '진행 상태',
};

export interface SurveyFormInitialValues {
  pollNm: string;
  /** 유형을 묻지 않는 화면(kindFixed)은 서버가 준 값을 그대로 넘긴다 — 비어 있을 수 있다. */
  pollKndCd?: string | null;
  pollDsuseYn: string;
  beginDate?: Date;
  endDate?: Date;
  version?: number;
  pollArticles?: OnlinePollItemVO[];
}

/** 집계가 가려졌거나 항목 번호가 누락된 응답으로 기존 항목을 덮어쓰지 않는다. */
function initialChoices(items?: OnlinePollItemVO[]) {
  if (!items?.length || !items.every(item => item.pollIemCo === 0 && item.pollArtclSn != null)) return [];
  return items.map(({ pollArtclSn, pollArtclNm }) => ({ key: String(pollArtclSn), pollArtclSn, pollArtclNm }));
}

/**
 * 등록과 수정은 목록의 검색·쪽 상태를 보존하는 모달에서 처리한다(업무 화면 문법 §A3-1).
 * 항목별 득표를 읽는 상세 화면은 독립된 라우트로 유지한다.
 */
export function SurveyFormDialog({
  isOpen,
  mode,
  pollSn,
  initialValues,
  kindFixed = false,
  onClose,
  onSaved,
  onConflict,
}: {
  isOpen: boolean;
  mode: 'create' | 'edit';
  pollSn?: number;
  initialValues?: SurveyFormInitialValues;
  /**
   * 유형을 묻지 않고 받은 값 그대로 돌려보낸다. 온라인 투표 관리 화면이 쓴다 — 그 화면의 유형 코드는 아래 선택지(001·002)에
   * 없어, 선택지를 보이면 이름을 고치다 온라인 투표가 여론조사로 바뀌어 다른 관리 화면의 목록으로 넘어간다.
   */
  kindFixed?: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** 수정이 409 로 거절됐을 때 — 여는 화면이 목록을 다시 읽는다. */
  onConflict?: () => void;
}) {
  const { success, error: toastError } = useToast();
  const isEdit = mode === 'edit';
  const { user } = useAuth();
  const canSave = canManagePoll(user, isEdit ? 'POLL_UPDATE' : 'POLL_CREATE');

  const [formData, setFormData] = useState<OnlinePollManageVO>({
    pollNm: initialValues?.pollNm ?? '',
    pollBgngYmd: '',
    pollEndYmd: '',
    pollKndCd: initialValues?.pollKndCd ?? '001',
    pollDsuseYn: initialValues?.pollDsuseYn ?? 'N',
  });
  // 날짜 칸 값('yyyy-MM-dd')을 그대로 들고 저장할 때만 'yyyyMMdd' 로 바꾼다 — 입력 중에 바꿔 되돌린 값이 칸 값과 다르면 React 가 칸을 덮어쓴다.
  const initialBeginDate = initialValues?.beginDate ? formatYmdDash(initialValues.beginDate) : '';
  const initialEndDate = initialValues?.endDate ? formatYmdDash(initialValues.endDate) : '';
  const [beginDate, setBeginDate] = useState(initialBeginDate);
  const [endDate, setEndDate] = useState(initialEndDate);
  // 일부 구간만 채운 날짜 칸은 value 가 '' 라 위 문자열 비교로는 손대지 않은 칸과 같다 — 칸이 알리는 badInput 으로 입력 중임을 안다.
  // 구간을 다 지우면 badInput 이 거짓으로 돌아와 확인 없이 닫힌다.
  const [partialDates, setPartialDates] = useState({ begin: false, end: false });
  const trackPartialDate = (key: 'begin' | 'end', input: HTMLInputElement) => {
    const badInput = input.validity.badInput;
    setPartialDates((prev) => (prev[key] === badInput ? prev : { ...prev, [key]: badInput }));
  };
  const [choices, setChoices] = useState(() => initialChoices(isEdit && !kindFixed && canSave ? initialValues?.pollArticles : undefined));
  const [choiceValidationVisible, setChoiceValidationVisible] = useState(false);
  const nextChoice = useRef(0);
  const choicesChanged = choices.length > 0 && (choices.length !== initialValues?.pollArticles?.length
    || choices.some(({ pollArtclSn, pollArtclNm }, i) => {
      const original = initialValues?.pollArticles?.[i];
      return pollArtclSn !== original?.pollArtclSn || pollArtclNm !== original?.pollArtclNm;
    }));
  const names = choices.map(choice => choice.pollArtclNm.trim());
  const choiceError = !choicesChanged ? '' : names.length < 2 ? '선택지를 두 개 이상 입력해 주세요.'
    : names.some(name => !name) ? '빈 선택지를 채우거나 삭제해 주세요.'
    : new Set(names).size !== names.length ? '선택지 이름이 중복됩니다.' : '';
  const [isSaving, setIsSaving] = useState(false);
  const savingRef = useRef(false);
  const validation = useManualFormValidation(pollFormSchema, { labels: pollValidationLabels });

  const dirty = formData.pollNm !== (initialValues?.pollNm ?? '')
    || formData.pollKndCd !== (initialValues?.pollKndCd ?? '001')
    || formData.pollDsuseYn !== (initialValues?.pollDsuseYn ?? 'N')
    || beginDate !== initialBeginDate
    || endDate !== initialEndDate
    || partialDates.begin
    || partialDates.end
    || choicesChanged;

  const closeAndReset = () => {
    validation.setFormErrors({}, false);
    onClose();
  };
  const requestClose = useDirtyCloseGuard(dirty, closeAndReset);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // 저장 버튼이 없어도 설문명 칸의 Enter 는 폼을 제출한다 — 권한이 없으면 보내지 않는다.
    if (savingRef.current || !canSave) return;
    // 저장 포맷은 'yyyyMMdd' 8자다 — 컬럼 varchar(8)/DTO @Size(max = 8) 이라 10자는 100% 400 이다.
    const validated = validation.validate({
      ...formData,
      // 유형을 묻지 않는 수정은 유형 칸을 검증하지 않는다(통과하는 자리 값을 넣는다) — 보이지 않는 칸의 오류는 사용자가 고칠 수 없다.
      // 자리 값은 저장 본문에 실리지 않는다 — 아래에서 받은 값으로 덮는다.
      ...(kindFixed && isEdit ? { pollKndCd: '001' } : {}),
      pollBgngYmd: fromDateInputValue(beginDate),
      pollEndYmd: fromDateInputValue(endDate),
    });
    if (!validated || choiceError) {
      if (choiceError) setChoiceValidationVisible(true);
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    try {
      if (isEdit) {
        if (pollSn === undefined) throw new Error('설문 일련번호를 확인할 수 없습니다.');
        await pollUserService.updatePoll({
          ...formData,
          ...validated,
          // 유형을 묻지 않는 화면은 받은 값을 그대로 돌려보낸다 — 비어 있던 유형은 비운 채로, 공백이 섞인 유형은 글자 그대로.
          // 이름을 고쳤다고 유형이 바뀌면 안 된다.
          ...(kindFixed ? { pollKndCd: initialValues?.pollKndCd ?? undefined } : {}),
          pollSn,
          ...(choicesChanged ? { pollArticles: choices.map(({ pollArtclSn, pollArtclNm }) => ({
            ...(pollArtclSn != null ? { pollArtclSn } : {}),
            pollArtclNm: pollArtclNm.trim(),
          })) } : {}),
          ...(initialValues?.version !== undefined ? { version: initialValues.version } : {}),
        });
        success('설문 정보를 저장했습니다.');
      } else {
        // 등록은 기본 선택지로 시작한다.
        const payload = {
          ...formData,
          ...validated,
          pollArticles: [
            { pollArtclNm: '매우 만족' },
            { pollArtclNm: '만족' },
            { pollArtclNm: '보통' },
            { pollArtclNm: '불만족' },
          ],
        };
        await createPoll(payload);
        success('설문이 등록되었습니다.');
      }
      validation.setFormErrors({}, false);
      onClose();
      onSaved();
    } catch (error) {
      const fieldErrors = extractFieldErrors(error);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else if (isEdit && isConflictError(error)) {
        // 409 는 다시 눌러도 같은 거절이다 — 이 창이 쥔 버전은 낡은 채로 둔다(받아 오면 남의 수정을 덮는다). 서버가 말한 이유를
        // 보이고, 여는 화면이 목록을 다시 읽어 닫았다 다시 열면 최신 내용이 뜨게 한다.
        toastError(failureMessage(error, '설문 저장에 실패했습니다. 입력 내용은 유지됩니다.'));
        onConflict?.();
      } else {
        toastError(isEdit
          ? '설문 저장에 실패했습니다. 입력 내용은 유지됩니다.'
          : '설문을 등록하지 못했습니다. 입력 내용은 유지됩니다. 잠시 후 다시 시도해 주세요.');
      }
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const datePicker = (
    label: string,
    value: string,
    onChange: (next: string) => void,
    field: 'pollBgngYmd' | 'pollEndYmd',
    testId: string,
    partialKey: 'begin' | 'end',
  ) => (
    <div className="space-y-2">
      <Label htmlFor={field}>
        {label} <span className="text-destructive-emphasis">*</span>
      </Label>
      <Input
        id={field}
        type="date"
        data-testid={testId}
        {...validation.fieldProps(field)}
        value={value}
        onChange={(e) => {
          validation.clearError(field);
          onChange(e.target.value);
          trackPartialDate(partialKey, e.currentTarget);
        }}
        onKeyUp={(e) => trackPartialDate(partialKey, e.currentTarget)}
        onBlur={(e) => trackPartialDate(partialKey, e.currentTarget)}
        required
      />
      {validation.errors[field] ? (
        <p {...validation.messageProps(field)} className="text-xs font-bold text-destructive-emphasis" />
      ) : null}
    </div>
  );

  return (
    <StandardModal
      isOpen={isOpen}
      onClose={requestClose}
      title={isEdit ? '설문 수정' : '설문 등록'}
      maxWidth="2xl"
      closeDisabled={isSaving}
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <FormErrorSummary
          errors={validation.errors}
          labels={pollValidationLabels}
          onNavigate={(name) => { validation.focusError(name); }}
        />

        {/* maxLength 100 — 서버가 그 길이에서 조용히 자른다(OnlinePollService#updatePoll). */}
        <div className="space-y-2">
          <Label htmlFor="pollNm">설문명 (필수)</Label>
          <Input
            id="pollNm"
            {...validation.fieldProps('pollNm')}
            value={formData.pollNm}
            onChange={(e) => {
              validation.clearError('pollNm');
              setFormData({ ...formData, pollNm: e.target.value });
            }}
            placeholder="설문 제목을 입력하세요."
            data-testid="poll-name-input"
            maxLength={100}
            required
            autoFocus
          />
          {validation.errors.pollNm ? (
            <p {...validation.messageProps('pollNm')} className="text-xs font-bold text-destructive-emphasis" />
          ) : null}
        </div>

        <div className="grid gap-6 sm:grid-cols-2">
          {datePicker('시작일', beginDate, setBeginDate, 'pollBgngYmd', 'poll-begin-date', 'begin')}
          {datePicker('종료일', endDate, setEndDate, 'pollEndYmd', 'poll-end-date', 'end')}
        </div>

        {/*
          설문 유형은 종전 전용 등록 페이지가 갖고 있던 컨트롤이다(SurveyManageCreateClient).
          모달 이행에서 빠지면서 새 설문이 전부 001(일반 설문)로 굳었다 — 되돌린다.
        */}
        {kindFixed ? null : (
        <div className="space-y-2">
          <Label htmlFor="poll-knd-cd">설문 유형</Label>
          <Select
            value={formData.pollKndCd}
            onValueChange={(value) => {
              validation.clearError('pollKndCd');
              setFormData({ ...formData, pollKndCd: value });
            }}
          >
            <SelectTrigger
              id="poll-knd-cd"
              {...validation.fieldProps('pollKndCd')}
              data-testid="poll-knd-cd-trigger"
            >
              <SelectValue placeholder="유형 선택" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="001">일반 설문</SelectItem>
              <SelectItem value="002">투표</SelectItem>
            </SelectContent>
          </Select>
          {validation.errors.pollKndCd ? (
            <p {...validation.messageProps('pollKndCd')} className="text-xs font-bold text-destructive-emphasis" />
          ) : null}
        </div>
        )}

        {/*
          진행 상태는 **수정에서만** 묻는다 — 새로 만드는 설문을 폐기 상태로 두는 것은 의미가 없고,
          종전 등록 페이지에도 이 컨트롤이 없었다.
          ⚠ 이 값이 이 모달에 없으면 안 된다 — updatePoll 은 전체 치환이라, 다른 이유로 수정하는 순간
          폐기된 설문이 조용히 다시 열린다. 서버는 이 값을 실제로 집행한다(OnlinePollService#vote).
        */}
        {isEdit ? (
          <div className="space-y-2">
            <Label htmlFor="poll-dsuse-yn">진행 상태</Label>
            <Select
              value={formData.pollDsuseYn}
              onValueChange={(value) => {
                validation.clearError('pollDsuseYn');
                setFormData({ ...formData, pollDsuseYn: value });
              }}
            >
              <SelectTrigger
                id="poll-dsuse-yn"
                {...validation.fieldProps('pollDsuseYn')}
                data-testid="poll-dsuse-yn-trigger"
              >
                <SelectValue placeholder="상태 선택" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="N">진행 중</SelectItem>
                <SelectItem value="Y">폐기(투표 중지)</SelectItem>
              </SelectContent>
            </Select>
            <p className="px-1 text-xs text-muted-foreground">
              폐기하면 새 투표를 받지 않습니다. 이미 모인 결과는 그대로 남고 언제든 되돌릴 수 있습니다.
            </p>
            {validation.errors.pollDsuseYn ? (
              <p {...validation.messageProps('pollDsuseYn')} className="text-xs font-bold text-destructive-emphasis" />
            ) : null}
          </div>
        ) : null}

        {choices.length > 0 && (
          <fieldset className="space-y-3" disabled={isSaving || !canSave}>
            <legend className="font-semibold">응답 선택지</legend>
            <p className="text-sm text-muted-foreground">첫 응답 전까지 수정할 수 있습니다. 기존 선택지는 하나 이상 남겨 주세요.</p>
            {choices.map((choice, index) => (
              <div key={choice.key} className="flex items-center gap-2">
                <Label htmlFor={`choice-${choice.key}`} className="shrink-0">선택지 {index + 1}</Label>
                <Input
                  id={`choice-${choice.key}`}
                  value={choice.pollArtclNm}
                  maxLength={100}
                  required
                  onChange={event => {
                    const pollArtclNm = event.target.value;
                    setChoices(prev => prev.map(item => item.key === choice.key ? { ...item, pollArtclNm } : item));
                  }}
                  onBlur={() => setChoiceValidationVisible(true)}
                />
                <Button type="button" variant="outline" aria-label={`선택지 ${index + 1} 삭제`}
                  disabled={choices.length <= 2 || !choices.some(item => item !== choice && item.pollArtclSn != null)}
                  onClick={() => setChoices(prev => prev.filter(item => item.key !== choice.key))}>
                  삭제
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" onClick={() => {
              const key = `new-${nextChoice.current++}`;
              setChoices(prev => [...prev, { key, pollArtclSn: undefined, pollArtclNm: '' }]);
            }}>선택지 추가</Button>
            {choiceError && choiceValidationVisible && <p role="alert" className="text-sm text-destructive-emphasis">{choiceError}</p>}
          </fieldset>
        )}
        {!isEdit && (
          <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
            기본 응답 선택지는 매우 만족·만족·보통·불만족입니다. 등록 후 첫 응답 전까지 상세 화면에서 변경할 수 있습니다.
          </p>
        )}

        {/* 제출 버튼은 form **안**에 둔다 — 폼 계약이 `submit.closest('form')` 으로 form 을 찾는다. */}
        <div className="flex justify-end gap-3 pt-2">
          <Button type="button" variant="outline" onClick={requestClose} disabled={isSaving}>
            취소
          </Button>
          {canSave ? (
          <Button type="submit" data-testid="poll-submit-button" disabled={isSaving} aria-busy={isSaving}>
            {isSaving ? (isEdit ? '설문 수정 중…' : '설문 등록 중…') : isEdit ? '설문 수정' : '설문 등록'}
          </Button>
          ) : (
            <p role="status" className="self-center text-sm text-muted-foreground">
              {isEdit ? '설문을 수정할 권한이 없습니다.' : '설문을 등록할 권한이 없습니다.'}
            </p>
          )}
        </div>
      </form>
    </StandardModal>
  );
}
