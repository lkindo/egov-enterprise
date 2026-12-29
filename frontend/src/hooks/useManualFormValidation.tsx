'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { useLocale, useTranslations } from 'use-intl';
import {
  translateFormText as textMessage,
  translateZodIssue as issueMessage,
} from '@/i18n/form-validation-messages';

export type ManualFormErrors = Record<string, string>;

type FocusTarget = string | (() => HTMLElement | null);

type ManualFormValidationOptions = {
  focusTargets?: Record<string, FocusTarget>;
  labels?: Record<string, string>;
  /** 같은 name을 쓰는 폼이 한 화면에 여러 개일 때 탐색 범위를 고정한다. */
  form?: () => HTMLFormElement | null;
};

/**
 * 필드 오류의 원인 — 문장이 아니라 원인을 저장하고 그릴 때 그 순간의 로케일로 바꾼다(ADR-0063). 로케일을 바꾸면 이미 보이는 오류도 새
 * 언어로 다시 그려진다.
 */
type ErrorSource =
  | { readonly issue: z.core.$ZodIssue }
  | { readonly text: string }
  | { readonly root: true };
type ErrorSources = Record<string, ErrorSource>;

const NO_ERROR_SOURCES: ErrorSources = Object.freeze({}) as ErrorSources;

function errorId(namespace: string, name: string) {
  const fieldId = `${name.replace(/[^A-Za-z0-9_-]/g, '-')}-error`;
  return namespace ? `${namespace}-${fieldId}` : fieldId;
}

/** 잠긴 입력칸이 풀리기를 기다리는 화면 갱신 횟수. 60Hz 에서 약 0.5초다. */
const LOCKED_TARGET_FRAMES = 30;

/** 오류가 난 칸이 화면에 있지만 잠겨 있는가. 저장이 실패한 직후에는 저장 중의 잠금이 아직 풀리지 않았을 수 있다. */
function isLockedTarget(name: string, configured?: FocusTarget, scope?: HTMLFormElement | null): boolean {
  if (typeof configured === 'function') return configured()?.matches(':disabled') ?? false;
  const lookup = configured ?? name;
  return Array.from((scope ?? document).querySelectorAll<HTMLElement>('[name]:disabled, [id]:disabled'))
    .some((candidate) => candidate.getAttribute('name') === lookup || candidate.id === lookup);
}

