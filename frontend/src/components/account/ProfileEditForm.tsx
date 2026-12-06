'use client';

import { useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { z } from 'zod';
import { catalogKey } from '@/i18n/catalog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormErrorSummary } from '@/components/ui/form-error-summary';
import { useManualFormValidation } from '@/hooks/useManualFormValidation';
import { useToast } from '@/app/components/ui/toast';
import { extractErrorMessage, extractFieldErrors } from '@/app/actions/actionUtils';
import { UserSelfProfileUpdateRequestSchema } from '@/types/generated-zod/user';
import type { components } from '@/types/generated-api';

type SelfProfileUpdate = components['schemas']['UserSelfProfileUpdateRequest'];

/** 서버가 이 경계에서 받는 선택 필드. `userNm` 은 필수라 항상 따로 싣는다. */
const OPTIONAL_KEYS = [
  'emplNo',
  'ofcpsNm',
  'emlAddr',
  'mblTelno',
  'officeTelno',
  'areaNo',
  'middleTelno',
  'endTelno',
  'faxNo',
  'zip',
  'homeAddr',
  'daddr',
] as const;

type OptionalKey = (typeof OPTIONAL_KEYS)[number];
type FormValues = { userNm: string } & Record<OptionalKey, string>;

export const profileEditSchema = UserSelfProfileUpdateRequestSchema.omit({ version: true }).extend({
  userNm: z
    .string()
    .min(1, catalogKey('account.profileNameRequired'))
    .superRefine((value, ctx) => {
      if (!UserSelfProfileUpdateRequestSchema.shape.userNm.safeParse(value).success) {
        ctx.addIssue({ code: 'custom', message: catalogKey('account.profileNamePattern') });
      }
    }),
});

export interface ProfileEditFormProps {
  /** 서버가 내려준 현재 값. 여기 없는 필드는 서버에서 null(미설정)이다. */
  initialValues: Partial<FormValues>;
  /** 프로필 편집 버전(V2_156) — 내 정보 조회가 준 값. 저장 요청에 그대로 싣는다(다르면 409). */
  editVersion?: number;
  /** 서버 호출은 부모가 소유한다. 실패는 그대로 throw 해야 이 폼이 필드 오류·안내를 처리한다. */
  onSubmit: (patch: SelfProfileUpdate) => Promise<void>;
  onCancel: () => void;
  /** 이 폼의 저장이 진행 중 */
  isPending?: boolean;
}

function toFormValues(initial: Partial<FormValues>): FormValues {
  const values = { userNm: initial.userNm ?? '' } as FormValues;
  for (const key of OPTIONAL_KEYS) values[key] = initial[key] ?? '';
  return values;
}

/**
 * 내 프로필 수정.
 *
 * <p>[2026-09-08] 서버는 `PUT /api/v1/users/me` 와 `userService.updateMe` 를 갖췄는데
 * <b>호출부가 0건</b>이었다(operation-consumer-census 축 2 실측). 사용자는 전화번호 한 칸을
 * 고치려 해도 관리자에게 부탁하는 길밖에 없었다.
 *
 * <p><b>⚠ 바꾼 필드만 보낸다.</b> `UserService.updateUser` 는 <code>null = 보내지 않음</code>으로
 * 보아 기존 값을 유지하고 <code>""</code> 는 '지움' 으로 반영하는 <b>부분 수정</b> 계약이다
 * (2026-08-12 결함 수정 — 관리자 폼이 12필드를 null 로 덮어써 주소·연락처가 통째로 날아가던 것을
 * 막은 규칙). 전 필드를 늘 실어 보내면 서버가 응답에서 생략한 null 필드가 전부 ""(지움)로
 * 바뀌므로, 여기서는 <b>초기값과 달라진 필드만</b> 싣는다. 설문 수정이 전체 치환
 * 계약이라 왕복이 필요했던 것과 정확히 반대다 — 같은 저장소 안에서도 계약이 다르다.
 *
 * <p>소속 그룹·부서·기관은 이 경계가 역직렬화하지 않는다(`UserSelfProfileUpdateRequest` 의
 * `@JsonIgnoreProperties`) — 관리자 소유 필드라 폼에도 두지 않고 그 사실을 화면이 말한다.
 */
const PROFILE_FIELD_KEYS: readonly (keyof FormValues)[] = ['userNm', ...OPTIONAL_KEYS];

export function ProfileEditForm({ initialValues, editVersion, onSubmit, onCancel, isPending = false }: ProfileEditFormProps) {
  const t = useTranslations('account');
  const tCommon = useTranslations('common');
  const { toast } = useToast();
  const labels = useMemo<Record<keyof FormValues, string>>(() => ({
    userNm: t('labelUserNm'),
    emplNo: t('labelEmplNo'),
    ofcpsNm: t('labelOfcpsNm'),
    emlAddr: t('labelEmlAddr'),
    mblTelno: t('labelMblTelno'),
    officeTelno: t('labelOfficeTelno'),
    areaNo: t('labelAreaNo'),
    middleTelno: t('labelMiddleTelno'),
    endTelno: t('labelEndTelno'),
    faxNo: t('labelFaxNo'),
    zip: t('labelZip'),
    homeAddr: t('labelHomeAddr'),
    daddr: t('labelDaddr'),
  }), [t]);
  const initial = useMemo(() => toFormValues(initialValues), [initialValues]);
  const [values, setValues] = useState<FormValues>(initial);
  const submitPendingRef = useRef(false);
  const [isSubmitPending, setSubmitPending] = useState(false);

  const validation = useManualFormValidation(profileEditSchema, {
    labels,
    // 13필드라 ref 를 13개 두는 대신 렌더가 부여한 id 로 찾는다 — 포커스 이동은 제출 이후
    // 이벤트 시점이라 그때 DOM 이 이미 있다.
    focusTargets: Object.fromEntries(
      PROFILE_FIELD_KEYS.map((key) => [
        key,
        () => document.getElementById(`account-profile-${key}`) as HTMLInputElement | null,
      ]),
    ),
  });

  const isBusy = isPending || isSubmitPending;

  const setValue = (key: keyof FormValues, value: string) => {
    validation.clearError(key);
    setValues((previous) => ({ ...previous, [key]: value }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitPendingRef.current || isBusy) return;

    const validated = validation.validate(values);
    if (!validated) return;

    // [V2_156] 연 때의 편집 버전이 없으면 저장하지 않는다 — 서버가 400 으로 거부하고, 다시 열면 최신 값을 읽는다.
    if (editVersion === undefined) {
      toast(t('profileVersionMissing'), 'error');
      return;
    }
    // 이름은 서버 필수(@NotBlank)라 늘 싣고, 나머지는 초기값과 달라진 것만 싣는다. 편집 버전은 늘 싣는다.
    const patch: SelfProfileUpdate = { userNm: validated.userNm, version: editVersion };
    for (const key of OPTIONAL_KEYS) {
      if (values[key] !== initial[key]) patch[key] = values[key];
    }

    submitPendingRef.current = true;
    setSubmitPending(true);
    try {
      await onSubmit(patch);
    } catch (error: unknown) {
      const fieldErrors = extractFieldErrors(error);
      if (fieldErrors) validation.setFormErrors(fieldErrors);
      else toast(extractErrorMessage(error, t('profileSaveFailed')), 'error');
    } finally {
      submitPendingRef.current = false;
      setSubmitPending(false);
    }
  };

  const renderField = (key: keyof FormValues, options?: { type?: string; maxLength?: number; autoComplete?: string }) => (
    <div className="space-y-2">
      <label htmlFor={`account-profile-${key}`} className="text-sm font-semibold text-foreground">
        {labels[key]}
        {key === 'userNm' ? <span className="ml-1 text-destructive-emphasis">*</span> : null}
      </label>
      <Input
        {...validation.fieldProps(key)}
        id={`account-profile-${key}`}
        type={options?.type ?? 'text'}
        maxLength={options?.maxLength}
        autoComplete={options?.autoComplete}
        value={values[key]}
        onChange={(event) => setValue(key, event.target.value)}
        disabled={isBusy}
      />
      {validation.errors[key] ? (
        <p {...validation.messageProps(key)} className="text-xs font-bold text-destructive-emphasis" />
      ) : null}
    </div>
  );

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-5" aria-label={t('profileFormLabel')}>
      <FormErrorSummary errors={validation.errors} labels={labels} onNavigate={validation.focusError} />

      <div className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
        {t('profileScopeNote')}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {renderField('userNm', { maxLength: 50, autoComplete: 'name' })}
        {renderField('emplNo', { maxLength: 20 })}
        {renderField('ofcpsNm', { maxLength: 300 })}
        {renderField('emlAddr', { type: 'email', maxLength: 50, autoComplete: 'email' })}
        {renderField('mblTelno', { maxLength: 11, autoComplete: 'tel' })}
        {renderField('officeTelno', { maxLength: 20 })}
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold text-foreground">{t('profileHomePhoneLegend')}</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          {renderField('areaNo', { maxLength: 4 })}
          {renderField('middleTelno', { maxLength: 4 })}
          {renderField('endTelno', { maxLength: 4 })}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        {renderField('faxNo', { maxLength: 11 })}
        {renderField('zip', { maxLength: 5, autoComplete: 'postal-code' })}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {renderField('homeAddr', { maxLength: 200, autoComplete: 'street-address' })}
        {renderField('daddr', { maxLength: 200 })}
      </div>

      <div className="flex gap-3 pt-1">
        <Button type="button" variant="outline" className="flex-1" onClick={onCancel} disabled={isBusy}>
          {tCommon('cancel')}
        </Button>
        <Button type="submit" className="flex-[2]" disabled={isBusy} aria-busy={isBusy || undefined}>
          {isBusy ? t('profileSaving') : t('profileSave')}
        </Button>
      </div>
    </form>
  );
}
