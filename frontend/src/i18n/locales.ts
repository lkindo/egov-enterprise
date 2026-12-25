/**
 * 화면 로케일(ADR-0063). 한국어가 기본이며 다국어를 켠 빌드에서만 쿠키로 영어를 고른다.
 */
export const LOCALES = ['ko', 'en'] as const;
export type AppLocale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'ko';
/** 로케일 쿠키 — 값은 {@link LOCALES} 만 받는다. 인증 정보가 아니다. */
export const LOCALE_COOKIE = 'NEXT_LOCALE';
/** 날짜·시각은 언제나 한국 표준시다(CTX-025). */
export const APP_TIME_ZONE = 'Asia/Seoul';

export function isI18nEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_I18N === 'true';
}

/** 선택기가 없는 배포에서는 예전에 저장한 영어 설정도 무시한다. 서버와 브라우저가 같은 기준을 쓴다. */
export function resolveLocale(value: string | null | undefined): AppLocale {
  return isI18nEnabled() && value === 'en' ? 'en' : DEFAULT_LOCALE;
}

/** 쿠키 값의 퍼센트 인코딩을 푼다. 깨진 인코딩(다른 앱이 쓴 같은 이름 쿠키 등)은 모르는 값으로 본다 — 화면을 깨뜨리지 않는다. */
function decodeCookieValue(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** 브라우저 쿠키에서 사용자가 고른 로케일을 읽는다(서버에서는 기본값). */
export function readBrowserLocale(): AppLocale {
  if (typeof document === 'undefined') return DEFAULT_LOCALE;
  const entry = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${LOCALE_COOKIE}=`));
  return resolveLocale(entry ? decodeCookieValue(entry.slice(LOCALE_COOKIE.length + 1)) : undefined);
}

/** 브라우저 쿠키에 로케일을 쓴다(1년, 사이트 전체, 같은 사이트 요청만). */
export function writeBrowserLocale(locale: AppLocale): void {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
}
