import DOMPurify from 'isomorphic-dompurify';

const POLICY_ALLOWED_TAGS = [
  'p', 'br', 'div', 'span', 'blockquote', 'pre', 'code', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'sub', 'sup', 'mark',
  'ul', 'ol', 'li',
  'a',
  'table', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
];

const POLICY_ALLOWED_ATTR = ['href', 'target', 'rel', 'colspan', 'rowspan', 'scope', 'span', 'width', 'style'];

const POLICY_STYLE_ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th', 'td', 'table', 'col', 'span', 'div',
]);

export const FORBIDDEN_RICH_TEXT_TAGS = [
  'style', 'script', 'form', 'input', 'textarea', 'select', 'button',
  'iframe', 'object', 'embed', 'svg', 'math',
];

const ALLOWED_CSS_PROPERTIES: Record<string, RegExp> = {
  'text-align': /^(?:left|right|center|justify)$/i,
  width: /^\d{1,5}(?:\.\d{1,2})?(?:px|%|em|rem)$/i,
  'min-width': /^\d{1,5}(?:\.\d{1,2})?(?:px|%|em|rem)$/i,
  'max-width': /^\d{1,5}(?:\.\d{1,2})?(?:px|%|em|rem)$/i,
};

/**
 * 정책·약관 리치 텍스트 HTML 화이트리스트 정제.
 * <style>, <form>, <svg>/<math>, data:/javascript: URI 및 비허용 인라인 CSS 를 차단하고
 * 블록·표 요소의 text-align/width 계열 스타일만 보존한다.
 */
export function sanitizePolicyHtml(html: string): string {
  const fragment = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: POLICY_ALLOWED_TAGS,
    ALLOWED_ATTR: POLICY_ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: FORBIDDEN_RICH_TEXT_TAGS,
    FORBID_ATTR: ['srcdoc'],
    RETURN_DOM_FRAGMENT: true,
  });
  // DOMPurify 는 입력을 파싱하지 못하면 null 을 준다 — 원문을 통과시키지 않고 빈 결과로 끝낸다.
  if (!fragment) return '';

  const container = fragment.ownerDocument.createElement('div');
  container.appendChild(fragment);

  for (const el of Array.from(container.querySelectorAll('[style]'))) {
    if (!POLICY_STYLE_ALLOWED_TAGS.has(el.tagName.toLowerCase())) {
      el.removeAttribute('style');
      continue;
    }
    const cleanedStyle = sanitizeAllowedInlineStyle(el.getAttribute('style') ?? '');
    if (cleanedStyle) {
      el.setAttribute('style', cleanedStyle);
    } else {
      el.removeAttribute('style');
    }
  }

  for (const anchor of Array.from(container.querySelectorAll('a'))) {
    if (anchor.getAttribute('target') === '_blank') {
      anchor.setAttribute('rel', 'noopener noreferrer');
    } else {
      anchor.removeAttribute('target');
    }
  }

  return container.innerHTML;
}

/**
 * 허용된 인라인 CSS 속성(text-align, width, min-width, max-width)만 남기고 나머지 선언을 제거한다.
 */
export function sanitizeAllowedInlineStyle(rawStyle: string): string {
  const kept: string[] = [];
  for (const declaration of rawStyle.split(';')) {
    const colonIndex = declaration.indexOf(':');
    if (colonIndex <= 0) continue;
    const property = declaration.slice(0, colonIndex).trim().toLowerCase();
    const value = declaration.slice(colonIndex + 1).trim();
    const pattern = ALLOWED_CSS_PROPERTIES[property];
    if (pattern && pattern.test(value)) {
      kept.push(`${property}:${value.toLowerCase()}`);
    }
  }
  return kept.join('; ');
}
