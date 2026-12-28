/**
 * 통합로그인을 쓰는 배포인가(ADR-0086). API 와 같은 변수(`SSO_ENABLED`)를 읽는다 — 배포 설정은 브라우저 번들에 들어가지 않으므로 루트 레이아웃이
 * `<html>` 에 실어 계정 메뉴가 읽는다.
 */
const ATTRIBUTE = 'data-sso-label';
const MAX_LABEL_LENGTH = 30;

/** 단추에 적을 이름. 쓰지 않는 배포면 null 이다. */
export function serverSsoLabel(fallback: string): string | null {
  if (process.env.SSO_ENABLED?.trim().toLowerCase() !== 'true') return null;
  return process.env.SSO_BUTTON_LABEL?.trim().slice(0, MAX_LABEL_LENGTH) || fallback;
}

export function ssoAttributes(label: string | null): Record<string, string> {
  return label ? { [ATTRIBUTE]: label } : {};
}

/** 브라우저에서만 부른다. */
export function documentSsoLabel(): string | null {
  return document.documentElement.getAttribute(ATTRIBUTE);
}
