'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, type BaseSyntheticEvent } from 'react';
import {
  useForm,
  UseFormProps,
  FieldValues,
  FieldError,
  FieldErrors,
  UseFormReturn,
  SubmitErrorHandler,
  SubmitHandler,
  UseFormHandleSubmit,
  Resolver,
  ResolverOptions,
} from 'react-hook-form';
import { useLocale, useTranslations } from 'use-intl';
import { z } from 'zod';
import { extractFieldErrors } from '@/app/actions/actionUtils';
import { catalogKeyOf } from '@/i18n/catalog';
import { contentLang } from '@/i18n/content-lang';
import {
  translateFormText,
  translateZodIssue,
  type RootTranslate,
  type ValidationTranslate,
} from '@/i18n/form-validation-messages';
import { flattenFormErrors, type FlatFormError } from '@/lib/validation/form-errors';

export type FormErrorSource = 'client' | 'server';

export interface AppFormBehavior {
  /** 탭·아코디언·wizard step 등 숨겨진 field를 focus 전에 연다. */
  revealField?: (fieldName: string, source: FormErrorSource) => void | Promise<void>;
  /** 검증 메시지·읽기 안내에 쓸 필드 이름 표. 없으면 필드 이름을 그대로 쓴다. */
  labels?: Readonly<Record<string, string>>;
}

/**
 * `useAppForm` 의 반환 타입.
 *
 * [W1-14 보완] 종전에는 반환 타입이 `UseFormReturn<T>` 이라 `applyServerErrors` 가
 * **타입 표면에 없었다**. 런타임에는 존재하는데 호출하면 TS2339 로 컴파일이 깨졌고,
 * 이 파일의 사용 예시 주석조차 그대로는 컴파일되지 않았다. 소비 호출부가 0건이라
 * `tsc --noEmit` 는 계속 green 이었다 — 그래서 아무도 몰랐다.
 * 헬퍼를 제공하기로 한 결정의 목적은 '후속 폼 배선의 진입점' 이므로, 진입점을 타입에 올린다.
 */
export type AppFormReturn<
  TFieldValues extends FieldValues,
  TTransformedValues extends FieldValues = TFieldValues,
> = UseFormReturn<TFieldValues, unknown, TTransformedValues> & {
  /**
   * 서버가 내려준 필드 오류를 폼에 귀속시킨다.
   * @returns 필드 오류가 있어 처리했으면 `true`. `false` 면 일반 오류이므로 호출부가 토스트 등으로 처리한다.
  */
  applyServerErrors: (error: unknown) => boolean;
  /** field를 안전하게 노출·스크롤·focus한다. target이 없으면 summary로 fallback한다. */
  focusError: (fieldName: string, source?: FormErrorSource) => Promise<boolean>;
};

function isHTMLElement(value: unknown): value is HTMLElement {
  return typeof HTMLElement !== 'undefined' && value instanceof HTMLElement;
}

function isUnavailableTarget(element: HTMLElement): boolean {
  if (
    !element.isConnected
    || (element instanceof HTMLInputElement && element.type === 'hidden')
    || ('disabled' in element && (element as HTMLInputElement).disabled)
    || element.closest('[hidden],[aria-hidden="true"],[inert]')
  ) {
    return true;
  }
  const { display, visibility } = window.getComputedStyle(element);
  return display === 'none' || visibility === 'hidden';
}

function getErrorTarget(
  fieldName: string,
  ref?: unknown,
  includeUnavailable = false,
  scope?: HTMLFormElement | null,
): HTMLElement | null {
  const all = Array.from(
    (scope ?? document).querySelectorAll<HTMLElement>('[name],[data-form-field-name],[data-error-focus]'),
  );
  const candidates = [
    ref,
    ...all.filter((el) => el.getAttribute('name') === fieldName),
    ...all.filter((el) => el.dataset.formFieldName === fieldName),
    ...all.filter((el) => el.dataset.errorFocus === fieldName),
  ];
  return candidates.find(
    (el): el is HTMLElement =>
      isHTMLElement(el)
      && el.isConnected
      && (!scope || scope.contains(el))
      && (includeUnavailable || !isUnavailableTarget(el)),
  ) ?? null;
}

function sortErrorsByDomOrder(errors: FlatFormError[], scope?: HTMLFormElement | null): FlatFormError[] {
  return [...errors].sort((left, right) => {
    const l = getErrorTarget(left.name, left.ref, true, scope);
    const r = getErrorTarget(right.name, right.ref, true, scope);
    if (!l || !r) return l === r ? 0 : l ? -1 : 1;
    const pos = l.compareDocumentPosition(r);
    return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : pos & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
  });
}