function isUsableTarget(element: HTMLElement | null): element is HTMLElement {
  if (!element || !element.isConnected) return false;
  if (element.matches(':disabled,[hidden],[aria-hidden="true"]')) return false;
  if (element.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function targetFor(
  name: string,
  configured?: FocusTarget,
  scope?: HTMLFormElement | null,
): HTMLElement | null {
  if (typeof configured === 'function') return configured();
  const lookup = configured ?? name;
  const root: ParentNode = scope ?? document;
  const named = root.querySelectorAll<HTMLElement>('[name]');
  for (const candidate of named) {
    if (candidate.getAttribute('name') === lookup && isUsableTarget(candidate)) return candidate;
  }
  const byId = scope
    ? Array.from(scope.querySelectorAll<HTMLElement>('[id]'))
      .find((candidate) => candidate.id === lookup) ?? null
    : document.getElementById(lookup);
  return byId instanceof HTMLElement && isUsableTarget(byId) ? byId : null;
}

function activeOwnerForm(): HTMLFormElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement ? active.closest('form') : null;
}

function configuredOwnerForm(getForm?: () => HTMLFormElement | null): HTMLFormElement | null {
  try {
    return getForm?.() ?? null;
  } catch {
    return null;
  }
}

function prefersReducedMotion() {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function schedule(callback: () => void) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
  return window.setTimeout(callback, 0);
}

function cancelScheduled(handle: number) {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else window.clearTimeout(handle);
}

/**
 * RHF 도입이 과도한 작은 버튼 기반 입력 화면용 검증 어댑터.
 * Zod 오류를 필드에 연결하고 첫 오류로 이동하며, 검증 실패를 예외로 던지지 않는다.
 */
export function useManualFormValidation<TSchema extends z.ZodType>(
  schema: TSchema,
  options: ManualFormValidationOptions = {},
) {
  const [sources, setSources] = useState<ErrorSources>(NO_ERROR_SOURCES);
  const t = useTranslations('validation');
  const tRoot = useTranslations();
  const locale = useLocale();
  const generatedNamespace = `manual-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  // 기존 Standard FormField는 <name>-error ID를 소유한다. 명시적 form scope를
  // 쓰는 다중 폼만 인스턴스 namespace를 적용해 기존 소비자 연결을 보존한다.
  const errorNamespace = options.form ? generatedNamespace : '';
  const scheduledRef = useRef<number | null>(null);
  const focusTargetsRef = useRef(options.focusTargets);
  const formGetterRef = useRef(options.form);
  const ownerFormRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    focusTargetsRef.current = options.focusTargets;
    formGetterRef.current = options.form;
  }, [options.focusTargets, options.form]);

  // 항목 이름은 값으로 비교한다 — 쓰는 쪽이 렌더마다 새 객체를 넘겨도 오류 객체가 렌더마다 바뀌지 않는다.
  const labelsKey = options.labels ? JSON.stringify(options.labels) : '';
  const errors = useMemo<ManualFormErrors>(() => {
    const labels = (labelsKey ? JSON.parse(labelsKey) : {}) as Record<string, string>;
    const resolved: ManualFormErrors = {};
    for (const [name, source] of Object.entries(sources)) {
      if ('issue' in source) resolved[name] = issueMessage(source.issue, labels[name] ?? name, locale, t, tRoot);
      else if ('text' in source) resolved[name] = textMessage(source.text, t, tRoot);
      else resolved[name] = t('formRoot');
    }
    return resolved;
  }, [labelsKey, locale, sources, t, tRoot]);

  useEffect(() => () => {
    if (scheduledRef.current !== null) cancelScheduled(scheduledRef.current);
  }, []);

  const focusError = useCallback((name: string): boolean => {
    try {
      const scope = ownerFormRef.current ?? configuredOwnerForm(formGetterRef.current);
      const element = targetFor(name, focusTargetsRef.current?.[name], scope);
      if (!element) {
        const summaries = scope
          ? scope.querySelectorAll<HTMLElement>('[data-form-error-summary="true"]')
          : document.querySelectorAll<HTMLElement>('[data-form-error-summary="true"]');
        const summary = summaries.length === 1 ? summaries[0] : null;
        summary?.focus({ preventScroll: true });
        return false;
      }
      element.focus({ preventScroll: true });
      element.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      });
      return document.activeElement === element;
    } catch {
      return false;
    }
  }, []);

  const focusFirst = useCallback((nextErrors: Readonly<Record<string, unknown>>) => {
    if (scheduledRef.current !== null) cancelScheduled(scheduledRef.current);
    const startedFrom = document.activeElement;
    const move = (framesLeft: number) => {
      scheduledRef.current = null;
      const scope = ownerFormRef.current ?? configuredOwnerForm(formGetterRef.current);
      const names = Object.keys(nextErrors);
      const found = names.map((name) => ({ name, target: targetFor(name, focusTargetsRef.current?.[name], scope) }));
      if (framesLeft > 0 && found.every(({ target }) => !target)
        && names.some((name) => isLockedTarget(name, focusTargetsRef.current?.[name], scope))) {
        // 기다리는 사이 사용자가 다른 곳으로 옮겨 갔으면 초점을 빼앗지 않는다.
        const active = document.activeElement;
        if (active !== startedFrom && active !== document.body && active !== null) return;
        scheduledRef.current = schedule(() => move(framesLeft - 1));
        return;
      }
      const candidates = found
        .sort((left, right) => {
          if (!left.target) return 1;
          if (!right.target) return -1;
          const position = left.target.compareDocumentPosition(right.target);
          return position & Node.DOCUMENT_POSITION_PRECEDING ? 1 : -1;
        });
      const first = candidates[0]?.name;
      if (first) focusError(first);
    };
    scheduledRef.current = schedule(() => move(LOCKED_TARGET_FRAMES));
  }, [focusError]);

  const validate = useCallback((values: z.input<TSchema>): z.output<TSchema> | null => {
    ownerFormRef.current = configuredOwnerForm(formGetterRef.current)
      ?? activeOwnerForm()
      ?? ownerFormRef.current;
    const result = schema.safeParse(values);
    if (result.success) {
      setSources(NO_ERROR_SOURCES);
      return result.data;
    }

    const nextSources: ErrorSources = {};
    for (const issue of result.error.issues) {
      const name = issue.path.map(String).join('.');
      if (name && nextSources[name] === undefined) nextSources[name] = { issue };
    }
    if (Object.keys(nextSources).length === 0) {
      nextSources.root = { root: true };
    }
    setSources(nextSources);
    focusFirst(nextSources);
    return null;
  }, [focusFirst, schema]);

  const clearError = useCallback((name: string) => {
    setSources((current) => {
      if (!(name in current)) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
  }, []);

  const setFormErrors = useCallback((nextErrors: ManualFormErrors, focus = true) => {
    ownerFormRef.current = configuredOwnerForm(formGetterRef.current)
      ?? activeOwnerForm()
      ?? ownerFormRef.current;
    // 값이 없는 항목은 오류가 아니다(종전처럼 `errors[name] !== undefined` 로 판정하던 의미를 지킨다).
    const entries = Object.entries(nextErrors).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    setSources(entries.length === 0 ? NO_ERROR_SOURCES : Object.fromEntries(entries.map(([name, text]) => [name, { text }])));
    if (focus && entries.length > 0) focusFirst(Object.fromEntries(entries));
  }, [focusFirst]);

  const fieldProps = useCallback((name: string) => {
    const invalid = errors[name] !== undefined;
    return {
      name,
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? errorId(errorNamespace, name) : undefined,
      'aria-errormessage': invalid ? errorId(errorNamespace, name) : undefined,
    } as const;
  }, [errorNamespace, errors]);

  const messageProps = useCallback((name: string) => ({
    id: errorId(errorNamespace, name),
    children: errors[name],
  }), [errorNamespace, errors]);

  return {
    errors,
    validate,
    clearError,
    setFormErrors,
    fieldProps,
    messageProps,
    focusError,
  };
}
