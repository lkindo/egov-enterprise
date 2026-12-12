import { describe, expect, it, vi } from 'vitest';
import { sanitizeAllowedInlineStyle, sanitizePolicyHtml } from '../sanitize-html';

describe('sanitizePolicyHtml', () => {
  it('안전한 제목·문단·목록·표·외부 링크는 보존한다', () => {
    const html = '<h2>개인정보 처리방침</h2><p><strong>안내</strong> <a href="https://example.com/terms" target="_blank" rel="noopener noreferrer">링크</a></p>'
      + '<ul><li>항목</li></ul><table><thead><tr><th scope="col" colspan="2">구분</th></tr></thead><tbody><tr><td>값</td><td>내용</td></tr></tbody></table>';
    const cleaned = sanitizePolicyHtml(html);
    expect(cleaned).toContain('<h2>개인정보 처리방침</h2>');
    expect(cleaned).toContain('href="https://example.com/terms"');
    expect(cleaned).toContain('<th scope="col" colspan="2">구분</th>');
  });

  it('허용된 블록·표 인라인 스타일(text-align, width)은 보존하고 위험 CSS 선언은 제거한다', () => {
    const styled = '<p style="text-align: center; position: fixed; z-index: 9999">약관</p>'
      + '<table style="width: 50%; background-image: url(https://evil.test)"><tbody><tr><td style="min-width: 120px">값</td></tr></tbody></table>';
    const cleaned = sanitizePolicyHtml(styled);
    expect(cleaned).toContain('<p style="text-align:center">약관</p>');
    expect(cleaned).toContain('<table style="width:50%">');
    expect(cleaned).toContain('<td style="min-width:120px">값</td>');
    expect(cleaned).not.toMatch(/position:fixed|z-index|background-image/i);
  });

  it('style 블록·a 태그 및 위험 인라인 스타일·form/input·svg·javascript/data/vbscript 링크를 제거한다', () => {
    const malicious = '<style>body{display:none}</style>'
      + '<a href="https://evil.test" style="position:fixed;inset:0;z-index:9999">Click</a>'
      + '<a href="https://safe.test" style="text-align:center">SafeLink</a>'
      + '<form action="/x"><input name="pw"><button>Go</button></form>'
      + '<svg onload="alert(1)"><circle /></svg>'
      + '<math><mi>x</mi></math>'
      + '<a href="javascript:alert(1)">js</a>'
      + '<a href="data:text/html,<script>alert(1)</script>">data</a>'
      + '<a href="vbscript:msgbox(1)">vb</a>'
      + '<p>safe</p>';
    const cleaned = sanitizePolicyHtml(malicious);
    expect(cleaned).toContain('<p>safe</p>');
    expect(cleaned).toContain('<a href="https://evil.test">Click</a>');
    expect(cleaned).toContain('<a href="https://safe.test">SafeLink</a>');
    expect(cleaned).not.toMatch(/<style|display:none|position:fixed|z-index|style=|<form|<input|<button|<svg|<math|javascript:|data:|vbscript:/i);
  });

  it('소독기가 입력을 파싱하지 못해 null 을 주면 원문 대신 빈 결과를 낸다', async () => {
    vi.resetModules();
    vi.doMock('isomorphic-dompurify', () => ({ default: { sanitize: () => null } }));
    try {
      const fresh = await import('../sanitize-html');
      expect(fresh.sanitizePolicyHtml('<p>본문</p>')).toBe('');
    } finally {
      vi.doUnmock('isomorphic-dompurify');
      vi.resetModules();
    }
  });
});

describe('sanitizeAllowedInlineStyle', () => {
  it('허용된 CSS 속성만 정규화해 유지하고 위험 선언은 버린다', () => {
    expect(sanitizeAllowedInlineStyle('TEXT-ALIGN: CENTER; position: fixed; z-index: 9999; width: 50%; background-image: url(https://evil.test)'))
      .toBe('text-align:center; width:50%');
    expect(sanitizeAllowedInlineStyle('position:fixed;inset:0;z-index:9999')).toBe('');
  });
});