function ownerFormFromEvent(event?: BaseSyntheticEvent): HTMLFormElement | null {
  const target = event?.currentTarget;
  return isHTMLElement(target)
    ? (target instanceof HTMLFormElement ? target : target.closest('form'))
    : null;
}

function scopedErrorSummary(scope?: HTMLFormElement | null): HTMLElement | null {
  if (scope) return scope.querySelector<HTMLElement>('[data-form-error-summary="true"]');
  const summaries = document.querySelectorAll<HTMLElement>('[data-form-error-summary="true"]');
  return summaries.length === 1 ? summaries[0] ?? null : null;
}

function getDirectFieldErrors(error: unknown): Record<string, string> | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const { field, fieldErrors, message } = error as {
    field?: unknown;
    fieldErrors?: unknown;
    message?: unknown;
  };
  if (fieldErrors && typeof fieldErrors === 'object' && !Array.isArray(fieldErrors)) {
    const entries = Object.entries(fieldErrors)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0);
    if (entries.length > 0) return Object.fromEntries(entries);
  }
  return typeof field === 'string' && typeof message === 'string' ? { [field]: message } : undefined;
}

function resolveFieldRef<TFieldValues extends FieldValues>(
  fields: ResolverOptions<TFieldValues>['fields'],
  segments: string[],
): FieldError['ref'] {
  let cur: unknown = fields;
  for (const seg of segments) {
    cur = cur && typeof cur === 'object' && Object.hasOwn(cur, seg)
      ? (cur as Record<string, unknown>)[seg]
      : undefined;
  }
  const target = (cur && typeof cur === 'object' ? cur : (fields as Record<string, unknown>)[segments.join('.')]) as
    | { ref?: FieldError['ref']; _f?: { ref?: FieldError['ref'] } }
    | undefined;
  return target && typeof target === 'object' ? (target.ref ?? target._f?.ref) : undefined;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function setNestedFieldError(
  errors: Record<string, unknown>,
  segments: string[],
  code: string,
  message: string,
  ref: FieldError['ref'],
  validateAll: boolean,
) {
  const path = segments.length > 0 ? segments : ['root'];
  let cursor = errors;
  for (let i = 0; i < path.length - 1; i += 1) {
    const seg = path[i];
    if (seg === undefined || UNSAFE_KEYS.has(seg)) return;
    const isIndex = /^\d+$/.test(path[i + 1] ?? '');
    const existing = Object.hasOwn(cursor, seg) ? cursor[seg] : undefined;
    if (!existing || typeof existing !== 'object') {
      cursor[seg] = isIndex ? [] : {};
    } else if (isIndex && !Array.isArray(existing)) {
      cursor[seg] = Object.assign([], existing);
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leaf = path[path.length - 1];
  if (leaf === undefined || UNSAFE_KEYS.has(leaf)) return;
  const current = Object.hasOwn(cursor, leaf) ? (cursor[leaf] as FieldError | undefined) : undefined;
  if (!current || !('type' in current)) {
    const entry: FieldError = {
      type: code,
      message,
      ...(ref !== undefined ? { ref } : {}),
      ...(validateAll ? { types: { [code]: message } } : {}),
    };
    cursor[leaf] = current ? Object.assign(current, entry) : entry;
  } else if (validateAll) {
    const prev = current.types?.[code];
    current.types = {
      ...current.types,
      [code]: prev === undefined
        ? message
        : [...(Array.isArray(prev) ? prev.map(String) : [String(prev)]), message],
    };
  }
}

interface ZodIssueLike {
  code: string;
  path: readonly PropertyKey[];
  message: string;
  origin?: unknown;
  maximum?: unknown;
  minimum?: unknown;
  errors?: readonly (readonly ZodIssueLike[])[];
}

interface RecordedClientIssue {
  readonly segments: readonly string[];
  readonly issue: ZodIssueLike;
}

type FormNamespace = 'form';

interface FormI18nContext {
  readonly locale: string;
  readonly tValidation: ValidationTranslate;
  readonly tForm: ReturnType<typeof useTranslations<FormNamespace>>;
  readonly tRoot: RootTranslate;
  readonly labels?: Readonly<Record<string, string>>;
}

function issueLabelAndMessage(
  issue: ZodIssueLike,
  segments: readonly string[],
  i18n: FormI18nContext,
): string {
  const pathKey = segments.join('.');
  if (segments.length === 0) {
    if (catalogKeyOf(issue.message) !== undefined || (i18n.locale === 'ko' && contentLang(issue.message))) {
      return translateZodIssue(issue, '', i18n.locale, i18n.tValidation, i18n.tRoot);
    }
    return i18n.tValidation('formRoot');
  }
  const label = i18n.labels?.[pathKey] ?? pathKey;
  return translateZodIssue(issue, label, i18n.locale, i18n.tValidation, i18n.tRoot);
}

function currentFieldErrorAt(errors: FieldErrors, path: string): FieldError | undefined {
  let cursor: unknown = errors;
  for (const seg of path.split('.')) {
    if (!cursor || typeof cursor !== 'object') return undefined;
    cursor = Object.hasOwn(cursor, seg) ? (cursor as Record<string, unknown>)[seg] : undefined;
  }
  return cursor && typeof cursor === 'object' && 'type' in cursor ? (cursor as FieldError) : undefined;
}

/**
 * 프로젝트 표준 폼 핸들링 훅
 * - Zod 리졸버 자동 적용
 * - 검증 실패 시 첫 번째 에러 필드로 포커스 및 접근성 live 알림
 * - 서버 필드 오류 귀속(`applyServerErrors`)
 */
export function useAppForm<
  TSchema extends z.ZodType<unknown, FieldValues>,
  TFieldValues extends FieldValues = z.infer<TSchema> & FieldValues,
>(
  schema: TSchema,
  props?: Omit<UseFormProps<TFieldValues, unknown>, 'resolver'>,
  behavior?: AppFormBehavior,
): AppFormReturn<TFieldValues> {
  const locale = useLocale();
  const tValidation = useTranslations('validation');
  const tForm = useTranslations('form');
  const tRoot = useTranslations();
  const i18nRef = useRef<FormI18nContext>({
    locale,
    tValidation,
    tForm,
    tRoot,
    labels: behavior?.labels,
  });
  useLayoutEffect(() => {
    i18nRef.current = { locale, tValidation, tForm, tRoot, labels: behavior?.labels };
  });
  const recordedIssuesRef = useRef<RecordedClientIssue[]>([]);

  const resolver = useCallback<Resolver<TFieldValues, unknown>>(async (values, _context, options) => {
    const parsed = await schema.safeParseAsync(values);
    if (parsed.success) {
      recordedIssuesRef.current = [];
      return { values: parsed.data as TFieldValues, errors: {} };
    }
    const i18n = i18nRef.current;
    const errors: Record<string, unknown> = {};
    const recorded: RecordedClientIssue[] = [];
    const validateAll = options.criteriaMode === 'all';
    const visit = (issues: readonly ZodIssueLike[], prefix: string[]) => {
      for (const issue of issues) {
        const path = [...prefix, ...issue.path.map(String)];
        if (issue.code === 'invalid_union' && Array.isArray(issue.errors) && issue.errors.some((b) => b.length > 0)) {
          for (const branch of issue.errors) visit(branch, path);
          continue;
        }
        recorded.push({ segments: path, issue });
        const message = issueLabelAndMessage(issue, path, i18n);
        setNestedFieldError(
          errors,
          path,
          issue.code,
          message,
          path.length > 0 ? resolveFieldRef(options.fields, path) : undefined,
          validateAll,
        );
      }
    };
    visit(parsed.error.issues as readonly ZodIssueLike[], []);
    recordedIssuesRef.current = recorded;
    return { values: {}, errors: errors as FieldErrors<TFieldValues> };
  }, [schema]);

  const form = useForm<TFieldValues, unknown>({
    ...props,
    // 오류 이동은 아래 공통 navigator가 단독 소유한다. 호출부가 명시적으로 true를 주면 RHF 기본 동작도 허용한다.
    shouldFocusError: props?.shouldFocusError ?? false,
    resolver,
  });

  const prevLocaleRef = useRef(locale);
  const validateAll = props?.criteriaMode === 'all';
  useEffect(() => {
    if (prevLocaleRef.current === locale) return;
    prevLocaleRef.current = locale;
    const i18n: FormI18nContext = { locale, tValidation, tForm, tRoot, labels: behavior?.labels };
    i18nRef.current = i18n;
    const grouped = new Map<string, RecordedClientIssue[]>();
    for (const entry of recordedIssuesRef.current) {
      const pathKey = entry.segments.length > 0 ? entry.segments.join('.') : 'root';
      const list = grouped.get(pathKey);
      if (list) list.push(entry);
      else grouped.set(pathKey, [entry]);
    }
    for (const [pathKey, entries] of grouped) {
      const active = currentFieldErrorAt(form.formState.errors, pathKey);
      if (!active || active.type === 'server') continue;
      const first = entries[0]!;
      const message = issueLabelAndMessage(first.issue, first.segments, i18n);
      let nextTypes: Record<string, string | string[]> | undefined;
      if (validateAll && active.types) {
        nextTypes = {};
        for (const item of entries) {
          const translated = issueLabelAndMessage(item.issue, item.segments, i18n);
          const prev = nextTypes[item.issue.code];
          nextTypes[item.issue.code] = prev === undefined
            ? translated
            : [...(Array.isArray(prev) ? prev : [prev]), translated];
        }
      }
      form.setError(pathKey as never, {
        type: String(active.type ?? first.issue.code),
        message,
        ...(nextTypes ? { types: nextTypes } : {}),
      });
    }
  }, [behavior?.labels, form, locale, tForm, tRoot, tValidation, validateAll]);

  const mountedRef = useRef(true);
  const submitInFlightRef = useRef(false);
  const ownerFormRef = useRef<HTMLFormElement | null>(null);
  const navigationIdRef = useRef(0);
  const announcerRef = useRef<HTMLDivElement | null>(null);
  const announcementFrameRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const announcer = document.createElement('div');
    announcer.className = 'sr-only';
    announcer.dataset.formErrorAnnouncer = 'true';
    announcer.setAttribute('role', 'alert');
    announcer.setAttribute('aria-live', 'assertive');
    announcer.setAttribute('aria-atomic', 'true');
    document.body.appendChild(announcer);
    announcerRef.current = announcer;

    return () => {
      mountedRef.current = false;
      navigationIdRef.current += 1;
      if (announcementFrameRef.current !== null) {
        window.cancelAnimationFrame?.(announcementFrameRef.current);
        announcementFrameRef.current = null;
      }
      announcer.remove();
      if (announcerRef.current === announcer) announcerRef.current = null;
    };
  }, []);

  const clearAnnouncement = () => {
    if (announcementFrameRef.current !== null) {
      window.cancelAnimationFrame?.(announcementFrameRef.current);
      announcementFrameRef.current = null;
    }
    if (announcerRef.current) announcerRef.current.textContent = '';
  };

  const announceErrors = (entries: FlatFormError[]) => {
    clearAnnouncement();
    if (entries.length === 0) return;

    const announce = () => {
      announcementFrameRef.current = null;
      if (!mountedRef.current || !announcerRef.current) return;

      // 같은 form에 시각적 FormErrorSummary가 있으면 그 live region이 단독 발화한다.
      const firstTarget = entries
        .map((entry) => getErrorTarget(entry.name, entry.ref, true, ownerFormRef.current))
        .find((target): target is HTMLElement => target !== null);
      const ownerForm = ownerFormRef.current ?? firstTarget?.closest('form');
      if (ownerForm) ownerFormRef.current = ownerForm;
      const visualSummary = scopedErrorSummary(ownerForm);
      if (!visualSummary) {
        const { tForm: liveForm, labels } = i18nRef.current;
        const details = entries
          .map((e, i) => `${i + 1}. ${labels?.[e.name] ?? e.name}: ${e.message ?? liveForm('fieldFallback')}`)
          .join(' ');
        announcerRef.current.textContent = liveForm('announcerSummary', { count: entries.length, details });
      }
    };

    if (typeof window.requestAnimationFrame === 'function') {
      announcementFrameRef.current = window.requestAnimationFrame(announce);
    } else {
      announce();
    }
  };

  const focusErrorEntry = async (
    entry: FlatFormError,
    source: FormErrorSource = 'client',
  ): Promise<boolean> => {
    const navigationId = ++navigationIdRef.current;
    try {
      await behavior?.revealField?.(entry.name, source);
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      }
      if (!mountedRef.current || navigationId !== navigationIdRef.current) return false;

      const element = getErrorTarget(entry.name, entry.ref, false, ownerFormRef.current);
      if (element) {
        const reduced = typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        element.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
        element.focus({ preventScroll: true });
        return true;
      }

      const summary = scopedErrorSummary(ownerFormRef.current);
      if (summary && !isUnavailableTarget(summary)) {
        summary.focus({ preventScroll: true });
      }
      return false;
    } catch {
      // validation 안내 자체가 폼을 죽여서는 안 된다. 가능한 경우 summary로 복구한다.
      const summary = scopedErrorSummary(ownerFormRef.current);
      try {
        summary?.focus({ preventScroll: true });
      } catch {
        // summary까지 사라진 unmount race도 사용자 작업을 예외로 중단시키지 않는다.
      }
      return false;
    }
  };

  const focusError = (fieldName: string, source: FormErrorSource = 'client') =>
    focusErrorEntry({ name: fieldName }, source);

  const focusFirstError = (entries: FlatFormError[], source: FormErrorSource) => {
    const fieldErrors = entries.filter(
      (entry) => entry.name !== 'root' && !entry.name.startsWith('root.'),
    );
    // root-only 오류도 summary 발화 지점으로 이동해야 한다.
    const first = sortErrorsByDomOrder(fieldErrors, ownerFormRef.current)[0] ?? entries[0];
    return first ? focusErrorEntry(first, source) : Promise.resolve(false);
  };

  const originalHandleSubmit = form.handleSubmit;

  const enhancedHandleSubmit: UseFormHandleSubmit<TFieldValues> = <TResult>(
    onValid: SubmitHandler<TFieldValues, TResult>,
    onInvalid?: SubmitErrorHandler<TFieldValues>,
  ) => {
    const customOnInvalid: SubmitErrorHandler<TFieldValues> = (errors, event) => {
      const errorEntries = flattenFormErrors(errors);
      ownerFormRef.current = ownerFormFromEvent(event)
        ?? errorEntries
          .map((entry) => getErrorTarget(entry.name, entry.ref, true)?.closest('form'))
          .find((owner): owner is HTMLFormElement => owner instanceof HTMLFormElement)
        ?? ownerFormRef.current;
      if (errorEntries.length > 0) {
        announceErrors(errorEntries);
        void focusFirstError(errorEntries, 'client');
      }

      return onInvalid?.(errors, event);
    };

    const submit = originalHandleSubmit((values, event) => {
      clearAnnouncement();
      return onValid(values, event);
    }, customOnInvalid) as (event?: BaseSyntheticEvent) => Promise<Awaited<TResult> | undefined>;

    return (event) => {
      // formState.isSubmitting은 React 렌더 뒤 갱신되므로 같은 tick의 두 번째
      // submit을 막지 못한다. 검증 시작 전에 ref를 선점해 write 경계를 직렬화한다.
      if (submitInFlightRef.current) {
        // React onSubmit 반환값은 브라우저의 기본 submit을 취소하지 않는다.
        // 잠금에 걸린 같은 tick의 native submit도 페이지 이동 없이 소비해야 한다.
        event?.preventDefault?.();
        return Promise.resolve(undefined as Awaited<TResult> | undefined);
      }
      ownerFormRef.current = ownerFormFromEvent(event) ?? ownerFormRef.current;
      submitInFlightRef.current = true;
      return submit(event).finally(() => {
        submitInFlightRef.current = false;
      });
    };
  };

  // [W1-14] 서버 검증 오류를 폼 필드에 귀속시킨다.
  //   백엔드가 필드 정보를 내려주기 전까지는 이 연결 자체가 불가능했다(오류가 한 문장으로 뭉개져 있었다).
  //   저장소 전체에 react-hook-form 의 setError 호출부가 0건이라, 이것이 그 진입점이 된다.
  //
  //   사용 예: catch (e) { if (!form.applyServerErrors(e)) showGeneralError(); }
  //   반환값이 false 면 필드 오류가 아니므로 호출부가 일반 오류로 처리하면 된다.
  const applyServerErrors = (error: unknown): boolean => {
    const fieldErrors = extractFieldErrors(error) ?? getDirectFieldErrors(error);
    if (!fieldErrors) {
      return false;
    }

    const { tValidation: liveValidation, tRoot: liveRoot } = i18nRef.current;
    const entries = Object.entries(fieldErrors).map(
      ([field, message]) => [field, translateFormText(message, liveValidation, liveRoot)] as const,
    );
    for (const [field, message] of entries) {
      // type:'server' 로 표시해 클라이언트 재검증 시 자동으로 걷히게 한다.
      form.setError(field as never, { type: 'server', message });
    }

    // 첫 오류 필드로 포커스를 옮긴다 — 위 검증 실패 경로와 같은 거동을 유지한다.
    const errorEntries = entries.map(([name, message]) => ({ name, message }));
    announceErrors(errorEntries);
    void focusFirstError(errorEntries, 'server');
    return true;
  };

  return {
    ...form,
    handleSubmit: enhancedHandleSubmit,
    applyServerErrors,
    focusError,
  };
}
