import type { useTranslations } from 'use-intl';
import { catalogKeyOf, type CatalogKey } from './catalog';
import { contentLang } from './content-lang';

export type ValidationTranslate = ReturnType<typeof useTranslations<'validation'>>;
export type RootTranslate = ReturnType<typeof useTranslations<never>>;

export interface FormValidationIssueLike {
  readonly code: string;
  readonly message: string;
  readonly origin?: unknown;
  readonly maximum?: unknown;
  readonly minimum?: unknown;
}

/** 카탈로그 키 표지(`$t:네임스페이스.키`)를 지금 로케일 문장으로 바꾼다. 카탈로그에 없는 키는 없다(쓰는 쪽이 일반 안내로 대신한다). */
export function translateCatalogKey(message: string, tRoot: RootTranslate): string | undefined {
  const key = catalogKeyOf(message) as CatalogKey | undefined;
  if (key === undefined || !tRoot.has(key)) return undefined;
  return tRoot(key);
}

/**
 * 검증 문구(ADR-0063 결정 5). 스키마가 카탈로그 키(`$t:...`)를 적었으면 지금 로케일로 바꾼다.
 * 한국어 문장(아직 번역하지 않은 화면의 스키마나 전역 오류 맵)은 한국어로 그리는 화면에서만 그대로 쓴다 —
 * 영어로 그리는 화면에서는 그 밖(zod 기본 영문)처럼 항목 이름과 함께 지금 로케일의 일반 안내로 바꾼다.
 */
export function translateZodIssue(
  issue: FormValidationIssueLike,
  label: string,
  locale: string,
  t: ValidationTranslate,
  tRoot: RootTranslate,
): string {
  if (catalogKeyOf(issue.message) !== undefined) return translateCatalogKey(issue.message, tRoot) ?? t('invalid', { label });
  if (locale === 'ko' && contentLang(issue.message)) return issue.message;
  if (issue.code === 'too_big' && issue.origin === 'string') {
    return t('tooLong', { label, maximum: String(issue.maximum) });
  }
  if (issue.code === 'too_small' && issue.origin === 'string') {
    return t('tooShort', { label, minimum: String(issue.minimum) });
  }
  if (issue.code === 'invalid_format') return t('invalidFormat', { label });
  if (issue.code === 'invalid_type') return t('invalidType', { label });
  return t('invalid', { label });
}

/** 화면이나 서버가 직접 준 오류 문구. 카탈로그 키 표지면 지금 로케일로 바꾸고, 그 밖(아직 번역하지 않은 화면의 문장·서버 사유)은 그대로다. */
export function translateFormText(text: string, t: ValidationTranslate, tRoot: RootTranslate): string {
  if (catalogKeyOf(text) === undefined) return text;
  return translateCatalogKey(text, tRoot) ?? t('formRoot');
}
